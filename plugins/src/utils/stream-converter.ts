// stream-converter.ts
import { Readable, Transform } from "stream";

export async function webStreamToNodeStream(
	webStream: ReadableStream,
	highWaterMark: number = 64 * 1024,
	seekBytes: number = 0,
	signal?: AbortSignal,
): Promise<Readable> {
	const reader = webStream.getReader();

	let bytesSkipped = 0;
	let streamEnded = false;
	let reading = false;
	let cleanedUp = false;
	let cleanupPromise: Promise<void> | undefined;
	let abortHandler: (() => void) | undefined;

	/**
	 * Cancel the underlying Web ReadableStream before releasing the reader.
	 *
	 * Releasing a reader lock does NOT cancel the underlying stream. This is
	 * important when the Node stream is destroyed by StreamManager/player
	 * cleanup: the YouTube request must be cancelled as well.
	 */
	const cleanup = (): Promise<void> => {
		if (cleanupPromise) return cleanupPromise;

		cleanupPromise = (async () => {
			if (cleanedUp) return;
			cleanedUp = true;

			if (abortHandler && signal) {
				signal.removeEventListener("abort", abortHandler);
				abortHandler = undefined;
			}

			try {
				await reader.cancel();
			} catch {
				// The stream may already be closed, errored, or cancelled.
			}

			try {
				reader.releaseLock();
			} catch {
				// Ignore.
			}
		})();

		return cleanupPromise;
	};

	if (signal?.aborted) {
		await cleanup();
		throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
	}

	const nodeStream = new Readable({
		highWaterMark,

		async read() {
			if (streamEnded || reading || cleanedUp) {
				return;
			}

			reading = true;

			try {
				if (signal?.aborted) {
					throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
				}

				while (true) {
					if (streamEnded || cleanedUp) return;

					if (signal?.aborted) {
						throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
					}

					const { done, value } = await reader.read();

					if (done) {
						streamEnded = true;
						this.push(null);
						break;
					}

					if (!value) continue;

					if (seekBytes > 0 && bytesSkipped < seekBytes) {
						const remaining = seekBytes - bytesSkipped;

						if (value.length <= remaining) {
							bytesSkipped += value.length;
							continue;
						}

						const partial = value.subarray(remaining);
						bytesSkipped = seekBytes;

						const buffer = Buffer.from(partial);

						if (!this.push(buffer)) {
							break;
						}

						return;
					}

					const buffer = Buffer.from(value);

					if (!this.push(buffer)) {
						break;
					}

					return;
				}
			} catch (err) {
				streamEnded = true;

				if (!this.destroyed) {
					this.destroy(err as Error);
				}
			} finally {
				reading = false;
			}
		},
	});

	abortHandler = () => {
		if (streamEnded || cleanedUp) return;

		streamEnded = true;

		const reason = signal?.reason ?? new DOMException("The operation was aborted", "AbortError");

		// Cancel first so a pending reader.read() settles, then destroy the
		// Node stream. cleanup() is idempotent and also removes this listener.
		void cleanup().finally(() => {
			if (!nodeStream.destroyed) {
				nodeStream.destroy(reason);
			}
		});
	};

	signal?.addEventListener("abort", abortHandler, { once: true });

	// Node consumers may call destroy() directly (StreamManager does this
	// when replacing/evicting a stream). Always cancel the WebStream too.
	nodeStream.once("close", () => {
		void cleanup();
	});

	nodeStream.once("error", () => {
		void cleanup();
	});

	nodeStream.once("end", () => {
		void cleanup();
	});

	return nodeStream;
}

export function calculateSeekBytes(positionMs: number, bitrateKbps: number = 128): number {
	const bytesPerSecond = (bitrateKbps * 1000) / 8;
	return Math.floor((positionMs / 1000) * bytesPerSecond);
}

const WEBM_CLUSTER_ID = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);
const WEBM_SEGMENT_ID = Buffer.from([0x18, 0x53, 0x80, 0x67]);
const WEBM_UNKNOWN_SIZE_8 = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

function readEbmlVint(
	buf: Buffer,
	offset: number,
	keepMarker: boolean,
): { value: number; length: number; isUnknown: boolean } | null {
	if (offset >= buf.length) return null;
	const first = buf[offset];
	if (first === 0) return null;

	let length = 1;
	let mask = 0x80;
	while ((first & mask) === 0 && length < 8) {
		mask >>= 1;
		length++;
	}
	if ((first & mask) === 0 || offset + length > buf.length) return null;

	let value = keepMarker ? first : first & (mask - 1);
	let allOnes = (first & (mask - 1)) === mask - 1;
	for (let i = 1; i < length; i++) {
		const b = buf[offset + i];
		if (b !== 0xff) allOnes = false;
		value = value * 256 + b;
	}

	return { value, length, isUnknown: !keepMarker && allOnes };
}

function encodeEbmlSize4(size: number): Buffer {
	const out = Buffer.allocUnsafe(4);
	out[0] = 0x10 | ((size >>> 24) & 0x0f);
	out[1] = (size >>> 16) & 0xff;
	out[2] = (size >>> 8) & 0xff;
	out[3] = size & 0xff;
	return out;
}

/**
 * Trims leading WebM Opus/audio SimpleBlocks whose timestamp is before `startTimeMs`,
 * keeping the WebM initialization header and all frames from `startTimeMs` onward.
 */
export function trimWebmStreamToTime(source: Readable, startTimeMs: number): Readable {
	if (!Number.isFinite(startTimeMs) || startTimeMs <= 0) {
		return source;
	}

	let phase: "init" | "cluster" | "passthrough" = "init";
	let buf: Buffer = Buffer.alloc(0);

	const trimmer = new Transform({
		highWaterMark: 64 * 1024,
		transform(chunk: Buffer, _encoding, callback) {
			try {
				if (phase === "passthrough") {
					this.push(chunk);
					callback();
					return;
				}

				buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);

				if (phase === "init") {
					const clusterIdx = buf.indexOf(WEBM_CLUSTER_ID);
					if (clusterIdx === -1) {
						callback();
						return;
					}

					const initPart = Buffer.from(buf.subarray(0, clusterIdx));
					const segIdx = initPart.indexOf(WEBM_SEGMENT_ID);
					if (segIdx !== -1 && segIdx + 12 <= initPart.length) {
						const segSize = readEbmlVint(initPart, segIdx + 4, false);
						if (segSize && segSize.length === 8 && !segSize.isUnknown) {
							WEBM_UNKNOWN_SIZE_8.copy(initPart, segIdx + 4);
						}
					}
					this.push(initPart);
					buf = buf.subarray(clusterIdx);
					phase = "cluster";
				}

				while (phase === "cluster" && buf.length >= 12) {
					if (!buf.subarray(0, 4).equals(WEBM_CLUSTER_ID)) {
						phase = "passthrough";
						this.push(buf);
						buf = Buffer.alloc(0);
						break;
					}

					const clusterSize = readEbmlVint(buf, 4, false);
					if (!clusterSize || clusterSize.isUnknown || clusterSize.value > 0x0ffffff0) {
						phase = "passthrough";
						this.push(buf);
						buf = Buffer.alloc(0);
						break;
					}

					const headerLen = 4 + clusterSize.length;
					const totalClusterBytes = headerLen + clusterSize.value;
					if (buf.length < totalClusterBytes) {
						break;
					}

					const clusterBody = buf.subarray(headerLen, totalClusterBytes);
					buf = buf.subarray(totalClusterBytes);

					let pos = 0;
					let clusterTimecode = 0;
					let foundTarget = false;
					const keptElements: Buffer[] = [];

					while (pos < clusterBody.length) {
						const elId = readEbmlVint(clusterBody, pos, true);
						if (!elId) break;
						const elSize = readEbmlVint(clusterBody, pos + elId.length, false);
						if (!elSize || elSize.isUnknown) {
							keptElements.push(clusterBody.subarray(pos));
							break;
						}

						const dataStart = pos + elId.length + elSize.length;
						const elEnd = Math.min(clusterBody.length, dataStart + elSize.value);

						if (elId.value === 0xe7) {
							let tc = 0;
							for (let i = dataStart; i < elEnd; i++) {
								tc = tc * 256 + clusterBody[i];
							}
							clusterTimecode = tc;
							keptElements.push(clusterBody.subarray(pos, elEnd));
						} else if (elId.value === 0xa3 && !foundTarget) {
							const trackVint = readEbmlVint(clusterBody, dataStart, false);
							if (trackVint && dataStart + trackVint.length + 2 <= elEnd) {
								const relTime = clusterBody.readInt16BE(dataStart + trackVint.length);
								if (clusterTimecode + relTime >= startTimeMs) {
									foundTarget = true;
									keptElements.push(clusterBody.subarray(pos, elEnd));
								}
							} else {
								keptElements.push(clusterBody.subarray(pos, elEnd));
							}
						} else {
							keptElements.push(clusterBody.subarray(pos, elEnd));
						}

						pos = elEnd;
					}

					if (foundTarget) {
						const newBody = Buffer.concat(keptElements);
						this.push(Buffer.concat([WEBM_CLUSTER_ID, encodeEbmlSize4(newBody.length), newBody]));
						phase = "passthrough";
						if (buf.length > 0) {
							this.push(buf);
							buf = Buffer.alloc(0);
						}
						break;
					}
				}

				callback();
			} catch (err) {
				callback(err as Error);
			}
		},
		flush(callback) {
			if (buf.length > 0) {
				this.push(buf);
				buf = Buffer.alloc(0);
			}
			callback();
		},
	});

	source.on("error", (err) => {
		if (!trimmer.destroyed) trimmer.destroy(err);
	});
	trimmer.once("close", () => {
		if (!source.destroyed) source.destroy();
	});
	source.pipe(trimmer);

	return trimmer;
}
