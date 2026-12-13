// ShareACC 網站小助理：檢查上架商品還在不在主帳號物品欄（v2.8.43）
// 每 10 分鐘讀一次主帳號的 Steam 物品欄（跟其他功能共用同一條 Steam 隊伍），只看「從 Steam 上架」的商品：
//   - 上架中、還有庫存，但物品欄裡找不到（當初的 assetid 和同名物品都沒有）→ 暫時下架，listing.missing = { since, auto: true, kept: false }，通知管理員
//   - 小助理下架的商品，物品又回到物品欄 → 自動重新上架、清掉 missing，通知管理員
//   管理員在「管理 → 商品」可以按「保留」（missing.kept = true，物品回來就自動上架）或「刪除」。
//   v2.8.44：同名疊加的商品（不同磨損也算同名）一起算；顯示的那件不在了就改顯示剩下最好的
//   v2.8.44：庫存比物品欄實際件數多 → 自動調低（stockAdjust.from 記原本的數量）；物品回來再調回去，最多回到原本的數量
// 不會動的情況：自創商品、庫存是 0（賣完了）、正在交易的訂單／賣回用到的商品、Steam 讀取失敗（限流、沒公開）或讀到空的物品欄。

import { baseName, displayUpdate } from "./stack.mjs";

export const LISTING_CHECK_MS = 10 * 60 * 1000;

// 這個商品的物品在不在：當初的 assetid 還在，或有同名物品（放進儲存箱再拿出來 assetid 會變）
export function itemPresent(listing, assetIds, names) {
  const ids = Array.isArray(listing.steam?.assetIds) ? listing.steam.assetIds.map(String) : [];
  if (ids.some((id) => assetIds.has(id))) return true;
  const name = baseName(listing.steam?.marketHashName);
  return Boolean(name) && names.has(name);
}

// 每個商品在物品欄實際有幾件：先認當初的 assetid，剩下的同名物品再分給還不夠的商品（先上架的先分）。
// 同名的獨一無二物品（例如兩把磨損不同的 AK）各自上架時，不會互相重複算。
export function countItems(allListings, watched, items) {
  const owner = new Map();
  allListings.forEach((listing) => (Array.isArray(listing.steam?.assetIds) ? listing.steam.assetIds : [])
    .forEach((id) => { if (!owner.has(String(id))) owner.set(String(id), listing.id); }));
  const counts = new Map();
  const spare = new Map();
  for (const item of items) {
    const id = String(item.a);
    if (owner.has(id)) counts.set(owner.get(id), (counts.get(owner.get(id)) || 0) + 1);
    else {
      const name = baseName(item.m);
      spare.set(name, (spare.get(name) || 0) + 1);
    }
  }
  [...watched].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)).forEach((listing) => {
    const name = baseName(listing.steam?.marketHashName);
    const want = Math.max(Number(listing.stockAdjust?.from) || 0, Number(listing.stock) || 0);
    const have = counts.get(listing.id) || 0;
    const take = Math.min(spare.get(name) || 0, Math.max(0, want - have));
    if (!name || !take) return;
    counts.set(listing.id, have + take);
    spare.set(name, spare.get(name) - take);
  });
  return counts;
}

export function createListingCheck({ db, fetchInventory, getSteamId, push = null, queue = (task) => task(), now = () => Date.now(), log = () => {} }) {
  async function busyListings() {
    const busy = new Set();
    const orders = await db.collection("orders").where("status", "in", ["pending", "processing"]).get();
    orders.docs.forEach((document) => (document.data().items || []).forEach((item) => item?.listingId && busy.add(String(item.listingId))));
    const sells = await db.collection("sellBacks").where("status", "in", ["pending", "processing"]).get();
    for (const document of sells.docs) {
      const sell = document.data();
      const order = await db.collection("orders").doc(String(sell.orderId || "-")).get();
      const item = order.exists ? (order.data().items || [])[Number(sell.itemIndex) || 0] : null;
      if (item?.listingId) busy.add(String(item.listingId));
    }
    return busy;
  }

  async function notifyAdmin(title, body) {
    await db.collection("notifications").add({
      to: "admin", from: "bot", title: title.slice(0, 100), body: body.slice(0, 300), link: "#admin", orderId: "", read: false, createdAt: now()
    }).catch((error) => log("通知寫入失敗：", error.message));
    if (push) await Promise.resolve(push({ title, message: body.slice(0, 900) })).catch(() => {});
  }

  const nameList = (names) => names.slice(0, 5).join("、") + (names.length > 5 ? ` 等 ${names.length} 件` : "");

  async function check() {
    const steamId = String((await getSteamId()) || "");
    if (!/^\d{17}$/.test(steamId)) return { skipped: "no_steam_id" };
    const all = (await db.collection("listings").where("source", "==", "steam").get()).docs.map((document) => ({ ref: document.ref, id: document.id, ...document.data() }));
    const watch = all.filter((listing) => (listing.listed === true && (Number(listing.stock) || 0) > 0) || listing.missing || listing.stockAdjust);
    if (!watch.length) return { skipped: "nothing" };
    let items;
    try {
      ({ items } = await queue(() => fetchInventory(steamId, { includeUntradable: true, sample: false })));
    } catch (error) {
      log("讀主帳號物品欄失敗，這次不檢查商品：", error.message);
      return { skipped: "fetch_failed" };
    }
    if (!Array.isArray(items) || !items.length) {
      log("主帳號物品欄是空的，這次不檢查商品（避免讀取異常時全部下架）");
      return { skipped: "empty" };
    }
    const counts = countItems(all, watch, items);
    const busy = await busyListings();
    const removed = [];
    const restored = [];
    const lowered = [];
    const raised = [];
    for (const listing of watch) {
      if (busy.has(listing.id)) continue;
      const count = counts.get(listing.id) || 0;
      const stock = Number(listing.stock) || 0;
      const name = listing.name || listing.id;
      const update = {};
      if (count === 0) {
        if (listing.listed === true && stock > 0) {
          Object.assign(update, { listed: false, missing: { since: now(), auto: true, kept: false } });
          removed.push(name);
        }
      } else {
        if (listing.missing) {
          const relist = listing.missing.auto === true && listing.listed !== true;
          Object.assign(update, relist ? { listed: true, missing: null } : { missing: null });
          if (relist) restored.push(name);
        }
        // v2.8.44：庫存比物品欄實際數量多就調低；小助理調低過的，物品回來就調回去（最多回到管理員原本設的）
        const original = Number(listing.stockAdjust?.from) || 0;
        if (count < stock) {
          Object.assign(update, { stock: count, stockAdjust: { from: Math.max(original, stock) } });
          lowered.push(`${name} 庫存從 ${stock} 改成 ${count}（物品欄只剩 ${count} 件）`);
        } else if (original && count > stock) {
          const next = Math.min(count, original);
          Object.assign(update, { stock: next, stockAdjust: next >= original ? null : { from: original } });
          raised.push(`${name} 庫存從 ${stock} 改回 ${next}`);
        } else if (original && stock >= original) {
          update.stockAdjust = null;
        }
      }
      if (count > 0 && listing.steam?.copies) {
        const present = new Set(items.map((item) => String(item.a)));
        Object.assign(update, displayUpdate(listing, (listing.steam.assetIds || []).map(String).filter((id) => present.has(id))));
      }
      if (!Object.keys(update).length) continue;
      try {
        await listing.ref.update({ ...update, updatedAt: now() });
      } catch (error) {
        log(`更新商品 ${listing.id} 失敗：`, error.message);
      }
    }
    if (removed.length) {
      log(`物品不在物品欄，暫時下架：${removed.join("、")}`);
      await notifyAdmin("商品的物品不在物品欄", `${nameList(removed)} 已經不在主帳號物品欄，先暫時下架了。請到「管理 → 商品」選保留或刪除。`);
    }
    if (restored.length) {
      log(`物品回到物品欄，重新上架：${restored.join("、")}`);
      await notifyAdmin("商品重新上架了", `${nameList(restored)} 回到主帳號物品欄，已經自動重新上架。`);
    }
    if (lowered.length || raised.length) {
      const lines = [...lowered, ...raised];
      log(`庫存自動調整：${lines.join("；")}`);
      await notifyAdmin("商品庫存自動調整了", lines.slice(0, 5).join("\n") + (lines.length > 5 ? `\n還有 ${lines.length - 5} 件` : ""));
    }
    return { removed, restored, lowered, raised };
  }

  return { check };
}

export function startListingCheck({ db, fetchInventory, getSteamId, push, queue, log = console.log }) {
  const { check } = createListingCheck({ db, fetchInventory, getSteamId, push, queue, log });
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await check();
    } catch (error) {
      log("檢查上架商品出錯：", error.message);
    } finally {
      running = false;
    }
  };
  setTimeout(run, 60 * 1000);
  setInterval(run, LISTING_CHECK_MS);
}
