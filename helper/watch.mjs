// ShareACC 網站小助理：偵測租借帳號有沒有被偷改設定（v1.9）
// 每 10 分鐘讀一次租借帳號的「公開」資料，跟管理頁存的正確設定比對：
//   名稱、頭像、自訂網址、個人檔案公開狀態、Steam 等級、庫存公開狀態，以及庫存有沒有物品不見。
// 只讀 Steam 公開網頁，不需要也不會用到租借帳號的密碼或 Steam Guard。
//   siteSettings/accountWatch：管理頁寫的設定（租借帳號 SteamID64、正確設定 baseline、立即檢查、重設物品清單）
//   accountWatch/state：小助理寫的最新讀取結果（管理頁顯示用）
//   violations/{id}：抓到的違規。id 由「哪一項 + 變成什麼」算出來，同一個變動只會記一次
// 由 helper.mjs 啟動，這支只放功能。

import { createHash } from "node:crypto";

export const WATCH_INTERVAL_MS = 10 * 60 * 1000;
export const WATCH_FIELDS = ["name", "avatar", "customUrl", "privacy", "level", "inventory"];
export const FIELD_LABELS = {
  name: "名稱",
  avatar: "頭像",
  customUrl: "自訂網址",
  privacy: "個人檔案公開狀態",
  level: "Steam 等級",
  inventory: "庫存公開狀態"
};
const MAX_KNOWN_ITEMS = 1000;
const MAX_VALUE_LENGTH = 300;
const STEAM_GAP_MS = 4000;
const USER_AGENT = "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const taipeiMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" });

// ---------- 解析 Steam 公開資料 ----------

function xmlTag(xml, tag) {
  const match = new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`).exec(String(xml || ""));
  if (!match) return null;
  return String(match[1] ?? match[2] ?? "").trim();
}

// https://steamcommunity.com/profiles/{id}/?xml=1
export function parseProfileXml(xml) {
  const name = xmlTag(xml, "steamID");
  if (name === null) return null;
  return {
    name: name.slice(0, MAX_VALUE_LENGTH),
    avatar: (xmlTag(xml, "avatarFull") || "").slice(0, MAX_VALUE_LENGTH),
    customUrl: (xmlTag(xml, "customURL") || "").slice(0, MAX_VALUE_LENGTH),
    privacy: (xmlTag(xml, "privacyState") || "").slice(0, 30)
  };
}

// 個人檔案網頁上的等級（個人檔案不公開時讀不到，回傳 null）
export function parseLevel(html) {
  const match = /class="friendPlayerLevelNum">\s*(\d{1,5})\s*</.exec(String(html || ""));
  return match ? match[1] : null;
}

// 跟正確設定不一樣的項目。正確設定沒有的項目、這次讀不到的項目都跳過
export function diffProfile(baseline, current) {
  if (!baseline || !current) return [];
  const changes = [];
  for (const field of WATCH_FIELDS) {
    const from = baseline[field];
    const to = current[field];
    if (from === undefined || from === null || to === undefined || to === null) continue;
    if (String(from) !== String(to)) changes.push({ field, from: String(from), to: String(to) });
  }
  return changes;
}

// 上次還在、這次不見的物品。小助理自己拿走的（賣回）不算
export function missingItems(known, current, excluded = new Set()) {
  const now = new Set((current || []).map((item) => String(item.a)));
  return (known || []).filter((item) => !now.has(String(item.a)) && !excluded.has(String(item.a)));
}

export function monthNow(ms) {
  return taipeiMonth.format(new Date(ms)).slice(0, 7);
}

// 這個月正在租的租戶。剛好一位就記在他名下；沒有或不只一位就留空，讓管理員在管理頁指定
export function activeTenant(rentals, month) {
  const active = (rentals || []).filter((rental) => String(rental.startMonth || "") <= month
    && (!rental.endMonth || String(rental.endMonth) >= month));
  if (active.length !== 1) return { uid: "", name: "" };
  return { uid: String(active[0].uid || ""), name: String(active[0].name || "").slice(0, 30) };
}

export function violationId(kind, field, value) {
  const hash = createHash("sha1").update(String(value)).digest("hex").slice(0, 16);
  return `${kind}_${field}_${hash}`;
}

// ---------- 跟 Steam 要資料 ----------

async function getText(fetchImpl, url, accept) {
  const response = await fetchImpl(url, { headers: { Accept: accept, "User-Agent": USER_AGENT } });
  if (response.status === 429) throw new Error("Steam 暫時限流");
  return { status: response.status, ok: response.ok, body: response.ok ? await response.text() : "" };
}

export async function readProfile(steamId, { fetchImpl = fetch } = {}) {
  const xml = await getText(fetchImpl, `https://steamcommunity.com/profiles/${steamId}/?xml=1`, "text/xml");
  const profile = xml.ok ? parseProfileXml(xml.body) : null;
  if (!profile) throw new Error(`讀不到租借帳號的個人檔案（HTTP ${xml.status}）`);
  let level = null;
  try {
    const page = await getText(fetchImpl, `https://steamcommunity.com/profiles/${steamId}/`, "text/html");
    level = page.ok ? parseLevel(page.body) : null;
  } catch {
    level = null;
  }
  return { ...profile, level };
}

// 庫存全部物品（包含還在交易保護、暫時不能交易的）。不公開回傳 null
export async function readItems(steamId, { fetchImpl = fetch } = {}) {
  const items = [];
  let start = "";
  for (let page = 0; page < 5; page += 1) {
    const url = `https://steamcommunity.com/inventory/${steamId}/730/2?l=tchinese&count=2000${start ? `&start_assetid=${start}` : ""}`;
    const response = await fetchImpl(url, { headers: { Accept: "application/json", "User-Agent": USER_AGENT } });
    if (response.status === 429) throw new Error("Steam 暫時限流");
    if (response.status === 403) return null;
    if (!response.ok) throw new Error(`讀庫存失敗（HTTP ${response.status}）`);
    const data = await response.json().catch(() => null);
    if (!data) return null;
    if (data.success === false || data.success === 0) throw new Error("讀庫存失敗");
    const names = new Map((data.descriptions || []).map((d) => [`${d.classid}_${d.instanceid}`, String(d.market_hash_name || d.name || "")]));
    for (const asset of data.assets || []) {
      items.push({ a: String(asset.assetid), n: (names.get(`${asset.classid}_${asset.instanceid}`) || "").slice(0, 120) });
    }
    if (!data.more_items || !data.last_assetid) break;
    start = data.last_assetid;
    await new Promise((resolve) => setTimeout(resolve, STEAM_GAP_MS));
  }
  return items;
}

// ---------- 定時檢查 ----------

export function createWatch({ db, push = null, now = () => Date.now(), fetchImpl = fetch, log = () => {} }) {
  let settings = null;
  let running = false;
  let lastCheckAt = 0;
  let lastSteamId = "";

  async function excludedAssets() {
    // 賣回時小助理向租借帳號要回的物品：已經送出或完成的都不算「不見」
    const excluded = new Set();
    const snapshot = await db.collection("sellBacks").where("status", "in", ["processing", "completed"]).get();
    snapshot.forEach((document) => (document.data().bot?.receive || []).forEach((assetId) => excluded.add(String(assetId))));
    return excluded;
  }

  async function record(id, data) {
    try {
      await db.collection("violations").doc(id).create(data);
      return true;
    } catch (error) {
      if (error.code === 6 || /already exists/i.test(error.message)) return false; // 記過了
      throw error;
    }
  }

  async function check() {
    if (running) return;
    const steamId = String(settings?.steamId || "");
    if (!/^\d{17}$/.test(steamId)) return;
    running = true;
    lastCheckAt = now();
    const stateRef = db.collection("accountWatch").doc("state");
    try {
      const profile = await readProfile(steamId, { fetchImpl });
      await new Promise((resolve) => setTimeout(resolve, STEAM_GAP_MS));
      const items = await readItems(steamId, { fetchImpl });
      const current = { ...profile, inventory: items ? "public" : "private" };

      const stateSnapshot = await stateRef.get();
      const state = stateSnapshot.exists ? stateSnapshot.data() : {};
      const resetAt = Number(settings.itemsResetAt) || 0;
      const fresh = !Array.isArray(state.known) || state.steamId !== steamId || resetAt > (Number(state.knownResetAt) || 0);
      let known = fresh ? null : state.known;
      let missing = [];
      if (items) {
        if (known) missing = missingItems(known, items, await excludedAssets());
        known = items.slice(0, MAX_KNOWN_ITEMS);
      }

      const changes = diffProfile(settings.baseline, current);
      const rentals = [];
      (await db.collection("rentals").get()).forEach((document) => rentals.push(document.data()));
      const tenant = activeTenant(rentals, monthNow(now()));
      const time = now();
      const base = { uid: tenant.uid, name: tenant.name, detectedAt: time, amount: 0, status: "open", updatedAt: time };
      const added = [];
      for (const change of changes) {
        const isNew = await record(violationId("setting", change.field, change.to), {
          ...base, kind: "setting", field: change.field,
          from: change.from.slice(0, MAX_VALUE_LENGTH), to: change.to.slice(0, MAX_VALUE_LENGTH)
        });
        if (isNew) added.push(`${FIELD_LABELS[change.field]}：${change.field === "avatar" ? "換了新頭像" : `${change.from || "（空白）"} → ${change.to || "（空白）"}`}`);
      }
      for (const item of missing) {
        if (!/^\d{1,30}$/.test(item.a)) continue;
        const isNew = await record(`item_${item.a}`, { ...base, kind: "item", field: "item", from: (item.n || item.a).slice(0, MAX_VALUE_LENGTH), to: "" });
        if (isNew) added.push(`少了物品：${item.n || item.a}`);
      }

      await stateRef.set({
        steamId,
        checkedAt: time,
        current,
        changes,
        known: known || [],
        knownResetAt: fresh ? resetAt : Number(state.knownResetAt) || 0,
        itemCount: items ? items.length : null,
        error: ""
      });
      if (added.length) {
        log(`抓到 ${added.length} 個變動：`, added.join("；"));
        if (push) {
          push({ title: "租借帳號被改了", message: added.join("\n").slice(0, 900) })
            .catch((error) => log("推播失敗：", error.message));
        }
      } else {
        log(changes.length ? `檢查完成，還有 ${changes.length} 項跟正確設定不同（已記過）` : "檢查完成，沒有變動");
      }
    } catch (error) {
      log("檢查失敗：", error.message);
      await stateRef.set({ steamId, checkedAt: now(), error: String(error.message).slice(0, 200) }, { merge: true }).catch(() => {});
    } finally {
      running = false;
    }
  }

  function onSettings(data) {
    settings = data;
    const steamId = String(data?.steamId || "");
    const requested = Number(data?.checkRequestedAt) || 0;
    if ((steamId && steamId !== lastSteamId) || requested > lastCheckAt) {
      lastSteamId = steamId;
      check();
    }
  }

  return { check, onSettings, settings: () => settings };
}

export function startWatch({ db, push, log, onWatchError }) {
  const watch = createWatch({ db, push, log });
  db.collection("siteSettings").doc("accountWatch").onSnapshot((snapshot) => {
    watch.onSettings(snapshot.exists ? snapshot.data() : null);
  }, (error) => {
    log("監聽帳號監控設定失敗：", error.message);
    onWatchError?.();
  });
  setInterval(() => watch.check(), WATCH_INTERVAL_MS);
  return watch;
}
