// Steam 排隊的測試：node --test steam-gate.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createGate, isRateLimit } from "./steam-gate.mjs";

function fakeClock() {
  const clock = { time: 0, waits: [] };
  clock.now = () => clock.time;
  clock.wait = async (ms) => { clock.waits.push(ms); clock.time += ms; };
  return clock;
}

test("認得 429", () => {
  assert.ok(isRateLimit(new Error("HTTP error 429")));
  assert.ok(isRateLimit({ eresult: 84 }));
  assert.ok(isRateLimit({ code: 429, message: "x" }));
  assert.ok(!isRateLimit(new Error("HTTP error 500")));
});

test("每次至少隔 5 秒，一個一個來", async () => {
  const clock = fakeClock();
  const gate = createGate({ now: clock.now, wait: clock.wait });
  const times = [];
  await Promise.all([1, 2, 3].map(() => gate.run(async () => times.push(clock.time))));
  assert.deepEqual(times, [0, 5000, 10000]);
});

test("被限流 → 全部一起休息，連續被擋休息更久", async () => {
  const clock = fakeClock();
  const gate = createGate({ now: clock.now, wait: clock.wait });
  await assert.rejects(gate.run(async () => { throw new Error("HTTP error 429"); }));
  const times = [];
  await gate.run(async () => times.push(clock.time));
  assert.equal(times[0], 2 * 60 * 1000);
  await assert.rejects(gate.run(async () => { throw new Error("HTTP error 429"); }));
  await gate.run(async () => times.push(clock.time));
  assert.equal(times[1] - times[0], 5000 + 5 * 60 * 1000);
});

test("包住的 fetch：只有 steamcommunity.com 排隊，回 429 也會休息", async () => {
  const clock = fakeClock();
  const gate = createGate({ now: clock.now, wait: clock.wait });
  const calls = [];
  const base = async (url) => { calls.push([String(url), clock.time]); return { status: String(url).includes("bad") ? 429 : 200 }; };
  const gated = gate.wrapFetch(base);
  await gated("https://firestore.googleapis.com/x");
  await gated("https://steamcommunity.com/inventory/bad");
  await gated("https://firestore.googleapis.com/y");
  await gated("https://steamcommunity.com/inventory/ok");
  assert.deepEqual(calls.map(([, time]) => time), [0, 0, 0, 2 * 60 * 1000]);
});
