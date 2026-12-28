const test = require("node:test");
const assert = require("node:assert/strict");

const { PlayerManager } = require("../ziplayer/dist");

const track = (id) => ({ id, title: id, url: `https://example.com/${id}`, duration: 1000, source: "test" });

async function setup(t, options) {
	const manager = new PlayerManager();
	t.after(() => manager.destroy());
	return manager.create("qf", options);
}

test("loop() accepts names and numbers; 3 is autoplay and the modes exclude each other", async (t) => {
	const player = await setup(t);
	const cases = [
		[0, "off"],
		[1, "track"],
		[2, "queue"],
		[3, "autoplay"],
	];
	for (const [number, name] of cases) {
		assert.equal(await player.loop(number), name);
		assert.equal(await player.loop(), name);
		assert.equal(await player.loop(name), name);
		assert.equal(player.queue.autoPlay, name === "autoplay");
		assert.equal(player.queue.loopMode, name === "autoplay" ? "off" : name);
	}
	await player.loop("queue");
	assert.equal(player.queue.autoPlay, false);
	await assert.rejects(player.loop(4), RangeError);
	await assert.rejects(player.loop("nope"), RangeError);
});

test("queue and filter are one object per player and stay in sync with the controllers", async (t) => {
	const player = await setup(t, { filters: ["bassboost"] });
	assert.equal(player.queue, player.queue);
	assert.equal(player.filter, player.filter);
	assert.equal(player.filter.has("bassboost"), true);

	await player.insert([track("a"), track("b")], 0);
	assert.equal(player.queue.size, 2);
	await player.bus.exec("filter.clear", { playerId: player.id });
	assert.equal(player.filter.isEmpty, true);

	const { queue, filter } = player;
	const { add } = queue;
	await add(track("c"));
	assert.equal(queue.size, 3);

	player.changePlayerId("qf-new");
	assert.equal(player.queue, queue);
	assert.equal(player.filter, filter);
	await queue.remove(0);
	assert.equal(player.queue.size, 2);
	assert.equal(JSON.parse(JSON.stringify(player.queue)).size, 2);
});
