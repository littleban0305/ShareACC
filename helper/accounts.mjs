// ShareACC 網站小助理：租借帳號名冊自動讀 Steam 公開資料（v2.7）
// 管理頁「租戶 → 租借帳號」新增帳號只填 SteamID64，網站寫 refreshRequestedAt；打開名冊時也會再要一次（10 分鐘最多一次）。
// 小助理看到 refreshRequestedAt 跟上次處理的 checkedRequest 不一樣，就讀
//   https://steamcommunity.com/profiles/{SteamID64}/?xml=1（Steam 公開資料，不用 API key、不用登入）
// 寫回 rentalAccounts/{id}：名稱、頭像、個人檔案公開狀態、VAC 封鎖紀錄、帳號建立時間。
// 小助理離線時網站送的要求留在 Firestore，小助理一啟動，監聽一開始就會讀到，等於排隊補做。
// 只讀公開網頁，不需要也不會用到帳號的密碼或 Steam Guard。由 helper.mjs 啟動。

const USER_AGENT = "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
const STEAM_GAP_MS = 3000;

function xmlTag(xml, tag) {
  const match = new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))</${tag}>`).exec(String(xml || ""));
  if (!match) return null;
  return String(match[1] ?? match[2] ?? "").trim();
}

// 「December 11, 2017」→ 台灣時間那天 0 點的毫秒；看不懂回 0
export function parseMemberSince(value) {
  const match = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/.exec(String(value || "").trim());
  if (!match) return 0;
  const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const month = months.indexOf(match[1].toLowerCase());
  if (month < 0) return 0;
  return Date.UTC(Number(match[3]), month, Number(match[2])) - 8 * 60 * 60 * 1000;
}

// Steam 公開資料 XML → 名冊要的欄位。找不到帳號回 { notFound: true }，看不懂回 null
export function parseAccountXml(xml) {
  const error = xmlTag(xml, "error");
  if (error !== null) return { notFound: true, message: error.slice(0, 120) };
  const name = xmlTag(xml, "steamID");
  if (name === null) return null;
  const vac = xmlTag(xml, "vacBanned");
  const memberSince = (xmlTag(xml, "memberSince") || "").slice(0, 40);
  return {
    steamName: name.slice(0, 64),
    avatar: (xmlTag(xml, "avatarFull") || "").slice(0, 300),
    privacy: (xmlTag(xml, "privacyState") || "").slice(0, 30),
    vacBanned: vac === null ? null : vac !== "0",
    memberSince,
    memberSinceMs: parseMemberSince(memberSince)
  };
}

// 網站要求了、而且還沒處理過這次要求（用 refreshRequestedAt 本身比對，不用比時間，手機時間不準也不會一直重讀）
export function needsRefresh(data) {
  if (!data) return false;
  if (data.refreshRequestedAt === undefined) return !data.profileCheckedAt;
  return Number(data.refreshRequestedAt) !== Number(data.checkedRequest);
}

export async function readAccount(steamId, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`https://steamcommunity.com/profiles/${steamId}/?xml=1`, { headers: { Accept: "text/xml", "User-Agent": USER_AGENT } });
  if (response.status === 429) throw new Error("Steam 暫時限流，等一下會再讀");
  if (!response.ok) throw new Error(`讀不到 Steam 資料（HTTP ${response.status}）`);
  const parsed = parseAccountXml(await response.text());
  if (!parsed) throw new Error("Steam 回傳的資料看不懂");
  if (parsed.notFound) throw new Error("Steam 找不到這個 SteamID64 的帳號");
  return parsed;
}

// 讀一個帳號並寫回。成功或失敗都記下這次處理的是哪一次要求，免得一直重讀
export async function refreshAccount(reference, data, { fetchImpl = fetch, now = () => Date.now(), log = () => {} } = {}) {
  const checkedRequest = Number(data.refreshRequestedAt) || 0;
  try {
    const info = await readAccount(String(data.steamId || ""), { fetchImpl });
    const update = { ...info, profileError: "", profileCheckedAt: now(), checkedRequest };
    if (update.vacBanned === null) delete update.vacBanned;
    if (!update.steamName) delete update.steamName;
    await reference.update(update);
    log(`租借帳號 ${data.steamId} 讀到了：${info.steamName}${info.privacy !== "public" ? "（個人檔案沒公開）" : ""}${info.vacBanned ? "（有 VAC 紀錄）" : ""}`);
  } catch (error) {
    await reference.update({ profileError: String(error.message || error).slice(0, 200), profileCheckedAt: now(), checkedRequest });
    log(`租借帳號 ${data.steamId} 讀取失敗：`, error.message);
  }
}

export function startAccounts({ db, queue, log = () => {}, onWatchError, fetchImpl = fetch }) {
  const inFlight = new Set();
  db.collection("rentalAccounts").onSnapshot((snapshot) => {
    snapshot.forEach((document) => {
      const data = document.data();
      const key = `${document.id}:${data.refreshRequestedAt}`;
      if (!needsRefresh(data) || !/^\d{17}$/.test(String(data.steamId || "")) || inFlight.has(key)) return;
      inFlight.add(key);
      queue(async () => {
        await refreshAccount(document.ref, data, { fetchImpl, log });
        await new Promise((resolve) => setTimeout(resolve, STEAM_GAP_MS));
      }).finally(() => inFlight.delete(key));
    });
  }, (error) => {
    log("監聽租借帳號名冊失敗：", error.message);
    onWatchError?.();
  });
}

// v2.8.32：租借帳號的名稱、頭像、交易限制直接由小助理抄到租戶的 rentals/{uid}（accountName、accountAvatar、accountTradeLockUntil），
// 歡迎視窗、商店的交易限制提示都讀這裡。以前只有管理員打開網站時才抄，管理員那邊的網頁是舊版快取或還沒打開就不會更新。
// 只抄給「現在租著這個帳號」的租戶（rentals.accountSteamId 跟名冊的 SteamID64 一樣）；租約結束（accountSteamId 空了）就清空。
export function rentalDetailUpdates(rentals, accounts) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const updates = [];
  for (const rental of rentals) {
    const account = byId.get(String(rental.accountId || ""));
    const active = Boolean(account) && /^\d{17}$/.test(String(rental.accountSteamId || "")) && String(rental.accountSteamId) === String(account.steamId || "");
    const want = active
      ? {
        accountName: String(account.steamName || "").slice(0, 100),
        accountAvatar: /^https:\/\//.test(String(account.avatar || "")) ? String(account.avatar).slice(0, 300) : "",
        accountTradeLockUntil: Math.max(0, Math.round(Number(account.tradeLockUntil) || 0))
      }
      : { accountName: "", accountAvatar: "", accountTradeLockUntil: 0 };
    // 還沒指派帳號、名冊還沒讀到這個帳號：不動
    if (!active && rental.accountSteamId && !account) continue;
    const same = (rental.accountName || "") === want.accountName && (rental.accountAvatar || "") === want.accountAvatar
      && (Number(rental.accountTradeLockUntil) || 0) === want.accountTradeLockUntil;
    if (!same) updates.push({ uid: rental.uid, data: want });
  }
  return updates;
}

export function startRentalDetailSync({ db, log = () => {}, onWatchError, now = () => Date.now() }) {
  let rentals = null;
  let accounts = null;
  let running = false;
  let again = false;
  async function run() {
    if (!rentals || !accounts) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      for (const { uid, data } of rentalDetailUpdates(rentals, accounts)) {
        try {
          await db.collection("rentals").doc(uid).update({ ...data, updatedAt: now() });
          log(`租戶 ${uid.slice(0, 6)} 的租借帳號資料已更新：${data.accountName || "（清空）"}`);
        } catch (error) {
          log("更新租戶的租借帳號資料失敗：", error.message);
        }
      }
    } finally {
      running = false;
      if (again) {
        again = false;
        run();
      }
    }
  }
  const fail = (error) => {
    log("監聽租戶／名冊失敗：", error.message);
    onWatchError?.();
  };
  db.collection("rentals").onSnapshot((snapshot) => {
    rentals = snapshot.docs.map((document) => ({ uid: document.id, ...document.data() }));
    run();
  }, fail);
  db.collection("rentalAccounts").onSnapshot((snapshot) => {
    accounts = snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
    run();
  }, fail);
}
