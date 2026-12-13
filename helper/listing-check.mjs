// ShareACC 網站小助理：檢查上架商品還在不在主帳號物品欄（v2.8.43）
// 每 10 分鐘讀一次主帳號的 Steam 物品欄（跟其他功能共用同一條 Steam 隊伍），只看「從 Steam 上架」的商品：
//   - 上架中、還有庫存，但物品欄裡找不到（當初的 assetid 和同名物品都沒有）→ 暫時下架，listing.missing = { since, auto: true, kept: false }，通知管理員
//   - 小助理下架的商品，物品又回到物品欄 → 自動重新上架、清掉 missing，通知管理員
//   管理員在「管理 → 商品」可以按「保留」（missing.kept = true，物品回來就自動上架）或「刪除」。
// 不會動的情況：自創商品、庫存是 0（賣完了）、正在交易的訂單／賣回用到的商品、Steam 讀取失敗（限流、沒公開）或讀到空的物品欄。

export const LISTING_CHECK_MS = 10 * 60 * 1000;

// 這個商品的物品在不在：當初的 assetid 還在，或有同名物品（放進儲存箱再拿出來 assetid 會變）
export function itemPresent(listing, assetIds, names) {
  const ids = Array.isArray(listing.steam?.assetIds) ? listing.steam.assetIds.map(String) : [];
  if (ids.some((id) => assetIds.has(id))) return true;
  const name = String(listing.steam?.marketHashName || "");
  return Boolean(name) && names.has(name);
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
    const watch = all.filter((listing) => (listing.listed === true && (Number(listing.stock) || 0) > 0) || listing.missing);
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
    const assetIds = new Set(items.map((item) => String(item.a)));
    const names = new Set(items.map((item) => String(item.m)));
    const busy = await busyListings();
    const removed = [];
    const restored = [];
    for (const listing of watch) {
      if (busy.has(listing.id)) continue;
      const present = itemPresent(listing, assetIds, names);
      try {
        if (!present && listing.listed === true && (Number(listing.stock) || 0) > 0) {
          await listing.ref.update({ listed: false, missing: { since: now(), auto: true, kept: false }, updatedAt: now() });
          removed.push(listing.name || listing.id);
        } else if (present && listing.missing) {
          const relist = listing.missing.auto === true && listing.listed !== true;
          await listing.ref.update({ ...(relist ? { listed: true } : {}), missing: null, updatedAt: now() });
          if (relist) restored.push(listing.name || listing.id);
        }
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
    return { removed, restored };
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
