const test = require("node:test");
const assert = require("node:assert/strict");

const { PluginManager } = require("../ziplayer/dist/plugins");
const { BasePlugin } = require("../ziplayer/dist/plugins/BasePlugin");

class DummyPlugin extends BasePlugin {
	constructor() {
		super();
		this.name = "dummy";
		this.version = "1.0.0";
	}
	canHandle(q) {
		return typeof q === "string" && q.startsWith("dummy:");
	}
	async search(query, requestedBy) {
		return { tracks: [{ id: "1", title: query, url: "https://dummy/1", duration: 1, requestedBy, source: this.name }] };
	}
	async getStream(track) {
		const { Readable } = require("node:stream");
		return { stream: Readable.from([Buffer.from("abc")]), type: "arbitrary" };
	}
}

test("PluginManager register/get/unregister/getAll", () => {
	const pm = new PluginManager();
	const p = new DummyPlugin();
	pm.register(p);
	assert.equal(pm.get("dummy"), p);
	assert.equal(pm.getAll().length, 1);
	assert.equal(pm.unregister("dummy"), true);
	assert.equal(pm.getAll().length, 0);
});

test("PluginManager findPlugin uses canHandle", () => {
	const pm = new PluginManager();
	pm.register(new DummyPlugin());
	const found = pm.findPlugin("dummy:hello");
	assert.ok(found);
	assert.equal(found.name, "dummy");
	assert.equal(pm.findPlugin("nope"), undefined);
});

test("PluginManager search deduplicates the same URL and keeps the higher-priority result", async () => {
	const url = "https://soundcloud.com/artist/track";
	const pm = new PluginManager({ enableCache: false });

	class DirectUrlPlugin extends BasePlugin {
		constructor(name, priority, track) {
			super();
			this.name = name;
			this.priority = priority;
			this.track = track;
		}
		async search(_query, requestedBy) {
			return { tracks: [{ ...this.track, requestedBy }] };
		}
	}

	pm.register(
		new DirectUrlPlugin("soundcloud", 10, {
			id: "provider-track",
			title: "Track with provider metadata",
			url,
			duration: 824758,
		}),
	);
	pm.register(
		new DirectUrlPlugin("Infinity", 5, {
			id: "infinity-track",
			title: "Track by Artist",
			url,
			duration: 0,
		}),
	);

	const result = await pm.search(url, "user");
	assert.equal(result.tracks.length, 1);
	assert.equal(result.tracks[0].id, "provider-track");
	assert.equal(result.tracks[0].source, "soundcloud");
});

class PolicyMockPlugin extends BasePlugin {
	constructor(name, priority = 0, options = {}) {
		super();
		this.name = name;
		this.priority = priority;
		this.canStream = options.canStream ?? true;
		this.canFallback = options.canFallback ?? false;
		this.matchUrl = options.matchUrl ?? false;
		this.fallbackScore = options.fallbackScore ?? 0.8;
		this.calls = [];
	}

	validate(url) {
		return Boolean(this.matchUrl && url && url.includes(this.name));
	}

	canHandle(query) {
		return Boolean(query && query.includes(this.name));
	}

	async getStream(track) {
		this.calls.push({ method: "getStream", track });
		if (!this.canStream) return null;
		const { Readable } = require("node:stream");
		return {
			stream: Readable.from([Buffer.from(`stream-from-${this.name}`)]),
			type: "arbitrary",
		};
	}

	async getFallback(track) {
		this.calls.push({ method: "getFallback", track });
		if (!this.canFallback) return null;
		const { Readable } = require("node:stream");
		return {
			stream: Readable.from([Buffer.from(`fallback-from-${this.name}`)]),
			type: "arbitrary",
			metadata: { title: track.title },
		};
	}
}

test("deterministic getAll ordering: priority DESC, registration ASC tie-break", () => {
	const pm = new PluginManager();
	const pA = new PolicyMockPlugin("A", 10);
	const pB = new PolicyMockPlugin("B", 20);
	const pC = new PolicyMockPlugin("C", 10);
	const pD = new PolicyMockPlugin("D", 0);
	const pE = new PolicyMockPlugin("E", 20);

	pm.register(pA);
	pm.register(pB);
	pm.register(pC);
	pm.register(pD);
	pm.register(pE);

	assert.deepEqual(
		pm.getAll().map((p) => p.name),
		["B", "E", "A", "C", "D"],
	);
});

test("provenance priority: Track.source owner is tried first even with lowest priority", async () => {
	const pm = new PluginManager({ enableCache: false });
	const slowSource = new PolicyMockPlugin("slow-source", 0, { matchUrl: true, canStream: true });
	const highPrio = new PolicyMockPlugin("high-prio", 100, { matchUrl: true, canStream: true });

	pm.register(highPrio);
	pm.register(slowSource);

	const stream = await pm.getStream(
		{ title: "Test Track", url: "https://slow-source.com/song", source: "slow-source" },
		{ fresh: true },
	);
	assert.ok(stream);
	assert.equal(slowSource.calls.length, 1);
	assert.equal(highPrio.calls.length, 0);
});

test("fallback ordering: if provenance owner fails, fallback follows priority DESC then registration ASC", async () => {
	const pm = new PluginManager({ enableCache: false, maxFallbackAttempts: 5 });
	const brokenSource = new PolicyMockPlugin("broken-source", 0, { matchUrl: true, canStream: false });
	const fb1 = new PolicyMockPlugin("fb1", 10, { canFallback: false });
	const fb2 = new PolicyMockPlugin("fb2", 50, { canFallback: false });
	const fb3 = new PolicyMockPlugin("fb3", 50, { canFallback: true });
	const fb4 = new PolicyMockPlugin("fb4", 10, { canFallback: true });

	pm.register(brokenSource);
	pm.register(fb1);
	pm.register(fb2);
	pm.register(fb3);
	pm.register(fb4);

	const stream = await pm.getStream(
		{ title: "Broken Track", url: "https://broken-source.com/song", source: "broken-source" },
		{ fresh: true },
	);
	assert.ok(stream);
	assert.equal(brokenSource.calls.length, 2);
	assert.equal(fb2.calls.length, 1);
	assert.equal(fb3.calls.length, 1);
	assert.equal(fb1.calls.length, 0);
	assert.equal(fb4.calls.length, 0);
});

test("candidate selection when track has no source: priority DESC then registration ASC", async () => {
	const pm = new PluginManager({ enableCache: false });
	const cand1 = new PolicyMockPlugin("cand1", 10, { matchUrl: true, canStream: true });
	const cand2 = new PolicyMockPlugin("cand2", 10, { matchUrl: true, canStream: true });

	pm.register(cand1);
	pm.register(cand2);

	const stream = await pm.getStream({ title: "No Source Track", url: "https://cand1.com/cand2.com/song" }, { fresh: true });
	assert.ok(stream);
	assert.equal(cand1.calls.length, 1);
	assert.equal(cand2.calls.length, 0);
});

test("missing source fallback: Track.source not registered falls back to candidates by priority/registration", async () => {
	const pm = new PluginManager({ enableCache: false });
	const pLow = new PolicyMockPlugin("low", 5, { canFallback: true });
	const pHigh = new PolicyMockPlugin("high", 25, { canFallback: true });

	pm.register(pLow);
	pm.register(pHigh);

	const stream = await pm.getStream(
		{ title: "Ghost Source Track", url: "https://unknown.com/song", source: "unregistered-source" },
		{ fresh: true },
	);
	assert.ok(stream);
	assert.equal(pHigh.calls.length, 1);
	assert.equal(pLow.calls.length, 0);
});

test("decoupled PluginManager: can be created and resolve related tracks with context without Player", async () => {
	let debugMsg = "";
	const pm = new PluginManager({
		extractorTimeout: 3000,
		debug: (msg) => {
			debugMsg = msg;
		},
	});

	class RelatedPlugin extends BasePlugin {
		constructor() {
			super();
			this.name = "related-plug";
			this.priority = 10;
		}
		async getRelatedTracks(track, options) {
			assert.ok(options.history);
			assert.equal(options.history.length, 1);
			assert.equal(options.history[0].title, "History Track");
			return [{ title: "Similar Song", author: "Same Artist", url: "https://music/similar", duration: 180000 }];
		}
	}

	pm.register(new RelatedPlugin());
	pm.debug("Testing decoupled debug callback");
	assert.match(debugMsg, /Testing decoupled debug callback/);

	const related = await pm.getRelatedTracks(
		{ title: "Current Song", author: "Same Artist", url: "https://music/current", duration: 180000 },
		{ history: [{ title: "History Track", author: "Other Artist", url: "https://music/history", duration: 180000 }] },
	);
	assert.equal(related.length, 1);
	assert.equal(related[0].title, "Similar Song");
});
