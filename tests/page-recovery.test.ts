import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createRequire } from "node:module";
const { recoverPage } = createRequire(import.meta.url)("../electron/page-recovery.cjs");

function fixture() {
	const state = { reloads: 0, waits: [] as number[], time: 0, destroyed: false, pending: [] as (() => void)[] };
	const webContents = Object.assign(new EventEmitter(), { reload: () => { state.reloads++; } });
	recoverPage({ webContents, isDestroyed: () => state.destroyed }, {
		now: () => state.time, later: (run: () => void, wait: number) => { state.waits.push(wait); state.pending.push(run); },
	});
	return { state, end: (reason: string) => webContents.emit("render-process-gone", {}, { reason, exitCode: 0 }), run: () => { for (const run of state.pending.splice(0)) run(); } };
}

test("a window whose page process ended loads the page again", () => {
	for (const reason of ["killed", "crashed", "oom", "memory-eviction"]) {
		const f = fixture();
		f.end(reason); f.run();
		assert.equal(f.state.reloads, 1, reason);
		assert.deepEqual(f.state.waits, [0]);
	}
});

test("closing is no failure, and a closed window is left alone", () => {
	const f = fixture();
	f.end("clean-exit"); f.run();
	assert.equal(f.state.reloads, 0);
	f.end("killed"); f.state.destroyed = true; f.run();
	assert.equal(f.state.reloads, 0);
});

test("a page that keeps ending is tried less often, and a calm minute starts over", () => {
	const f = fixture();
	for (let i = 0; i < 6; i++) { f.end("crashed"); f.run(); f.state.time += 100; }
	assert.deepEqual(f.state.waits, [0, 1_000, 5_000, 30_000, 30_000, 30_000]);
	assert.equal(f.state.reloads, 6);
	f.state.time += 60_001;
	f.end("crashed");
	assert.equal(f.state.waits.at(-1), 0);
});
