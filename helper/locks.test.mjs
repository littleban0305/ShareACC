// 鎖定物品（v2.8）的測試：node --test locks.test.mjs（不用連 Steam 或 Firebase）
import test from "node:test";
import assert from "node:assert/strict";
import { createLocks, matchArrivals } from "./locks.mjs";

// ---------- 假的 Firestore（只做鎖定用到的部分） ----------
function fakeDb() {
  const store = new Map();
  let autoId = 0;
  const key = (collection, id) => `${collection}/${id}`;
  const snap = (collection, id) => {
    const data = store.get(key(collection, id));
    return { id, exists: data !== undefined, data: () => structuredClone(data) };
  };
  const ref = (collection, id) => ({
    id,
    async get() { return snap(collection, id); },
    async set(data, options) {
      const current = store.get(key(collection, id));
      store.set(key(collection, id), options?.merge && current ? { ...current, ...structuredClone(data) } : structuredClone(data));
    },
    async update(data) {
      const current = store.get(key(collection, id));
      if (!current) throw new Error(`no document ${collection}/${id}`);
      store.set(key(collection, id), { ...current, ...structuredClone(data) });
    }
  });
  const query = (collection, filters) => ({
    where: (field, op, value) => query(collection, [...filters, [field, value]]),
    async get() {
      const docs = [...store.keys()].filter((path) => path.startsWith(`${collection}/`))
        .map((path) => path.slice(collection.length + 1))
        .filter((id) => filters.every(([field, value]) => store.get(key(collection, id))[field] === value))
        .map((id) => snap(collection, id));
      return { docs };
    }
  });
  const db = {
    collection: (name) => ({
      doc: (id) => ref(name, id),
      async add(data) { const id = `auto${++autoId}`; store.set(key(name, id), structuredClone(data)); return ref(name, id); },
      where: (field, op, value) => query(name, [[field, value]])
    }),
    async runTransaction(work) {
      const writes = [];
      const tx = {
        get: (reference) => reference.get(),
        set: (reference, data, options) => writes.push(() => reference.set(data, options)),
        update: (reference, data) => writes.push(() => reference.update(data))
      };
      const result = await work(tx);
      for (const apply of writes) await apply();
      return result;
    }
  };
  return { db, get: (collection, id) => store.get(key(collection, id)), put: (collection, id, data) => store.set(key(collection, id), structuredClone(data)),
    all: (collection) => [...store.keys()].filter((path) => path.startsWith(`${collection}/`)).map((path) => store.get(path)) };
}

const MAIN = "76561199883868233";
const RENTAL = "76561198591653291";
const AK = "AK-47 | Redline (Field-Tested)";

function setup({ balance = 100, price = 30, status = "ready", inventories = {} } = {}) {
  const fake = fakeDb();
  fake.put("rentals", "u1", { name: "小明", endMonth: "", accountId: "acc1" });
  fake.put("rentalAccounts", "acc1", { steamId: RENTAL, steamName: "租借一號" });
  fake.put("wallets", "u1", { balance });
  fake.put("rentalItems", "r1", { accountId: "acc1", name: "AK-47 | 紅線", marketHashName: AK, price, status, assetId: status === "moving" ? "" : "900",
    mainAssetId: "500", fromSteamId: MAIN, details: { f: 0.25 }, createdAt: 1 });
  fake.put("lockRequests", "u1_900", { uid: "u1", accountId: "acc1", steamId: RENTAL, assetId: "900", name: "AK-47 | 紅線", status: "pending" });
  const fetches = [];
  const locks = createLocks({
    db: fake.db,
    now: () => 1000,
    wait: async () => {},
    fetchInventory: async (steamId) => { fetches.push(steamId); return { items: inventories[steamId] || [] }; }
  });
  return { fake, locks, fetches };
}

test("登記的物品還在主帳號：不算放進去", () => {
  const results = matchArrivals([{ id: "r1", mainAssetId: "500", marketHashName: AK, details: { f: 0.25 } }],
    [{ a: "500", m: AK, f: 0.25 }], [{ a: "900", m: AK, f: 0.25 }]);
  assert.equal(results[0].arrived, false);
});

test("主帳號那件不見、租借帳號多了同名同磨損的：算放進去，配對到新 assetId", () => {
  const results = matchArrivals([{ id: "r1", mainAssetId: "500", marketHashName: AK, details: { f: 0.25 } }],
    [], [{ a: "800", m: AK, f: 0.31 }, { a: "900", m: AK, f: 0.25 }]);
  assert.deepEqual(results[0], { id: "r1", arrived: true, assetId: "900", message: "" });
});

test("已經有主人的物品（商店買的、別的登記）不會被配對；兩筆同名登記各配一件", () => {
  const records = [
    { id: "r1", mainAssetId: "500", marketHashName: AK, createdAt: 1 },
    { id: "r2", mainAssetId: "501", marketHashName: AK, createdAt: 2 }
  ];
  const results = matchArrivals(records, [], [{ a: "700", m: AK }, { a: "800", m: AK }, { a: "900", m: AK }], new Set(["700"]));
  assert.deepEqual(results.map((result) => result.assetId), ["800", "900"]);
});

test("偵測到放進去：登記變成可鎖定、通知管理員", async () => {
  const { fake, locks, fetches } = setup({ status: "moving", inventories: { [MAIN]: [], [RENTAL]: [{ a: "900", m: AK, f: 0.25 }] } });
  await locks.checkAccount("acc1");
  assert.deepEqual(fetches.sort(), [MAIN, RENTAL].sort());
  assert.equal(fake.get("rentalItems", "r1").status, "ready");
  assert.equal(fake.get("rentalItems", "r1").assetId, "900");
  assert.ok(fake.all("notifications").some((note) => note.to === "admin" && /已經放進/.test(note.body)));
});

test("還沒放進去：留著登記、寫上原因", async () => {
  const { fake, locks } = setup({ status: "moving", inventories: { [MAIN]: [{ a: "500", m: AK, f: 0.25 }], [RENTAL]: [] } });
  await locks.checkAccount("acc1");
  assert.equal(fake.get("rentalItems", "r1").status, "moving");
  assert.match(fake.get("rentalItems", "r1").checkMessage, /還在主帳號/);
});

test("知道價格、點數夠：扣點、鎖定、記帳、通知租戶和管理員", async () => {
  const { fake, locks } = setup({ balance: 100, price: 30 });
  assert.equal(await locks.handleRequest("u1_900"), "done");
  assert.equal(fake.get("wallets", "u1").balance, 70);
  assert.equal(fake.get("rentalItems", "r1").status, "locked");
  assert.equal(fake.get("rentalItems", "r1").lockedBy, "u1");
  assert.equal(fake.get("lockRequests", "u1_900").status, "done");
  assert.equal(fake.get("lockRequests", "u1_900").price, 30);
  assert.equal(fake.get("walletTransactions", "lock_u1_900").amount, -30);
  const notes = fake.all("notifications");
  assert.ok(notes.some((note) => note.to === "admin"));
  assert.ok(notes.some((note) => note.to === "u1"));
});

test("點數不夠（扣掉還沒完成的訂單）：不扣點、不鎖定", async () => {
  const { fake, locks } = setup({ balance: 40, price: 30 });
  fake.put("orders", "o1", { uid: "u1", status: "pending", total: 20, type: "purchase" });
  assert.equal(await locks.handleRequest("u1_900"), "failed");
  assert.equal(fake.get("wallets", "u1").balance, 40);
  assert.equal(fake.get("rentalItems", "r1").status, "ready");
  assert.match(fake.get("lockRequests", "u1_900").message, /點數不夠/);
});

test("不知道價格：交給管理員，不扣點，名稱換成 Steam 上真正的", async () => {
  const knife = "★ Karambit | Doppler (Factory New)";
  const { fake, locks } = setup({ inventories: { [RENTAL]: [{ a: "901", n: knife, m: knife, i: "abc" }] } });
  fake.put("lockRequests", "u1_901", { uid: "u1", accountId: "acc1", steamId: RENTAL, assetId: "901", name: "便宜貼紙", marketHashName: "Sticker", iconUrl: "", status: "pending" });
  assert.equal(await locks.handleRequest("u1_901"), "needsAdmin");
  assert.equal(fake.get("wallets", "u1").balance, 100);
  const request = fake.get("lockRequests", "u1_901");
  assert.equal(request.verified, true);
  assert.equal(request.name, knife);
  assert.equal(request.marketHashName, knife);
  assert.match(request.iconUrl, /economy\/image\/abc$/);
});

test("不知道價格、租借帳號裡沒有這件：直接失敗，不交給管理員", async () => {
  const { fake, locks } = setup({ inventories: { [RENTAL]: [] } });
  fake.put("lockRequests", "u1_901", { uid: "u1", accountId: "acc1", steamId: RENTAL, assetId: "901", name: "某把槍", status: "pending" });
  assert.equal(await locks.handleRequest("u1_901"), "failed");
  assert.match(fake.get("lockRequests", "u1_901").message, /找不到/);
});

test("不是他租的帳號、已經鎖定、商店買的：都不扣點", async () => {
  let context = setup();
  context.fake.put("rentals", "u1", { name: "小明", endMonth: "2026-12", accountId: "acc1" });
  assert.equal(await context.locks.handleRequest("u1_900"), "failed");

  context = setup();
  context.fake.put("lockRequests", "u1_900", { uid: "u1", accountId: "acc1", steamId: "76561198000000000", assetId: "900", name: "x", status: "pending" });
  assert.equal(await context.locks.handleRequest("u1_900"), "failed");

  context = setup({ status: "locked" });
  assert.equal(await context.locks.handleRequest("u1_900"), "failed");
  assert.match(context.fake.get("lockRequests", "u1_900").message, /已經鎖定/);

  context = setup();
  context.fake.put("orders", "o1", { uid: "u1", status: "completed", type: "purchase", delivered: [{ assetId: "900" }] });
  assert.equal(await context.locks.handleRequest("u1_900"), "failed");
  assert.equal(context.fake.get("wallets", "u1").balance, 100);
});

test("已經處理過的申請不會再扣一次", async () => {
  const { fake, locks } = setup();
  await locks.handleRequest("u1_900");
  fake.put("lockRequests", "u1_900", { ...fake.get("lockRequests", "u1_900"), status: "pending" });
  fake.put("rentalItems", "r1", { ...fake.get("rentalItems", "r1") });
  assert.equal(await locks.handleRequest("u1_900"), "failed");
  assert.equal(fake.get("wallets", "u1").balance, 70);
});
