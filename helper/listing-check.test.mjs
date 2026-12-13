// 檢查上架商品還在不在物品欄（listing-check.mjs）的測試：node --test listing-check.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createListingCheck, itemPresent } from "./listing-check.mjs";

function fakeDb() {
  const store = new Map();
  let autoId = 0;
  const snap = (path) => ({ id: path.split("/").pop(), ref: ref(path), exists: store.has(path), data: () => structuredClone(store.get(path)) });
  const childrenOf = (prefix) => [...store.keys()].filter((path) => path.startsWith(`${prefix}/`) && !path.slice(prefix.length + 1).includes("/"));
  function ref(path) {
    return {
      id: path.split("/").pop(),
      async get() { return snap(path); },
      async update(data) { store.set(path, { ...store.get(path), ...structuredClone(data) }); }
    };
  }
  const match = (value, op, expected) => (op === "in" ? expected.includes(value) : value === expected);
  const db = {
    collection: (name) => ({
      doc: (id) => ref(`${name}/${id}`),
      async add(data) { store.set(`${name}/auto${++autoId}`, structuredClone(data)); },
      where: (field, op, value) => ({
        async get() { return { docs: childrenOf(name).filter((path) => match(store.get(path)[field], op, value)).map(snap) }; }
      })
    })
  };
  return { db, store, put: (path, data) => store.set(path, structuredClone(data)), get: (path) => store.get(path) };
}

const MAIN = "76561199883868233";
const steam = (name, ids) => ({ source: "steam", steam: { marketHashName: name, assetIds: ids } });

function setup(items) {
  const fake = fakeDb();
  fake.put("listings/ak", { name: "AK 紅線", listed: true, stock: 1, ...steam("AK-47 | Redline (Field-Tested)", ["111"]) });
  fake.put("listings/case", { name: "千瓦武器箱", listed: true, stock: 2, ...steam("Kilowatt Case", ["220"]) });
  fake.put("listings/custom", { name: "自訂商品", listed: true, stock: 3, source: "custom", steam: null });
  fake.put("listings/sold", { name: "賣完的", listed: true, stock: 0, ...steam("Sold Out", ["999"]) });
  fake.put("listings/off", { name: "本來就下架", listed: false, stock: 1, ...steam("Off Item", ["888"]) });
  const pushes = [];
  let fetchError = null;
  let inventory = items;
  const check = createListingCheck({
    db: fake.db,
    getSteamId: () => MAIN,
    fetchInventory: async (steamId, options) => {
      assert.equal(steamId, MAIN);
      assert.equal(options.includeUntradable, true, "交易冷卻中的物品也要算在物品欄裡");
      if (fetchError) throw fetchError;
      return { items: inventory };
    },
    push: (payload) => pushes.push(payload),
    now: () => 1000
  }).check;
  return { fake, check, pushes, setError: (error) => { fetchError = error; }, setInventory: (next) => { inventory = next; } };
}

const notes = (fake) => [...fake.store.entries()].filter(([path]) => path.startsWith("notifications/")).map(([, data]) => data);

test("物品不見就暫時下架並通知；自創、賣完、本來就下架的不動", async () => {
  const context = setup([{ a: "220", m: "Kilowatt Case" }, { a: "500", m: "Something Else" }]);
  const result = await context.check();
  assert.deepEqual(result.removed, ["AK 紅線"]);
  assert.equal(context.fake.get("listings/ak").listed, false);
  assert.deepEqual(context.fake.get("listings/ak").missing, { since: 1000, auto: true, kept: false });
  assert.equal(context.fake.get("listings/case").listed, true);
  assert.equal(context.fake.get("listings/custom").listed, true);
  assert.equal(context.fake.get("listings/sold").listed, true);
  assert.equal(context.fake.get("listings/off").missing, undefined);
  const [note] = notes(context.fake);
  assert.equal(note.to, "admin");
  assert.match(note.body, /AK 紅線/);
  assert.equal(context.pushes.length, 1);

  // 再檢查一次不會重複通知
  await context.check();
  assert.equal(notes(context.fake).length, 1);
});

test("assetid 換了但同名物品還在就不算不見", async () => {
  const context = setup([{ a: "777", m: "AK-47 | Redline (Field-Tested)" }, { a: "221", m: "Kilowatt Case" }]);
  const result = await context.check();
  assert.deepEqual(result.removed, []);
  assert.equal(itemPresent({ steam: { assetIds: ["1"], marketHashName: "" } }, new Set(["1"]), new Set()), true);
  assert.equal(itemPresent({ steam: { assetIds: [], marketHashName: "" } }, new Set(), new Set([""])), false);
});

test("物品回來：小助理下架的自動上架；管理員保留的也上架；清掉 missing", async () => {
  const context = setup([{ a: "220", m: "Kilowatt Case" }]);
  await context.check();
  context.fake.put("listings/case", { ...context.fake.get("listings/case"), listed: false, missing: { since: 5, auto: true, kept: true } });
  context.setInventory([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, { a: "220", m: "Kilowatt Case" }]);
  const result = await context.check();
  assert.deepEqual(result.restored.sort(), ["AK 紅線", "千瓦武器箱"].sort());
  assert.equal(context.fake.get("listings/ak").listed, true);
  assert.equal(context.fake.get("listings/ak").missing, null);
  assert.equal(context.fake.get("listings/case").missing, null);
  assert.match(notes(context.fake).at(-1).body, /重新上架/);
});

test("讀取失敗、空物品欄、正在交易的商品都不下架", async () => {
  const context = setup([{ a: "1", m: "x" }]);
  context.setError(Object.assign(new Error("Steam 暫時限流"), { code: "rate_limited" }));
  assert.deepEqual(await context.check(), { skipped: "fetch_failed" });
  context.setError(null);
  context.setInventory([]);
  assert.deepEqual(await context.check(), { skipped: "empty" });
  assert.equal(context.fake.get("listings/ak").listed, true);

  context.setInventory([{ a: "1", m: "x" }]);
  context.fake.put("orders/o1", { status: "processing", items: [{ listingId: "ak" }] });
  context.fake.put("orders/o2", { status: "completed", items: [{ listingId: "x" }, { listingId: "case" }] });
  context.fake.put("sellBacks/s1", { status: "pending", orderId: "o2", itemIndex: 1 });
  const result = await context.check();
  assert.deepEqual(result.removed, []);
});

test("不知道主帳號是哪個就不檢查", async () => {
  const fake = fakeDb();
  fake.put("listings/ak", { name: "AK", listed: true, stock: 1, ...steam("AK", ["1"]) });
  const check = createListingCheck({ db: fake.db, getSteamId: () => "", fetchInventory: async () => { throw new Error("不該讀"); } }).check;
  assert.deepEqual(await check(), { skipped: "no_steam_id" });
});
