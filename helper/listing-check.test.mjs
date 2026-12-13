// 檢查上架商品還在不在物品欄（listing-check.mjs）的測試：node --test listing-check.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createListingCheck, itemPresent, countItems } from "./listing-check.mjs";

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
  const [note, stockNote] = notes(context.fake);
  assert.equal(note.to, "admin");
  assert.match(note.body, /AK 紅線/);
  assert.match(stockNote.body, /千瓦武器箱 庫存從 2 改成 1（物品欄只剩 1 件）/);
  assert.equal(context.fake.get("listings/case").stock, 1);
  assert.equal(context.pushes.length, 2);

  // 再檢查一次不會重複通知
  await context.check();
  assert.equal(notes(context.fake).length, 2);
});

test("assetid 換了但同名物品還在就不算不見", async () => {
  const context = setup([{ a: "777", m: "AK-47 | Redline (Field-Tested)" }, { a: "221", m: "Kilowatt Case" }, { a: "222", m: "Kilowatt Case" }]);
  const result = await context.check();
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.lowered, []);
  assert.equal(itemPresent({ steam: { assetIds: ["1"], marketHashName: "" } }, new Set(["1"]), new Set()), true);
  assert.equal(itemPresent({ steam: { assetIds: [], marketHashName: "" } }, new Set(), new Set([""])), false);
});

test("物品回來：小助理下架的自動上架；管理員保留的也上架；清掉 missing", async () => {
  const context = setup([{ a: "220", m: "Kilowatt Case" }]);
  await context.check();
  context.fake.put("listings/case", { ...context.fake.get("listings/case"), stock: 2, stockAdjust: null, listed: false, missing: { since: 5, auto: true, kept: true } });
  context.setInventory([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, { a: "220", m: "Kilowatt Case" }, { a: "230", m: "Kilowatt Case" }]);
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

test("庫存自動調低，物品回來調回原本的數量（不會超過）", async () => {
  const context = setup([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, { a: "220", m: "Kilowatt Case" }]);
  context.fake.put("listings/case", { ...context.fake.get("listings/case"), stock: 5 });
  let result = await context.check();
  assert.deepEqual(result.lowered, ["千瓦武器箱 庫存從 5 改成 1（物品欄只剩 1 件）"]);
  assert.deepEqual(context.fake.get("listings/case").stockAdjust, { from: 5 });

  context.setInventory([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, { a: "220", m: "Kilowatt Case" }, { a: "301", m: "Kilowatt Case" }, { a: "302", m: "Kilowatt Case" }]);
  result = await context.check();
  assert.deepEqual(result.raised, ["千瓦武器箱 庫存從 1 改回 3"]);
  assert.deepEqual(context.fake.get("listings/case").stockAdjust, { from: 5 });

  context.setInventory([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, ...Array.from({ length: 9 }, (_, i) => ({ a: `40${i}`, m: "Kilowatt Case" }))]);
  result = await context.check();
  assert.deepEqual(result.raised, ["千瓦武器箱 庫存從 3 改回 5"]);
  assert.equal(context.fake.get("listings/case").stock, 5, "最多回到管理員原本設的 5，不會變 9");
  assert.equal(context.fake.get("listings/case").stockAdjust, null);
});

test("管理員自己設的數量比物品欄少，不會被調高", async () => {
  const context = setup([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, { a: "220", m: "Kilowatt Case" }, { a: "221", m: "Kilowatt Case" }, { a: "222", m: "Kilowatt Case" }]);
  const result = await context.check();
  assert.deepEqual(result.raised, []);
  assert.equal(context.fake.get("listings/case").stock, 2);
});

test("同名的不同物品分開上架，不會重複算", () => {
  const listings = [
    { id: "ak1", stock: 1, createdAt: 1, steam: { marketHashName: "AK", assetIds: ["1"] } },
    { id: "ak2", stock: 1, createdAt: 2, steam: { marketHashName: "AK", assetIds: ["2"] } }
  ];
  let counts = countItems(listings, listings, [{ a: "1", m: "AK" }]);
  assert.equal(counts.get("ak1"), 1);
  assert.equal(counts.get("ak2") || 0, 0, "ak2 那把不在了，不能拿 ak1 那把來算");
  counts = countItems(listings, listings, [{ a: "9", m: "AK" }, { a: "2", m: "AK" }]);
  assert.equal(counts.get("ak1"), 1, "ak1 那把換了 assetid（放過儲存箱），用多出來的同名物品補");
  assert.equal(counts.get("ak2"), 1);
});

test("同名疊加的商品：不同磨損一起算；顯示的那件不在了就改顯示剩下最好的", async () => {
  const context = setup([{ a: "111", m: "AK-47 | Redline (Field-Tested)" }, { a: "220", m: "Kilowatt Case" }, { a: "221", m: "Kilowatt Case" },
    { a: "402", m: "M4A4 | Howl (Field-Tested)" }, { a: "403", m: "M4A4 | Howl (Well-Worn)" }]);
  context.fake.put("listings/howl", {
    name: "M4A4 | Howl", listed: true, stock: 3, createdAt: 5, source: "steam",
    steam: { marketHashName: "M4A4 | Howl (Minimal Wear)", assetIds: ["401", "402", "403"], details: { f: 0.1 }, shown: "401",
      copies: { 401: { m: "M4A4 | Howl (Minimal Wear)", d: { f: 0.1 }, i: "https://i/1" }, 402: { m: "M4A4 | Howl (Field-Tested)", d: { f: 0.2 }, i: "https://i/2" }, 403: { m: "M4A4 | Howl (Well-Worn)", d: { f: 0.4 }, i: "https://i/3" } } }
  });
  await context.check();
  const howl = context.fake.get("listings/howl");
  assert.equal(howl.stock, 2);
  assert.equal(howl["steam.shown"], "402");
  assert.equal(howl["steam.marketHashName"], "M4A4 | Howl (Field-Tested)");
  assert.equal(howl.imageUrl, "https://i/2");
  assert.equal(howl.listed, true);
});
