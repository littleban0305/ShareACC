import test from "node:test";
import assert from "node:assert/strict";
import { parseProfileXml, parseLevel, diffProfile, missingItems, activeTenant, violationId, createWatch } from "./watch.mjs";

test("parseProfileXml 讀名稱、頭像、自訂網址、公開狀態", () => {
  const xml = `<?xml version="1.0"?><profile><steamID64>76561190000000000</steamID64><steamID><![CDATA[小明]]></steamID><privacyState>public</privacyState><avatarFull><![CDATA[https://avatars.example/a_full.jpg]]></avatarFull><customURL><![CDATA[xiaoming]]></customURL></profile>`;
  assert.deepEqual(parseProfileXml(xml), { name: "小明", avatar: "https://avatars.example/a_full.jpg", customUrl: "xiaoming", privacy: "public" });
  assert.equal(parseProfileXml("<response><error>x</error></response>"), null);
});

test("parseLevel 讀等級，讀不到回傳 null", () => {
  assert.equal(parseLevel('<span class="friendPlayerLevelNum">12</span>'), "12");
  assert.equal(parseLevel("<div></div>"), null);
});

test("diffProfile 只比兩邊都有的項目", () => {
  const baseline = { name: "A", avatar: "x", level: "5", inventory: "public" };
  const current = { name: "B", avatar: "x", level: null, inventory: "private", customUrl: "c" };
  assert.deepEqual(diffProfile(baseline, current), [
    { field: "name", from: "A", to: "B" },
    { field: "inventory", from: "public", to: "private" }
  ]);
  assert.deepEqual(diffProfile(null, current), []);
});

test("missingItems 排除小助理賣回拿走的", () => {
  const known = [{ a: "1", n: "AK" }, { a: "2", n: "AWP" }, { a: "3", n: "刀" }];
  assert.deepEqual(missingItems(known, [{ a: "1" }], new Set(["3"])), [{ a: "2", n: "AWP" }]);
});

test("activeTenant 剛好一位才記名", () => {
  const rentals = [{ uid: "u1", name: "甲", startMonth: "2026-11", endMonth: "" }, { uid: "u2", name: "乙", startMonth: "2026-01", endMonth: "2026-06" }];
  assert.deepEqual(activeTenant(rentals, "2026-12"), { uid: "u1", name: "甲" });
  assert.deepEqual(activeTenant([...rentals, { uid: "u3", name: "丙", startMonth: "2026-12", endMonth: "" }], "2026-12"), { uid: "", name: "" });
});

test("violationId 同一個變動同一個 id", () => {
  assert.equal(violationId("setting", "name", "B"), violationId("setting", "name", "B"));
  assert.notEqual(violationId("setting", "name", "B"), violationId("setting", "name", "C"));
});

function fakeDb(initial = {}) {
  const docs = new Map(Object.entries(initial));
  const doc = (path) => ({
    get: async () => ({ exists: docs.has(path), data: () => structuredClone(docs.get(path)) }),
    set: async (data, options) => { docs.set(path, options?.merge ? { ...(docs.get(path) || {}), ...data } : structuredClone(data)); },
    create: async (data) => { if (docs.has(path)) { const e = new Error("already exists"); e.code = 6; throw e; } docs.set(path, structuredClone(data)); }
  });
  const collection = (name) => ({
    doc: (id) => doc(`${name}/${id}`),
    get: async () => ({ forEach: (fn) => [...docs].filter(([k]) => k.startsWith(`${name}/`)).forEach(([, v]) => fn({ data: () => v })) }),
    where: () => ({ get: async () => ({ forEach: () => {} }) })
  });
  return { docs, collection };
}

function fakeSteam({ name, items }) {
  return async (url) => {
    if (url.includes("?xml=1")) return { status: 200, ok: true, text: async () => `<profile><steamID><![CDATA[${name}]]></steamID><privacyState>public</privacyState><avatarFull><![CDATA[av]]></avatarFull><customURL><![CDATA[]]></customURL></profile>` };
    if (url.includes("/inventory/")) return { status: 200, ok: true, json: async () => ({ assets: items.map((a) => ({ assetid: a, classid: "1", instanceid: "0" })), descriptions: [{ classid: "1", instanceid: "0", market_hash_name: "AK" }] }) };
    return { status: 200, ok: true, text: async () => '<span class="friendPlayerLevelNum">3</span>' };
  };
}

test("check：第一次建物品清單，之後改名、少物品各記一次並推播", { timeout: 60000 }, async () => {
  const db = fakeDb({ "rentals/u1": { uid: "u1", name: "甲", startMonth: "2026-01", endMonth: "" } });
  const pushed = [];
  let steam = fakeSteam({ name: "A", items: ["1", "2"] });
  const watch = createWatch({ db, push: async (p) => pushed.push(p), fetchImpl: (...args) => steam(...args) });
  watch.onSettings({ steamId: "76561190000000000", baseline: { name: "A", avatar: "av", customUrl: "", privacy: "public", level: "3", inventory: "public" } });
  await new Promise((r) => setTimeout(r, 4500));
  await watch.check(); // 等第一次跑完
  assert.equal([...db.docs.keys()].filter((k) => k.startsWith("violations/")).length, 0);
  steam = fakeSteam({ name: "B", items: ["1"] });
  await watch.check();
  await watch.check();
  const violations = [...db.docs].filter(([k]) => k.startsWith("violations/"));
  assert.equal(violations.length, 2);
  assert.ok(violations.every(([, v]) => v.uid === "u1" && v.status === "open" && v.amount === 0));
  assert.equal(pushed.length, 1);
});
