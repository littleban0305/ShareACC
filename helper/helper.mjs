// ShareACC 網站小助理
// 放在家用網路（Wi-Fi 或行動網路）的舊手機上，用 Termux 跑：node helper.mjs（平常用 ./start.sh）
// 一支程式做這幾件事：
//   1. 讀 Steam 庫存（網站按「立即讀取」、管理頁上架時）
//   2. Steam 交易機器人，自動送交易報價出貨（選用：有 bot-config.json 才會開）
//   3. 每 10 分鐘檢查租借帳號有沒有被偷改設定（管理頁「帳單」填了租借帳號 SteamID64 才會開始）
//   4. v2.7 租借帳號名冊：只填 SteamID64，小助理自動讀名稱、頭像、公開狀態、VAC 紀錄、建立時間（accounts.mjs）
//   5. v2.8 鎖定物品：偵測登記的物品有沒有從主帳號放進租借帳號、處理租戶的「申請鎖定」（扣點、鎖定、通知）（locks.mjs）
//   6. v2.8.41 永久刪除帳號：刪登入帳號和他在網站上的所有資料（deletions.mjs）
//   7. v2.8.43 每 10 分鐘檢查從 Steam 上架的商品還在不在主帳號物品欄，不在就暫時下架並通知管理員（listing-check.mjs）
// 讀庫存是整個網站唯一的讀法：平常閒著等請求，網站一送請求就醒來讀；offline 時送的請求會排隊，啟動後先處理。
// 每分鐘把在線狀態寫到 Firestore 的 helperStatus/main，網站看到就會顯示綠點 online，超過 3 分鐘沒更新就顯示紅點 offline。
// 需要同資料夾的 serviceAccount.json，取得方式見 README.md。

import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import os from "node:os";
import { startInventory, fetchInventory } from "./inventory.mjs";
import { startTradeBot, BOT_CONFIG_PATH, ntfyPush } from "./trade-bot.mjs";
import { startWatch, createQueue } from "./watch.mjs";
import { startAccounts, startRentalDetailSync } from "./accounts.mjs";
import { startLocks } from "./locks.mjs";
import { startDeletions } from "./deletions.mjs";
import { startListingCheck } from "./listing-check.mjs";
import { steamGate } from "./steam-gate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HEARTBEAT_MS = 60 * 1000;
const MAX_FAILED_BEATS = 5; // 連續 5 分鐘回報不出去（網路卡死），就結束讓 start.sh 重開
const ALIVE_FILE = join(HERE, ".alive"); // 看門狗（watchdog.sh）看這個檔案的時間判斷小助理有沒有卡住

function log(...args) {
  const time = new Date().toLocaleString("zh-TW", { hour12: false });
  console.log(`[${time}]`, ...args);
}

// Firestore 監聽斷掉就 30 秒後結束，start.sh 會自動重開
function restartSoon() {
  setTimeout(() => process.exit(1), 30000);
}

async function main() {
  const keyPath = process.env.SHAREACC_SERVICE_ACCOUNT || join(HERE, "serviceAccount.json");
  if (!existsSync(keyPath)) {
    console.error(`找不到 ${keyPath}\n請照 README.md 從 Firebase Console 下載服務帳戶金鑰，改名成 serviceAccount.json 放在這個資料夾。`);
    process.exit(1);
  }
  const { initializeApp, cert } = await import("firebase-admin/app");
  const { getFirestore, FieldValue } = await import("firebase-admin/firestore");
  const serviceAccount = JSON.parse(readFileSync(keyPath, "utf8"));
  initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore();
  const name = process.env.SHAREACC_HELPER_NAME || os.hostname() || "phone";

  log(`網站小助理啟動（${name}），專案 ${serviceAccount.project_id}`);
  // v2.8.19：所有讀 steamcommunity.com 的 fetch 排同一條隊、每次隔 5 秒，被限流就全部一起休息
  globalThis.fetch = steamGate.wrapFetch(globalThis.fetch.bind(globalThis));
  const inventory = startInventory({ db, log: (...args) => log("[讀庫存]", ...args), onWatchError: restartSoon });
  log("讀庫存功能就緒");

  const push = ntfyPush();
  const steamQueue = createQueue(); // 帳號監控和名冊共用，一個一個讀 Steam，免得被限流
  startWatch({ db, push, queue: steamQueue, log: (...args) => log("[帳號監控]", ...args), onWatchError: restartSoon });
  startAccounts({ db, queue: steamQueue, log: (...args) => log("[租借帳號]", ...args), onWatchError: restartSoon });
  startRentalDetailSync({ db, log: (...args) => log("[租借帳號]", ...args), onWatchError: restartSoon });
  log("租借帳號名冊自動讀取就緒");
  startLocks({ db, fetchInventory, queue: steamQueue, log: (...args) => log("[鎖定]", ...args), onWatchError: restartSoon });
  log("鎖定物品功能就緒");
  const { getAuth } = await import("firebase-admin/auth");
  startDeletions({ db, auth: getAuth(), log: (...args) => log("[刪除帳號]", ...args), onWatchError: restartSoon });
  log("刪除帳號功能就緒");
  log(push ? "帳號監控就緒（抓到變動會推播到 ntfy）" : "帳號監控就緒（沒有設定 ntfyTopic，不推播）");

  let tradeBot = null;
  let botProblem = "";
  if (existsSync(BOT_CONFIG_PATH)) {
    try {
      tradeBot = await startTradeBot({ db, FieldValue, log: (...args) => log("[交易]", ...args), onWatchError: restartSoon });
    } catch (error) {
      botProblem = error.message;
      log("交易功能沒有啟動：", error.message, "（讀庫存照常）");
    }
  } else {
    log("沒有 bot-config.json，只開讀庫存功能");
  }

  // 主帳號 SteamID64：交易機器人登入的帳號；沒開機器人就用管理頁上次讀庫存的帳號
  const mainSteamId = async () => {
    const botId = tradeBot?.status()?.steamId || "";
    if (/^\d{17}$/.test(botId)) return botId;
    const request = await db.collection("inventoryRequests").doc("admin").get().catch(() => null);
    return String(request?.data()?.steamId || "");
  };
  startListingCheck({ db, fetchInventory, getSteamId: mainSteamId, push, queue: steamQueue, log: (...args) => log("[商品檢查]", ...args) });
  log("上架商品檢查就緒（每 10 分鐘）");

  let failedBeats = 0;
  const beat = async () => {
    try {
      writeFileSync(ALIVE_FILE, String(Math.floor(Date.now() / 1000)));
    } catch {
      // 寫不了就算了
    }
    inventory.poll();
    const bot = tradeBot?.status() || {};
    try {
      await db.collection("helperStatus").doc("main").set({
        name,
        lastSeen: Date.now(),
        inventory: inventory.stats(),
        botEnabled: Boolean(tradeBot),
        botProblem: botProblem || bot.stopped || "",
        loggedIn: Boolean(bot.loggedIn),
        steamId: bot.steamId || "",
        autoPurchase: Boolean(bot.autoPurchase),
        active: Number(bot.active) || 0,
        open: Number(bot.open) || 0
      });
      failedBeats = 0;
    } catch (error) {
      failedBeats += 1;
      log("回報在線狀態失敗：", error.message);
      if (failedBeats >= MAX_FAILED_BEATS) {
        log("連續回報失敗，重新啟動小助理");
        process.exit(1);
      }
    }
  };
  beat();
  setInterval(beat, HEARTBEAT_MS);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
