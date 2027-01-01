const test = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { AudioPlayerStatus, StreamType, createAudioResource } = require("@discordjs/voice");

const { Bus } = require("../ziplayer/dist/bus/index.js");
const { createControllers } = require("../ziplayer/dist/controllers/index.js");

function makeFakeVoiceConnection() {
	return {
		state: {
			status: "ready",
			networking: {
				state: {
					code: 4,
					preparedPacket: undefined,
				},
			},
		},
		prepareAudioPacket() {},
		dispatchAudio() {},
		setSpeaking() {},
		onSubscriptionRemoved() {},
	};
}

function waitForStatus(audioPlayer, targetStatus) {
	if (audioPlayer.state.status === targetStatus) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			audioPlayer.off("stateChange", onChange);
			reject(new Error(`Timed out waiting for status ${targetStatus} (current=${audioPlayer.state.status})`));
		}, 2000);
		function onChange(_oldState, newState) {
			if (newState.status === targetStatus) {
				clearTimeout(timer);
				audioPlayer.off("stateChange", onChange);
				resolve();
			}
		}
		audioPlayer.on("stateChange", onChange);
	});
}

test("AudioController clears VoiceConnection preparedPacket on resource swap and abrupt stop, not natural EOF", async () => {
	const bus = new Bus({ defaultTimeoutMs: 5000 });
	const c = createControllers(bus);
	const id = "packet-clear-test";
	const slot = c.audio.ensure(id);
	const fakeConn = makeFakeVoiceConnection();
	const sub = slot.audioPlayer.subscribe(fakeConn);

	// 1. Play resource A and enter Playing
	const streamA = new PassThrough({ objectMode: true });
	const resourceA = createAudioResource(streamA, { inputType: StreamType.Opus, inlineVolume: false, silencePaddingFrames: 0 });
	slot.audioPlayer.play(resourceA);
	streamA.write(Buffer.from([0xf8, 0xff, 0xfe]));
	await waitForStatus(slot.audioPlayer, AudioPlayerStatus.Playing);

	// Simulate Networking having prepared a packet from resource A
	fakeConn.state.networking.state.preparedPacket = Buffer.from("stale-packet-A");

	// 2. Swap directly to resource B (e.g. skip with retire or play replacing active resource)
	const streamB = new PassThrough({ objectMode: true });
	const resourceB = createAudioResource(streamB, { inputType: StreamType.Opus, inlineVolume: false, silencePaddingFrames: 0 });
	slot.audioPlayer.play(resourceB);
	assert.equal(
		fakeConn.state.networking.state.preparedPacket,
		undefined,
		"preparedPacket must be cleared when AudioPlayer swaps to a new resource",
	);

	// 3. Let resource B enter Playing, then abruptly stop(true)
	streamB.write(Buffer.from([0xf8, 0xff, 0xfe]));
	await waitForStatus(slot.audioPlayer, AudioPlayerStatus.Playing);
	fakeConn.state.networking.state.preparedPacket = Buffer.from("stale-packet-B");

	slot.audioPlayer.stop(true);
	assert.equal(
		fakeConn.state.networking.state.preparedPacket,
		undefined,
		"preparedPacket must be cleared when AudioPlayer stops abruptly",
	);

	// 4. Natural EOF should leave preparedPacket intact so the tail frame is not dropped
	const streamC = new PassThrough({ objectMode: true });
	const resourceC = createAudioResource(streamC, { inputType: StreamType.Opus, inlineVolume: false, silencePaddingFrames: 0 });
	slot.audioPlayer.play(resourceC);
	streamC.write(Buffer.from([0xf8, 0xff, 0xfe]));
	await waitForStatus(slot.audioPlayer, AudioPlayerStatus.Playing);

	const tailPacket = Buffer.from("tail-packet-C");
	fakeConn.state.networking.state.preparedPacket = tailPacket;
	streamC.end();
	await waitForStatus(slot.audioPlayer, AudioPlayerStatus.Idle);
	assert.equal(
		fakeConn.state.networking.state.preparedPacket,
		tailPacket,
		"preparedPacket should be preserved on natural stream EOF",
	);

	sub.unsubscribe();
	c.detachPlayer(id);
	c.dispose();
	bus.dispose();
});
