const test = require("node:test");
const assert = require("node:assert/strict");
const { Bus } = require("../ziplayer/dist/bus");
const { FlowRegistry, flow, exec, code, emit } = require("../ziplayer/dist/flows");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(opts = {}) {
	const logs = [];
	const bus = new Bus({ log: (level, message) => logs.push({ level, message }), ...opts });
	const flows = new FlowRegistry(bus);
	return { bus, flows, logs };
}
/** Handler that records its name and optionally writes into the shared state. */
const step = (bus, trace, name, fn = () => undefined, opts) =>
	bus.register("test", name, (ctx) => (trace.push(name), fn(ctx)), opts);

test("steps run in order; out/outAll/in/when/require/optional behave", async () => {
	const { bus, flows, logs } = setup();
	const trace = [];
	step(bus, trace, "a", () => "A");
	step(bus, trace, "b", (ctx) => `B(${ctx.input.x})`);
	step(bus, trace, "never", () => "no");
	step(bus, trace, "boom", () => {
		throw new Error("optional failure");
	});
	flows.define(
		flow("f1")
			.exec("a", { out: "a" })
			.exec("b", { in: (s) => ({ x: s.a }), out: "b", outAll: true })
			.exec("never", { when: (s) => s.a === "nope" })
			.exec("boom", { optional: true })
			.exec("missing", { optional: true, require: true })
			.build(),
	);
	const state = await flows.run("f1", { playerId: "p" });
	assert.deepEqual(trace, ["a", "b", "boom"]);
	assert.equal(state.a, "A");
	assert.deepEqual(state.b, ["B(A)"]);
	assert.ok(logs.some((l) => /\[flow\] ERROR f1 step=boom \(optional/.test(l.message)));
	assert.ok(logs.some((l) => /step=missing \(optional/.test(l.message)));
	bus.dispose();
});

test("require: no handler is an error (NO_HANDLER); a failing step stops the flow", async () => {
	const { bus, flows } = setup();
	const trace = [];
	step(bus, trace, "x", () => {
		throw new Error("x failed");
	});
	step(bus, trace, "y");
	flows.define(flow("f2").exec("nothing", { require: true }).exec("y").build());
	await assert.rejects(flows.run("f2"), (e) => e.code === "NO_HANDLER");
	flows.define(flow("f3").exec("x").exec("y").build());
	await assert.rejects(flows.run("f3"), (e) => e.code === "HANDLER_ERROR");
	assert.ok(!trace.includes("y"));
	bus.dispose();
});

test("mode: first and retry with backoff", async () => {
	const { bus, flows } = setup();
	let tries = 0;
	bus.reg("src", () => undefined);
	bus.reg("src", () => "second");
	bus.reg("src", () => "third");
	bus.reg("flaky", () => {
		if (++tries < 3) throw new Error("flaky");
		return "ok";
	});
	flows.define(
		flow("f4")
			.exec("src", { mode: "first", out: "src" })
			.exec("flaky", { retry: { times: 2, backoffMs: 1 }, out: "flaky" })
			.build(),
	);
	const s = await flows.run("f4");
	assert.equal(s.src, "second");
	assert.equal(s.flaky, "ok");
	assert.equal(tries, 3);
	bus.dispose();
});

test("code step: ctx.try / ctx.exec / ctx.emit; calls are declared and undeclared calls warn", async () => {
	const { bus, flows, logs } = setup();
	const trace = [];
	step(bus, trace, "rank", () => {
		throw new Error("no rank");
	});
	step(bus, trace, "fallback", () => "fb");
	step(bus, trace, "surprise");
	const events = [];
	bus.on("picked", (p, meta) => events.push([p, meta.source, meta.playerId]));
	flows.define(
		flow("f5")
			.code("select", {
				calls: ["rank", "fallback"],
				run: async (ctx) => {
					const r = await ctx.try("rank");
					if (!r.ok) ctx.state.picked = (await ctx.exec("fallback"))[0];
					await ctx.exec("surprise");
					ctx.emit("picked", ctx.state.picked);
				},
			})
			.build(),
	);
	const s = await flows.run("f5", { playerId: "p7" });
	assert.equal(s.picked, "fb");
	assert.deepEqual(events, [["fb", "flow:f5", "p7"]]);
	assert.ok(logs.some((l) => /step=select called "surprise" which is not declared/.test(l.message)));
	bus.dispose();
});

test("if/else and emit steps", async () => {
	const { bus, flows } = setup();
	const trace = [];
	step(bus, trace, "yes");
	step(bus, trace, "no");
	const events = [];
	bus.on("done", (p) => events.push(p));
	flows.define(
		flow("f6")
			.if(
				(s) => s.go,
				(b) => b.exec("yes"),
				(b) => b.exec("no"),
			)
			.emit("done", (s) => ({ go: s.go }))
			.build(),
	);
	await flows.run("f6", { go: true });
	await flows.run("f6", { go: false });
	assert.deepEqual(trace, ["yes", "no"]);
	assert.deepEqual(events, [{ go: true }, { go: false }]);
	bus.dispose();
});

function parFlow(name, branches, opts) {
	return flow(name).par("g", branches, opts).exec("after", { optional: true }).build();
}

test("par: branches overlap; optional branch failure is logged, required branch failure fails the flow and aborts the rest", async () => {
	const { bus, flows, logs } = setup();
	const trace = [];
	step(bus, trace, "m1", async () => {
		await sleep(30);
	});
	step(bus, trace, "m2");
	step(bus, trace, "r1", () => {
		throw new Error("related down");
	});
	step(bus, trace, "after");
	flows.define(parFlow("p1", { main: (b) => b.exec("m1").exec("m2"), related: (b) => b.exec("r1") }, { required: ["main"] }));
	const t0 = Date.now();
	await flows.run("p1");
	assert.ok(trace.indexOf("r1") < trace.indexOf("m2"), "related ran while main was still in m1");
	assert.deepEqual(trace.at(-1), "after");
	assert.ok(logs.some((l) => /group=g branch=related \(optional\)/.test(l.message)));
	assert.ok(Date.now() - t0 >= 25);

	// required branch fails -> flow rejects, sibling gets aborted
	let siblingAborted = false;
	bus.reg(
		"slowRel",
		(ctx) =>
			new Promise((_, rej) =>
				ctx.signal.addEventListener("abort", () => {
					siblingAborted = true;
					rej(ctx.signal.reason);
				}),
			),
	);
	bus.reg("mainFail", async () => {
		await sleep(10);
		throw new Error("main down");
	});
	flows.define(parFlow("p2", { main: (b) => b.exec("mainFail"), related: (b) => b.exec("slowRel") }, { required: ["main"] }));
	await assert.rejects(flows.run("p2"), (e) => e.code === "HANDLER_ERROR" && e.cause.message === "main down");
	assert.equal(siblingAborted, true);
	bus.dispose();
});

test("par join:race resolves on the first successful branch and aborts the others; all failing rejects", async () => {
	const { bus, flows } = setup();
	let slowAborted = false;
	bus.reg("fast", async () => {
		await sleep(10);
		return "fast";
	});
	bus.reg(
		"slow",
		(ctx) =>
			new Promise((_, rej) =>
				ctx.signal.addEventListener("abort", () => {
					slowAborted = true;
					rej(ctx.signal.reason);
				}),
			),
	);
	bus.reg("bad", () => {
		throw new Error("bad");
	});
	flows.define(
		flow("race")
			.par("g", { a: (b) => b.exec("slow"), b: (b) => b.exec("fast", { out: "winner" }) }, { join: "race" })
			.build(),
	);
	const s = await flows.run("race");
	assert.equal(s.winner, "fast");
	assert.equal(slowAborted, true);
	flows.define(
		flow("race2")
			.par("g", { a: (b) => b.exec("bad"), b: (b) => b.exec("bad", { id: "bad2" }) }, { join: "race" })
			.build(),
	);
	await assert.rejects(flows.run("race2"), /every branch/);
	bus.dispose();
});

test("par timeout fails the flow unless the group is optional", async () => {
	const { bus, flows, logs } = setup();
	bus.reg("hang", (ctx) => new Promise((_, rej) => ctx.signal.addEventListener("abort", () => rej(ctx.signal.reason))));
	bus.reg("tail", () => "tail");
	flows.define(
		flow("t1")
			.par("g", { a: (b) => b.exec("hang") }, { timeoutMs: 30 })
			.build(),
	);
	await assert.rejects(flows.run("t1"), (e) => e.code === "TIMEOUT");
	flows.define(
		flow("t2")
			.par("g", { a: (b) => b.exec("hang") }, { timeoutMs: 30, optional: true })
			.exec("tail", { out: "tail" })
			.build(),
	);
	assert.equal((await flows.run("t2")).tail, "tail");
	assert.ok(logs.some((l) => /group=g \(optional, continuing\)/.test(l.message)));
	bus.dispose();
});

test("step timeout and flow timeout; a flow has no overall limit unless it declares one", async () => {
	const { bus, flows } = setup({ defaultTimeoutMs: 20 });
	bus.reg("slow", () => sleep(60));
	flows.define(flow("s1").exec("slow").build());
	await assert.rejects(flows.run("s1"), (e) => e.code === "TIMEOUT" && e.execName === "slow", "the step uses the bus default");
	flows.define(flow("s2").exec("slow", { timeoutMs: 0 }).build());
	await flows.run("s2"); // step has no limit, the flow itself has none either
	flows.define(flow("s3").timeoutMs(25).exec("slow", { timeoutMs: 0 }).build());
	await assert.rejects(flows.run("s3"), (e) => e.code === "TIMEOUT" && e.execName === "s3");
	bus.dispose();
});

test("a flow lane replaces the running run of the same player", async () => {
	const { bus, flows } = setup();
	bus.reg(
		"work",
		(ctx) =>
			new Promise((resolve, rej) => {
				const t = setTimeout(() => resolve(ctx.input.id), 40);
				ctx.signal.addEventListener("abort", () => (clearTimeout(t), rej(ctx.signal.reason)));
			}),
	);
	flows.define(flow("lane").lane({ key: "play", policy: "replace" }).exec("work", { out: "done" }).build());
	const first = flows.run("lane", { id: 1 }, { playerId: "g1" });
	await sleep(5);
	const second = flows.run("lane", { id: 2 }, { playerId: "g1" });
	await assert.rejects(first, (e) => e.code === "LANE_REPLACED");
	assert.equal((await second).done, 2);
	bus.dispose();
});

test("before/after handlers wrap a flow: rewrite its input, stop it, observe the state", async () => {
	const { bus, flows } = setup();
	const trace = [];
	step(bus, trace, "core", (ctx) => ctx.input.value);
	flows.define(flow("wrap").exec("core", { out: "result" }).build());
	bus.register(
		"ext",
		"wrap",
		(ctx) => {
			ctx.input = { ...ctx.input, value: "patched-by-ext" };
		},
		{ stage: "before" },
	);
	let seen;
	bus.register(
		"ext",
		"wrap",
		(ctx) => {
			seen = ctx.results.at(-1).result;
		},
		{ stage: "after" },
	);
	assert.equal((await flows.run("wrap", { value: "orig" })).result, "patched-by-ext");
	assert.equal(seen, "patched-by-ext");
	const off = bus.register("veto", "wrap", (ctx) => ctx.stop(), { stage: "before", priority: 100 });
	await assert.rejects(flows.run("wrap", {}), /no state/);
	assert.equal((await bus.exec("wrap", {})).length, 1, "stop() ended the chain after the veto handler");
	off();
	bus.dispose();
});

test("patch: insert/replace/remove/configure hit the right branch; runs keep their snapshot; unpatch/reset restore", async () => {
	const { bus, flows } = setup();
	const trace = [];
	for (const n of ["load", "get", "filter", "create", "play", "fade", "scan", "mine", "rel", "queue"]) step(bus, trace, n);
	flows.define(
		flow("playflow")
			.exec("load")
			.par(
				"playback",
				{
					main: (b) => b.exec("get").exec("filter").exec("create").exec("play").exec("fade", { optional: true }),
					related: (b) => b.exec("rel").exec("queue"),
				},
				{ required: ["main"] },
			)
			.build(),
	);
	const unpatch = flows.patch("playflow", (f) => {
		f.insertAfter("get", exec("scan"));
		f.insertBefore("play", exec("mine", { id: "mine" }));
		f.remove("fade");
		f.configure("get", { timeoutMs: 1234 });
		f.addBranch("playback", "extra", (b) => b.exec("scan", { id: "scan2" }), { optional: true });
		f.removeBranch("playback", "related");
		f.configure("playback", { required: ["main", "extra"], timeoutMs: 9999 });
	});
	const def = flows.get("playflow");
	const par = def.nodes[1];
	assert.deepEqual(
		par.branches.map((b) => b.id),
		["main", "extra"],
	);
	assert.deepEqual(
		par.branches[0].nodes.map((n) => n.id),
		["get", "scan", "filter", "create", "mine", "play"],
	);
	assert.equal(par.branches[0].nodes[0].opts.timeoutMs, 1234);
	assert.deepEqual(par.opts, { required: ["main", "extra"], timeoutMs: 9999 });
	await flows.run("playflow");
	assert.ok(trace.includes("mine") && !trace.includes("fade") && !trace.includes("rel"));

	assert.deepEqual(
		flows.get("playflow").nodes[1].branches.map((b) => b.id),
		["main", "extra"],
	);
	unpatch();
	assert.deepEqual(
		flows.get("playflow").nodes[1].branches.map((b) => b.id),
		["main", "related"],
	);
	flows.patch("playflow", (f) => f.remove("filter"));
	flows.reset("playflow");
	assert.ok(flows.get("playflow").nodes[1].branches[0].nodes.some((n) => n.id === "filter"));
	bus.dispose();
});

test("patch snapshot: a patch applied during a run only affects later runs", async () => {
	const { bus, flows } = setup();
	const trace = [];
	bus.reg("slow", async () => {
		trace.push("slow");
		await sleep(30);
	});
	step(bus, trace, "added");
	step(bus, trace, "tail");
	flows.define(flow("snap").exec("slow").exec("tail").build());
	const running = flows.run("snap");
	await sleep(5);
	flows.patch("snap", (f) => f.insertBefore("tail", exec("added")));
	await running;
	assert.deepEqual(trace, ["slow", "tail"]);
	trace.length = 0;
	await flows.run("snap");
	assert.deepEqual(trace, ["slow", "added", "tail"]);
	bus.dispose();
});

test("invalid patches throw with a helpful message and change nothing", () => {
	const { bus, flows } = setup();
	flows.define(
		flow("v")
			.exec("a")
			.par("g", { x: (b) => b.exec("b"), y: (b) => b.exec("c") }, { required: ["x"] })
			.build(),
	);
	assert.throws(() => flows.patch("v", (f) => f.remove("nope")), /no step "nope" \(known: a, g, b, c\)/);
	assert.throws(() => flows.patch("v", (f) => f.insertAfter("a", exec("b"))), /duplicate step id "b"/);
	assert.throws(() => flows.patch("v", (f) => f.configure("g", { required: ["zzz"] })), /unknown branch "zzz"/);
	assert.throws(() => flows.patch("v", (f) => f.addBranch("a", "n", (b) => b)), /not a parallel group/);
	assert.throws(() => flows.patch("v", (f) => f.removeBranch("g", "zzz")), /no branch "zzz"/);
	assert.throws(() => flows.patch("missing", () => undefined), /unknown flow "missing"/);
	assert.equal(flows.get("v").nodes.length, 2);
	assert.throws(() => flow("dup").exec("a").exec("a").build(), /duplicate step id "a"/);
	assert.throws(() => flow("self").exec("self").build(), /which is the flow itself/);
	bus.dispose();
});

test("describe prints lane, groups, branches and the handlers registered for each exec; inspect shows the flow steps", () => {
	const { bus, flows } = setup();
	bus.register("StreamController", "stream.get", () => 1);
	bus.register("lavalink", "stream.get", () => 1, { stage: "before", optional: true });
	flows.define(
		flow("play.start")
			.lane({ key: "play", policy: "replace" })
			.exec("track.load", { timeoutMs: 10000 })
			.par(
				"playback",
				{
					main: (b) => b.exec("stream.get", { mode: "first", out: "stream" }).code("select", { calls: ["x"], run() {} }),
					related: (b) => b.exec("related.get"),
				},
				{ required: ["main"], timeoutMs: 60000 },
			)
			.build(),
	);
	const text = flows.describe("play.start");
	assert.match(text, /^play\.start lane=play\(replace\)/);
	assert.match(text, /track\.load {2}\[timeout=10000ms\] {2}<- \(no handler\)/);
	assert.match(text, /par playback {2}\[join=all required=main timeout=60000ms\]/);
	assert.match(text, /branch main \(required\)/);
	assert.match(text, /stream\.get {2}\[mode=first out=stream\] {2}<- lavalink:before\?, StreamController/);
	assert.match(text, /code select {2}calls: x/);
	const meta = bus.inspect("play.start");
	assert.equal(meta.meta.flow, true);
	assert.ok(meta.meta.steps.includes("playback/main/stream.get"));
	assert.equal(meta.handlers[0].id, "flow:play.start");
	assert.equal(meta.defaults.lane.key, "play");
	bus.dispose();
});

test("redefining a flow keeps its patches; a patch that no longer fits rejects the redefinition", () => {
	const { bus, flows } = setup();
	flows.define(flow("r").exec("a").exec("b").build());
	flows.patch("r", (f) => f.insertAfter("a", exec("mine")));
	flows.define(flow("r").exec("a").exec("b").exec("c").build());
	assert.deepEqual(
		flows.get("r").nodes.map((n) => n.id),
		["a", "mine", "b", "c"],
	);
	assert.throws(() => flows.define(flow("r").exec("b").build()), /no step "a"/);
	assert.deepEqual(
		flows.get("r").nodes.map((n) => n.id),
		["a", "mine", "b", "c"],
		"failed define changed nothing",
	);
	bus.dispose();
});
