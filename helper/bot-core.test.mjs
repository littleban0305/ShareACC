// 交易機器人訂單邏輯的測試：node --test bot-core.test.mjs（不用連 Steam 或 Firebase）
import test from "node:test";
import assert from "node:assert/strict";
import { createBot, partnerSteamId, pickAssets, sellRefund, findSellAsset, TRADE_HOLD_MS } from "./bot-core.mjs";

// ---------- 假的 Firestore（只做機器人用到的部分） ----------

const FieldValue = { arrayRemove: (...values) => ({ __remove: values }), delete: () => ({ __delete: true }) };

function getPath(data, path) {
  return path.split(".").reduce((value, key) => (value == null ? undefined : value[key]), data);
}

function applyUpdate(data, update) {
  const next = structuredClone(data);
  for (const [path, value] of Object.entries(update)) {
    const keys = path.split(".");
    let target = next;
    keys.slice(0, -1).forEach((key) => { target[key] = target[key] && typeof target[key] === "object" ? target[key] : {}; target = target[key]; });
    const last = keys[keys.length - 1];
    if (value?.__delete) { delete target[last]; continue; }
    target[last] = value?.__remove ? (target[last] || []).filter((item) => !value.__remove.includes(item)) : value;
  }
  return next;
}

function fakeDb() {
  const store = new Map();
  const watchers = [];
  let autoId = 0;
  const key = (collection, id) => `${collection}/${id}`;

  function snapshotOf(collection, id) {
    const data = store.get(key(collection, id));
    return { id, exists: data !== undefined, data: () => structuredClone(data), ref: docRef(collection, id) };
  }

  function emit() {
    for (const watcher of watchers) watcher.refresh();
  }

  function write(collection, id, data) {
    if (data === undefined) store.delete(key(collection, id));
    else store.set(key(collection, id), data);
    emit();
  }

  function docRef(collection, id) {
    return {
      id,
      async get() { return snapshotOf(collection, id); },
      async set(data, options) {
        const current = store.get(key(collection, id));
        write(collection, id, options?.merge && current ? applyUpdate(current, data) : structuredClone(data));
      },
      async update(data) {
        const current = store.get(key(collection, id));
        if (!current) throw new Error(`no document ${collection}/${id}`);
        write(collection, id, applyUpdate(current, data));
      }
    };
  }

  function query(collection, filters = [], max = Infinity) {
    const matches = () => [...store.keys()]
      .filter((path) => path.startsWith(`${collection}/`))
      .map((path) => path.slice(collection.length + 1))
      .filter((id) => filters.every(([field, op, value]) => {
        const actual = getPath(store.get(key(collection, id)), field);
        return op === "in" ? value.includes(actual) : actual === value;
      }))
      .slice(0, max);
    return {
      where: (field, op, value) => query(collection, [...filters, [field, op, value]], max),
      limit: (count) => query(collection, filters, count),
      async get() {
        const docs = matches().map((id) => snapshotOf(collection, id));
        return { empty: docs.length === 0, docs };
      },
      onSnapshot(callback) {
        let previous = new Map();
        const watcher = {
          refresh() {
            const current = new Map(matches().map((id) => [id, JSON.stringify(store.get(key(collection, id)))]));
            const changes = [];
            for (const [id, json] of current) {
              if (!previous.has(id)) changes.push({ type: "added", doc: snapshotOf(collection, id) });
              else if (previous.get(id) !== json) changes.push({ type: "modified", doc: snapshotOf(collection, id) });
            }
            for (const id of previous.keys()) if (!current.has(id)) changes.push({ type: "removed", doc: snapshotOf(collection, id) });
            previous = current;
            if (changes.length) callback({ docChanges: () => changes });
          }
        };
        watchers.push(watcher);
        watcher.refresh();
        return () => watchers.splice(watchers.indexOf(watcher), 1);
      }
    };
  }

  const db = {
    collection(name) {
      return {
        doc: (id) => docRef(name, id ?? `auto${++autoId}`),
        async add(data) { const id = `auto${++autoId}`; write(name, id, structuredClone(data)); return docRef(name, id); },
        where: (field, op, value) => query(name, [[field, op, value]]),
        get: () => query(name).get()
      };
    },
    async runTransaction(work) {
      const writes = [];
      const tx = {
        get: (ref) => ref.get(),
        update: (ref, data) => writes.push(() => ref.update(data)),
        set: (ref, data, options) => writes.push(() => ref.set(data, options))
      };
      const result = await work(tx);
      for (const apply of writes) await apply();
      return result;
    }
  };
  return { db, store, get: (collection, id) => store.get(key(collection, id)), put: (collection, id, data) => write(collection, id, structuredClone(data)) };
}

// ---------- 假的 Steam ----------

function fakeSteam(inventory, partnerInventory = []) {
  const sent = [];
  const canceled = [];
  const states = new Map();
  return {
    sent,
    canceled,
    states,
    failNext: null,
    ready: () => true,
    steamId: () => "76561198000000001",
    async getInventory() { return inventory; },
    partnerInventory,
    exchange: null,
    async getPartnerInventory() { if (this.partnerInventory === null) throw new Error("private"); return this.partnerInventory; },
    async getExchange() { return this.exchange || []; },
    confirmMode: false,
    sendFailures: [],
    async sendOffer(offer) {
      if (this.failNext) { const error = this.failNext; this.failNext = null; throw error; }
      if (this.sendFailures.length) {
        const { error, created } = this.sendFailures.shift();
        if (created) { const offerId = String(9000 + sent.length); sent.push({ ...offer, offerId }); states.set(offerId, "sent"); }
        throw error;
      }
      const offerId = String(9000 + sent.length);
      sent.push({ ...offer, offerId });
      const state = this.confirmMode ? "confirming" : "sent";
      states.set(offerId, state);
      return { offerId, state, message: this.confirmMode ? "請到 Steam App 確認" : "" };
    },
    lookupFails: null,
    async findSentOffer({ message }) {
      if (this.lookupFails) { const error = this.lookupFails; this.lookupFails = null; throw error; }
      const offer = [...sent].reverse().find((item) => item.message === message && ["sent", "confirming", "accepted"].includes(states.get(item.offerId)));
      return offer ? { offerId: offer.offerId, state: states.get(offer.offerId), give: offer.give, receive: offer.receive, names: {} } : null;
    },
    async cancelOffer(offerId) { canceled.push(String(offerId)); states.set(String(offerId), "canceled"); },
    async getOfferState(offerId) { return states.get(String(offerId)) || "sent"; }
  };
}

const TRADE_URL = "https://steamcommunity.com/tradeoffer/new/?partner=123456&token=AbC-12";

function setup({ inventory = [{ assetid: "111", marketHashName: "AK-47 | Redline (Field-Tested)" }, { assetid: "222", marketHashName: "Kilowatt Case" }, { assetid: "223", marketHashName: "Kilowatt Case" }], partnerInventory = [], balance = 1000, config = {}, time = 1000 } = {}) {
  const fake = fakeDb();
  fake.put("listings", "ak", { name: "AK 紅線", price: 500, stock: 1, listed: true, source: "steam", steam: { marketHashName: "AK-47 | Redline (Field-Tested)", assetIds: ["111"], details: { f: 0.2 } } });
  fake.put("listings", "case", { name: "千瓦武器箱", price: 50, stock: 5, listed: true, source: "steam", steam: { marketHashName: "Kilowatt Case", assetIds: ["220", "222"], details: {} } });
  fake.put("listings", "custom", { name: "自訂商品", price: 10, stock: 3, listed: true, source: "custom", steam: null });
  fake.put("wallets", "u1", { balance });
  const steam = fakeSteam(inventory, partnerInventory);
  const logs = [];
  const clock = { time };
  const bot = createBot({ db: fake.db, steam, FieldValue, config: { retryDelayMs: 0, ...config }, now: () => clock.time, log: (...args) => logs.push(args.join(" ")) });
  return { fake, steam, bot, logs, clock };
}

function purchase(items, extra = {}) {
  return { type: "purchase", uid: "u1", buyerName: "弟弟", tradeUrl: TRADE_URL, items, offerItems: [], total: items.reduce((sum, item) => sum + item.price * item.quantity, 0), offerTotal: 0, note: "", adminNote: "", status: "pending", createdAt: 1, updatedAt: 1, ...extra };
}

async function start(context) {
  context.bot.watch();
  await context.bot.onSteamReady();
  await context.bot.idle();
}

// ---------- 測試 ----------

test("交易連結換算 SteamID64", () => {
  assert.equal(partnerSteamId(TRADE_URL), "76561197960389184");
  assert.equal(partnerSteamId("https://evil.example/tradeoffer/new/?partner=1&token=a"), "");
  assert.equal(partnerSteamId("https://steamcommunity.com/tradeoffer/new/?partner=1"), "");
});

test("同名物品可以用別件補，獨一無二的不行", () => {
  const listings = new Map([["case", { steam: { marketHashName: "Kilowatt Case", assetIds: ["220"], details: {} } }]]);
  const order = { items: [{ listingId: "case", quantity: 2 }] };
  const picked = pickAssets(order, listings, [{ assetid: "222", marketHashName: "Kilowatt Case" }, { assetid: "223", marketHashName: "Kilowatt Case" }]);
  assert.deepEqual(picked.give, ["222", "223"]);
  assert.deepEqual(picked.missing, []);
  assert.deepEqual(picked.picks.map((pick) => pick.listingId), ["case", "case"]);
  const unique = new Map([["ak", { name: "AK", steam: { marketHashName: "AK", assetIds: ["111"], details: { f: 0.1 } } }]]);
  assert.deepEqual(pickAssets({ items: [{ listingId: "ak", quantity: 1 }] }, unique, [{ assetid: "999", marketHashName: "AK" }]).missing, ["AK"]);
});

test("購買訂單自動送出報價，接受後完成、扣點數、扣庫存", async () => {
  const context = setup();
  context.fake.put("orders", "order1", purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }, { listingId: "case", name: "千瓦武器箱", price: 50, quantity: 2 }]));
  await start(context);
  assert.equal(context.steam.sent.length, 1);
  assert.deepEqual(context.steam.sent[0].give, ["111", "222", "223"]);
  assert.deepEqual(context.steam.sent[0].receive, []);
  let order = context.fake.get("orders", "order1");
  assert.equal(order.status, "processing");
  assert.equal(order.bot.state, "sent");

  await context.bot.onOfferChanged(order.bot.offerId, "accepted");
  await context.bot.idle();
  order = context.fake.get("orders", "order1");
  assert.equal(order.status, "completed");
  assert.equal(order.bot.state, "accepted");
  assert.equal(context.fake.get("wallets", "u1").balance, 400);
  assert.equal(context.fake.get("listings", "ak").stock, 0);
  assert.equal(context.fake.get("listings", "case").stock, 3);
  assert.deepEqual(context.fake.get("listings", "case").steam.assetIds, ["220"]);
  assert.equal(context.fake.get("inventoryRequests", "admin").status, "pending");
  assert.equal(context.fake.get("inventoryRequests", "u1").steamId, "76561197960389184");
  const ledger = [...context.fake.store.entries()].filter(([path]) => path.startsWith("walletTransactions/"));
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0][1].amount, -600);

  // 重複收到「接受」不會再扣一次
  await context.bot.onOfferChanged(order.bot.offerId, "accepted");
  assert.equal(context.fake.get("wallets", "u1").balance, 400);
});

test("拒絕報價 → 訂單取消、不扣點數", async () => {
  const context = setup();
  context.fake.put("orders", "order2", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  const offerId = context.fake.get("orders", "order2").bot.offerId;
  await context.bot.onOfferChanged(offerId, "declined");
  await context.bot.idle();
  const order = context.fake.get("orders", "order2");
  assert.equal(order.status, "cancelled");
  assert.equal(order.bot.state, "declined");
  assert.equal(context.fake.get("wallets", "u1").balance, 1000);
});

test("自訂商品、價格變了 → 交給管理員；點數不夠 → 取消", async () => {
  const context = setup({ balance: 20 });
  context.fake.put("orders", "custom", purchase([{ listingId: "custom", name: "自訂商品", price: 10, quantity: 1 }]));
  context.fake.put("orders", "price", purchase([{ listingId: "case", name: "千瓦武器箱", price: 1, quantity: 1 }]));
  context.fake.put("orders", "poor", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  assert.equal(context.steam.sent.length, 0);
  assert.equal(context.fake.get("orders", "custom").bot.state, "manual");
  assert.equal(context.fake.get("orders", "custom").status, "pending");
  assert.equal(context.fake.get("orders", "price").bot.state, "manual");
  assert.equal(context.fake.get("orders", "poor").status, "cancelled");
  assert.match(context.fake.get("orders", "poor").bot.message, /點數不夠/);
});

test("兩筆訂單不會搶同一件物品", async () => {
  const context = setup();
  context.fake.put("orders", "a", purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }]));
  context.fake.put("orders", "b", purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }], { createdAt: 2 }));
  // 第二筆庫存檢查會擋（stock 1），改成兩件庫存看物品保留
  await context.fake.db.collection("listings").doc("ak").update({ stock: 2 });
  await start(context);
  assert.equal(context.steam.sent.length, 1);
  const states = ["a", "b"].map((id) => context.fake.get("orders", id).bot.state).sort();
  assert.deepEqual(states, ["manual", "sent"]);
});

test("管理員取消已送出的訂單 → 收回報價", async () => {
  const context = setup();
  context.fake.put("orders", "c1", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  const offerId = context.fake.get("orders", "c1").bot.offerId;
  await context.fake.db.collection("orders").doc("c1").update({ status: "cancelled" });
  await context.bot.idle();
  assert.deepEqual(context.steam.canceled, [offerId]);
  assert.equal(context.fake.get("orders", "c1").bot.state, "canceled");
  // 之後 Steam 回報「已取消」也不會重複通知
  await context.bot.onOfferChanged(offerId, "canceled");
  assert.equal(context.fake.get("orders", "c1").bot.state, "canceled");
});

test("買家交易會被暫留 → 取消並說明；Steam 出錯 → 交給管理員", async () => {
  const context = setup();
  context.steam.failNext = Object.assign(new Error("你的 Steam 交易會被暫留 15 天"), { userFault: true });
  context.fake.put("orders", "e1", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  assert.equal(context.fake.get("orders", "e1").status, "cancelled");
  context.steam.failNext = new Error("Steam 暫時連不上");
  context.fake.put("orders", "e2", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await context.bot.idle();
  assert.equal(context.fake.get("orders", "e2").bot.state, "manual");
  assert.equal(context.fake.get("orders", "e2").status, "processing");
});

test("機器人重開時核對離線期間的報價", async () => {
  const context = setup();
  context.fake.put("orders", "r1", { ...purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]), status: "processing", botRequested: true, bot: { state: "sent", offerId: "777", give: ["222"], receive: [] } });
  context.fake.put("orders", "r2", { ...purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]), status: "processing", botRequested: true, bot: { state: "sending" } });
  context.steam.states.set("777", "accepted");
  await start(context);
  assert.equal(context.fake.get("orders", "r1").status, "completed");
  assert.equal(context.fake.get("orders", "r2").bot.state, "manual");
});

test("補貨報價：管理員送來的收下，其他拒絕", () => {
  const { bot } = setup({ config: { ownerSteamIds: ["76561198000000099"] } });
  assert.equal(bot.decideIncoming({ partner: "76561198000000099", giving: 0, receiving: 3 }), "accept");
  assert.equal(bot.decideIncoming({ partner: "76561198000000099", giving: 1, receiving: 3 }), "decline");
  assert.equal(bot.decideIncoming({ partner: "76561198000000555", giving: 0, receiving: 1 }), "decline");
});

// ---------- 賣回 ----------

const DAY = 24 * 60 * 60 * 1000;

function completedOrder(extra = {}) {
  return { ...purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }, { listingId: "case", name: "千瓦武器箱", price: 50, quantity: 2 }]), status: "completed", updatedAt: 1000, ...extra };
}

function sellRequest(orderId, itemIndex, unit) {
  return { uid: "u1", orderId, itemIndex, unit, status: "pending", createdAt: 1, updatedAt: 1 };
}

test("退點算法、找物品", () => {
  assert.equal(sellRefund(500, 80), 400);
  assert.equal(sellRefund(55, 80), 44);
  assert.equal(sellRefund(99, 80), 79);
  const inventory = [{ assetid: "5", marketHashName: "Kilowatt Case" }, { assetid: "6", marketHashName: "Kilowatt Case" }];
  assert.equal(findSellAsset(inventory, { assetId: "6", marketHashName: "Kilowatt Case" }).assetid, "6");
  assert.equal(findSellAsset(inventory, { assetId: "9", marketHashName: "Kilowatt Case" }, new Set(["5"])).assetid, "6");
  assert.equal(findSellAsset(inventory, { assetId: "9", marketHashName: "AK" }), null);
});

test("購買完成時記下物品送到哪裡；賣回接受後退八成點數", async () => {
  const context = setup({ partnerInventory: [{ assetid: "9111", marketHashName: "AK-47 | Redline (Field-Tested)", tradable: true }] });
  context.fake.put("orders", "o1", purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }]));
  await start(context);
  const offerId = context.fake.get("orders", "o1").bot.offerId;
  context.steam.exchange = [{ assetid: "111", newAssetId: "9111", marketHashName: "AK-47 | Redline (Field-Tested)" }];
  await context.bot.onOfferChanged(offerId, "accepted");
  const order = context.fake.get("orders", "o1");
  assert.deepEqual(order.delivered, [{ itemIndex: 0, unit: 0, assetId: "9111", marketHashName: "AK-47 | Redline (Field-Tested)", receivedAt: 1000 }]);
  assert.equal(context.fake.get("wallets", "u1").balance, 500);

  // 7 天內不能賣回
  context.fake.put("sellBacks", "o1_0_0", sellRequest("o1", 0, 0));
  await context.bot.idle();
  let sell = context.fake.get("sellBacks", "o1_0_0");
  assert.equal(sell.status, "cancelled");
  assert.match(sell.bot.message, /還要等 7 天/);

  // 滿 7 天後再試一次 → 送報價要回那件
  context.clock.time = 1000 + TRADE_HOLD_MS;
  await context.fake.db.collection("sellBacks").doc("o1_0_0").set({ ...sellRequest("o1", 0, 0) });
  await context.bot.idle();
  sell = context.fake.get("sellBacks", "o1_0_0");
  assert.equal(sell.status, "processing");
  assert.equal(sell.bot.refund, 400);
  const offer = context.steam.sent.at(-1);
  assert.deepEqual(offer.give, []);
  assert.deepEqual(offer.receive, ["9111"]);

  await context.bot.onOfferChanged(sell.bot.offerId, "accepted");
  sell = context.fake.get("sellBacks", "o1_0_0");
  assert.equal(sell.status, "completed");
  assert.equal(context.fake.get("wallets", "u1").balance, 900);
  const refunds = [...context.fake.store.entries()].filter(([path, data]) => path.startsWith("walletTransactions/") && data.type === "sellback");
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0][1].amount, 400);
  // 重複收到「接受」不會再退一次
  await context.bot.onOfferChanged(sell.bot.offerId, "accepted");
  assert.equal(context.fake.get("wallets", "u1").balance, 900);
});

test("賣回：管理頁改退幾成；拒絕不退點；找不到物品就取消", async () => {
  const context = setup({ time: 1000 + 8 * DAY, partnerInventory: [{ assetid: "7001", marketHashName: "Kilowatt Case", tradable: true }] });
  context.fake.put("siteSettings", "sellBack", { rate: 50 });
  context.fake.put("orders", "old", completedOrder());
  context.fake.put("sellBacks", "old_1_0", sellRequest("old", 1, 0));
  context.fake.put("sellBacks", "old_1_1", sellRequest("old", 1, 1));
  context.fake.put("sellBacks", "old_0_0", sellRequest("old", 0, 0));
  await start(context);
  const first = context.fake.get("sellBacks", "old_1_0");
  assert.equal(first.status, "processing");
  assert.equal(first.bot.refund, 25);
  assert.deepEqual(first.bot.receive, ["7001"]);
  // 第二件同名的已經被第一筆佔用，租借帳號只有一個 → 取消
  assert.equal(context.fake.get("sellBacks", "old_1_1").status, "cancelled");
  // AK 不在租借帳號裡
  assert.match(context.fake.get("sellBacks", "old_0_0").bot.message, /找不到「AK 紅線」/);

  await context.bot.onOfferChanged(first.bot.offerId, "declined");
  const declined = context.fake.get("sellBacks", "old_1_0");
  assert.equal(declined.status, "cancelled");
  assert.equal(declined.bot.state, "declined");
  assert.equal(context.fake.get("wallets", "u1").balance, 1000);
});

test("賣回：管理員登記放進租借帳號的同名物品不能拿來賣回", async () => {
  const context = setup({ time: 1000 + 8 * DAY, partnerInventory: [{ assetid: "7001", marketHashName: "Kilowatt Case", tradable: true }] });
  context.fake.put("orders", "old", completedOrder());
  context.fake.put("rentalItems", "r1", { accountId: "acc1", assetId: "7001", marketHashName: "Kilowatt Case", status: "ready", price: 20 });
  context.fake.put("sellBacks", "old_1_0", sellRequest("old", 1, 0));
  await start(context);
  const sell = context.fake.get("sellBacks", "old_1_0");
  assert.equal(sell.status, "cancelled");
  assert.match(sell.bot.message, /找不到/);
  assert.equal(context.steam.sent.length, 0);
  assert.equal(context.fake.get("wallets", "u1").balance, 1000);
});

test("賣回：租戶取消已送出的報價 → 收回", async () => {
  const context = setup({ time: 1000 + 8 * DAY, partnerInventory: [{ assetid: "7001", marketHashName: "Kilowatt Case" }] });
  context.fake.put("orders", "old", completedOrder());
  context.fake.put("sellBacks", "old_1_0", sellRequest("old", 1, 0));
  await start(context);
  const offerId = context.fake.get("sellBacks", "old_1_0").bot.offerId;
  await context.fake.db.collection("sellBacks").doc("old_1_0").update({ status: "cancelled" });
  await context.bot.idle();
  assert.deepEqual(context.steam.canceled, [offerId]);
  assert.equal(context.fake.get("sellBacks", "old_1_0").bot.state, "canceled");
});

test("報價要手動確認時推播到手機，沒設定就不送", async () => {
  const pushes = [];
  const context = setup({ config: { pushNotify: async (payload) => { pushes.push(payload); } } });
  context.steam.confirmMode = true;
  context.fake.put("orders", "p1", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 2 }]));
  await start(context);
  assert.equal(context.fake.get("orders", "p1").bot.state, "confirming");
  assert.equal(pushes.length, 1);
  assert.match(pushes[0].message, /千瓦武器箱 ×2/);
  assert.match(pushes[0].message, /先核對物品/);
  assert.doesNotMatch(JSON.stringify(pushes[0]), /tradeoffer|token/);

  const quiet = setup();
  quiet.steam.confirmMode = true;
  quiet.fake.put("orders", "p2", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(quiet);
  assert.equal(quiet.fake.get("orders", "p2").bot.state, "confirming");
});

// ---------- v2.8.19 Steam 限流自動重試 ----------

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const http429 = () => Object.assign(new Error("HTTP error 429"), { code: 429 });

async function nextRetry(context) {
  context.clock.time += 1000;
  await wait(30);
  await context.bot.idle();
}

function notes(context, to) {
  return [...context.fake.store.entries()].filter(([path, data]) => path.startsWith("notifications/") && data.to === to).map(([, data]) => data);
}

test("送報價遇到 429 → 等一下自動重送，不轉人工、不通知使用者", async () => {
  const context = setup({ config: { retryDelaysMs: [5, 5, 5] } });
  context.steam.sendFailures.push({ error: http429() });
  context.fake.put("orders", "q1", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  let order = context.fake.get("orders", "q1");
  assert.equal(order.bot.state, "retry");
  assert.equal(order.bot.attempts, 1);
  assert.equal(order.status, "processing");
  assert.equal(notes(context, "admin").length, 0);
  assert.equal(notes(context, "u1").length, 0);
  await nextRetry(context);
  order = context.fake.get("orders", "q1");
  assert.equal(order.bot.state, "sent");
  assert.equal(context.steam.sent.length, 1);
  assert.equal(notes(context, "u1").length, 0, "送出報價不通知使用者，成功才通知");
  context.steam.states.set(order.bot.offerId, "accepted");
  await context.bot.onOfferChanged(order.bot.offerId, "accepted");
  assert.equal(context.fake.get("orders", "q1").status, "completed");
  assert.deepEqual(notes(context, "u1").map((note) => note.title), ["訂單已完成"]);
});

test("429 但報價其實已經建立 → 重試時沿用那筆，不會送兩次", async () => {
  const context = setup({ config: { retryDelaysMs: [5, 5, 5] } });
  context.steam.sendFailures.push({ error: http429(), created: true });
  context.fake.put("orders", "q2", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  assert.equal(context.fake.get("orders", "q2").bot.state, "retry");
  await nextRetry(context);
  const order = context.fake.get("orders", "q2");
  assert.equal(order.bot.state, "sent");
  assert.equal(context.steam.sent.length, 1);
  assert.equal(order.bot.offerId, context.steam.sent[0].offerId);
  assert.deepEqual(order.bot.give, context.steam.sent[0].give);
});

test("查不到上一次有沒有送出（非暫時性錯誤）→ 不送，交給管理員", async () => {
  const context = setup({ config: { retryDelaysMs: [5, 5, 5] } });
  context.steam.sendFailures.push({ error: http429() });
  context.fake.put("orders", "q3", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  context.steam.lookupFails = new Error("Access denied");
  await nextRetry(context);
  assert.equal(context.fake.get("orders", "q3").bot.state, "manual");
  assert.equal(context.steam.sent.length, 0);
});

test("一直 429 → 重試 3 次後才交給管理員；讀庫存 429 也會重試", async () => {
  const context = setup({ config: { retryDelaysMs: [5, 5, 5] } });
  const realInventory = context.steam.getInventory;
  let inventoryFails = 1;
  context.steam.getInventory = async () => { if (inventoryFails-- > 0) throw http429(); return realInventory(); };
  for (let i = 0; i < 4; i += 1) context.steam.sendFailures.push({ error: http429() });
  context.fake.put("orders", "q4", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  assert.equal(context.fake.get("orders", "q4").bot.state, "retry");
  for (let i = 0; i < 3; i += 1) await nextRetry(context);
  const order = context.fake.get("orders", "q4");
  assert.equal(order.bot.state, "manual");
  assert.match(order.bot.message, /重試 3 次/);
  assert.equal(notes(context, "admin").filter((note) => note.title === "訂單需要手動處理").length, 1);
  assert.equal(notes(context, "u1").length, 0);
  assert.equal(context.steam.sent.length, 0);
});

test("訂單取消：使用者只收到中性通知，原因給管理員", async () => {
  const context = setup();
  context.steam.failNext = Object.assign(new Error("你的 Steam 交易會被暫留 15 天"), { userFault: true });
  context.fake.put("orders", "q5", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  const user = notes(context, "u1");
  assert.equal(user.length, 1);
  assert.doesNotMatch(user[0].body, /暫留/);
  assert.match(user[0].body, /沒有扣點數/);
  assert.ok(notes(context, "admin").some((note) => /暫留/.test(note.body)));
});

test("賣回遇到 429 → 自動重送；一直不行才取消，使用者只看到沒完成", async () => {
  const context = setup({ partnerInventory: [{ assetid: "9111", marketHashName: "AK-47 | Redline (Field-Tested)", tradable: true }], config: { retryDelaysMs: [5, 5, 5] } });
  context.fake.put("orders", "o1", purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }]));
  await start(context);
  const offerId = context.fake.get("orders", "o1").bot.offerId;
  context.steam.exchange = [{ assetid: "111", newAssetId: "9111", marketHashName: "AK-47 | Redline (Field-Tested)" }];
  await context.bot.onOfferChanged(offerId, "accepted");
  context.clock.time = 1000 + TRADE_HOLD_MS;
  context.steam.sendFailures.push({ error: http429() });
  context.fake.put("sellBacks", "o1_0_0", sellRequest("o1", 0, 0));
  await context.bot.idle();
  assert.equal(context.fake.get("sellBacks", "o1_0_0").bot.state, "retry");
  await nextRetry(context);
  let sell = context.fake.get("sellBacks", "o1_0_0");
  assert.equal(sell.bot.state, "sent");
  assert.deepEqual(context.steam.sent.at(-1).receive, ["9111"]);
  assert.equal(context.steam.sent.filter((offer) => offer.receive.length).length, 1);

  // 另一件一直 429 → 重試 3 次後取消，原因只給管理員
  const other = setup({ partnerInventory: null, config: { retryDelaysMs: [5, 5, 5] } });
  other.fake.put("orders", "o2", { ...purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }]), status: "completed", delivered: [{ itemIndex: 0, unit: 0, assetId: "9111", marketHashName: "AK", receivedAt: 1 }] });
  other.clock.time = 1000 + TRADE_HOLD_MS;
  other.steam.getPartnerInventory = async () => { throw http429(); };
  other.fake.put("sellBacks", "o2_0_0", sellRequest("o2", 0, 0));
  await start(other);
  for (let i = 0; i < 3; i += 1) await nextRetry(other);
  sell = other.fake.get("sellBacks", "o2_0_0");
  assert.equal(sell.status, "cancelled");
  assert.equal(sell.bot.internal, true);
  assert.ok(notes(other, "u1").every((note) => !/429|限流/.test(note.body)));
  assert.ok(notes(other, "admin").some((note) => /重試 3 次/.test(note.body)));
});

test("租借帳號被 Steam 限制交易 → 不重試、不送，直接告訴管理員原因", async () => {
  const context = setup({ config: { retryDelaysMs: [5, 5, 5] } });
  const restricted = Object.assign(new Error("租借帳號現在不能交易，Steam 說：「Don't attack me is not available to trade.」"), { partnerRestricted: true, steamMessage: "Don't attack me is not available to trade." });
  context.steam.sendFailures.push({ error: restricted });
  context.fake.put("orders", "z1", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  const order = context.fake.get("orders", "z1");
  assert.equal(order.bot.state, "manual");
  assert.match(order.bot.message, /租借帳號現在不能交易/);
  assert.equal(order.status, "processing");
  assert.equal(context.fake.get("wallets", "u1").balance, 1000);
  assert.equal(context.steam.sent.length, 0);
  await nextRetry(context);
  assert.equal(context.fake.get("orders", "z1").bot.state, "manual");
  assert.equal(notes(context, "u1").length, 0);
});

test("租借帳號填了「交易限制到」→ 不碰 Steam、維持處理中，時間到自動送出", async () => {
  const context = setup();
  context.fake.put("rentalAccounts", "acc1", { steamId: partnerSteamId(TRADE_URL), tradeLockUntil: context.clock.time + 5 });
  context.fake.put("orders", "k1", purchase([{ listingId: "case", name: "千瓦武器箱", price: 50, quantity: 1 }]));
  await start(context);
  let order = context.fake.get("orders", "k1");
  assert.equal(order.status, "processing");
  assert.equal(order.bot.state, "retry");
  assert.equal(order.bot.lockedUntil, 1005);
  assert.equal(order.bot.retryAt, 1005);
  assert.equal(order.bot.attempts, 0);
  assert.match(order.bot.message, /交易限制到/);
  assert.equal(context.steam.sent.length, 0);
  assert.equal(context.fake.get("wallets", "u1").balance, 1000);
  assert.equal(notes(context, "u1").length, 0);
  assert.equal(notes(context, "admin").length, 0);
  await nextRetry(context);
  order = context.fake.get("orders", "k1");
  assert.equal(order.bot.state, "sent");
  assert.equal(context.steam.sent.length, 1);
});

test("交易限制：過期的日期不影響；賣回也會等到時間到", async () => {
  const context = setup({ partnerInventory: [{ assetid: "9111", marketHashName: "AK-47 | Redline (Field-Tested)", tradable: true }] });
  context.fake.put("rentalAccounts", "acc1", { steamId: partnerSteamId(TRADE_URL), tradeLockUntil: 500 });
  context.fake.put("orders", "o1", purchase([{ listingId: "ak", name: "AK 紅線", price: 500, quantity: 1 }]));
  await start(context);
  const offerId = context.fake.get("orders", "o1").bot.offerId;
  assert.ok(offerId, "已經過了的日期不會擋");
  context.steam.exchange = [{ assetid: "111", newAssetId: "9111", marketHashName: "AK-47 | Redline (Field-Tested)" }];
  await context.bot.onOfferChanged(offerId, "accepted");
  context.clock.time = 1000 + TRADE_HOLD_MS;
  context.fake.put("rentalAccounts", "acc1", { steamId: partnerSteamId(TRADE_URL), tradeLockUntil: context.clock.time + 5 });
  context.fake.put("sellBacks", "o1_0_0", sellRequest("o1", 0, 0));
  await context.bot.idle();
  let sell = context.fake.get("sellBacks", "o1_0_0");
  assert.equal(sell.status, "processing");
  assert.equal(sell.bot.state, "retry");
  assert.ok(sell.bot.lockedUntil > context.clock.time);
  assert.equal(sell.bot.refund, 400);
  assert.equal(context.steam.sent.filter((offer) => offer.receive.length).length, 0);
  await nextRetry(context);
  sell = context.fake.get("sellBacks", "o1_0_0");
  assert.equal(sell.bot.state, "sent");
  assert.deepEqual(context.steam.sent.at(-1).receive, ["9111"]);
});

test("同名疊加：先送磨損值最低的，賣掉後商店改顯示下一件最好的", async () => {
  const inventory = [
    { assetid: "301", marketHashName: "AK-47 | Redline (Field-Tested)" },
    { assetid: "302", marketHashName: "AK-47 | Redline (Minimal Wear)" },
    { assetid: "303", marketHashName: "AK-47 | Redline (Field-Tested)" }
  ];
  const context = setup({ inventory });
  const icon = (n) => `https://img.example/${n}`;
  context.fake.put("listings", "stack", {
    name: "AK-47 | Redline", price: 300, stock: 3, listed: true, source: "steam", imageUrl: icon(2),
    steam: {
      marketHashName: "AK-47 | Redline (Minimal Wear)", assetIds: ["301", "302", "303"], details: { f: 0.09 }, shown: "302",
      copies: {
        301: { m: "AK-47 | Redline (Field-Tested)", d: { f: 0.3 }, i: icon(1) },
        302: { m: "AK-47 | Redline (Minimal Wear)", d: { f: 0.09 }, i: icon(2) },
        303: { m: "AK-47 | Redline (Field-Tested)", d: { f: 0.16 }, i: icon(3) }
      }
    }
  });
  context.fake.put("orders", "o1", purchase([{ listingId: "stack", name: "AK-47 | Redline", price: 300, quantity: 1 }]));
  await start(context);
  assert.deepEqual(context.steam.sent[0].give, ["302"]);
  await context.bot.onOfferChanged(context.fake.get("orders", "o1").bot.offerId, "accepted");
  await context.bot.idle();
  let listing = context.fake.get("listings", "stack");
  assert.equal(listing.stock, 2);
  assert.deepEqual(listing.steam.assetIds, ["301", "303"]);
  assert.equal(listing.steam.copies["302"], undefined);
  assert.equal(listing.steam.shown, "303");
  assert.equal(listing.steam.marketHashName, "AK-47 | Redline (Field-Tested)");
  assert.equal(listing.steam.details.f, 0.16);
  assert.equal(listing.imageUrl, icon(3));
  assert.equal(listing.price, 300);

  // 第二筆買兩件：先 303 再 301
  context.fake.put("orders", "o2", purchase([{ listingId: "stack", name: "AK-47 | Redline", price: 300, quantity: 1 }], { createdAt: 2 }));
  await context.bot.idle();
  assert.deepEqual(context.steam.sent[1].give, ["303"]);
});
