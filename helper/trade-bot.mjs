// ShareACC 網站小助理：Steam 交易機器人的部分（選用）
// 有 bot-config.json 才會啟動，設定方式見 README.md。由 helper.mjs 啟動，這支只放功能。
// 帳號密碼、驗證器密鑰只存在這台手機，不會上傳到任何地方。

import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { createBot } from "./bot-core.mjs";
import { steamGate } from "./steam-gate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(HERE, "bot-data");
const TOKEN_FILE = join(DATA_DIR, "refresh-token.txt");
const POLL_FILE = join(DATA_DIR, "poll-data.json");
export const BOT_CONFIG_PATH = join(HERE, "bot-config.json");

// 設定有問題時丟出錯誤，由 helper.mjs 印出來，讀庫存的功能照常跑
function fail(message) {
  throw new Error(message);
}

function readJson(path, what) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`${what}讀取失敗（${path}）：${error.message}`);
  }
}

// ---------- 設定 ----------

function loadConfig() {
  const config = readJson(BOT_CONFIG_PATH, "bot-config.json ");
  let maFile = {};
  if (config.maFile) {
    const maPath = isAbsolute(config.maFile) ? config.maFile : join(HERE, config.maFile);
    if (!existsSync(maPath)) fail(`找不到 maFile：${maPath}`);
    const raw = readFileSync(maPath, "utf8");
    try {
      maFile = JSON.parse(raw);
    } catch {
      fail("maFile 打不開，可能有加密。請在 Steam Desktop Authenticator 的設定裡移除加密（Manage Encryption → 留空）再重新複製。");
    }
  }
  const account = {
    accountName: String(config.accountName || maFile.account_name || ""),
    password: String(config.password || ""),
    sharedSecret: String(config.sharedSecret || maFile.shared_secret || ""),
    identitySecret: String(config.identitySecret || maFile.identity_secret || "")
  };
  if (!account.accountName) fail("bot-config.json 缺少 accountName（或 maFile 裡的 account_name）");
  // 沒有 maFile 也能跑（半自動模式）：登入時輸入一次 Steam App 上的驗證碼，送出的報價要自己到 Steam App 按確認
  if (!account.password && !existsSync(TOKEN_FILE)) fail("bot-config.json 缺少 password（第一次登入需要）");
  return {
    account,
    autoPurchase: config.autoPurchase !== false,
    offerTimeoutMinutes: Math.max(10, Number(config.offerTimeoutMinutes) || 24 * 60),
    ownerSteamIds: Array.isArray(config.ownerSteamIds) ? config.ownerSteamIds.map(String) : [],
    declineUnknownOffers: config.declineUnknownOffers === undefined ? Boolean(account.identitySecret) : config.declineUnknownOffers !== false,
    ntfyTopic: ntfyTopic(config.ntfyTopic)
  };
}

// 手機推播（ntfy App）：頻道名稱只能用英文、數字、底線、減號，空白就不送
function ntfyTopic(value) {
  const topic = String(value || "").trim();
  if (!topic) return "";
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(topic)) fail("bot-config.json 的 ntfyTopic 只能用英文、數字、底線（_）、減號（-），長度 6～64 個字");
  return topic;
}

// 送到 ntfy.sh。只送訂單編號和物品名稱，不會送密碼、金鑰或交易連結
async function sendNtfy(topic, { title, message }) {
  const response = await fetch("https://ntfy.sh/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic, title, message, tags: ["bell"], priority: 4 })
  });
  if (!response.ok) throw new Error(`ntfy 回應 ${response.status}`);
}

// ---------- Steam ----------

const STATE_NAMES = {
  Active: "sent",
  Accepted: "accepted",
  Countered: "countered",
  Expired: "expired",
  Canceled: "canceled",
  Declined: "declined",
  InvalidItems: "invalid",
  CreatedNeedsConfirmation: "confirming",
  CanceledBySecondFactor: "canceled_2fa",
  InEscrow: "escrow"
};

function userError(message) {
  return Object.assign(new Error(message), { userFault: true });
}

// Steam 錯誤頁裡那句話（<div id="error_msg">…</div>），例如「XXX is not available to trade」
export function tradeErrorText(html) {
  const match = String(html || "").match(/<div id="error_msg">\s*([\s\S]*?)\s*<\/div>/);
  return match ? match[1].replace(/<[^>]*>/g, " ").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 200) : "";
}

// 對方帳號現在不能交易：不重試（再試也一樣），交給管理員，訊息講清楚
export function partnerError(steamMessage) {
  return Object.assign(new Error(`租借帳號現在不能交易，Steam 說：「${steamMessage}」。常見原因是 Steam 手機驗證器開不到 15 天、最近改過密碼或換裝置登入。請到「管理 → 租借帳號」幫這個帳號填「交易限制到」（Steam 有寫可以交易的日期），再按「重新交給小助理」，小助理會等到那時候自動送出；或直接取消這筆訂單，還沒扣點數`), { partnerRestricted: true, steamMessage });
}

function explainSendError(error) {
  const eresult = Number(error?.eresult);
  if (eresult === 15) return userError("機器人沒辦法送交易給你：交易連結可能失效、Steam 帳號被限制交易，或庫存不是公開的。請到「設定」確認交易連結後再試一次");
  if (eresult === 25) return new Error("對方或機器人的庫存滿了");
  if (eresult === 26) return new Error("有物品已經不在庫存裡了");
  if (eresult === 16 || eresult === 20) return Object.assign(new Error("Steam 暫時連不上，稍後再試"), { temporary: true });
  if (eresult === 84) return Object.assign(new Error("Steam 限流（送太多報價），稍後再試"), { rateLimited: true });
  // HTTP error 429 之類的：保留原本的訊息和代碼，讓 bot-core 判斷要不要等一下再試
  return Object.assign(new Error(error?.message || "未知錯誤"), { code: error?.code, statusCode: error?.statusCode });
}

// 啟動交易機器人，回傳 status() 給 helper.mjs 回報在線狀態
// 帳號監控（watch.mjs）也用同一個 ntfy 頻道。沒有 bot-config.json 或沒填 ntfyTopic 就回傳 null（不推播）
export function ntfyPush() {
  try {
    if (!existsSync(BOT_CONFIG_PATH)) return null;
    const topic = ntfyTopic(JSON.parse(readFileSync(BOT_CONFIG_PATH, "utf8")).ntfyTopic);
    return topic ? (payload) => sendNtfy(topic, payload) : null;
  } catch {
    return null;
  }
}

export async function startTradeBot({ db, FieldValue, log, onWatchError }) {
  const config = loadConfig();
  mkdirSync(DATA_DIR, { recursive: true });

  const [{ default: SteamUser }, { default: SteamCommunity }, { default: TradeOfferManager }, { default: SteamTotp }] = await Promise.all([
    import("steam-user"), import("steamcommunity"), import("steam-tradeoffer-manager"), import("steam-totp")
  ]);

  const stateName = (state) => STATE_NAMES[TradeOfferManager.ETradeOfferState[state]] || "sent";
  const { account } = config;

  const client = new SteamUser({ dataDirectory: DATA_DIR, renewRefreshTokens: true, autoRelogin: true });
  const community = new SteamCommunity();
  const manager = new TradeOfferManager({
    steam: client,
    community,
    language: "tchinese",
    pollInterval: 30 * 1000,
    cancelTime: config.offerTimeoutMinutes * 60 * 1000,
    // 半自動模式要等你在 Steam App 確認，等久一點
    pendingCancelTime: account.identitySecret ? 30 * 60 * 1000 : config.offerTimeoutMinutes * 60 * 1000,
    useAccessToken: true,
    pollData: existsSync(POLL_FILE) ? readJson(POLL_FILE, "poll-data.json ") : undefined
  });
  let ready = false;
  let usingToken = false;
  let stopped = "";

  const call = (fn) => new Promise((resolve, reject) => fn((error, ...values) => (error ? reject(error) : resolve(values))));

  async function confirm(offerId) {
    if (!account.identitySecret) return false;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await call((done) => community.acceptConfirmationForObject(account.identitySecret, offerId, done));
        return true;
      } catch (error) {
        log(`確認報價 ${offerId} 失敗（第 ${attempt} 次）：`, error.message);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    return false;
  }

  // 把 Steam 回的錯誤完整印出來（哪一步、HTTP 代碼、eresult、回應開頭），才看得出真正原因
  function logSendError(stage, error) {
    const body = typeof error?.body === "string" ? error.body : error?.body ? JSON.stringify(error.body) : "";
    const extra = [error?.eresult ? `eresult=${error.eresult}` : "", body ? `回應：${body.replace(/\s+/g, " ").slice(0, 160)}` : ""].filter(Boolean).join("，");
    log(`送報價失敗（${stage}）：${error?.message || error}${extra ? `（${extra}）` : ""}`);
  }

  // v2.8.20：送之前先打開「新交易報價」頁面，看對方現在能不能交易、交易會被暫留幾天。
  // 對方被 Steam 限制交易時（例如手機驗證器開不到 15 天），Steam 會回 HTTP 429 加一頁「XXX is not available to trade」，
  // 以前只看到 429 以為是限流、一直重試；現在讀出那句話，直接停下來告訴管理員。
  function checkPartner(offer, token) {
    const url = `https://steamcommunity.com/tradeoffer/new/?partner=${offer.partner.accountid}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
    return steamGate.run(() => new Promise((resolve, reject) => {
      community.httpRequestGet(url, { checkTradeError: false }, (error, response, body) => {
        const page = typeof body === "string" ? body : "";
        const steamMessage = tradeErrorText(page);
        if (steamMessage) {
          log(`對方現在不能交易（HTTP ${response?.statusCode || "?"}）：${steamMessage}`);
          reject(partnerError(steamMessage));
          return;
        }
        if (error || response?.statusCode !== 200) {
          const failure = Object.assign(new Error(error?.message || `HTTP error ${response?.statusCode}`), { code: error?.code || response?.statusCode });
          logSendError("讀新交易報價頁面", Object.assign(failure, { body: page.slice(0, 300) }));
          reject(failure);
          return;
        }
        const days = (name) => Number((page.match(new RegExp(`${name}\\s*=\\s*(\\d+)`)) || [])[1]) || 0;
        resolve({ me: days("g_daysMyEscrow"), them: days("g_daysTheirEscrow") });
      }, "tradeoffermanager");
    }));
  }

  const steam = {
    ready: () => ready,
    steamId: () => client.steamID?.getSteamID64() || "",
    async getInventory() {
      const [items] = await steamGate.run(() => call((done) => manager.getInventoryContents(730, 2, true, done)));
      return items.map((item) => ({ assetid: String(item.assetid), marketHashName: String(item.market_hash_name || "") }));
    },
    // 賣回：讀租借帳號的 CS2 庫存（要公開），tradable = false 代表還在交易保護或冷卻中
    async getPartnerInventory(steamId) {
      const [items] = await steamGate.run(() => call((done) => manager.getUserInventoryContents(steamId, 730, 2, false, done)));
      return items.map((item) => ({ assetid: String(item.assetid), marketHashName: String(item.market_hash_name || ""), tradable: item.tradable !== false }));
    },
    // 交易完成後，送出去的物品在對方那邊的新 assetid
    async getExchange(offerId) {
      const [offer] = await call((done) => manager.getOffer(offerId, done));
      const [, , , sentItems] = await call((done) => offer.getExchangeDetails(done));
      return (sentItems || []).map((item) => ({ assetid: String(item.assetid), newAssetId: String(item.new_assetid || ""), marketHashName: String(item.market_hash_name || "") }));
    },
    async sendOffer({ tradeUrl, give, receive, message }) {
      let offer;
      try {
        offer = manager.createOffer(tradeUrl);
      } catch {
        throw userError("Steam 交易連結格式不正確，請到「設定」重新貼上交易連結後再試一次");
      }
      const hold = await checkPartner(offer, new URL(tradeUrl).searchParams.get("token") || "");
      const them = { escrowDays: hold.them };
      const me = { escrowDays: hold.me };
      if (them?.escrowDays > 0) {
        throw userError(`你的 Steam 帳號交易會被暫留 ${them.escrowDays} 天（通常是 Steam 手機驗證器還沒開滿 7 天）。開好驗證器之後再試一次就能馬上完成`);
      }
      if (me?.escrowDays > 0) throw new Error(`機器人帳號的交易會被暫留 ${me.escrowDays} 天，請檢查機器人的手機驗證器`);
      give.forEach((assetid) => offer.addMyItem({ appid: 730, contextid: "2", assetid }));
      receive.forEach((assetid) => offer.addTheirItem({ appid: 730, contextid: "2", assetid }));
      offer.setMessage(message);
      let status;
      try {
        [status] = await steamGate.run(() => call((done) => offer.send(done)));
      } catch (error) {
        logSendError("送出報價", error);
        throw explainSendError(error);
      }
      if (status === "pending") {
        const confirmed = await confirm(offer.id);
        if (!confirmed) {
          return { offerId: offer.id, state: "confirming", message: account.identitySecret ? "報價已建立，但機器人的手機確認失敗，請到 Steam App 確認" : "請到 Steam App 的「確認」按確認這筆交易報價" };
        }
      }
      return { offerId: offer.id, state: "sent" };
    },
    // v2.8.19：送之前先找最近兩天送出的報價裡，有沒有同一則留言、同一個對象的（重試時避免送兩次）
    // 這是 Steam Web API（用登入的 access token），跟讀庫存的限流分開算
    async findSentOffer({ message, partner, since = 0 }) {
      const cutoff = new Date(Math.max(Number(since) || 0, Date.now() - 2 * 24 * 60 * 60 * 1000) - 60 * 1000);
      const [sent] = await call((done) => manager.getOffers(TradeOfferManager.EOfferFilter.All, cutoff, done));
      const keep = ["sent", "confirming", "escrow", "accepted"];
      const match = (sent || [])
        .filter((offer) => offer.message === message && (!partner || offer.partner?.getSteamID64?.() === partner) && keep.includes(stateName(offer.state)))
        .sort((a, b) => Number(b.created || 0) - Number(a.created || 0))[0];
      if (!match) return null;
      const names = {};
      (match.itemsToGive || []).forEach((item) => { names[String(item.assetid)] = String(item.market_hash_name || ""); });
      return {
        offerId: String(match.id),
        state: stateName(match.state),
        give: (match.itemsToGive || []).map((item) => String(item.assetid)),
        receive: (match.itemsToReceive || []).map((item) => String(item.assetid)),
        names
      };
    },
    async cancelOffer(offerId) {
      const [offer] = await call((done) => manager.getOffer(offerId, done));
      await call((done) => offer.cancel(done));
    },
    async getOfferState(offerId) {
      const [offer] = await call((done) => manager.getOffer(offerId, done));
      return stateName(offer.state);
    }
  };

  const bot = createBot({
    db,
    steam,
    FieldValue,
    log,
    config: {
      ...config,
      onWatchError,
      pushNotify: config.ntfyTopic ? (payload) => sendNtfy(config.ntfyTopic, payload) : null
    }
  });

  // ---------- Steam 事件 ----------

  manager.on("pollData", (data) => {
    try {
      writeFileSync(POLL_FILE, JSON.stringify(data));
    } catch (error) {
      log("存 poll-data 失敗：", error.message);
    }
  });

  manager.on("sentOfferChanged", (offer) => {
    bot.onOfferChanged(offer.id, stateName(offer.state)).catch((error) => log("更新報價狀態失敗：", error.message));
  });

  manager.on("sentOfferCanceled", (offer, reason) => {
    bot.onOfferChanged(offer.id, reason === "cancelTime" ? "expired" : "canceled").catch((error) => log("更新報價狀態失敗：", error.message));
  });

  manager.on("sentPendingOfferCanceled", (offer) => {
    bot.onOfferChanged(offer.id, "canceled").catch((error) => log("更新報價狀態失敗：", error.message));
  });

  manager.on("newOffer", (offer) => {
    const partner = offer.partner.getSteamID64();
    const decision = bot.decideIncoming({ partner, giving: offer.itemsToGive.length, receiving: offer.itemsToReceive.length });
    if (decision === "accept") {
      offer.accept(async (error, status) => {
        if (error) return log(`收下補貨報價 ${offer.id} 失敗：`, error.message);
        if (status === "pending") await confirm(offer.id);
        log(`收下 ${partner} 送來的 ${offer.itemsToReceive.length} 件物品`);
        setTimeout(() => bot.requestInventoryRefresh("admin", steam.steamId()), 15000);
      });
    } else if (decision === "decline") {
      offer.decline((error) => log(error ? `拒絕報價 ${offer.id} 失敗：${error.message}` : `拒絕了 ${partner} 的報價 ${offer.id}`));
    }
  });

  // ---------- 登入 ----------

  function logOn() {
    if (existsSync(TOKEN_FILE)) {
      usingToken = true;
      client.logOn({ refreshToken: readFileSync(TOKEN_FILE, "utf8").trim(), machineName: "ShareACC helper" });
    } else {
      usingToken = false;
      const details = { accountName: account.accountName, password: account.password, machineName: "ShareACC helper" };
      if (account.sharedSecret) details.twoFactorCode = SteamTotp.generateAuthCode(account.sharedSecret);
      client.logOn(details);
    }
  }

  client.on("steamGuard", async (domain, callback, lastCodeWrong) => {
    if (account.sharedSecret && !domain) {
      setTimeout(() => callback(SteamTotp.generateAuthCode(account.sharedSecret)), lastCodeWrong ? 30000 : 0);
      return;
    }
    // 半自動模式：第一次登入要手動輸入驗證碼，之後會記住登入狀態
    if (!process.stdin.isTTY) {
      stopped = "需要輸入 Steam Guard 驗證碼";
      log("需要輸入 Steam Guard 驗證碼：請先在 Termux 手動執行一次 node helper.mjs 登入，之後再用 start.sh。交易功能先暫停，讀庫存照常");
      client.logOff();
      return;
    }
    const { createInterface } = await import("node:readline/promises");
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const where = domain ? `寄到 ${domain} 的電子郵件` : "手機 Steam App（Steam Guard）";
    const code = await prompt.question(`${lastCodeWrong ? "驗證碼錯了，" : ""}請輸入${where}上的驗證碼：`);
    prompt.close();
    callback(code.trim());
  });

  client.on("refreshToken", (token) => {
    writeFileSync(TOKEN_FILE, token, { mode: 0o600 });
  });

  client.on("loggedOn", () => {
    log(`已登入 Steam（${client.steamID.getSteamID64()}）`);
    client.setPersona(SteamUser.EPersonaState.Online);
  });

  let webSessions = 0;
  client.on("webSession", (sessionId, cookies) => {
    webSessions += 1;
    // 正常只會在啟動和每天換一次；一小時內出現很多次代表一直重新登入（Steam 也會因為這樣限流）
    log(`取得 Steam 網頁登入（啟動後第 ${webSessions} 次）`);
    community.setCookies(cookies);
    manager.setCookies(cookies, (error) => {
      if (error) {
        log("交易功能啟動失敗：", error.message);
        return;
      }
      const firstTime = !ready;
      ready = true;
      if (firstTime) {
        log(`交易功能就緒，${config.autoPurchase ? "購買訂單會自動送出" : "只處理管理員交給機器人的訂單"}`);
        if (!account.identitySecret) log("半自動模式：送出的報價要到手機 Steam App →「確認」按確認，買家才收得到");
        log(config.ntfyTopic ? "報價要確認時會推播到 ntfy App" : "沒有設定 ntfyTopic，報價要確認時不會推播到手機");
      }
      bot.onSteamReady();
    });
  });

  community.on("sessionExpired", () => {
    log("Steam 網頁登入過期，重新登入");
    client.webLogOn();
  });

  client.on("disconnected", () => {
    ready = false;
    log("跟 Steam 斷線了，會自動重連");
  });

  client.on("error", (error) => {
    ready = false;
    if (usingToken) {
      log("用記住的登入狀態登入失敗，改用帳號密碼：", error.message);
      try { unlinkSync(TOKEN_FILE); } catch { /* 沒有就算了 */ }
      if (!account.password) {
        stopped = "沒辦法重新登入";
        log("bot-config.json 沒有 password，沒辦法重新登入，交易功能先暫停");
        return;
      }
      setTimeout(logOn, 5000);
      return;
    }
    log("Steam 登入失敗，5 分鐘後再試：", error.message);
    setTimeout(logOn, 5 * 60 * 1000);
  });

  // ---------- 啟動 ----------

  bot.watch();
  logOn();

  return {
    status: () => ({
      loggedIn: ready,
      steamId: steam.steamId(),
      autoPurchase: config.autoPurchase,
      stopped,
      ...bot.stats()
    })
  };
}
