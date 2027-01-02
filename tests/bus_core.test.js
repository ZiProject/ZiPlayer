const test = require("node:test");
const assert = require("node:assert/strict");
const { Bus, BusOwner, BusExecError } = require("../ziplayer/dist/bus");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newBus = (opts = {}) => {
	const logs = [];
	const bus = new Bus({ log: (level, message) => logs.push({ level, message }), ...opts });
	return { bus, logs };
};

test("handlers run by stage, then priority (high first), then registration order; exec resolves the values", async () => {
	const { bus } = newBus();
	const ran = [];
	const add = (id, opts) => bus.reg("x", () => (ran.push(id), id), opts);
	add("main-a");
	add("after", { stage: "after" });
	add("main-hi", { priority: 10 });
	add("before", { stage: "before" });
	add("main-b");
	assert.deepEqual(await bus.exec("x"), ["before", "main-hi", "main-a", "main-b", "after"]);
	assert.deepEqual(ran, ["before", "main-hi", "main-a", "main-b", "after"]);
	assert.deepEqual(await bus.exec("nobody"), [], "no handler -> empty array, not an error");
	bus.dispose();
});

test("modes: series is sequential, parallel overlaps inside a stage, first stops at the first value", async () => {
	const { bus } = newBus();
	const log = [];
	for (const id of ["a", "b"]) {
		bus.reg("m", async () => {
			log.push(`${id}:start`);
			await sleep(20);
			log.push(`${id}:end`);
			return id;
		});
	}
	assert.deepEqual(await bus.exec("m", undefined, { mode: "series" }), ["a", "b"]);
	assert.deepEqual(log, ["a:start", "a:end", "b:start", "b:end"]);
	log.length = 0;
	assert.deepEqual(await bus.exec("m", undefined, { mode: "parallel" }), ["a", "b"]);
	assert.deepEqual(log.slice(0, 2), ["a:start", "b:start"]);

	bus.reg("f", () => undefined);
	bus.reg("f", () => "second");
	bus.reg("f", () => "third");
	assert.deepEqual(await bus.exec("f", undefined, { mode: "first" }), [undefined, "second"]);
	bus.dispose();
});

test("optional handler errors are logged and the chain continues; others reject and stop the chain", async () => {
	const { bus, logs } = newBus();
	const ran = [];
	bus.register(
		"Ext",
		"o",
		() => {
			throw new Error("boom");
		},
		{ optional: true, id: "ext-optional" },
	);
	bus.reg("o", () => (ran.push("next"), "ok"));
	assert.deepEqual(await bus.exec("o"), [undefined, "ok"]);
	assert.ok(
		logs.some(
			(l) => l.level === "warn" && /ERROR exec o handler=ext-optional owner=Ext/.test(l.message) && /optional/.test(l.message),
		),
	);

	bus.reg(
		"r",
		() => {
			throw new Error("fatal");
		},
		{ id: "bad" },
	);
	bus.reg("r", () => ran.push("never"));
	await assert.rejects(bus.exec("r", undefined, { playerId: "p1" }), (e) => {
		assert.ok(e instanceof BusExecError);
		assert.equal(e.code, "HANDLER_ERROR");
		assert.equal(e.handlerId, "bad");
		assert.equal(e.playerId, "p1");
		assert.equal(e.cause.message, "fatal");
		return true;
	});
	assert.ok(!ran.includes("never"));
	assert.equal(logs.filter((l) => l.level === "error" && /handler=bad/.test(l.message)).length, 1);
	bus.dispose();
});

test("ctx.input can be rewritten by a before handler; ctx.stop() ends the chain without an error", async () => {
	const { bus } = newBus();
	bus.reg(
		"p",
		(ctx) => {
			ctx.input = { ...ctx.input, patched: true };
		},
		{ stage: "before" },
	);
	bus.reg("p", (ctx) => ctx.input);
	bus.reg("p", (ctx) => ctx.stop(), { stage: "main", priority: -1 });
	bus.reg("p", () => "after-never", { stage: "after" });
	const out = await bus.exec("p", { a: 1 });
	assert.deepEqual(out, [undefined, { a: 1, patched: true }, undefined]);
	bus.dispose();
});

test("children inherit playerId/signal; ctx.try never rejects; ctx.value picks the last defined value", async () => {
	const { bus } = newBus();
	bus.reg("child", (ctx) => ({ player: ctx.playerId, source: ctx.source }));
	bus.reg("fail", () => {
		throw new Error("x");
	});
	let seen;
	bus.register("Parent", "parent", async (ctx) => {
		const [child] = await ctx.exec("child");
		const t = await ctx.try("fail");
		const v = await ctx.value("child");
		seen = { child, ok: t.ok, v };
	});
	await bus.exec("parent", null, { playerId: "p9" });
	assert.deepEqual(seen, { child: { player: "p9", source: "Parent" }, ok: false, v: { player: "p9", source: "Parent" } });
	bus.dispose();
});

test("timeouts: exec-level aborts handlers (signal) and rejects; handler-level timeout on an optional handler only logs", async () => {
	const { bus, logs } = newBus();
	let aborted = false;
	bus.reg(
		"slow",
		(ctx) =>
			new Promise((_, reject) =>
				ctx.signal.addEventListener("abort", () => {
					aborted = true;
					reject(ctx.signal.reason);
				}),
			),
	);
	await assert.rejects(bus.exec("slow", null, { timeoutMs: 30 }), (e) => e.code === "TIMEOUT");
	assert.equal(aborted, true);

	bus.reg("h", () => sleep(200), { optional: true, timeoutMs: 20, id: "slow-opt" });
	bus.reg("h", () => "done");
	assert.deepEqual(await bus.exec("h"), [undefined, "done"]);
	assert.ok(logs.some((l) => /TIMEOUT exec h handler=slow-opt/.test(l.message)));

	bus.reg("zero", async () => (await sleep(40), "late-ok"));
	assert.deepEqual(await bus.exec("zero", null, { timeoutMs: 0 }), ["late-ok"], "0 = no limit");
	bus.dispose();
});

test("default timeout comes from the bus options; per-name defaults override it", async () => {
	const { bus } = newBus({ defaultTimeoutMs: 30 });
	bus.reg("d", () => sleep(100));
	await assert.rejects(bus.exec("d"), (e) => e.code === "TIMEOUT");
	bus.setDefaults("d", { timeoutMs: 0 });
	assert.deepEqual(await bus.exec("d"), [undefined]);
	bus.dispose();
});

test("an external abort signal rejects the run with ABORTED", async () => {
	const { bus } = newBus();
	bus.reg("a", (ctx) => new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason))));
	const controller = new AbortController();
	const run = bus.exec("a", null, { signal: controller.signal });
	setTimeout(() => controller.abort(new Error("user cancelled")), 10);
	await assert.rejects(run, (e) => e.code === "ABORTED" && e.cause.message === "user cancelled");
	bus.dispose();
});

test("a failing handler of a parallel stage aborts its siblings", async () => {
	const { bus } = newBus();
	let siblingAborted = false;
	bus.reg(
		"par",
		(ctx) =>
			new Promise((_, reject) =>
				ctx.signal.addEventListener("abort", () => {
					siblingAborted = true;
					reject(ctx.signal.reason);
				}),
			),
	);
	bus.reg("par", async () => {
		await sleep(10);
		throw new Error("down");
	});
	await assert.rejects(
		bus.exec("par", null, { mode: "parallel" }),
		(e) => e.code === "HANDLER_ERROR" && e.cause.message === "down",
	);
	assert.equal(siblingAborted, true);
	bus.dispose();
});

test("lanes: replace aborts the running run, reject refuses, queue serialises; lanes are per player", async () => {
	const { bus } = newBus();
	const order = [];
	bus.reg("job", async (ctx) => {
		order.push(`start:${ctx.input}`);
		await Promise.race([sleep(40), new Promise((_, rej) => ctx.signal.addEventListener("abort", () => rej(ctx.signal.reason)))]);
		order.push(`end:${ctx.input}`);
		return ctx.input;
	});
	const replace = { key: "play", policy: "replace" };
	const first = bus.exec("job", "one", { playerId: "g1", lane: replace });
	await sleep(5);
	const second = bus.exec("job", "two", { playerId: "g1", lane: replace });
	await assert.rejects(first, (e) => e.code === "LANE_REPLACED");
	assert.deepEqual(await second, ["two"]);
	assert.deepEqual(order, ["start:one", "start:two", "end:two"]);

	const reject = { key: "rec", policy: "reject" };
	const running = bus.exec("job", "r1", { playerId: "g1", lane: reject });
	await assert.rejects(bus.exec("job", "r2", { playerId: "g1", lane: reject }), (e) => e.code === "LANE_BUSY");
	await running;
	assert.deepEqual(await bus.exec("job", "r3", { playerId: "g1", lane: reject }), ["r3"], "lane is free again");

	order.length = 0;
	const queue = { key: "q", policy: "queue" };
	await Promise.all([
		bus.exec("job", "q1", { playerId: "g1", lane: queue }),
		bus.exec("job", "q2", { playerId: "g1", lane: queue }),
	]);
	assert.deepEqual(order, ["start:q1", "end:q1", "start:q2", "end:q2"]);

	order.length = 0;
	await Promise.all([
		bus.exec("job", "a", { playerId: "g1", lane: reject }),
		bus.exec("job", "b", { playerId: "g2", lane: reject }),
	]);
	assert.deepEqual(order.slice(0, 2), ["start:a", "start:b"], "another player has its own lane");
	bus.dispose();
});

test("per-name defaults can carry a lane and a mode", async () => {
	const { bus } = newBus();
	bus.reg("pn", async () => (await sleep(10), 1));
	bus.reg("pn", async () => (await sleep(10), 2));
	bus.setDefaults("pn", { mode: "parallel", lane: { key: "pn", policy: "reject" } });
	const run = bus.exec("pn", null, { playerId: "p" });
	await assert.rejects(bus.exec("pn", null, { playerId: "p" }), (e) => e.code === "LANE_BUSY");
	assert.deepEqual(await run, [1, 2]);
	bus.dispose();
});

test("when() skips a handler, once unregisters after the first run", async () => {
	const { bus } = newBus();
	bus.reg("w", () => "only-p1", { when: (ctx) => ctx.playerId === "p1" });
	bus.reg("w", () => "once", { once: true });
	assert.deepEqual(await bus.exec("w", null, { playerId: "p2" }), ["once"]);
	assert.deepEqual(await bus.exec("w", null, { playerId: "p1" }), ["only-p1"]);
	assert.equal(bus.inspect("w").handlers.length, 1);
	bus.dispose();
});

test("events: sync, filtered by player, wildcard, errors are isolated and logged", () => {
	const { bus, logs } = newBus();
	const seen = [];
	bus.on("track.started", (p, meta) => seen.push(["all", p, meta.playerId, meta.source]));
	bus.on("track.started", (p) => seen.push(["p1", p]), { playerId: "p1" });
	bus.on("*", (_p, meta) => seen.push(["*", meta.type]));
	bus.on("track.started", () => {
		throw new Error("listener bug");
	});
	bus.emit("p1", "track.started", { id: 1 }, "PlayController");
	bus.emit("p2", "track.started", { id: 2 });
	assert.deepEqual(seen, [
		["all", { id: 1 }, "p1", "PlayController"],
		["p1", { id: 1 }],
		["*", "track.started"],
		["all", { id: 2 }, "p2", "unknown"],
		["*", "track.started"],
	]);
	assert.equal(logs.filter((l) => /event listener for "track.started"/.test(l.message)).length, 2);
	bus.dispose();
});

test("direct bus calls carry owner/source metadata and unregOwner removes registered handlers", async () => {
	const { bus } = newBus();
	assert.equal(BusOwner, undefined);
	bus.register("lyricsExt", "a", () => 1);
	bus.register("lyricsExt", "b", () => 2);
	bus.reg("a", () => 3);
	await bus.exec("a", null, { playerId: "p", source: "lyricsExt" });
	const handler = bus.recent({ kind: "handler", name: "a" })[0];
	assert.equal(handler.owner, "lyricsExt");
	assert.equal(bus.recent({ kind: "exec", name: "a" })[0].source, "lyricsExt");
	assert.equal(bus.unregOwner("lyricsExt"), 2);
	assert.deepEqual(await bus.exec("a"), [3]);
	bus.dispose();
});

test("inspect lists handlers in the order a series run executes them, with defaults and meta", () => {
	const { bus } = newBus();
	bus.register("A", "s", () => 1, { id: "a1", priority: 1 });
	bus.register("B", "s", () => 2, { id: "b1", stage: "before" });
	bus.register("C", "s", () => 3, { id: "c1", priority: 5, optional: true });
	bus.setDefaults("s", { timeoutMs: 1234 });
	bus.setMeta("s", { flow: true });
	const info = bus.inspect("s");
	assert.deepEqual(
		info.handlers.map((h) => h.id),
		["b1", "c1", "a1"],
	);
	assert.equal(info.handlers[1].optional, true);
	assert.equal(info.defaults.timeoutMs, 1234);
	assert.deepEqual(info.meta, { flow: true });
	bus.dispose();
});

test("trace: exec/handler records with parent links, status and duration; slow handlers are logged", async () => {
	const { bus, logs } = newBus({ slowMs: 15 });
	bus.reg("inner", () => sleep(30), { id: "inner-h" });
	bus.reg("outer", (ctx) => ctx.exec("inner"), { id: "outer-h" });
	bus.setDefaults("outer", { slowMs: 0 });
	await bus.exec("outer", null, { playerId: "p", source: "test" });
	const execs = bus.recent({ kind: "exec" });
	const outer = execs.find((r) => r.name === "outer");
	const innerHandler = bus.recent({ kind: "handler", name: "inner" })[0];
	assert.equal(outer.source, "test");
	assert.equal(outer.status, "ok");
	assert.ok(outer.durationMs >= 25);
	assert.equal(bus.recent({ kind: "exec", name: "inner" })[0].parent, bus.recent({ kind: "handler", name: "outer" })[0].seq);
	assert.equal(innerHandler.parent, bus.recent({ kind: "exec", name: "inner" })[0].seq);
	assert.ok(logs.some((l) => l.level === "warn" && /SLOW exec inner handler=inner-h/.test(l.message)));
	assert.ok(!logs.some((l) => /SLOW exec outer/.test(l.message)), "per-name slowMs:0 silences the log");

	const seen = [];
	const off = bus.onTrace((r) => seen.push(r.name));
	bus.emit("p", "evt");
	off();
	bus.emit("p", "evt2");
	assert.deepEqual(seen, ["evt"]);
	assert.equal(bus.recent({ limit: 1 }).length, 1);
	bus.dispose();
});

test("trace ring buffer is bounded and can be switched off", () => {
	const { bus } = newBus({ traceLimit: 3 });
	for (let i = 0; i < 10; i++) bus.emit("p", "e");
	assert.equal(bus.recent().length, 3);
	bus.dispose();
	const off = newBus({ traceLimit: 0 }).bus;
	off.emit("p", "e");
	assert.equal(off.recent().length, 0);
});

test("dispose aborts running execs and refuses new ones", async () => {
	const { bus } = newBus();
	bus.reg("d", (ctx) => new Promise((_, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason))));
	const run = bus.exec("d");
	bus.dispose();
	await assert.rejects(run, (e) => e.code === "DISPOSED");
	await assert.rejects(bus.exec("d"), (e) => e.code === "DISPOSED");
});

test("abortPlayer, abortLane, and dispose cancel queued lane runs before they start", async () => {
	const { bus } = newBus();
	const ran = [];
	let releaseFirst;
	bus.reg("q", (ctx) => {
		ran.push(ctx.input);
		if (ctx.input === "first") {
			return new Promise((resolve) => {
				releaseFirst = resolve;
				ctx.signal.addEventListener("abort", () => resolve(), { once: true });
			});
		}
		return ctx.input;
	});
	const lane = { key: "q", policy: "queue" };

	const r1 = bus.exec("q", "first", { playerId: "p1", lane });
	const r2 = bus.exec("q", "second", { playerId: "p1", lane });
	await sleep(10);
	bus.abortPlayer("p1");
	await assert.rejects(r1, (e) => e.code === "ABORTED");
	await assert.rejects(r2, (e) => e.code === "ABORTED");
	releaseFirst?.();
	await sleep(10);
	assert.deepEqual(ran, ["first"], "queued run must not execute after abortPlayer");

	// abortLane cancels queued runs, but new runs afterwards still work
	ran.length = 0;
	const a1 = bus.exec("q", "first", { playerId: "p2", lane });
	const a2 = bus.exec("q", "second", { playerId: "p2", lane });
	await sleep(10);
	bus.abortLane("p2", "q");
	await assert.rejects(a1, (e) => e.code === "ABORTED");
	await assert.rejects(a2, (e) => e.code === "ABORTED");
	assert.deepEqual(await bus.exec("q", "third", { playerId: "p2", lane }), ["third"]);
	assert.deepEqual(ran, ["first", "third"]);

	// dispose cancels queued runs too
	ran.length = 0;
	const d1 = bus.exec("q", "first", { playerId: "p3", lane });
	const d2 = bus.exec("q", "second", { playerId: "p3", lane });
	await sleep(10);
	bus.dispose();
	await assert.rejects(d1, (e) => e.code === "DISPOSED");
	await assert.rejects(d2, (e) => e.code === "DISPOSED");
	assert.deepEqual(ran, ["first"]);
});

test("after stage handlers do not alter bus.value() or bus.try().value", async () => {
	const { bus } = newBus();
	const log = [];
	bus.reg("x", () => "main");
	bus.reg("x", () => log.push("seen"), { stage: "after" });
	assert.deepEqual(await bus.exec("x"), ["main", 1]);
	assert.equal(await bus.value("x"), "main");
	const t = await bus.try("x");
	assert.equal(t.ok, true);
	assert.equal(t.value, "main");
	assert.deepEqual(t.values, ["main", 3]);

	const log2 = [];
	bus.reg("y", () => log2.push("seen"), { stage: "after" });
	assert.equal(await bus.value("y"), undefined);
	assert.deepEqual(log, ["seen", "seen", "seen"]);
	assert.deepEqual(log2, ["seen"]);
	bus.dispose();
});

test("once handler runs only once on concurrent execs and is removed even if it throws", async () => {
	const { bus } = newBus();
	let count = 0;
	bus.reg(
		"c",
		async () => {
			count++;
			await sleep(20);
			return "only";
		},
		{ once: true },
	);
	const [r1, r2] = await Promise.all([bus.exec("c"), bus.exec("c")]);
	assert.equal(count, 1);
	assert.deepEqual(r1, ["only"]);
	assert.deepEqual(r2, []);

	// Even when preceded by an async handler in series mode
	let secondCount = 0;
	bus.reg("s", () => sleep(15), { priority: 10 });
	bus.reg("s", () => (++secondCount, "once"), { once: true });
	await Promise.all([bus.exec("s"), bus.exec("s")]);
	assert.equal(secondCount, 1);

	// Removed even when it throws
	let errCount = 0;
	bus.reg(
		"e",
		() => {
			errCount++;
			throw new Error("boom");
		},
		{ once: true },
	);
	await assert.rejects(bus.exec("e"), /boom/);
	assert.deepEqual(await bus.exec("e"), []);
	assert.equal(errCount, 1);
	bus.dispose();
});

test("rekeyPlayer moves player-scoped listeners, active runs, and lanes to the new playerId", async () => {
	const { bus } = newBus();
	const seen = [];
	bus.on("evt", (payload, meta) => seen.push({ payload, playerId: meta.playerId }), { playerId: "old" });
	bus.emit("old", "evt", 1);

	let releaseActive;
	bus.reg(
		"work",
		(ctx) =>
			new Promise((resolve, reject) => {
				releaseActive = resolve;
				ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason), { once: true });
			}),
	);
	const activeRun = bus.exec("work", null, { playerId: "old" });
	const queuedLane = bus.exec("work", null, { playerId: "old", lane: { key: "q", policy: "queue" } });
	await sleep(10);

	bus.rekeyPlayer("old", "new");
	bus.emit("old", "evt", 2);
	bus.emit("new", "evt", 3);
	assert.deepEqual(seen, [
		{ payload: 1, playerId: "old" },
		{ payload: 3, playerId: "new" },
	]);

	bus.abortPlayer("new");
	await assert.rejects(activeRun, (e) => e.code === "ABORTED");
	await assert.rejects(queuedLane, (e) => e.code === "ABORTED");
	releaseActive?.();
	bus.dispose();
});
