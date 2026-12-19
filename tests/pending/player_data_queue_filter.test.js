"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PlayerManager, playerDataMap, BUS_EVENT } = require("../ziplayer/dist");

const makeTrack = (id, overrides = {}) => ({
	id,
	title: `Track ${id}`,
	url: `https://example.com/${id}`,
	duration: 180_000,
	source: "mock",
	...overrides,
});

test("player.queue reads directly from PlayerDataRegistry and all queue methods sync with Player getters", async (t) => {
	const mgr = new PlayerManager({ autoCleanup: false });
	t.after(() => mgr.destroy());

	const player = await mgr.create("queue-playerdata-guild");
	const registryQueue = playerDataMap(mgr.bus, "controller.queue.states").get(player.playerId);

	assert.ok(registryQueue, "QueueState must exist in PlayerDataRegistry");
	assert.equal(player.queue, registryQueue, "player.queue must return the exact QueueState from PlayerDataRegistry");

	const events = [];
	mgr.bus.subscribe(player.playerId, BUS_EVENT.queueChanged, (e) => events.push({ type: e.type, len: e.queue.length }));
	mgr.bus.subscribe(player.playerId, BUS_EVENT.queueAdd, (e) => events.push({ type: e.type, id: e.track.id }));
	mgr.bus.subscribe(player.playerId, BUS_EVENT.queueRemove, (e) => events.push({ type: e.type, id: e.track.id }));

	const t1 = makeTrack("t1");
	const t2 = makeTrack("t2");
	const t3 = makeTrack("t3");
	const t4 = makeTrack("t4");

	// add, addMultiple, insert
	player.queue.add(t1);
	player.queue.addMultiple([t2, t3]);
	player.queue.insert(t4, 1);
	assert.deepEqual(
		player.upcomingTracks.map((x) => x.id),
		["t1", "t4", "t2", "t3"],
	);
	assert.equal(player.queueSize, 4);

	// getTrack, indexOf, has, findTracks
	assert.equal(player.queue.getTrack(1)?.id, "t4");
	assert.equal(player.queue.indexOf("t2"), 2);
	assert.equal(player.queue.has(t3), true);
	assert.deepEqual(
		player.queue.findTracks((x) => x.id === "t2" || x.id === "t4").map((x) => x.id),
		["t4", "t2"],
	);

	// move & swap
	assert.equal(player.queue.move(0, 2), true); // t4, t2, t1, t3
	assert.equal(player.queue.swap(0, 3), true); // t3, t2, t1, t4
	assert.deepEqual(
		player.queue.snapshot().map((x) => x.id),
		["t3", "t2", "t1", "t4"],
	);

	// remove, removeMultiple, removeWhere
	assert.equal(player.queue.remove(3)?.id, "t4");
	assert.equal(player.queue.removeMultiple([1]).length, 1); // removes t2 -> [t3, t1]
	assert.equal(player.queue.removeWhere((x) => x.id === "t3").length, 1); // -> [t1]
	assert.deepEqual(
		player.upcomingTracks.map((x) => x.id),
		["t1"],
	);

	// next, previous, currentTrack, previousTrack
	player.queue.addMultiple([t2, t3]);
	assert.equal(player.queue.next()?.id, "t1");
	assert.equal(player.currentTrack?.id, "t1");
	assert.equal(player.queue.next()?.id, "t2");
	assert.equal(player.currentTrack?.id, "t2");
	assert.equal(player.previousTrack?.id, "t1");
	assert.deepEqual(
		player.previousTracks.map((x) => x.id),
		["t1"],
	);
	assert.equal(player.queue.previous()?.id, "t1");
	assert.equal(player.currentTrack?.id, "t1");

	// setWillNext / clearWillNext / setRelated
	player.queue.setWillNext(t3);
	assert.equal(player.generateWillNext()?.id, "t3");
	player.queue.clearWillNext();
	assert.equal(player.generateWillNext(), null);
	player.queue.setRelated([t4]);
	assert.deepEqual(
		player.relatedTracks.map((x) => x.id),
		["t4"],
	);

	// loop & autoPlay
	assert.equal(player.queue.setLoop(1), "track");
	assert.equal(player.queue.isLooping(), true);
	assert.equal(player.queue.getLoopMode(), "track");
	assert.equal(player.queue.setLoop("queue"), "queue");
	assert.equal(player.queue.setAutoPlay(true), true);
	assert.equal(player.queue.autoPlay(), true);

	// toJSON & fromJSON
	const serialized = player.queue.toJSON();
	player.queue.reset();
	assert.equal(player.queueSize, 0);
	assert.equal(player.currentTrack, null);
	assert.equal(player.queue.getLoopMode(), "off");

	player.queue.fromJSON(serialized);
	assert.equal(player.currentTrack?.id, "t1");
	assert.equal(player.queue.getLoopMode(), "queue");
	assert.equal(player.queue.autoPlay(), true);

	// clear & clearHistory
	player.queue.clear();
	player.queue.clearHistory();
	assert.equal(player.queueSize, 0);
	assert.deepEqual(player.previousTracks, []);
	assert.ok(events.some((e) => e.type === BUS_EVENT.queueChanged));
	assert.ok(events.some((e) => e.type === BUS_EVENT.queueAdd));
	assert.ok(events.some((e) => e.type === BUS_EVENT.queueRemove));
});

test("player.filter reads directly from PlayerDataRegistry and filter methods update active filters and emit Bus events", async (t) => {
	const mgr = new PlayerManager({ autoCleanup: false });
	t.after(() => mgr.destroy());

	const player = await mgr.create("filter-playerdata-guild");
	const registryFilter = playerDataMap(mgr.bus, "controller.filter.engines").get(player.playerId);

	assert.ok(registryFilter, "FilterEngine must exist in PlayerDataRegistry");
	assert.equal(player.filter, registryFilter, "player.filter must return the exact FilterEngine from PlayerDataRegistry");

	const events = [];
	mgr.bus.subscribe(player.playerId, BUS_EVENT.filterApplied, (e) => events.push({ type: e.type, filter: e.filter.name }));
	mgr.bus.subscribe(player.playerId, BUS_EVENT.filterRemoved, (e) => events.push({ type: e.type, filter: e.filter.name }));
	mgr.bus.subscribe(player.playerId, BUS_EVENT.filtersCleared, (e) => events.push({ type: e.type }));

	// Metadata helpers
	assert.ok(player.filter.getAvailableFilters().length > 0);
	assert.ok(Array.isArray(player.filter.getFiltersByCategory("bass")));

	// applyFilter (predefined) & duplicate check
	assert.equal(await player.filter.applyFilter("bassboost"), true);
	assert.equal(await player.filter.applyFilter("bassboost"), false);
	assert.equal(player.filter.hasFilter("bassboost"), true);
	assert.ok(player.filter.getFilterString().length > 0);

	// Reject unsafe custom filter
	assert.equal(await player.filter.applyFilter("movie=/etc/passwd"), false);

	// applyFilters (multiple)
	const extraFilters = player.filter
		.getAvailableFilters()
		.map((f) => f.name)
		.filter((name) => name !== "bassboost")
		.slice(0, 2);
	assert.equal(await player.filter.applyFilters(extraFilters), true);
	assert.deepEqual(
		player.filter.getActiveFilters().map((f) => f.name),
		["bassboost", ...extraFilters],
	);

	// removeFilter
	assert.equal(await player.filter.removeFilter(extraFilters[0]), true);
	assert.equal(player.filter.hasFilter(extraFilters[0]), false);
	assert.equal(await player.filter.removeFilter("nonexistent"), false);

	// clearAll
	assert.equal(await player.filter.clearAll(), true);
	assert.deepEqual(player.filter.getActiveFilters(), []);
	assert.equal(player.filter.getFilterString(), "");

	assert.ok(events.some((e) => e.type === BUS_EVENT.filterApplied && e.filter === "bassboost"));
	assert.ok(events.some((e) => e.type === BUS_EVENT.filterRemoved && e.filter === extraFilters[0]));
	assert.ok(events.some((e) => e.type === BUS_EVENT.filtersCleared));
});
