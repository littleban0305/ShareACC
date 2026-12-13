// ShareACC 網站小助理（交易功能）：訂單邏輯（不直接碰 Steam，方便測試）
// trade-bot.mjs 負責登入 Steam，再把「送報價、讀庫存、取消報價」這些動作傳進來。
//
// 流程：
//   1. 購買訂單（只用點數付款、商品都是從 Steam 庫存上架的）→ 開了自動出貨就自己接單、送出交易報價；
//      沒開的話，管理員在管理頁按「交給小助理出貨」後才送
//   2. 買家在 Steam 接受 → 機器人把訂單改成已完成、扣點數、扣庫存、寫錢包紀錄、通知
//   3. 拒絕／逾時／取消 → 訂單取消，不扣點數
// 做不到的（自訂商品、機器人庫存找不到物品、Steam 出錯）會標成「需要手動處理」，交給管理員。
//
// 賣回（v1.6，sellBacks 集合）：
//   1. 租戶在網站對買過的物品按「賣回」→ 建立 sellBacks/{訂單id}_{第幾項}_{第幾件}
//   2. 小助理檢查（收到滿 7 天、找得到物品）→ 送交易報價向租借帳號要回那件物品
//   3. 對方接受 → 退當初點數價格的 rate%（siteSettings/sellBack，預設 80%）；拒絕／逾時 → 不退

import { isRateLimit } from "./steam-gate.mjs";
import { bestFirst, displayUpdate } from "./stack.mjs";

export { isRateLimit };
export const ACTIVE_STATES = ["sending", "confirming", "sent", "escrow"];

const FAIL_MESSAGES = {
  declined: "你在 Steam 拒絕了交易報價，訂單已取消，沒有扣點數",
  canceled: "交易報價被取消了，訂單已取消，沒有扣點數",
  expired: "交易報價太久沒有接受，已自動收回，訂單已取消，沒有扣點數",
  invalid: "有物品已經不在庫存裡，交易報價失效，訂單已取消，沒有扣點數",
  countered: "交易報價被還價了，機器人不接受還價，訂單已取消，沒有扣點數",
  canceled_2fa: "交易報價沒有通過 Steam 驗證，訂單已取消，沒有扣點數"
};

const SELL_FAIL_MESSAGES = {
  declined: "租借帳號拒絕了賣回的交易報價，沒有退點數，可以再試一次",
  canceled: "賣回的交易報價被取消了，沒有退點數，可以再試一次",
  expired: "賣回的交易報價太久沒有接受，已自動收回，沒有退點數，可以再試一次",
  invalid: "物品已經不在租借帳號裡，交易報價失效，沒有退點數",
  countered: "賣回的交易報價被還價了，機器人不接受還價，沒有退點數",
  canceled_2fa: "賣回的交易報價沒有通過 Steam 驗證，沒有退點數，可以再試一次"
};

export const DEFAULT_SELL_RATE = 80;

// v2.8.19：Steam 限流（HTTP 429）或暫時連不上時，等一下自動再試，不直接轉人工
export const RETRY_DELAYS_MS = [60 * 1000, 3 * 60 * 1000, 10 * 60 * 1000];


// 等一下再試就可能成功的錯誤（限流、Steam 暫時連不上）
export function isTemporary(error) {
  return isRateLimit(error) || Boolean(error?.temporary);
}
// v2.8.28：管理員在租借帳號名冊填了「交易限制到」（tradeLockUntil，毫秒），時間到之前不跟這個帳號交易。
// 每 10 分鐘再看一次（管理員提早清掉日期就早點恢復），時間到了自動送出
export const TRADE_LOCK_RECHECK_MS = 10 * 60 * 1000;

export function lockTimeText(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return `${parts.month} 月 ${parts.day} 日 ${parts.hour}:${parts.minute}`;
}

export const TRADE_HOLD_MS = 7 * 24 * 60 * 60 * 1000; // CS2 交易保護：收到 7 天後才能再交易

const TRADE_URL = /^https:\/\/steamcommunity\.com\/tradeoffer\/new\/?\?/;

export function orderCharge(order) {
  return Number(order.total) || 0;
}

export function shortId(id) {
  return String(id).slice(-6).toUpperCase();
}

export function typeLabel(type) {
  return "購買";
}

// 交易連結 → 對方的 SteamID64
export function partnerSteamId(tradeUrl) {
  try {
    const url = new URL(String(tradeUrl || ""));
    const partner = url.searchParams.get("partner");
    if (!TRADE_URL.test(String(tradeUrl)) || !/^\d{1,10}$/.test(partner || "") || !url.searchParams.get("token")) return "";
    return (76561197960265728n + BigInt(partner)).toString();
  } catch {
    return "";
  }
}

// 有磨損值、貼紙、吊飾、命名牌的是獨一無二的物品，只能送上架時那一件
export function isUniqueListing(listing) {
  const details = listing?.steam?.details || {};
  return Number.isFinite(details.f) || Boolean(details.s?.length) || Boolean(details.k?.length) || Boolean(details.t);
}

function quantities(order) {
  const totals = new Map();
  for (const item of order.items || []) {
    if (!item.listingId) continue;
    totals.set(item.listingId, (totals.get(item.listingId) || 0) + (Number(item.quantity) || 1));
  }
  return totals;
}

// 檢查訂單能不能交給機器人。回傳 null 代表沒問題，不然回傳 { cancel, message }
export function checkOrder(order, listings, { strictPrice }) {
  // v2.6.2 安全檢查：每項價格、數量要是正常的整數，總價要等於加起來的金額（防止有人自己改訂單）
  const items = order.items || [];
  const badItem = items.find((item) => !Number.isInteger(item.price) || item.price < 0
    || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99);
  const sum = items.reduce((total, item) => total + (Number(item.price) || 0) * (Number(item.quantity) || 0), 0);
  if (!items.length || badItem || !Number.isInteger(order.total) || order.total !== sum) {
    return { cancel: false, message: "訂單的價格或數量對不上，可能被改過，需要管理員確認" };
  }
  if (!partnerSteamId(order.tradeUrl)) {
    return { cancel: true, message: "Steam 交易連結格式不正確，請到「設定」重新貼上交易連結後再下單" };
  }
  for (const item of order.items || []) {
    const listing = item.listingId ? listings.get(item.listingId) : null;
    if (!listing) return { cancel: false, message: `找不到商品「${item.name}」，需要管理員手動處理` };
    if (listing.source !== "steam" || !Array.isArray(listing.steam?.assetIds) || !listing.steam.assetIds.length) {
      return { cancel: false, message: `「${item.name}」不是從 Steam 庫存上架的商品，需要管理員手動出貨` };
    }
  }
  if (strictPrice) {
    for (const item of order.items || []) {
      const listing = listings.get(item.listingId);
      if (listing.listed === false || Number(listing.price) !== Number(item.price)) {
        return { cancel: false, message: `「${item.name}」的價格或上架狀態變了，需要管理員確認` };
      }
    }
    for (const [listingId, quantity] of quantities(order)) {
      if ((Number(listings.get(listingId).stock) || 0) < quantity) {
        return { cancel: false, message: `「${listings.get(listingId).name || "商品"}」庫存不夠，需要管理員確認` };
      }
    }
  }
  return null;
}

// 從機器人庫存挑出要送的物品。inventory：[{ assetid, marketHashName }]
// picks 記下每件是哪個商品，交易完成後用來對應買家那邊的新 assetid（賣回要用）
export function pickAssets(order, listings, inventory, reserved = new Set()) {
  const available = new Map(inventory.map((item) => [String(item.assetid), item]));
  const used = new Set(reserved);
  const give = [];
  const picks = [];
  const missing = [];
  for (const [listingId, quantity] of quantities(order)) {
    const listing = listings.get(listingId);
    const picked = [];
    // v2.8.44：同名疊加的商品，先送磨損值最低的那件
    for (const assetId of bestFirst(listing)) {
      if (picked.length >= quantity) break;
      if (available.has(assetId) && !used.has(assetId)) picked.push(assetId);
      used.add(assetId);
    }
    // 武器箱這類一模一樣的物品，上架時那幾件被換掉也沒關係，用同名的補
    if (picked.length < quantity && !isUniqueListing(listing) && listing.steam.marketHashName) {
      for (const item of inventory) {
        if (picked.length >= quantity) break;
        const assetId = String(item.assetid);
        if (item.marketHashName === listing.steam.marketHashName && !used.has(assetId)) {
          picked.push(assetId);
          used.add(assetId);
        }
      }
    }
    if (picked.length < quantity) missing.push(listing.name || listing.steam.marketHashName || listingId);
    give.push(...picked);
    picked.forEach((assetId) => picks.push({ assetId, listingId, marketHashName: available.get(assetId)?.marketHashName || listing.steam.marketHashName || "" }));
  }
  return { give, picks, missing };
}

// 賣回的退點：當初點數價格 × rate%，無條件捨去
export function sellRefund(price, rate) {
  return Math.floor((Number(price) || 0) * Math.min(100, Math.max(0, Number(rate) || 0)) / 100);
}

// 訂單裡第 itemIndex 項第 unit 件送到租借帳號的紀錄
export function deliveredUnit(order, itemIndex, unit) {
  return (order.delivered || []).find((entry) => entry.itemIndex === itemIndex && entry.unit === unit) || null;
}

// 從對方庫存找出要拿回的那件：先找當初的 assetid，找不到再用同名的（物品放進儲存箱再拿出來 assetid 會變）
export function findSellAsset(inventory, { assetId, marketHashName }, reserved = new Set()) {
  const free = inventory.filter((item) => !reserved.has(String(item.assetid)));
  return (assetId && free.find((item) => String(item.assetid) === String(assetId)))
    || (marketHashName && free.find((item) => item.marketHashName === marketHashName && item.tradable !== false))
    || (marketHashName && free.find((item) => item.marketHashName === marketHashName))
    || null;
}

export function createBot({ db, steam, FieldValue, config = {}, now = () => Date.now(), log = () => {} }) {
  const open = new Map(); // 目前未完成的訂單（id → 資料）
  let chain = Promise.resolve();
  const queued = new Set();
  let reconciled = false;
  let stopWatch = null;

  const orders = () => db.collection("orders");
  const sellBacks = () => db.collection("sellBacks");
  const sells = new Map(); // 目前未完成的賣回（id → 資料）
  const autoPurchase = config.autoPurchase !== false;
  const retryDelayMs = config.retryDelayMs ?? 5000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function notify(to, title, body, orderId, link) {
    return db.collection("notifications").add({
      to,
      from: "bot",
      title: String(title).slice(0, 100),
      body: String(body).slice(0, 300),
      link: to === "admin" ? "#admin" : link || "#orders",
      orderId: orderId || "",
      read: false,
      createdAt: now()
    }).catch((error) => log("通知寫入失敗：", error.message));
  }

  function requestInventoryRefresh(docId, steamId) {
    if (!/^\d{17}$/.test(String(steamId || ""))) return Promise.resolve();
    return db.collection("inventoryRequests").doc(docId)
      .set({ steamId: String(steamId), status: "pending", message: "", requestedAt: now() }, { merge: true })
      .catch((error) => log("要求重新讀庫存失敗：", error.message));
  }

  const retryDelays = config.retryDelaysMs || RETRY_DELAYS_MS;
  const retryTimers = new Map();

  function retryDue(bot) {
    return bot?.state === "retry" && Number(bot.retryAt) <= now();
  }

  function eligible(order) {
    if (order.bot) return retryDue(order.bot) && order.status === "processing" && order.botRequested === true;
    if (order.status === "pending" && order.type === "purchase" && autoPurchase) return true;
    return order.status === "processing" && order.botRequested === true;
  }

  // 其他進行中的報價已經佔用的物品和點數
  function reservations(exceptId) {
    const assets = new Set();
    let charge = 0;
    for (const [id, order] of open) {
      if (id === exceptId || !ACTIVE_STATES.includes(order.bot?.state)) continue;
      (order.bot.give || []).forEach((assetId) => assets.add(String(assetId)));
      charge += orderCharge(order);
    }
    return { assets, charge };
  }

  async function readListings(tx, order) {
    const listings = new Map();
    for (const listingId of quantities(order).keys()) {
      const snapshot = await tx.get(db.collection("listings").doc(listingId));
      if (snapshot.exists) listings.set(listingId, snapshot.data());
    }
    return listings;
  }

  // 報價要在 Steam App 手動確認時，推播到你的手機（bot-config.json 的 ntfyTopic，沒填就不送）
  async function pushConfirm(label, names) {
    if (typeof config.pushNotify !== "function") return;
    const list = names.filter(Boolean).join("、").slice(0, 200) || "物品";
    try {
      await config.pushNotify({
        title: "ShareACC：Steam 交易報價等你確認",
        message: `${label}：${list}。打開 Steam App →「確認」，先核對物品和對方帳號，沒問題再按確認。`
      });
    } catch (error) {
      log("手機推播失敗：", error.message);
    }
  }

  function itemNames(order) {
    return (order.items || []).map((item) => (Number(item.quantity) > 1 ? `${item.name} ×${item.quantity}` : item.name));
  }

  async function markManual(id, order, message) {
    await orders().doc(id).update({ bot: { state: "manual", message, updatedAt: now() } });
    await notify("admin", "訂單需要手動處理", `${typeLabel(order.type)}訂單 #${shortId(id)}：${message}`, id);
    log(`訂單 ${shortId(id)} 需要手動處理：${message}`);
  }

  // v2.8.19：使用者那邊只收到「已取消、沒有扣點數」，原因只給管理員看
  async function cancelOrder(id, order, state, message) {
    const time = now();
    await orders().doc(id).update({ status: "cancelled", bot: { state, message, updatedAt: time }, updatedAt: time });
    await notify(order.uid, "訂單已取消", `你的${typeLabel(order.type)}訂單 #${shortId(id)} 已取消，沒有扣點數`, id);
    await notify("admin", "訂單已取消", `${typeLabel(order.type)}訂單 #${shortId(id)}：${message}`, id);
    log(`訂單 ${shortId(id)} 取消：${message}`);
  }

  function offerMessage(id, order) {
    return `ShareACC ${typeLabel(order.type)}訂單 #${shortId(id)}`;
  }

  // 時間到了就排進處理隊伍（小助理重開也會從 Firestore 的 retryAt 接著等）
  function scheduleRetry(key, bot, run) {
    if (bot?.state !== "retry") return;
    clearTimeout(retryTimers.get(key));
    retryTimers.set(key, setTimeout(() => {
      retryTimers.delete(key);
      run();
    }, Math.max(0, Number(bot.retryAt) - now() + 1)));
  }

  function considerOrder(id, order) {
    if (eligible(order)) {
      if (steam.ready() && reconciled) enqueue(id);
    } else if (order.bot?.state === "retry" && order.status === "processing") {
      // 計時器偶爾會早一點點醒來：還沒到時間就再等一次
      scheduleRetry(id, order.bot, () => {
        const latest = open.get(id);
        if (latest) considerOrder(id, latest);
      });
    }
  }

  // v2.8.28：租借帳號的交易限制到什麼時候（名冊沒填或已過就是 0）
  async function tradeLockUntil(partner) {
    if (!/^\d{17}$/.test(String(partner || ""))) return 0;
    const snapshot = await db.collection("rentalAccounts").where("steamId", "==", String(partner)).get();
    const until = Math.max(0, ...snapshot.docs.map((document) => Number(document.data().tradeLockUntil) || 0));
    return until > now() ? until : 0;
  }

  // 交易限制還沒到：不碰 Steam、不算失敗、不扣點數，維持處理中，時間到（或最多 10 分鐘後再看一次）自動接著送
  async function waitForLock(reference, bot, until, label) {
    const time = now();
    const retryAt = Math.min(until, time + TRADE_LOCK_RECHECK_MS);
    const next = { ...bot, state: "retry", retryAt, lockedUntil: until, message: `租借帳號交易限制到 ${lockTimeText(until)}，到時小助理會自動送出`, updatedAt: time };
    await reference.update({ bot: next });
    if (Number(bot.lockedUntil) !== until) log(`${label} 等租借帳號交易限制（到 ${lockTimeText(until)}）`);
    return next;
  }

  // Steam 限流：等 1、3、10 分鐘各再試一次，都不行才交給管理員
  async function retryOrderLater(id, order, attempts, error) {
    if (attempts >= retryDelays.length) {
      await markManual(id, order, `Steam 一直限流或連不上，自動重試 ${attempts} 次都沒成功（${error.message}）。如果一直這樣，可能是租借帳號目前不能交易（例如 Steam 手機驗證器開不到 15 天）：用主帳號在 Steam App 手動發一次交易給租借帳號看看，能發了再按「重新交給小助理」`);
      return;
    }
    const delay = retryDelays[attempts];
    const time = now();
    await orders().doc(id).update({ bot: { state: "retry", attempts: attempts + 1, retryAt: time + delay, message: `Steam 暫時忙線（${error.message}），約 ${Math.max(1, Math.round(delay / 60000))} 分鐘後自動再送（第 ${attempts + 1} 次重試）`, updatedAt: time } });
    log(`訂單 ${shortId(id)} Steam 忙線，${Math.round(delay / 1000)} 秒後重試：${error.message}`);
  }

  // ---------- 接單、送報價 ----------

  async function processOrder(id) {
    const reference = orders().doc(id);
    const claim = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) return null;
      const order = { id, ...snapshot.data() };
      if (!eligible(order)) return null;
      const listings = await readListings(tx, order);
      const wallet = await tx.get(db.collection("wallets").doc(order.uid));
      const balance = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
      const problem = checkOrder(order, listings, { strictPrice: order.status === "pending" });
      const time = now();
      if (problem) return { order, problem };
      const charge = orderCharge(order);
      const available = balance - reservations(id).charge;
      if (available < charge) {
        return { order, problem: { cancel: order.status === "pending", message: `點數不夠喔，需要 ${charge.toLocaleString()} 點，可用 ${Math.max(0, available).toLocaleString()} 點` } };
      }
      const attempts = order.bot?.state === "retry" ? Number(order.bot.attempts) || 0 : 0;
      tx.update(reference, { status: "processing", botRequested: true, bot: { state: "sending", attempts, message: "", updatedAt: time }, updatedAt: time });
      return { order, listings, attempts, lockedUntil: order.bot?.state === "retry" ? Number(order.bot.lockedUntil) || 0 : 0 };
    });
    if (!claim) return;
    const { order } = claim;
    if (claim.problem) {
      if (claim.problem.cancel) await cancelOrder(id, order, "failed", claim.problem.message);
      else await markManual(id, order, claim.problem.message);
      return;
    }
    open.set(id, { ...order, status: "processing", bot: { state: "sending" } });
    const attempts = claim.attempts || 0;
    const message = offerMessage(id, order);

    // v2.8.28：租借帳號還在交易限制期間就先等，連 Steam 都不碰
    let lockUntil = 0;
    try {
      lockUntil = await tradeLockUntil(partnerSteamId(order.tradeUrl));
    } catch (error) {
      log(`讀不到租借帳號的交易限制（訂單 ${shortId(id)}）：`, error.message);
    }
    if (lockUntil) {
      const bot = await waitForLock(reference, { attempts, lockedUntil: claim.lockedUntil }, lockUntil, `訂單 ${shortId(id)}`);
      open.set(id, { ...order, status: "processing", botRequested: true, bot });
      considerOrder(id, open.get(id));
      return;
    }

    // 送之前先確認上一次（重試、或管理員按「重新交給小助理」）是不是其實已經送出了，絕不送兩次同樣的東西
    let result = null;
    let give;
    if (steam.findSentOffer) {
      try {
        const existing = await steam.findSentOffer({ message, partner: partnerSteamId(order.tradeUrl), since: Number(order.createdAt) || 0 });
        if (existing) {
          const picked = pickAssets(order, claim.listings, existing.give.map((assetid) => ({ assetid, marketHashName: existing.names?.[assetid] || "" })));
          give = existing.give;
          claim.picks = picked.picks;
          result = { offerId: existing.offerId, state: existing.state === "accepted" ? "sent" : existing.state, adoptedAccepted: existing.state === "accepted", message: existing.state === "confirming" ? "請到 Steam App 的「確認」按確認這筆交易報價" : "" };
          log(`訂單 ${shortId(id)} 上一次其實已經送出報價 ${existing.offerId}，沿用它`);
        }
      } catch (error) {
        if (isTemporary(error)) await retryOrderLater(id, order, attempts, error);
        else await markManual(id, order, `沒辦法確認上一次的報價有沒有送出（${error.message}）。請先到機器人的 Steam「已送出的交易報價」看有沒有這筆，沒有再按「重新交給小助理」`);
        return;
      }
    }

    const receive = [];
    if (!result) {
      try {
        const inventory = await steam.getInventory();
        const picked = pickAssets(order, claim.listings, inventory, reservations(id).assets);
        if (picked.missing.length) {
          await markManual(id, order, `機器人庫存裡找不到：${picked.missing.join("、")}（可能已經送出去，或還沒放進機器人帳號）`);
          return;
        }
        give = picked.give;
        claim.picks = picked.picks;
      } catch (error) {
        if (isTemporary(error)) await retryOrderLater(id, order, attempts, error);
        else await markManual(id, order, `讀不到機器人的 Steam 庫存：${error.message}`);
        return;
      }

      try {
        result = await steam.sendOffer({ tradeUrl: order.tradeUrl, give, receive, message });
      } catch (error) {
        if (error.userFault) await cancelOrder(id, order, "failed", error.message);
        else if (error.partnerRestricted) await markManual(id, order, error.message); // 對方不能交易：不重試，直接講清楚
        else if (isTemporary(error)) await retryOrderLater(id, order, attempts, error);
        else await markManual(id, order, `送出交易報價失敗：${error.message}`);
        return;
      }
    }

    const time = now();
    const bot = { state: result.state, offerId: String(result.offerId), give, picks: claim.picks || [], receive, message: result.message || "", sentAt: time, updatedAt: time };
    await reference.update({ bot });
    open.set(id, { ...order, status: "processing", bot });
    log(`訂單 ${shortId(id)} 已送出報價 ${result.offerId}（${result.state}）`);
    if (result.adoptedAccepted) await onOfferChanged(result.offerId, "accepted");
    if (result.state === "confirming") {
      await notify("admin", "交易報價等你確認", `${typeLabel(order.type)}訂單 #${shortId(id)}：${result.message || "請到 Steam App 確認交易報價"}`, id);
      await pushConfirm(`${typeLabel(order.type)}訂單 #${shortId(id)}（送給 ${order.buyerName || "買家"}）`, itemNames(order));
    }

    // 送出途中管理員剛好取消了訂單，就把報價收回
    const fresh = await reference.get();
    if (fresh.exists && fresh.data().status === "cancelled") await withdraw(id, fresh.data());
  }

  function enqueue(id) {
    if (queued.has(id)) return;
    queued.add(id);
    chain = chain.then(async () => {
      queued.delete(id);
      if (!steam.ready()) return;
      try {
        await processOrder(id);
      } catch (error) {
        log(`處理訂單 ${shortId(id)} 時出錯：`, error.message);
      }
    });
  }

  // ---------- 報價狀態改變 ----------

  async function complete(id, offerId) {
    const reference = orders().doc(id);
    const done = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) return null;
      const order = { id, ...snapshot.data() };
      if (order.bot?.offerId !== String(offerId) || order.bot?.state === "accepted" || order.status === "completed") return null;
      const totals = quantities(order);
      const listingRefs = [...totals.keys()].map((listingId) => db.collection("listings").doc(listingId));
      const listingSnapshots = [];
      for (const listingRef of listingRefs) listingSnapshots.push(await tx.get(listingRef));
      const walletRef = db.collection("wallets").doc(order.uid);
      const wallet = await tx.get(walletRef);
      const balance = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
      const charge = orderCharge(order);
      const time = now();
      const give = (order.bot.give || []).map(String);
      listingSnapshots.forEach((listingSnapshot, index) => {
        if (!listingSnapshot.exists) return;
        const stock = Number(listingSnapshot.data().stock) || 0;
        const update = { stock: Math.max(0, stock - totals.get(listingRefs[index].id)), updatedAt: time };
        if (give.length) update["steam.assetIds"] = FieldValue.arrayRemove(...give);
        // v2.8.44：賣掉的那幾件從 copies 拿掉，商店改顯示剩下磨損值最低的那件
        const listingData = listingSnapshot.data();
        const sold = new Set(give);
        const copies = listingData.steam?.copies;
        if (copies && typeof copies === "object") give.filter((assetId) => assetId in copies).forEach((assetId) => { update[`steam.copies.${assetId}`] = FieldValue.delete(); });
        Object.assign(update, displayUpdate(listingData, (listingData.steam?.assetIds || []).map(String).filter((assetId) => !sold.has(assetId))));
        tx.update(listingRefs[index], update);
      });
      if (charge > 0) {
        tx.set(walletRef, { balance: balance - charge, updatedAt: time }, { merge: true });
        tx.set(db.collection("walletTransactions").doc(), {
          uid: order.uid,
          amount: -charge,
          balanceAfter: balance - charge,
          type: order.type,
          refId: id,
          note: `${typeLabel(order.type)}訂單 #${shortId(id)}`,
          createdAt: time
        });
      }
      tx.update(reference, { status: "completed", bot: { ...order.bot, state: "accepted", message: "", updatedAt: time }, updatedAt: time });
      return { order, short: balance < charge, time };
    });
    if (!done) return;
    const { order } = done;
    await recordDelivered(id, order, done.time);
    open.delete(id);
    log(`訂單 ${shortId(id)} 完成`);
    await notify(order.uid, "訂單已完成", `你的${typeLabel(order.type)}訂單 #${shortId(id)} 已經在 Steam 交易完成`, id);
    if (done.short) await notify("admin", "買家點數變成負的", `${typeLabel(order.type)}訂單 #${shortId(id)} 交易完成時買家點數不夠，餘額已經變成負的`, id);
    await requestInventoryRefresh("admin", steam.steamId());
    await requestInventoryRefresh(order.uid, partnerSteamId(order.tradeUrl));
  }

  // 記下每件物品送到租借帳號後的新 assetid 和收到的時間，賣回時用來找物品、算交易保護
  async function recordDelivered(id, order, receivedAt) {
    let exchange = [];
    if (steam.getExchange) {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          exchange = await steam.getExchange(order.bot.offerId);
          if (exchange.length && exchange.every((item) => item.newAssetId)) break;
        } catch (error) {
          log(`讀取訂單 ${shortId(id)} 的交易明細失敗（第 ${attempt} 次）：`, error.message);
        }
        if (attempt < 3) await sleep(retryDelayMs * attempt);
      }
    }
    const byOld = new Map(exchange.map((item) => [String(item.assetid), item]));
    const picks = [...(order.bot?.picks || [])];
    const delivered = [];
    (order.items || []).forEach((item, itemIndex) => {
      const quantity = Number(item.quantity) || 1;
      for (let unit = 0; unit < quantity; unit += 1) {
        const index = picks.findIndex((pick) => pick.listingId === item.listingId);
        const pick = index >= 0 ? picks.splice(index, 1)[0] : null;
        const sent = pick ? byOld.get(String(pick.assetId)) : null;
        delivered.push({ itemIndex, unit, assetId: String(sent?.newAssetId || ""), marketHashName: String(sent?.marketHashName || pick?.marketHashName || ""), receivedAt });
      }
    });
    try {
      await orders().doc(id).update({ delivered });
    } catch (error) {
      log(`記錄訂單 ${shortId(id)} 的物品失敗：`, error.message);
    }
  }

  async function fail(id, offerId, state) {
    const reference = orders().doc(id);
    const message = FAIL_MESSAGES[state] || FAIL_MESSAGES.canceled;
    const result = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) return null;
      const order = { id, ...snapshot.data() };
      if (order.bot?.offerId !== String(offerId) || !ACTIVE_STATES.includes(order.bot?.state)) return null;
      const time = now();
      const update = { bot: { ...order.bot, state, message, updatedAt: time } };
      if (order.status === "processing") Object.assign(update, { status: "cancelled", updatedAt: time });
      tx.update(reference, update);
      return order;
    });
    if (!result) return;
    open.delete(id);
    log(`訂單 ${shortId(id)} 報價 ${state}`);
    if (result.status === "processing") {
      await notify(result.uid, "訂單已取消", `你的${typeLabel(result.type)}訂單 #${shortId(id)} 已取消，沒有扣點數`, id);
      await notify("admin", "訂單已取消", `${typeLabel(result.type)}訂單 #${shortId(id)}：${message}`, id);
    }
  }

  async function onOfferChanged(offerId, state) {
    const snapshot = await orders().where("bot.offerId", "==", String(offerId)).limit(1).get();
    if (snapshot.empty) return onSellOfferChanged(offerId, state);
    const doc = snapshot.docs[0];
    const order = doc.data();
    if (state === "accepted") return complete(doc.id, offerId);
    if (FAIL_MESSAGES[state]) return fail(doc.id, offerId, state);
    if (["sent", "confirming", "escrow"].includes(state) && order.bot?.state !== state && ACTIVE_STATES.includes(order.bot?.state)) {
      const message = state === "escrow" ? "Steam 暫留這筆交易，暫留結束後物品會自動送到" : "";
      await doc.ref.update({ "bot.state": state, "bot.message": message, "bot.updatedAt": now() });
      if (state === "escrow") await notify("admin", "交易被 Steam 暫留", `${typeLabel(order.type)}訂單 #${shortId(doc.id)}：${message}`, doc.id);
    }
  }

  // 管理員取消了已經送出報價的訂單 → 收回報價
  async function withdraw(id, order) {
    if (!order?.bot?.offerId || !ACTIVE_STATES.includes(order.bot.state)) return;
    try {
      await steam.cancelOffer(order.bot.offerId);
    } catch (error) {
      log(`收回報價 ${order.bot.offerId} 失敗：`, error.message);
    }
    await orders().doc(id).update({ "bot.state": "canceled", "bot.message": "管理員取消了訂單，交易報價已經收回", "bot.updatedAt": now() });
    open.delete(id);
    log(`訂單 ${shortId(id)} 被取消，已收回報價`);
  }

  async function onClosed(id) {
    const snapshot = await orders().doc(id).get();
    if (!snapshot.exists) return;
    const order = snapshot.data();
    if (order.status === "cancelled") await withdraw(id, order);
  }

  // ---------- 賣回 ----------

  function sellEligible(sell) {
    if (sell.status === "processing") return retryDue(sell.bot);
    return sell.status === "pending" && !sell.bot;
  }

  function considerSell(id, sell) {
    if (sellEligible(sell)) {
      if (steam.ready() && reconciled) enqueueSell(id);
    } else if (sell.status === "processing" && sell.bot?.state === "retry") {
      scheduleRetry(`sell:${id}`, sell.bot, () => {
        const latest = sells.get(id);
        if (latest) considerSell(id, latest);
      });
    }
  }

  async function retrySellLater(id, sell, attempts, error) {
    if (attempts >= retryDelays.length) {
      await cancelSell(id, sell, "failed", `Steam 一直限流或連不上，自動重試 ${attempts} 次都沒成功（${error.message}）`, { notifyAdmin: true });
      return;
    }
    const delay = retryDelays[attempts];
    const time = now();
    await sellBacks().doc(id).update({ bot: { ...sell.bot, state: "retry", attempts: attempts + 1, retryAt: time + delay, message: `Steam 暫時忙線（${error.message}），約 ${Math.max(1, Math.round(delay / 60000))} 分鐘後自動再送`, updatedAt: time } });
    sells.set(id, { ...sell, bot: { ...sell.bot, state: "retry", attempts: attempts + 1, retryAt: time + delay } });
    log(`${sellLabel({ id })} Steam 忙線，${Math.round(delay / 1000)} 秒後重試：${error.message}`);
  }

  function sellLabel(sell) {
    return `賣回 #${shortId(sell.id)}`;
  }

  async function sellRate() {
    try {
      const snapshot = await db.collection("siteSettings").doc("sellBack").get();
      const rate = snapshot.exists ? Number(snapshot.data().rate) : NaN;
      return Number.isInteger(rate) && rate >= 0 && rate <= 100 ? rate : DEFAULT_SELL_RATE;
    } catch {
      return DEFAULT_SELL_RATE;
    }
  }

  async function cancelSell(id, sell, state, message, { notifyAdmin = false } = {}) {
    const time = now();
    // notifyAdmin = 小助理或 Steam 的問題：使用者只看到「沒有完成」，原因只給管理員（bot.internal）
    await sellBacks().doc(id).update({ status: "cancelled", bot: { ...(sell.bot || {}), state, message, internal: Boolean(notifyAdmin), updatedAt: time }, updatedAt: time });
    await notify(sell.uid, "賣回沒有完成", notifyAdmin ? `${sell.bot?.name || "物品"}：賣回沒有完成，沒有扣任何東西，可以再試一次` : `${sell.bot?.name || "物品"}：${message}`, id, "#orders");
    if (notifyAdmin) await notify("admin", "賣回沒有完成", `${sellLabel({ id })}：${message}`, id);
    sells.delete(id);
    log(`${sellLabel({ id })} 取消：${message}`);
  }

  async function processSell(id) {
    const reference = sellBacks().doc(id);
    const rate = await sellRate();
    const claim = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) return null;
      const sell = { id, ...snapshot.data() };
      if (!sellEligible(sell)) return null;
      const orderSnapshot = await tx.get(orders().doc(String(sell.orderId)));
      const order = orderSnapshot.exists ? orderSnapshot.data() : null;
      const item = order?.items?.[sell.itemIndex];
      const time = now();
      const problem = (message) => ({ sell, problem: message, name: String(item?.name || "物品") });
      if (!order || order.uid !== sell.uid || order.type !== "purchase" || order.status !== "completed" || !item) return problem("找不到這件物品的購買紀錄");
      if (!(sell.unit >= 0 && sell.unit < (Number(item.quantity) || 1))) return problem("找不到這件物品的購買紀錄");
      const price = Number(item.price);
      if (!item.listingId || !Number.isInteger(price) || price <= 0) return problem(`「${item.name}」沒有網站商店的點數價格，不能賣回`);
      if (!partnerSteamId(order.tradeUrl)) return problem("這筆訂單沒有有效的 Steam 交易連結，不知道要跟哪個帳號拿回物品");
      const delivered = deliveredUnit(order, sell.itemIndex, sell.unit);
      const receivedAt = Number(delivered?.receivedAt || order.updatedAt || order.createdAt) || 0;
      const wait = receivedAt + TRADE_HOLD_MS - time;
      if (wait > 0) return problem(`Steam 交易保護：收到 7 天後才能賣回，還要等 ${Math.ceil(wait / 86400000)} 天`);
      let marketHashName = delivered?.marketHashName || "";
      if (!marketHashName) {
        const listing = await tx.get(db.collection("listings").doc(item.listingId));
        marketHashName = listing.exists ? String(listing.data().steam?.marketHashName || "") : "";
      }
      const attempts = sell.bot?.state === "retry" ? Number(sell.bot.attempts) || 0 : 0;
      const bot = { state: "sending", attempts, name: String(item.name || "物品"), price, rate, refund: sellRefund(price, rate), message: "", updatedAt: time };
      tx.update(reference, { status: "processing", bot, updatedAt: time });
      return { lockedUntil: sell.bot?.state === "retry" ? Number(sell.bot.lockedUntil) || 0 : 0, sell: { ...sell, status: "processing", bot }, order, target: { assetId: String(delivered?.assetId || ""), marketHashName } };
    });
    if (!claim) return;
    const { sell } = claim;
    if (claim.problem) {
      await cancelSell(id, { ...sell, bot: { name: claim.name } }, "failed", claim.problem);
      return;
    }
    sells.set(id, sell);

    const reserved = new Set();
    for (const [otherId, other] of sells) {
      if (otherId !== id && ACTIVE_STATES.includes(other.bot?.state)) (other.bot.receive || []).forEach((assetId) => reserved.add(String(assetId)));
    }
    // v2.8.7 安全檢查：管理員登記放進租借帳號的物品（等著被鎖定或已經鎖定）不是這筆訂單買的，
    // 用名稱找替代品時不能拿它們來賣回（不然把自己買的藏進儲存箱，就能拿別的同名物品換點數）
    try {
      const registered = await db.collection("rentalItems").get();
      registered.docs.forEach((document) => {
        const registeredAsset = String(document.data().assetId || "");
        if (registeredAsset && registeredAsset !== String(claim.target.assetId || "")) reserved.add(registeredAsset);
      });
    } catch (error) {
      log(`讀不到鎖定登記（${sellLabel({ id })}）：`, error.message);
      await cancelSell(id, sell, "failed", "暫時沒辦法確認物品，請稍後再試一次");
      return;
    }
    const attempts = Number(sell.bot.attempts) || 0;
    const offerText = `ShareACC ${sellLabel({ id })}：${sell.bot.name}`;
    const partner = partnerSteamId(claim.order.tradeUrl);
    // v2.8.28：租借帳號還在交易限制期間就先等
    let lockUntil = 0;
    try {
      lockUntil = await tradeLockUntil(partner);
    } catch (error) {
      log(`讀不到租借帳號的交易限制（${sellLabel({ id })}）：`, error.message);
    }
    if (lockUntil) {
      const bot = await waitForLock(reference, { ...sell.bot, lockedUntil: claim.lockedUntil }, lockUntil, sellLabel({ id }));
      sells.set(id, { ...sell, bot });
      considerSell(id, sells.get(id));
      return;
    }
    let assetId = claim.target.assetId;
    let result = null;
    if (steam.findSentOffer) {
      try {
        const existing = await steam.findSentOffer({ message: offerText, partner, since: Number(sell.createdAt) || 0 });
        if (existing) {
          assetId = String(existing.receive?.[0] || assetId);
          result = { offerId: existing.offerId, state: existing.state === "accepted" ? "sent" : existing.state, adoptedAccepted: existing.state === "accepted", message: "" };
          log(`${sellLabel({ id })} 上一次其實已經送出報價 ${existing.offerId}，沿用它`);
        }
      } catch (error) {
        if (isTemporary(error)) await retrySellLater(id, sell, attempts, error);
        else await cancelSell(id, sell, "failed", `沒辦法確認上一次的報價有沒有送出（${error.message}），請到機器人的 Steam 看「已送出的交易報價」`, { notifyAdmin: true });
        return;
      }
    }

    if (!result) {
      let inventory = null;
      try {
        inventory = await steam.getPartnerInventory(partner);
      } catch (error) {
        if (isTemporary(error)) {
          await retrySellLater(id, sell, attempts, error);
          return;
        }
        log(`讀不到租借帳號的庫存（${sellLabel({ id })}）：`, error.message);
      }
      if (inventory) {
        const found = findSellAsset(inventory, claim.target, reserved);
        if (!found) {
          await cancelSell(id, sell, "failed", `租借帳號的 Steam 庫存裡找不到「${sell.bot.name}」，可能已經賣掉、換掉或放進儲存箱了`);
          return;
        }
        if (found.tradable === false) {
          await cancelSell(id, sell, "failed", `「${sell.bot.name}」在 Steam 上暫時不能交易（交易保護或冷卻中），過幾天再試一次`);
          return;
        }
        assetId = String(found.assetid);
      } else if (!assetId) {
        await cancelSell(id, sell, "failed", "讀不到租借帳號的 Steam 庫存，請把庫存設成公開後再試一次");
        return;
      }

      try {
        result = await steam.sendOffer({ tradeUrl: claim.order.tradeUrl, give: [], receive: [assetId], message: offerText });
      } catch (error) {
        if (error.partnerRestricted) await cancelSell(id, sell, "failed", `租借帳號現在不能交易，賣回送不出去。Steam 說：「${error.steamMessage || ""}」（常見原因：手機驗證器開不到 15 天、最近改密碼或換裝置登入）。請到「管理 → 租借帳號」幫這個帳號填「交易限制到」`, { notifyAdmin: true });
        else if (!error.userFault && isTemporary(error)) await retrySellLater(id, sell, attempts, error);
        else await cancelSell(id, sell, "failed", `送出交易報價失敗：${error.message}`, { notifyAdmin: !error.userFault });
        return;
      }
    }

    const time = now();
    const bot = { ...sell.bot, state: result.state, offerId: String(result.offerId), receive: [assetId], message: result.message || "", sentAt: time, updatedAt: time };
    await reference.update({ bot });
    sells.set(id, { ...sell, bot });
    log(`${sellLabel({ id })} 已送出報價 ${result.offerId}（${result.state}）`);
    if (result.adoptedAccepted) await onOfferChanged(result.offerId, "accepted");
    if (result.state === "confirming") {
      await notify("admin", "交易報價等你確認", `${sellLabel({ id })}：${result.message || "請到 Steam App 確認交易報價"}`, id);
      await pushConfirm(`${sellLabel({ id })}（向租借帳號拿回）`, [sell.bot.name]);
    } else {
      await notify(sell.uid, "賣回報價已送出", `${bot.name}：請用租借帳號到 Steam 接受交易報價，接受後退 ${bot.refund.toLocaleString()} 點`, id, "#orders");
    }
    const fresh = await reference.get();
    if (fresh.exists && fresh.data().status === "cancelled") await withdrawSell(id, fresh.data());
  }

  function enqueueSell(id) {
    const key = `sell:${id}`;
    if (queued.has(key)) return;
    queued.add(key);
    chain = chain.then(async () => {
      queued.delete(key);
      if (!steam.ready()) return;
      try {
        await processSell(id);
      } catch (error) {
        log(`處理${sellLabel({ id })}時出錯：`, error.message);
      }
    });
  }

  async function completeSell(id, offerId) {
    const reference = sellBacks().doc(id);
    const done = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) return null;
      const sell = { id, ...snapshot.data() };
      if (sell.bot?.offerId !== String(offerId) || sell.bot?.state === "accepted" || sell.status === "completed") return null;
      const walletRef = db.collection("wallets").doc(sell.uid);
      const wallet = await tx.get(walletRef);
      const balance = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
      const refund = Number(sell.bot.refund) || 0;
      const time = now();
      if (refund > 0) {
        tx.set(walletRef, { balance: balance + refund, updatedAt: time }, { merge: true });
        tx.set(db.collection("walletTransactions").doc(), {
          uid: sell.uid,
          amount: refund,
          balanceAfter: balance + refund,
          type: "sellback",
          refId: id,
          note: `賣回「${String(sell.bot.name || "物品").slice(0, 80)}」`,
          createdAt: time
        });
      }
      tx.update(reference, { status: "completed", bot: { ...sell.bot, state: "accepted", message: "", updatedAt: time }, updatedAt: time });
      return sell;
    });
    if (!done) return;
    sells.delete(id);
    const refund = (Number(done.bot.refund) || 0).toLocaleString();
    log(`${sellLabel({ id })} 完成，退 ${refund} 點`);
    await notify(done.uid, "賣回完成", `${done.bot.name} 已經收回，退給你 ${refund} 點`, id, "#orders");
    await notify("admin", "租戶賣回物品", `${done.bot.name} 已經回到機器人庫存，退了 ${refund} 點（${sellLabel({ id })}）`, id);
    await requestInventoryRefresh("admin", steam.steamId());
  }

  async function failSell(id, offerId, state) {
    const reference = sellBacks().doc(id);
    const message = SELL_FAIL_MESSAGES[state] || SELL_FAIL_MESSAGES.canceled;
    const result = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists) return null;
      const sell = { id, ...snapshot.data() };
      if (sell.bot?.offerId !== String(offerId) || !ACTIVE_STATES.includes(sell.bot?.state)) return null;
      const time = now();
      const update = { bot: { ...sell.bot, state, message, updatedAt: time } };
      if (sell.status === "processing") Object.assign(update, { status: "cancelled", updatedAt: time });
      tx.update(reference, update);
      return sell;
    });
    if (!result) return;
    sells.delete(id);
    log(`${sellLabel({ id })} 報價 ${state}`);
    if (result.status === "processing") await notify(result.uid, "賣回沒有完成", `${result.bot.name}：${message}`, id, "#orders");
  }

  async function onSellOfferChanged(offerId, state) {
    const snapshot = await sellBacks().where("bot.offerId", "==", String(offerId)).limit(1).get();
    if (snapshot.empty) return;
    const doc = snapshot.docs[0];
    const sell = doc.data();
    if (state === "accepted") return completeSell(doc.id, offerId);
    if (SELL_FAIL_MESSAGES[state]) return failSell(doc.id, offerId, state);
    if (["sent", "confirming", "escrow"].includes(state) && sell.bot?.state !== state && ACTIVE_STATES.includes(sell.bot?.state)) {
      const message = state === "escrow" ? "Steam 暫留這筆交易，暫留結束後才會退點數" : "";
      await doc.ref.update({ "bot.state": state, "bot.message": message, "bot.updatedAt": now() });
    }
  }

  // 租戶或管理員取消了已經送出報價的賣回 → 收回報價
  async function withdrawSell(id, sell) {
    if (!sell?.bot?.offerId || !ACTIVE_STATES.includes(sell.bot.state)) return;
    try {
      await steam.cancelOffer(sell.bot.offerId);
    } catch (error) {
      log(`收回報價 ${sell.bot.offerId} 失敗：`, error.message);
    }
    await sellBacks().doc(id).update({ "bot.state": "canceled", "bot.message": "賣回已取消，交易報價已經收回", "bot.updatedAt": now() });
    sells.delete(id);
    log(`${sellLabel({ id })} 被取消，已收回報價`);
  }

  async function onSellClosed(id) {
    const snapshot = await sellBacks().doc(id).get();
    if (!snapshot.exists) return;
    const sell = snapshot.data();
    if (sell.status === "cancelled") await withdrawSell(id, sell);
  }

  async function reconcileSells() {
    const snapshot = await sellBacks().where("bot.state", "in", ACTIVE_STATES).get();
    for (const doc of snapshot.docs) {
      const sell = { id: doc.id, ...doc.data() };
      try {
        if (sell.bot.state === "sending" || !sell.bot.offerId) {
          const message = "小助理送出報價時中斷了，請管理員到機器人的 Steam 確認有沒有送出，再取消這筆賣回";
          await doc.ref.update({ "bot.state": "manual", "bot.message": message, "bot.updatedAt": now() });
          await notify("admin", "賣回需要手動處理", `${sellLabel(sell)}：${message}`, doc.id);
          continue;
        }
        const state = await steam.getOfferState(sell.bot.offerId);
        if (sell.status === "cancelled" && ["sent", "confirming", "escrow"].includes(state)) await withdrawSell(doc.id, sell);
        else await onSellOfferChanged(sell.bot.offerId, state);
      } catch (error) {
        log(`核對${sellLabel(sell)}失敗：`, error.message);
      }
    }
  }

  // ---------- 啟動、監聽 ----------

  // 機器人離線期間報價可能已經被接受／拒絕，上線時對一次
  async function reconcile() {
    const snapshot = await orders().where("bot.state", "in", ACTIVE_STATES).get();
    for (const doc of snapshot.docs) {
      const order = doc.data();
      try {
        if (order.bot.state === "sending" || !order.bot.offerId) {
          await markManual(doc.id, order, "機器人送出報價時中斷了，請到機器人的 Steam 確認有沒有送出，再決定重送或手動處理");
          continue;
        }
        const state = await steam.getOfferState(order.bot.offerId);
        if (order.status === "cancelled" && ["sent", "confirming", "escrow"].includes(state)) await withdraw(doc.id, order);
        else await onOfferChanged(order.bot.offerId, state);
      } catch (error) {
        log(`核對訂單 ${shortId(doc.id)} 失敗：`, error.message);
      }
    }
  }

  function scan() {
    for (const [id, order] of open) considerOrder(id, order);
    for (const [id, sell] of sells) considerSell(id, sell);
  }

  async function onSteamReady() {
    if (!reconciled) {
      reconciled = true;
      chain = chain.then(() => reconcile().catch((error) => log("核對報價失敗：", error.message)))
        .then(() => reconcileSells().catch((error) => log("核對賣回報價失敗：", error.message)));
    }
    scan();
    return chain;
  }

  function watch() {
    stopWatch = orders().where("status", "in", ["pending", "processing"]).onSnapshot((snapshot) => {
      snapshot.docChanges().forEach((change) => {
        const id = change.doc.id;
        if (change.type === "removed") {
          open.delete(id);
          chain = chain.then(() => onClosed(id).catch((error) => log(`處理取消 ${shortId(id)} 失敗：`, error.message)));
          return;
        }
        const order = { id, ...change.doc.data() };
        open.set(id, order);
        considerOrder(id, order);
      });
    }, (error) => {
      log("監聽訂單失敗：", error.message);
      config.onWatchError?.(error);
    });
    const stopOrders = stopWatch;
    const stopSells = sellBacks().where("status", "in", ["pending", "processing"]).onSnapshot((snapshot) => {
      snapshot.docChanges().forEach((change) => {
        const id = change.doc.id;
        if (change.type === "removed") {
          sells.delete(id);
          chain = chain.then(() => onSellClosed(id).catch((error) => log(`處理取消${sellLabel({ id })}失敗：`, error.message)));
          return;
        }
        const sell = { id, ...change.doc.data() };
        sells.set(id, sell);
        considerSell(id, sell);
      });
    }, (error) => {
      log("監聽賣回失敗：", error.message);
      config.onWatchError?.(error);
    });
    stopWatch = () => {
      stopOrders?.();
      stopSells?.();
    };
    return stopWatch;
  }

  // 別人送給機器人的報價：管理員帳號送來補貨（機器人不用給東西）就收，其他一律拒絕
  function decideIncoming({ partner, giving, receiving }) {
    const owners = (config.ownerSteamIds || []).map(String);
    if (owners.includes(String(partner)) && giving === 0 && receiving > 0) return "accept";
    return config.declineUnknownOffers === false ? "ignore" : "decline";
  }

  function stats() {
    const active = [...open.values(), ...sells.values()].filter((item) => ACTIVE_STATES.includes(item.bot?.state)).length;
    return { active, open: open.size + sells.size };
  }

  return { watch, onSteamReady, onOfferChanged, decideIncoming, requestInventoryRefresh, stats, idle: () => chain, _open: open, _sells: sells };
}
