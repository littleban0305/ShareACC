// 永久刪除帳號（deletions.mjs）的測試：node --test deletions.test.mjs（不用連 Firebase）
import test from "node:test";
import assert from "node:assert/strict";
import { createDeletions, rentalActive, taipeiMonth } from "./deletions.mjs";

// ---------- 假的 Firestore：路徑 → 資料 ----------
function fakeDb() {
  const store = new Map();
  let autoId = 0;
  const snap = (path) => {
    const data = store.get(path);
    return { id: path.split("/").pop(), ref: ref(path), exists: data !== undefined, data: () => (data === undefined ? undefined : structuredClone(data)) };
  };
  const childrenOf = (prefix) => [...store.keys()].filter((path) => path.startsWith(`${prefix}/`) && !path.slice(prefix.length + 1).includes("/"));
  const coll = (prefix) => ({
    doc: (id) => ref(`${prefix}/${id}`),
    async add(data) { const path = `${prefix}/auto${++autoId}`; store.set(path, structuredClone(data)); return ref(path); },
    where: (field, op, value) => ({
      async get() { return { docs: childrenOf(prefix).filter((path) => store.get(path)[field] === value).map(snap) }; }
    }),
    async get() { return { docs: childrenOf(prefix).map(snap) }; }
  });
  function ref(path) {
    return {
      id: path.split("/").pop(),
      path,
      async get() { return snap(path); },
      async delete() { store.delete(path); },
      async set(data) { store.set(path, structuredClone(data)); },
      async update(data) {
        if (!store.has(path)) throw new Error(`no document ${path}`);
        store.set(path, { ...store.get(path), ...structuredClone(data) });
      },
      collection: (name) => coll(`${path}/${name}`)
    };
  }
  const db = {
    collection: (name) => coll(name),
    async runTransaction(work) {
      const writes = [];
      const tx = {
        get: (reference) => reference.get(),
        update: (reference, data) => writes.push(() => reference.update(data)),
        delete: (reference) => writes.push(() => reference.delete())
      };
      const result = await work(tx);
      for (const apply of writes) await apply();
      return result;
    }
  };
  return { db, store, put: (path, data) => store.set(path, structuredClone(data)), get: (path) => store.get(path) };
}

function fakeAuth(users) {
  const deleted = [];
  return {
    deleted,
    async getUser(uid) {
      if (!users[uid]) throw Object.assign(new Error("no user"), { code: "auth/user-not-found" });
      return users[uid];
    },
    async deleteUser(uid) {
      if (!users[uid]) throw Object.assign(new Error("no user"), { code: "auth/user-not-found" });
      delete users[uid];
      deleted.push(uid);
    }
  };
}

const NOW = Date.parse("2026-12-13T08:00:00Z");

function seed(fake, uid = "u1") {
  fake.put(`accountDeletions/${uid}`, { uid, by: "admin", name: "測試", status: "pending", message: "", createdAt: 1, updatedAt: 1 });
  for (const collection of ["wallets", "userMeta", "userProfiles", "userInventories", "inventoryRequests", "accountLinks", "rentals",
    "cancelRequests", "rentalApplications", "planRequests", "welcomeSeen", "disabledUsers", "watchSettings", "watchStates"]) {
    fake.put(`${collection}/${uid}`, { uid, endMonth: "" });
  }
  fake.put("orders/o1", { uid, status: "completed" });
  fake.put("orders/o2", { uid, status: "cancelled" });
  fake.put("orders/other", { uid: "u2", status: "processing" });
  fake.put("sellBacks/s1", { uid, status: "completed" });
  fake.put("walletTransactions/t1", { uid });
  fake.put(`walletTransactions/${uid}_welcome`, { uid });
  fake.put("bills/b1", { uid });
  fake.put(`pointRewards/${uid}_welcome`, { uid });
  fake.put("lockRequests/l1", { uid });
  fake.put("violations/v1", { uid });
  fake.put("topups/p1", { uid });
  fake.put("topups/p1/attachments/0", { data: "x" });
  fake.put("steamLinks/76561198000000001", { uid });
  fake.put("notifications/n1", { to: uid });
  fake.put("notifications/n2", { to: "admin", from: uid });
  fake.put("notifications/n3", { to: "u2", from: "bot" });
  fake.put("rentalItems/r1", { status: "locked", lockedBy: uid, lockedAt: 5 });
  fake.put("rentalItems/r2", { status: "locked", lockedBy: "u2", lockedAt: 5 });
  fake.put("productFavoriteCounts/p1", { count: 2 });
  fake.put(`productFavorites/p1/voters/${uid}`, { uid });
  fake.put("productFavorites/p1/voters/u2", { uid: "u2" });
  fake.put("productFavoriteCounts/p2", { count: 1 });
  fake.put("productFavorites/p2/voters/u2", { uid: "u2" });
}

test("管理員刪帳號：登入帳號和所有資料都刪掉，別人的不動", async () => {
  const fake = fakeDb();
  seed(fake);
  const auth = fakeAuth({ u1: { email: "a@b.c" } });
  const result = await createDeletions({ db: fake.db, auth, now: () => NOW }).processDeletion("u1");
  assert.equal(result, "done");
  assert.deepEqual(auth.deleted, ["u1"]);
  const left = [...fake.store.keys()].sort();
  assert.deepEqual(left, [
    "notifications/n3", "orders/other", "productFavoriteCounts/p1", "productFavoriteCounts/p2",
    "productFavorites/p1/voters/u2", "productFavorites/p2/voters/u2", "rentalItems/r1", "rentalItems/r2"
  ]);
  assert.equal(fake.get("productFavoriteCounts/p1").count, 1);
  assert.equal(fake.get("productFavoriteCounts/p2").count, 1);
  assert.equal(fake.get("rentalItems/r1").status, "ready");
  assert.equal(fake.get("rentalItems/r1").lockedBy, "");
  assert.equal(fake.get("rentalItems/r2").lockedBy, "u2");
});

test("自己刪：還在租就不刪；租約結束了就刪，並通知管理員", async () => {
  const fake = fakeDb();
  seed(fake);
  fake.put("accountDeletions/u1", { uid: "u1", by: "self", name: "小明", status: "pending", message: "" });
  const auth = fakeAuth({ u1: { email: "a@b.c" } });
  const deletions = createDeletions({ db: fake.db, auth, now: () => NOW });
  assert.equal(await deletions.processDeletion("u1"), "blocked");
  assert.equal(fake.get("accountDeletions/u1").status, "blocked");
  assert.match(fake.get("accountDeletions/u1").message, /租借/);
  assert.deepEqual(auth.deleted, []);
  assert.ok(fake.get("wallets/u1"));

  fake.put("rentals/u1", { uid: "u1", endMonth: "2026-12" });
  fake.put("accountDeletions/u1", { uid: "u1", by: "self", name: "小明", status: "pending", message: "" });
  assert.equal(await deletions.processDeletion("u1"), "blocked", "這個月才結束，月底前還算在租");

  fake.put("rentals/u1", { uid: "u1", endMonth: "2026-11" });
  fake.put("accountDeletions/u1", { uid: "u1", by: "self", name: "小明", status: "pending", message: "" });
  assert.equal(await deletions.processDeletion("u1"), "done");
  assert.equal(fake.get("accountDeletions/u1"), undefined);
  const note = [...fake.store.entries()].find(([path, data]) => path.startsWith("notifications/") && data.to === "admin" && data.from === "bot");
  assert.ok(note);
  assert.match(note[1].body, /小明/);
});

test("管理員刪的可以刪還在租的人；有處理中的訂單就先不刪", async () => {
  const fake = fakeDb();
  seed(fake);
  fake.put("orders/o3", { uid: "u1", status: "processing" });
  const auth = fakeAuth({ u1: {} });
  const deletions = createDeletions({ db: fake.db, auth, now: () => NOW });
  assert.equal(await deletions.processDeletion("u1"), "blocked");
  assert.match(fake.get("accountDeletions/u1").message, /處理中/);
  fake.put("orders/o3", { uid: "u1", status: "cancelled" });
  fake.put("accountDeletions/u1", { uid: "u1", by: "admin", name: "測試", status: "pending", message: "" });
  assert.equal(await deletions.processDeletion("u1"), "done");
  assert.equal(fake.get("rentals/u1"), undefined);
});

test("管理員帳號不能刪；登入帳號已經不在照樣清資料；不是 pending 不處理", async () => {
  const fake = fakeDb();
  seed(fake);
  const auth = fakeAuth({ u1: { email: "LittleBan0305@gmail.com" } });
  const deletions = createDeletions({ db: fake.db, auth, now: () => NOW });
  assert.equal(await deletions.processDeletion("u1"), "blocked");
  assert.deepEqual(auth.deleted, []);

  const fake2 = fakeDb();
  seed(fake2, "u9");
  assert.equal(await createDeletions({ db: fake2.db, auth: fakeAuth({}), now: () => NOW }).processDeletion("u9"), "done");
  assert.equal(fake2.get("wallets/u9"), undefined);

  fake2.put("accountDeletions/u9", { status: "blocked" });
  assert.equal(await createDeletions({ db: fake2.db, auth: fakeAuth({}), now: () => NOW }).processDeletion("u9"), "skipped");
});

test("租約判斷用台灣時間的月份", () => {
  assert.equal(taipeiMonth(Date.parse("2026-11-30T17:00:00Z")), "2026-12");
  assert.equal(rentalActive({ endMonth: "" }, NOW), true);
  assert.equal(rentalActive({ endMonth: "2026-12" }, NOW), true);
  assert.equal(rentalActive({ endMonth: "2026-11" }, NOW), false);
  assert.equal(rentalActive(null, NOW), false);
});
