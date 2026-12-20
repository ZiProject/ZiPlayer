import { execFileSync } from "node:child_process";
import net from "node:net";

const azmqSupportCache = new Map<string, boolean>();

/**
 * Probes whether the resolved FFmpeg binary includes the `azmq` filter for runtime volume control.
 * Results are cached per executable path.
 */
export function probeAzmqSupport(executable: string): boolean {
	const cached = azmqSupportCache.get(executable);
	if (cached !== undefined) return cached;
	let supported = false;
	try {
		const out = execFileSync(executable, ["-hide_banner", "-filters"], {
			encoding: "utf8",
			timeout: 3000,
			windowsHide: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		supported = /\bazmq\b/.test(out);
	} catch {
		supported = false;
	}
	azmqSupportCache.set(executable, supported);
	return supported;
}

/** Allocates an ephemeral localhost TCP port for `azmq`. */
export function allocateLocalPort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.unref();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			const port = typeof addr === "object" && addr ? addr.port : 0;
			srv.close((err) => {
				if (err || !port) reject(err ?? new Error("Failed to allocate local port for FFmpeg azmq"));
				else resolve(port);
			});
		});
	});
}

function buildZmtpGreeting(): Buffer {
	const buf = Buffer.alloc(64);
	buf[0] = 0xff;
	buf[9] = 0x7f;
	buf[10] = 3;
	buf[11] = 0;
	buf.write("NULL", 12, "ascii");
	return buf;
}

function buildZmtpReadyReq(): Buffer {
	const propName = Buffer.from("Socket-Type", "ascii");
	const propVal = Buffer.from("REQ", "ascii");
	const body = Buffer.concat([
		Buffer.from([5]),
		Buffer.from("READY", "ascii"),
		Buffer.from([propName.length]),
		propName,
		Buffer.from([0, 0, 0, propVal.length]),
		propVal,
	]);
	return Buffer.concat([Buffer.from([0x04, body.length]), body]);
}

function buildZmtpReqFrames(command: string): Buffer {
	const payload = Buffer.from(command, "utf8");
	const delimiter = Buffer.from([0x01, 0x00]);
	if (payload.length < 256) {
		return Buffer.concat([delimiter, Buffer.from([0x00, payload.length]), payload]);
	}
	const hdr = Buffer.alloc(9);
	hdr[0] = 0x02;
	hdr.writeBigUInt64BE(BigInt(payload.length), 1);
	return Buffer.concat([delimiter, hdr, payload]);
}

/**
 * Lightweight zero-dependency ZMTP 3.0 REQ client for controlling a running FFmpeg `volume@zi_vol` filter via `azmq`.
 */
export class FfmpegVolumeControl {
	private socket: net.Socket | null = null;
	private step: "greeting" | "ready" | "active" = "greeting";
	private buf = Buffer.alloc(0);
	private closed = false;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private connectAttempts = 0;
	private queue: Array<{ cmd: string; resolve: () => void; reject: (err: Error) => void }> = [];
	private inFlight: { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;

	public constructor(private readonly port: number) {}

	public setVolume(gain: number): Promise<void> {
		if (this.closed) return Promise.resolve();
		const safeGain = Number.isFinite(gain) ? Math.max(0, gain) : 1;
		const cmd = `volume@zi_vol volume ${safeGain.toFixed(4)}`;
		return new Promise((resolve, reject) => {
			this.queue.push({ cmd, resolve, reject });
			this.ensureConnected();
			this.pump();
		});
	}

	public close(): void {
		if (this.closed) return;
		this.closed = true;
		if (this.retryTimer) {
			clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
		if (this.inFlight) {
			clearTimeout(this.inFlight.timer);
			this.inFlight.resolve();
			this.inFlight = null;
		}
		for (const item of this.queue) item.resolve();
		this.queue.length = 0;
		if (this.socket && !this.socket.destroyed) this.socket.destroy();
		this.socket = null;
	}

	private ensureConnected(): void {
		if (this.socket || this.closed || this.retryTimer) return;
		this.step = "greeting";
		this.buf = Buffer.alloc(0);
		const sock = net.createConnection({ host: "127.0.0.1", port: this.port }, () => {
			this.connectAttempts = 0;
			sock.write(buildZmtpGreeting());
		});
		sock.unref();
		this.socket = sock;

		sock.on("data", (chunk: Buffer) => {
			this.buf = Buffer.concat([this.buf, chunk]);
			this.processBuffer();
		});

		sock.on("error", (err: NodeJS.ErrnoException) => {
			if (!this.closed && err?.code === "ECONNREFUSED" && this.connectAttempts < 30 && !this.inFlight) {
				if (this.socket === sock) {
					this.socket = null;
				}
				if (!sock.destroyed) sock.destroy();
				this.connectAttempts++;
				this.retryTimer = setTimeout(() => {
					this.retryTimer = null;
					this.ensureConnected();
				}, 50);
				this.retryTimer.unref?.();
				return;
			}
			this.resetSocket(err);
		});

		sock.on("close", () => {
			if (this.socket === sock) {
				this.resetSocket(new Error("FFmpeg azmq connection closed"));
			}
		});
	}

	private resetSocket(err: Error): void {
		if (this.socket && !this.socket.destroyed) this.socket.destroy();
		this.socket = null;
		this.step = "greeting";
		this.buf = Buffer.alloc(0);
		if (this.inFlight) {
			clearTimeout(this.inFlight.timer);
			const item = this.inFlight;
			this.inFlight = null;
			if (this.closed) item.resolve();
			else item.reject(err);
		}
		if (!this.closed && this.queue.length > 0) {
			// Drop queued items if connection failed before completion
			const pending = this.queue.splice(0, this.queue.length);
			for (const item of pending) item.reject(err);
		}
	}

	private processBuffer(): void {
		if (this.step === "greeting" && this.buf.length >= 64) {
			this.buf = this.buf.subarray(64);
			this.step = "ready";
			this.socket?.write(buildZmtpReadyReq());
		}

		if (this.step === "ready" && this.buf.length >= 2) {
			const flags = this.buf[0];
			const isLong = (flags & 0x02) !== 0;
			const hdrLen = isLong ? 9 : 2;
			if (this.buf.length < hdrLen) return;
			const size = isLong ? Number(this.buf.readBigUInt64BE(1)) : this.buf[1];
			if (this.buf.length < hdrLen + size) return;
			this.buf = this.buf.subarray(hdrLen + size);
			this.step = "active";
			this.pump();
		}

		if (this.step === "active") {
			while (this.buf.length >= 2) {
				const flags = this.buf[0];
				const isLong = (flags & 0x02) !== 0;
				const hdrLen = isLong ? 9 : 2;
				if (this.buf.length < hdrLen) break;
				const size = isLong ? Number(this.buf.readBigUInt64BE(1)) : this.buf[1];
				if (this.buf.length < hdrLen + size) break;
				const payload = this.buf.subarray(hdrLen, hdrLen + size).toString("utf8");
				this.buf = this.buf.subarray(hdrLen + size);
				if ((flags & 0x01) === 0 && this.inFlight) {
					clearTimeout(this.inFlight.timer);
					const item = this.inFlight;
					this.inFlight = null;
					if (/^-?\d+/.test(payload) && !payload.startsWith("0")) {
						item.reject(new Error(`FFmpeg azmq command failed: ${payload.trim()}`));
					} else {
						item.resolve();
					}
					this.pump();
				}
			}
		}
	}

	private pump(): void {
		if (this.closed || this.step !== "active" || this.inFlight || this.queue.length === 0 || !this.socket) return;
		const next = this.queue.shift()!;
		const timer = setTimeout(() => {
			if (this.inFlight) {
				const item = this.inFlight;
				this.inFlight = null;
				item.reject(new Error("FFmpeg azmq command timed out"));
			}
		}, 2000);
		timer.unref?.();
		this.inFlight = { resolve: next.resolve, reject: next.reject, timer };
		this.socket.write(buildZmtpReqFrames(next.cmd));
	}
}
