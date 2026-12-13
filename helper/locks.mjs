// ShareACC 網站小助理：鎖定物品（v2.8）
// 「已鎖定」＝這件物品保留給那位租戶，不會被賣掉、不會給別人。租戶在商店買的物品本來就算已鎖定（網站看訂單的 delivered）。
//
// 1. 管理員放物品進租借帳號前，先在管理頁登記（rentalItems，status = "moving"：哪件、多少點）。
//    小助理讀主帳號和租借帳號的物品欄：主帳號那件不見了、租借帳號多了同一件（同名稱，有磨損值就要一樣），
//    就把登記改成 "ready"（可鎖定），記下它在租借帳號裡的新 assetId，通知管理員。還沒放進去就每 5 分鐘再看一次。
// 2. 租戶在物品詳細資料按「申請鎖定」（lockRequests/{uid}_{assetId}，status = "pending"）。
//    小助理檢查：真的是他現在租的帳號、不是已經鎖定的；登記過價格就直接扣點、鎖定、通知管理員和租戶；
//    不知道價格就改成 "needsAdmin"，等管理員在管理頁定價同意或拒絕（網站送申請時已經通知管理員）。
// 扣點只在小助理（服務帳戶）或管理員這邊做，租戶自己不能改點數、鎖定狀態或價格（Firestore 規則擋住）。
// 只讀 Steam 公開的物品欄，不需要也不會用到帳號密碼或 Steam Guard。由 helper.mjs 啟動。

const CHECK_EVERY_MS = 10 * 60 * 1000; // 還有登記沒放進去時，每 10 分鐘看一次（v2.8.19 從 5 分鐘拉長，少敲 Steam）
const DEBOUNCE_MS = 20 * 1000; // 剛登記或按「現在檢查」後等一下再讀，一次處理一批
const STEAM_GAP_MS = 3000;
const ICON_BASE = "https://community.cloudflare.steamstatic.com/economy/image/";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sameFloat(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9;
}

// 一個帳號的「放進去了沒」：回傳每筆登記的結果 { id, arrived, assetId, message }
//   main / rental：toItems 的格式（a = assetId、m = market_hash_name、f = 磨損值）
//   claimed：租借帳號裡已經有主人的 assetId（其他登記、商店訂單送進來的），不能拿來配對
export function matchArrivals(records, main, rental, claimed = new Set()) {
  const inMain = new Set(main.map((item) => String(item.a)));
  const taken = new Set([...claimed].map(String));
  const results = [];
  const sorted = [...records].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  for (const record of sorted) {
    if (record.mainAssetId && inMain.has(String(record.mainAssetId))) {
      results.push({ id: record.id, arrived: false, message: "還在主帳號，放進租借帳號後會自動偵測" });
      continue;
    }
    const wantFloat = Number(record.details?.f);
    const candidates = rental.filter((item) => item.m === record.marketHashName && !taken.has(String(item.a)));
    const exact = Number.isFinite(wantFloat) ? candidates.find((item) => sameFloat(Number(item.f), wantFloat)) : candidates[0];
    if (!exact) {
      results.push({ id: record.id, arrived: false, message: "主帳號已經沒有這件，但租借帳號還沒看到（可能還在交易中）" });
      continue;
    }
    taken.add(String(exact.a));
    results.push({ id: record.id, arrived: true, assetId: String(exact.a), message: "" });
  }
  return results;
}

export function createLocks({ db, fetchInventory, queue = (task) => task(), now = () => Date.now(), wait = sleep, log = () => {} }) {
  let lastSteamCall = 0;

  function notify(to, title, body, link = "#admin") {
    return db.collection("notifications").add({
      to,
      from: "helper",
      title: String(title).slice(0, 100),
      body: String(body).slice(0, 300),
      link,
      orderId: "",
      read: false,
      createdAt: now()
    }).catch((error) => log("通知寫入失敗：", error.message));
  }

  async function readSteam(steamId) {
    const gap = lastSteamCall + STEAM_GAP_MS - now();
    if (gap > 0) await wait(gap);
    lastSteamCall = now();
    const { items } = await fetchInventory(steamId, { includeUntradable: true, sample: false });
    return items;
  }

  // 商店訂單送進租借帳號的物品（本來就是那位租戶的）
  async function shopAssets(uid = "") {
    const assets = new Set();
    let query = db.collection("orders").where("status", "==", "completed");
    if (uid) query = query.where("uid", "==", uid);
    const snapshot = await query.get();
    snapshot.docs.forEach((document) => {
      const order = document.data();
      if (order.type !== "purchase") return;
      (order.delivered || []).forEach((item) => { if (item.assetId) assets.add(String(item.assetId)); });
    });
    return assets;
  }

  // ---------- 1. 登記的物品有沒有放進租借帳號 ----------

  async function checkAccount(accountId) {
    const snapshot = await db.collection("rentalItems").where("accountId", "==", accountId).get();
    const all = snapshot.docs.map((document) => ({ ...document.data(), id: document.id }));
    const moving = all.filter((record) => record.status === "moving");
    if (!moving.length) return [];
    const account = await db.collection("rentalAccounts").doc(accountId).get();
    const steamId = account.exists ? String(account.data().steamId || "") : "";
    const stamp = { checkedAt: now(), updatedAt: now() };
    const markAll = (message) => Promise.all(moving.map((record) =>
      db.collection("rentalItems").doc(record.id).update({ ...stamp, checkMessage: message.slice(0, 200) })));
    if (!/^\d{17}$/.test(steamId)) {
      await markAll("找不到這個租借帳號的 SteamID64");
      return [];
    }
    let rental;
    const mains = new Map();
    try {
      rental = await readSteam(steamId);
      for (const fromId of new Set(moving.map((record) => String(record.fromSteamId || "")).filter((id) => /^\d{17}$/.test(id)))) {
        mains.set(fromId, await readSteam(fromId));
      }
    } catch (error) {
      await markAll(error.code === "private" ? "物品欄不是公開的，讀不到（主帳號和租借帳號的庫存都要公開）" : `讀不到 Steam：${error.message}`);
      log("讀物品欄失敗：", error.message);
      return [];
    }
    const claimed = new Set(all.filter((record) => record.status !== "moving" && record.assetId).map((record) => String(record.assetId)));
    (await shopAssets()).forEach((assetId) => claimed.add(assetId));
    const results = [];
    for (const [fromId, main] of [...mains, ["", []]]) {
      const group = moving.filter((record) => (/^\d{17}$/.test(String(record.fromSteamId || "")) ? String(record.fromSteamId) : "") === fromId);
      if (!group.length) continue;
      const matched = matchArrivals(group, main, rental, claimed);
      matched.forEach((result) => { if (result.arrived) claimed.add(result.assetId); });
      results.push(...matched);
    }
    const accountName = account.data().steamName || `SteamID ${steamId.slice(-5)}`;
    for (const result of results) {
      const record = moving.find((item) => item.id === result.id);
      const reference = db.collection("rentalItems").doc(result.id);
      if (!result.arrived) {
        await reference.update({ ...stamp, checkMessage: result.message });
        continue;
      }
      // 這段時間管理員可能取消登記了
      const fresh = await reference.get();
      if (!fresh.exists || fresh.data().status !== "moving") continue;
      await reference.update({ ...stamp, status: "ready", assetId: result.assetId, checkMessage: "" });
      log(`「${record.name}」已經放進 ${accountName}`);
      await notify("admin", "物品已放進租借帳號", `「${record.name}」已經放進 ${accountName}，租戶可以申請鎖定（${Number(record.price) || 0} 點）`);
    }
    return results;
  }

  // ---------- 2. 租戶申請鎖定 ----------

  async function finishRequest(reference, status, message, extra = {}) {
    await reference.update({ status, message: String(message).slice(0, 200), updatedAt: now(), ...extra });
  }

  // v2.8.7 安全檢查：交給管理員定價前，先到租借帳號的物品欄找這件，
  // 把名稱、圖片換成 Steam 上真正的（租戶送來的名稱可以亂填，例如把刀說成貼紙），標記 verified
  async function toAdmin(reference, request, fail) {
    const assetId = String(request.assetId || "");
    let items;
    try {
      items = await readSteam(String(request.steamId));
    } catch (error) {
      log("鎖定申請讀不到物品欄：", error.message);
      await finishRequest(reference, "needsAdmin", "等管理員確認價格（小助理讀不到物品欄，名稱沒確認）", { verified: false });
      return "needsAdmin";
    }
    const item = items.find((entry) => String(entry.a) === assetId);
    if (!item) return fail("租借帳號裡找不到這件物品");
    await finishRequest(reference, "needsAdmin", "等管理員確認價格", {
      verified: true,
      name: String(item.n || item.m || "物品").slice(0, 120),
      marketHashName: String(item.m || "").slice(0, 200),
      iconUrl: item.i ? `${ICON_BASE}${item.i}`.slice(0, 500) : ""
    });
    return "needsAdmin";
  }

  async function handleRequest(id) {
    const reference = db.collection("lockRequests").doc(id);
    const snapshot = await reference.get();
    if (!snapshot.exists) return "gone";
    const request = snapshot.data();
    if (request.status !== "pending") return request.status;
    const uid = String(request.uid || "");
    const assetId = String(request.assetId || "");
    const name = String(request.name || "物品");
    const fail = async (message) => {
      await finishRequest(reference, "failed", message);
      await notify(uid, "鎖定沒有成功", `「${name}」：${message}`, "#profile");
      return "failed";
    };

    const rentalSnapshot = await db.collection("rentals").doc(uid).get();
    const rental = rentalSnapshot.exists ? rentalSnapshot.data() : null;
    if (!rental || rental.endMonth || rental.accountId !== request.accountId) return fail("你現在沒有在租這個帳號");
    const account = await db.collection("rentalAccounts").doc(String(request.accountId)).get();
    if (!account.exists || String(account.data().steamId) !== String(request.steamId)) {
      return fail("這件不在你租的帳號裡（物品欄要是租借帳號的：交易連結請填租借帳號的）");
    }
    if ((await shopAssets(uid)).has(assetId)) return fail("這件是你在商店買的，本來就是已鎖定");

    const records = await db.collection("rentalItems").where("accountId", "==", request.accountId).get();
    const record = records.docs.map((document) => ({ ...document.data(), id: document.id }))
      .find((item) => String(item.assetId) === assetId && item.status !== "moving");
    if (record?.status === "locked") return fail("這件已經鎖定了");
    const price = Number(record?.price);
    if (!record || record.status !== "ready" || !Number.isInteger(price) || price < 0) {
      return toAdmin(reference, request, fail);
    }

    // 可以用的點數 = 餘額 − 還沒完成的購買訂單
    const orders = await db.collection("orders").where("uid", "==", uid).get();
    const reserved = orders.docs.map((document) => document.data())
      .filter((order) => ["pending", "processing"].includes(order.status))
      .reduce((sum, order) => sum + (Number(order.total) || 0), 0);
    const recordRef = db.collection("rentalItems").doc(record.id);
    const walletRef = db.collection("wallets").doc(uid);
    const result = await db.runTransaction(async (tx) => {
      const [freshRequest, freshRecord, wallet] = [await tx.get(reference), await tx.get(recordRef), await tx.get(walletRef)];
      if (!freshRequest.exists || freshRequest.data().status !== "pending") return { skip: true };
      if (!freshRecord.exists || freshRecord.data().status !== "ready" || String(freshRecord.data().assetId) !== assetId) return { retry: true };
      const balance = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
      if (balance - reserved < price) return { short: true, available: Math.max(0, balance - reserved) };
      const time = now();
      tx.set(walletRef, { balance: balance - price, updatedAt: time }, { merge: true });
      tx.set(db.collection("walletTransactions").doc(`lock_${id}`), {
        uid, amount: -price, balanceAfter: balance - price, type: "lock", refId: id, note: `鎖定：${name}`.slice(0, 200), createdAt: time
      });
      tx.update(recordRef, { status: "locked", lockedBy: uid, lockedAt: time, updatedAt: time });
      tx.update(reference, { status: "done", price, message: "", updatedAt: time });
      return { done: true };
    });
    if (result.skip) return "skip";
    if (result.retry) return toAdmin(reference, request, fail);
    if (result.short) return fail(`點數不夠：要 ${price} 點，你現在可以用 ${result.available} 點`);
    const who = String(rental.name || "租戶");
    log(`${who} 鎖定了「${name}」，扣 ${price} 點`);
    await notify(uid, "物品已鎖定", `「${name}」已經鎖定給你，扣了 ${price} 點`, "#profile");
    await notify("admin", "租戶鎖定了物品", `${who} 鎖定了「${name}」，扣了 ${price} 點`);
    return "done";
  }

  return { checkAccount, handleRequest };
}

export function startLocks({ db, fetchInventory, queue, log = console.log, onWatchError = () => {} }) {
  const locks = createLocks({ db, fetchInventory, queue, log });
  const timers = new Map(); // accountId → 等一下要檢查
  const movingAccounts = new Set();
  const lastRequested = new Map(); // 登記 id → 上次處理的 checkRequestedAt
  const handling = new Set();

  function scheduleCheck(accountId, delay = DEBOUNCE_MS) {
    if (!accountId || timers.has(accountId)) return;
    timers.set(accountId, setTimeout(() => {
      timers.delete(accountId);
      queue(() => locks.checkAccount(accountId)).catch((error) => log("檢查物品失敗：", error.message));
    }, delay));
  }

  db.collection("rentalItems").where("status", "==", "moving").onSnapshot((snapshot) => {
    const accounts = new Set();
    snapshot.docs.forEach((document) => {
      const data = document.data();
      accounts.add(String(data.accountId || ""));
      const requested = Number(data.checkRequestedAt) || 0;
      if (lastRequested.get(document.id) !== requested) {
        lastRequested.set(document.id, requested);
        scheduleCheck(String(data.accountId || ""));
      }
    });
    movingAccounts.clear();
    accounts.forEach((id) => movingAccounts.add(id));
  }, (error) => {
    log("鎖定登記監聽失敗：", error.message);
    onWatchError(error);
  });

  setInterval(() => movingAccounts.forEach((id) => scheduleCheck(id, 0)), CHECK_EVERY_MS);

  db.collection("lockRequests").where("status", "==", "pending").onSnapshot((snapshot) => {
    snapshot.docs.forEach((document) => {
      if (handling.has(document.id)) return;
      handling.add(document.id);
      queue(() => locks.handleRequest(document.id))
        .catch((error) => log("處理鎖定申請失敗：", error.message))
        .finally(() => handling.delete(document.id));
    });
  }, (error) => {
    log("鎖定申請監聽失敗：", error.message);
    onWatchError(error);
  });
  return locks;
}
