import test from "node:test";
import assert from "node:assert/strict";
import { parseProfileXml, diffProfile, splitFreeChanges, splitVipChanges, planOf, missingItems, activeTenant, violationId, settingViolationId, createWatch, migrateLegacy, FREE_CHANGE_MS } from "./watch.mjs";

test("parseProfileXml 讀名稱、頭像、自訂網址、公開狀態", () => {
  const xml = `<?xml version="1.0"?><profile><steamID64>76561190000000000</steamID64><steamID><![CDATA[小明]]></steamID><privacyState>public</privacyState><avatarFull><![CDATA[https://avatars.example/a_full.jpg]]></avatarFull><customURL><![CDATA[xiaoming]]></customURL></profile>`;
  assert.deepEqual(parseProfileXml(xml), { name: "小明", avatar: "https://avatars.example/a_full.jpg", customUrl: "xiaoming", privacy: "public" });
  assert.equal(parseProfileXml("<response><error>x</error></response>"), null);
});

test("diffProfile 只比兩邊都有的項目", () => {
  const baseline = { name: "A", avatar: "x", level: "5", inventory: "public" };
  const current = { name: "B", avatar: "x", level: "6", inventory: "private", customUrl: "c" };
  assert.deepEqual(diffProfile(baseline, current), [
    { field: "name", from: "A", to: "B" },
    { field: "inventory", from: "public", to: "private" }
  ]);
  assert.deepEqual(diffProfile(null, current), []);
});

test("planOf：照 planHistory 的月份換方案", () => {
  const rental = { planHistory: [{ month: "2027-03", plan: "standard" }, { month: "2027-01", plan: "vip" }] };
  assert.equal(planOf(rental, "2026-12"), "standard");
  assert.equal(planOf(rental, "2027-01"), "vip");
  assert.equal(planOf(rental, "2027-02"), "vip");
  assert.equal(planOf(rental, "2027-03"), "standard");
  assert.equal(planOf(null, "2027-01"), "standard");
});

test("splitVipChanges：VIP 的名稱／頭像一律免費，其他照記", () => {
  const changes = [{ field: "name" }, { field: "avatar" }, { field: "privacy" }];
  assert.deepEqual(splitVipChanges(changes).free.map((c) => c.field), ["name", "avatar"]);
  assert.deepEqual(splitVipChanges(changes).counted.map((c) => c.field), ["privacy"]);
});

test("splitFreeChanges：滿 7 天第一次換名稱／頭像免費，其他照記", () => {
  const changes = [{ field: "name", from: "A", to: "B" }, { field: "avatar", from: "x", to: "y" }, { field: "privacy", from: "public", to: "private" }];
  const day = 24 * 60 * 60 * 1000;
  assert.deepEqual(splitFreeChanges(changes, 0, 10 * day).free.map((c) => c.field), ["name", "avatar"]);
  assert.deepEqual(splitFreeChanges(changes, 0, 10 * day).counted.map((c) => c.field), ["privacy"]);
  assert.deepEqual(splitFreeChanges(changes, 10 * day, 10 * day + FREE_CHANGE_MS - 1).free, []);
  assert.equal(splitFreeChanges(changes, 10 * day, 12 * day).counted.length, 3);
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

test("settingViolationId：不同帳號分開，搬過來的帳號照舊算法", () => {
  assert.notEqual(settingViolationId({}, "1", "privacy", "private"), settingViolationId({}, "2", "privacy", "private"));
  assert.equal(settingViolationId({ legacyIds: true }, "1", "name", "B"), violationId("setting", "name", "B"));
});

function fakeDb(initial = {}) {
  const docs = new Map(Object.entries(initial));
  const doc = (path) => ({
    get: async () => ({ exists: docs.has(path), data: () => structuredClone(docs.get(path)) }),
    update: async (data) => {
      const next = structuredClone(docs.get(path) || {});
      for (const [key, value] of Object.entries(data)) {
        const parts = key.split(".");
        let target = next;
        parts.slice(0, -1).forEach((part) => { target = target[part] ??= {}; });
        target[parts.at(-1)] = value;
      }
      docs.set(path, next);
    },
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

test("check：第一次建物品清單；7 天內第一次改名免費，再改才記；少物品記一次", { timeout: 60000 }, async () => {
  const db = fakeDb({ "rentals/u1": { uid: "u1", name: "甲", startMonth: "2026-01", endMonth: "" }, "watchSettings/u1": {} });
  const pushed = [];
  let steam = fakeSteam({ name: "A", items: ["1", "2"] });
  const watch = createWatch({ db, uid: "u1", push: async (p) => pushed.push(p), fetchImpl: (...args) => steam(...args) });
  watch.onSettings({ steamId: "76561190000000000", baseline: { name: "A", avatar: "av", customUrl: "", privacy: "public", inventory: "public" } });
  await new Promise((r) => setTimeout(r, 4500));
  assert.equal([...db.docs.keys()].filter((k) => k.startsWith("violations/")).length, 0);
  assert.ok(db.docs.get("watchStates/u1").known.length === 2);
  steam = fakeSteam({ name: "B", items: ["1"] });
  await watch.check();
  let violations = [...db.docs].filter(([k]) => k.startsWith("violations/"));
  assert.deepEqual(violations.map(([, v]) => v.kind), ["item"]);
  assert.equal(db.docs.get("watchSettings/u1").baseline.name, "B");
  assert.equal(pushed.length, 2);
  steam = fakeSteam({ name: "C", items: ["1"] });
  await watch.check();
  await watch.check();
  violations = [...db.docs].filter(([k]) => k.startsWith("violations/"));
  assert.equal(violations.length, 2);
  assert.ok(violations.every(([, v]) => v.uid === "u1" && v.name === "甲" && v.status === "open" && v.amount === 0));
  assert.equal(pushed.length, 3);
});

test("migrateLegacy：舊的全站設定搬到當時那位租戶，搬過的接著用舊物品清單", { timeout: 60000 }, async () => {
  const db = fakeDb({
    "rentals/u1": { uid: "u1", name: "甲", startMonth: "2026-01", endMonth: "" },
    "siteSettings/accountWatch": { steamId: "76561190000000000", baseline: { name: "A", avatar: "av", customUrl: "", privacy: "public", inventory: "public" }, itemsResetAt: 5 },
    "accountWatch/state": { steamId: "76561190000000000", known: [{ a: "1", n: "AK" }, { a: "2", n: "AK" }], knownResetAt: 5, lastFreeChangeAt: 0 }
  });
  assert.equal(await migrateLegacy(db, { now: () => Date.UTC(2026, 11, 12) }), "u1");
  const moved = db.docs.get("watchSettings/u1");
  assert.equal(moved.steamId, "76561190000000000");
  assert.equal(moved.legacyIds, true);
  assert.equal(db.docs.get("siteSettings/accountWatch").migratedTo, "u1");
  assert.equal(await migrateLegacy(db, { now: () => Date.UTC(2026, 11, 12) }), "u1");
  const watch = createWatch({ db, uid: "u1", fetchImpl: fakeSteam({ name: "A", items: ["1"] }) });
  watch.onSettings(moved);
  await new Promise((r) => setTimeout(r, 4500));
  const violations = [...db.docs].filter(([k]) => k.startsWith("violations/"));
  assert.deepEqual(violations.map(([k]) => k), ["violations/item_2"]);
});
