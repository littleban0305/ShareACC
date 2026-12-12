// ShareACC 網站小助理：偵測租借帳號有沒有被偷改設定（v1.9，v2.1 改成每位租戶各自一個帳號）
// 每 10 分鐘逐一讀每位租戶租的帳號的「公開」資料，跟管理頁存的正確設定比對：
//   名稱、頭像、自訂網址、個人檔案公開狀態、庫存公開狀態，以及庫存有沒有物品不見。
// 合約第五條：每 7 天可免費更換一次名稱與頭像。7 天內第一次換（名稱、頭像一起換也算一次）不記違規，
//   自動更新成新的正確設定並推播告知；7 天內再換才記違規。（v1.9.1）
// v2.4：這個月是 VIP 方案的租戶可以隨時改名稱和頭像，一律不記違規、自動更新正確設定，也不佔用 7 天免費次數。
// 只讀 Steam 公開網頁，不需要也不會用到租借帳號的密碼或 Steam Guard。
//   watchSettings/{租戶uid}：管理頁租戶頁寫的設定（租的帳號 SteamID64、正確設定 baseline、立即檢查、重設物品清單）
//   watchStates/{租戶uid}：小助理寫的最新讀取結果（管理頁顯示用）
//   violations/{id}：抓到的違規，記在那位租戶名下。id 由「哪個帳號 + 哪一項 + 變成什麼」算出來，同一個變動只會記一次
//   siteSettings/accountWatch、accountWatch/state：v2.0 以前全站只有一組的舊資料，啟動時自動搬到當時那位租戶名下
//     （搬過去的帳號 legacyIds = true，違規 id 照舊算法，已經記過的不會重記）
// 由 helper.mjs 啟動，這支只放功能。

import { createHash } from "node:crypto";

export const WATCH_INTERVAL_MS = 10 * 60 * 1000;
export const WATCH_FIELDS = ["name", "avatar", "customUrl", "privacy", "inventory"];
export const FREE_FIELDS = ["name", "avatar"];
export const FREE_CHANGE_MS = 7 * 24 * 60 * 60 * 1000;
export const FIELD_LABELS = {
  name: "名稱",
  avatar: "頭像",
  customUrl: "自訂網址",
  privacy: "個人檔案公開狀態",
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

// 把變動分成「這次免費換」和「要記違規」。名稱、頭像距離上次免費換滿 7 天，這次的名稱／頭像變動整批算一次免費
export function splitFreeChanges(changes, lastFreeAt, time) {
  const free = changes.filter((change) => FREE_FIELDS.includes(change.field));
  if (!free.length || time - (Number(lastFreeAt) || 0) < FREE_CHANGE_MS) return { free: [], counted: changes };
  return { free, counted: changes.filter((change) => !FREE_FIELDS.includes(change.field)) };
}

// 某個月用哪個方案（跟網站 bills.js 的 planOf 一樣）：rentals/{uid}.planHistory 裡月份 ≤ 那個月的最後一筆，沒有就是標準
export function planOf(rental, month) {
  let plan = "standard";
  (Array.isArray(rental?.planHistory) ? rental.planHistory : [])
    .filter((entry) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(String(entry?.month || "")) && ["standard", "vip"].includes(entry?.plan))
    .sort((a, b) => a.month.localeCompare(b.month))
    .forEach((entry) => { if (entry.month <= month) plan = entry.plan; });
  return plan;
}

// VIP：名稱、頭像的變動全部算免費
export function splitVipChanges(changes) {
  return {
    free: changes.filter((change) => FREE_FIELDS.includes(change.field)),
    counted: changes.filter((change) => !FREE_FIELDS.includes(change.field))
  };
}

// 上次還在、這次不見的物品。小助理自己拿走的（賣回）不算
export function missingItems(known, current, excluded = new Set()) {
  const now = new Set((current || []).map((item) => String(item.a)));
  return (known || []).filter((item) => !now.has(String(item.a)) && !excluded.has(String(item.a)));
}

export function monthNow(ms) {
  return taipeiMonth.format(new Date(ms)).slice(0, 7);
}

// 這個月正在租的租戶，只有搬舊資料時用。剛好一位才搬；沒有或不只一位就不搬，讓管理員在租戶頁重設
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

// 設定變動的違規 id：不同帳號同樣的變動（例如都改成不公開）要分開記
export function settingViolationId(settings, steamId, field, to) {
  return violationId("setting", field, settings?.legacyIds ? to : `${steamId}:${to}`);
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
  return profile;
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

// 所有帳號排隊一個一個讀，免得同時打 Steam 被限流
export function createQueue() {
  let chain = Promise.resolve();
  return (task) => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };
}

export function createWatch({ db, uid, push = null, now = () => Date.now(), fetchImpl = fetch, log = () => {}, queue = createQueue() }) {
  let settings = null;
  let running = false;
  let lastCheckAt = 0;
  let lastSteamId = "";
  const settingsRef = db.collection("watchSettings").doc(uid);
  const stateRef = db.collection("watchStates").doc(uid);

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

  // 這個帳號還沒有讀取結果：如果是從舊的全站設定搬來的，接著用舊的物品清單和免費更換時間
  async function readState(steamId) {
    const snapshot = await stateRef.get();
    if (snapshot.exists) return snapshot.data();
    if (!settings?.legacyIds) return {};
    const legacy = await db.collection("accountWatch").doc("state").get();
    const data = legacy.exists ? legacy.data() : null;
    return data && data.steamId === steamId ? data : {};
  }

  async function tenantRental() {
    const snapshot = await db.collection("rentals").doc(uid).get();
    return snapshot.exists ? snapshot.data() : null;
  }

  async function run() {
    const steamId = String(settings?.steamId || "");
    if (!/^\d{17}$/.test(steamId)) return;
    lastCheckAt = now();
    try {
      const profile = await readProfile(steamId, { fetchImpl });
      await new Promise((resolve) => setTimeout(resolve, STEAM_GAP_MS));
      const items = await readItems(steamId, { fetchImpl });
      const current = { ...profile, inventory: items ? "public" : "private" };

      const state = await readState(steamId);
      const resetAt = Number(settings.itemsResetAt) || 0;
      const fresh = !Array.isArray(state.known) || state.steamId !== steamId || resetAt > (Number(state.knownResetAt) || 0);
      let known = fresh ? null : state.known;
      let missing = [];
      if (items) {
        if (known) missing = missingItems(known, items, await excludedAssets());
        known = items.slice(0, MAX_KNOWN_ITEMS);
      }

      const time = now();
      const rental = await tenantRental();
      const name = String(rental?.name || "").slice(0, 30);
      const who = name || "租戶";
      const vip = planOf(rental, monthNow(time)) === "vip";
      const profileChanges = diffProfile(settings.baseline, current);
      const { free, counted } = vip ? splitVipChanges(profileChanges) : splitFreeChanges(profileChanges, state.lastFreeChangeAt, time);
      let lastFreeChangeAt = Number(state.lastFreeChangeAt) || 0;
      if (free.length) {
        // 合約第五條的免費更換：直接更新正確設定，不記違規（每個帳號分開算）
        const update = { updatedAt: time };
        free.forEach((change) => { update[`baseline.${change.field}`] = change.to; });
        await settingsRef.update(update);
        settings = { ...settings, baseline: { ...settings.baseline, ...Object.fromEntries(free.map((change) => [change.field, change.to])) } };
        if (!vip) lastFreeChangeAt = time;
        const what = free.map((change) => change.field === "avatar" ? "頭像" : `名稱（${change.from || "空白"} → ${change.to || "空白"}）`).join("、");
        log(vip ? `${who}（VIP）的帳號換了${what}，VIP 可隨時改，已更新正確設定` : `${who}的帳號換了${what}，合約第五條每 7 天免費一次，已更新正確設定`);
        if (push) {
          const message = vip
            ? `換了${what}。VIP 方案可隨時改名稱和頭像，不算違規，已更新正確設定。請確認沒有髒話或不雅內容。`
            : `換了${what}。合約第五條每 7 天可免費換一次，這次不算違規，已更新正確設定。7 天內再換就會記違規。`;
          push({ title: `${who}的租借帳號換了名稱／頭像`, message: message.slice(0, 900) })
            .catch((error) => log("推播失敗：", error.message));
        }
      }
      const changes = counted;
      const base = { uid, name, detectedAt: time, amount: 0, status: "open", updatedAt: time };
      const added = [];
      for (const change of changes) {
        const isNew = await record(settingViolationId(settings, steamId, change.field, change.to), {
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
        lastFreeChangeAt,
        error: ""
      });
      if (added.length) {
        log(`${who}：抓到 ${added.length} 個變動：`, added.join("；"));
        if (push) {
          push({ title: `${who}的租借帳號被改了`, message: added.join("\n").slice(0, 900) })
            .catch((error) => log("推播失敗：", error.message));
        }
      } else {
        log(changes.length ? `${who}：檢查完成，還有 ${changes.length} 項跟正確設定不同（已記過）` : `${who}：檢查完成，沒有變動`);
      }
    } catch (error) {
      log(`${uid} 檢查失敗：`, error.message);
      await stateRef.set({ steamId, checkedAt: now(), error: String(error.message).slice(0, 200) }, { merge: true }).catch(() => {});
    }
  }

  async function check() {
    if (running) return;
    running = true;
    try {
      await queue(run);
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

// v2.0 以前的全站設定搬到當時那位租戶名下（只搬一次；管理頁也會搬，誰先都可以）
export async function migrateLegacy(db, { now = () => Date.now(), log = () => {} } = {}) {
  const legacyRef = db.collection("siteSettings").doc("accountWatch");
  const legacy = await legacyRef.get();
  const data = legacy.exists ? legacy.data() : null;
  if (!data || !/^\d{17}$/.test(String(data.steamId || ""))) return "";
  let uid = String(data.migratedTo || "");
  if (!uid) {
    const rentals = [];
    (await db.collection("rentals").get()).forEach((document) => rentals.push(document.data()));
    uid = activeTenant(rentals, monthNow(now())).uid;
    if (!uid) return "";
  }
  const target = db.collection("watchSettings").doc(uid);
  if (!(await target.get()).exists) {
    const copy = { steamId: data.steamId, legacyIds: true, checkRequestedAt: now(), updatedAt: now() };
    ["baseline", "baselineAt", "itemsResetAt"].forEach((key) => { if (data[key] !== undefined) copy[key] = data[key]; });
    await target.set(copy);
    log("舊的帳號監控設定已搬到租戶", uid);
  }
  if (!data.migratedTo) await legacyRef.set({ migratedTo: uid, updatedAt: now() }, { merge: true });
  return uid;
}

export function startWatch({ db, push, log, onWatchError }) {
  const queue = createQueue();
  const watches = new Map();
  let rentalUids = new Set();
  let settingsDocs = new Map();

  function sync() {
    for (const [uid, data] of settingsDocs) {
      if (!rentalUids.has(uid)) continue; // 刪掉的租戶不再監控
      if (!watches.has(uid)) watches.set(uid, createWatch({ db, uid, push, log, queue }));
      watches.get(uid).onSettings(data);
    }
    for (const uid of [...watches.keys()]) {
      if (!settingsDocs.has(uid) || !rentalUids.has(uid)) watches.delete(uid);
    }
  }

  const fail = (what) => (error) => {
    log(`監聽${what}失敗：`, error.message);
    onWatchError?.();
  };

  migrateLegacy(db, { log }).catch((error) => log("搬舊的帳號監控設定失敗：", error.message)).finally(() => {
    db.collection("rentals").onSnapshot((snapshot) => {
      const next = new Set();
      snapshot.forEach((document) => next.add(document.id));
      rentalUids = next;
      sync();
    }, fail("租戶"));
    db.collection("watchSettings").onSnapshot((snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, document.data()));
      settingsDocs = next;
      sync();
    }, fail("帳號監控設定"));
  });
  setInterval(() => watches.forEach((watch) => watch.check()), WATCH_INTERVAL_MS);
  return { watches };
}
