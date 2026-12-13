// ShareACC 網站小助理：讀 Steam 庫存的部分
// 網站把「我要讀庫存」寫進 Firestore 的 inventoryRequests，小助理收到後用手機的網路去跟 Steam 要庫存，
// 再把結果寫回 userInventories（管理頁上架用的寫到 adminInventory）。Steam 會擋雲端主機，但不會擋一般家用網路，所以要用手機跑。
// 由 helper.mjs 啟動，這支只放功能。

import { writeFileSync } from "node:fs";
import itemDetails from "../item-details.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ICON_BASE = "https://community.cloudflare.steamstatic.com/economy/image/";
const STEAM_GAP_MS = 4000; // 每次跟 Steam 要資料至少隔 4 秒，避免被限流
const RATE_LIMIT_WAIT_MS = 90 * 1000; // 被 Steam 擋（429）時休息多久
const MIN_REFETCH_MS = 2 * 60 * 1000; // 同一個人 2 分鐘內重複按，就直接用剛剛的結果
const STUCK_MS = 5 * 60 * 1000; // 「讀取中」超過 5 分鐘（例如讀到一半被關掉）就重讀
const MAX_PAGES = 5; // 每頁 2000 件，最多讀 10000 件
const MAX_SAVED_ITEMS = 1000; // Firestore 一份文件 1 MB 上限

// ---------- 讀取 Steam 庫存 ----------

// v2.8.2：交易冷卻中（剛交易過來，Steam 7 天內不能再交易）的物品。Steam 會在 owner_descriptions 寫「到某天才能交易」，
// 讀得到日期就回傳那個時間（毫秒），讀不到日期但有這類說明就回傳 1（只知道在冷卻中）。永久不能交易的物品（例如勳章）回傳 0。
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
export function cooldownUntil(description) {
  if (!description || Number(description.tradable) === 1) return 0;
  const lines = (Array.isArray(description.owner_descriptions) ? description.owner_descriptions : [])
    .map((entry) => String(entry?.value || "").replace(/<[^>]*>/g, " "))
    .filter((line) => line.trim());
  for (const line of lines) {
    const english = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})\s*\((\d{1,2}):(\d{2}):(\d{2})\)/i.exec(line);
    if (english) {
      const time = Date.UTC(Number(english[3]), MONTHS[english[1].slice(0, 3).toLowerCase()], Number(english[2]), Number(english[4]), Number(english[5]), Number(english[6]));
      if (Number.isFinite(time)) return time;
    }
    const chinese = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日[^0-9]{0,6}(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(line);
    if (chinese) {
      const time = Date.UTC(Number(chinese[1]), Number(chinese[2]) - 1, Number(chinese[3]), Number(chinese[4]), Number(chinese[5]), Number(chinese[6] || 0));
      if (Number.isFinite(time)) return time;
    }
  }
  const expires = Date.parse(String(description.cache_expiration || ""));
  if (Number.isFinite(expires)) return expires;
  return lines.length ? 1 : 0;
}

// includeUntradable：v2.8 鎖定功能偵測物品有沒有放進租借帳號時用。剛交易過來的物品可能暫時不能交易，也要算進去
// includeCooldown：v2.8.2 使用者物品欄也顯示交易冷卻中的物品（c = 冷卻到什麼時候，1 = 不知道）
export function toItems(assets, descriptions, assetProperties = [], steamId = "", { includeUntradable = false, includeCooldown = false } = {}) {
  const byKey = new Map(descriptions.map((description) => [`${description.classid}_${description.instanceid}`, description]));
  const properties = itemDetails.propertiesByAsset(assetProperties);
  const items = [];
  for (const asset of assets) {
    const description = byKey.get(`${asset.classid}_${asset.instanceid}`);
    if (!description) continue;
    const cooldown = cooldownUntil(description);
    if (Number(description.tradable) !== 1 && !includeUntradable && !(includeCooldown && cooldown)) continue;
    const marketHashName = String(description.market_hash_name || description.name || "");
    if (!marketHashName) continue;
    items.push({
      a: String(asset.assetid),
      n: String(description.name || marketHashName).slice(0, 120),
      m: marketHashName.slice(0, 200),
      y: String(description.type || "").slice(0, 80),
      i: String(description.icon_url || "").slice(0, 400),
      ...itemDetails.pick(itemDetails.extract(description, properties.get(String(asset.assetid)), marketHashName, { assetId: String(asset.assetid), steamId })),
      ...(cooldown ? { c: cooldown } : {})
    });
  }
  return items;
}

export class SteamError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export async function fetchInventory(steamId, { fetchImpl = fetch, includeUntradable = false, includeCooldown = false, sample = true } = {}) {
  const assets = [];
  const descriptions = [];
  const assetProperties = [];
  let startAssetId = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = `https://steamcommunity.com/inventory/${steamId}/730/2?l=tchinese&count=2000${startAssetId ? `&start_assetid=${startAssetId}` : ""}`;
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36"
      }
    });
    if (response.status === 429) throw new SteamError("rate_limited", "Steam 暫時限流，稍後自動重試");
    if (response.status === 403) throw new SteamError("private", "Steam 庫存不是公開的，請到 Steam 隱私設定把「庫存」改成公開");
    if (!response.ok) throw new SteamError("steam_error", `Steam 回應錯誤（HTTP ${response.status}）`);
    const data = await response.json().catch(() => null);
    if (!data) throw new SteamError("private", "Steam 庫存不是公開的，請到 Steam 隱私設定把「庫存」改成公開");
    if (data.success === false || data.success === 0) throw new SteamError("steam_error", "Steam 讀取失敗，請確認帳號與隱私設定");
    if (page === 0 && sample) saveRawSample(data);
    assets.push(...(data.assets || []));
    assetProperties.push(...(data.asset_properties || []));
    descriptions.push(...(data.descriptions || []));
    if (!data.more_items || !data.last_assetid) break;
    startAssetId = data.last_assetid;
    await sleep(STEAM_GAP_MS);
  }
  return { items: toItems(assets, descriptions, assetProperties, steamId, { includeUntradable, includeCooldown }), total: assets.length };
}

// 把最近一次 Steam 回傳的原始資料存一份（只留前 20 件），方便檢查欄位
function saveRawSample(data) {
  try {
    const assets = (data.assets || []).slice(0, 20);
    const keys = new Set(assets.map((asset) => `${asset.classid}_${asset.instanceid}`));
    const ids = new Set(assets.map((asset) => String(asset.assetid)));
    const sample = {
      savedAt: new Date().toISOString(),
      topLevelKeys: Object.keys(data),
      assets,
      descriptions: (data.descriptions || []).filter((item) => keys.has(`${item.classid}_${item.instanceid}`)),
      asset_properties: (data.asset_properties || []).filter((item) => ids.has(String(item.assetid)))
    };
    writeFileSync(join(HERE, "last-inventory.json"), JSON.stringify(sample, null, 2));
  } catch {
    // 存不了就算了
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- 排隊處理請求 ----------

export function createRelay({ db, fetchImpl = fetch, now = () => Date.now(), wait = sleep, log = console.log }) {
  const queue = [];
  const queued = new Set();
  let running = false;
  let lastSteamCall = 0;
  let handled = 0;

  async function setRequest(uid, data) {
    await db.collection("inventoryRequests").doc(uid).set(data, { merge: true });
  }

  async function handle(uid) {
    const requestRef = db.collection("inventoryRequests").doc(uid);
    const snapshot = await requestRef.get();
    const request = snapshot.exists ? snapshot.data() : null;
    const stuck = request?.status === "working" && now() - Number(request.startedAt || 0) > STUCK_MS;
    if (!request || (request.status !== "pending" && !stuck)) return;
    const steamId = String(request.steamId || "");
    if (!/^\d{17}$/.test(steamId)) {
      await setRequest(uid, { status: "error", message: "Steam ID 不正確，請檢查交易連結", finishedAt: now() });
      return;
    }

    // 文件 id 是 "admin" 的請求來自管理頁（上架用），結果寫到 adminInventory/main；其他是使用者自己的庫存
    const inventoryRef = uid === "admin"
      ? db.collection("adminInventory").doc("main")
      : db.collection("userInventories").doc(uid);
    // 剛讀過就不用再跟 Steam 要
    const current = await inventoryRef.get();
    const saved = current.exists ? current.data() : null;
    if (saved?.steamId === steamId && now() - Number(saved.savedAt || 0) < MIN_REFETCH_MS) {
      await setRequest(uid, { status: "done", message: "", count: (saved.items || []).length, finishedAt: now() });
      return;
    }

    await setRequest(uid, { status: "working", message: "", startedAt: now() });
    const gap = lastSteamCall + STEAM_GAP_MS - now();
    if (gap > 0) await wait(gap);
    lastSteamCall = now();
    try {
      // v2.8.2：使用者的物品欄連交易冷卻中的也存（顯示「冷卻中」）；管理頁上架用的只要現在能交易的
      const { items, total } = await fetchInventory(steamId, { fetchImpl, includeCooldown: uid !== "admin" });
      const savedAt = now();
      await inventoryRef.set({ steamId, items: items.slice(0, MAX_SAVED_ITEMS), savedAt });
      await setRequest(uid, { status: "done", message: "", count: Math.min(items.length, MAX_SAVED_ITEMS), total, finishedAt: savedAt });
      handled += 1;
      log(`完成 ${uid}：${items.length} 件可交易（共 ${total} 件）`);
    } catch (error) {
      if (error.code === "rate_limited") {
        log("Steam 限流，休息一下再試");
        await setRequest(uid, { status: "pending", message: error.message });
        await wait(RATE_LIMIT_WAIT_MS);
        enqueue(uid);
        return;
      }
      const message = error instanceof SteamError ? error.message : `讀取失敗：${error.message}`;
      await setRequest(uid, { status: "error", message, finishedAt: now() });
      log(`失敗 ${uid}：${message}`);
    }
  }

  async function run() {
    if (running) return;
    running = true;
    while (queue.length) {
      const uid = queue.shift();
      queued.delete(uid);
      try {
        await handle(uid);
      } catch (error) {
        log(`處理 ${uid} 時出錯：`, error.message);
      }
    }
    running = false;
  }

  function enqueue(uid) {
    if (queued.has(uid)) return;
    if (!running && !queue.length) log(`收到 ${uid} 的讀庫存請求，醒來處理`);
    queued.add(uid);
    queue.push(uid);
    run();
  }

  return { enqueue, handle, stats: () => ({ handled, queued: queue.length }) };
}

// 開始等「我要讀庫存」的請求：平常閒著，有人送出請求就馬上醒來讀
// 網站在小助理 offline 時送的請求會留在 Firestore 排隊，小助理一啟動就先把它們讀完
export function startInventory({ db, log, onWatchError }) {
  const relay = createRelay({ db, log });
  db.collection("inventoryRequests").where("status", "==", "pending").onSnapshot((snapshot) => {
    snapshot.docChanges().forEach((change) => {
      if (change.type !== "removed") relay.enqueue(change.doc.id);
    });
  }, (error) => {
    log("監聽讀庫存請求失敗：", error.message);
    onWatchError?.();
  });
  // 手機休眠時監聽可能悄悄斷掉，所以每分鐘（跟著在線回報）再主動查一次有沒有在排隊的請求
  async function poll() {
    try {
      const snapshot = await db.collection("inventoryRequests").where("status", "in", ["pending", "working"]).get();
      snapshot.forEach((doc) => relay.enqueue(doc.id));
    } catch (error) {
      log("查詢排隊中的請求失敗：", error.message);
    }
  }
  poll();
  return { ...relay, poll };
}
