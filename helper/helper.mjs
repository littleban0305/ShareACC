// ShareACC 網站小助理
// 放在家用網路（Wi-Fi 或行動網路）的舊手機上，用 Termux 跑：node helper.mjs（平常用 ./start.sh）
// 一支程式做兩件事：
//   1. 讀 Steam 庫存（網站按「立即讀取」、管理頁上架時）
//   2. Steam 交易機器人，自動送交易報價出貨（選用：有 bot-config.json 才會開）
//   3. 每 10 分鐘檢查租借帳號有沒有被偷改設定（管理頁「帳單」填了租借帳號 SteamID64 才會開始）
// 每分鐘把在線狀態寫到 Firestore 的 helperStatus/main，網站看到就會顯示綠點 online，超過 3 分鐘沒更新就顯示紅點 offline。
// 需要同資料夾的 serviceAccount.json，取得方式見 README.md。

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import os from "node:os";
import { startInventory } from "./inventory.mjs";
import { startTradeBot, BOT_CONFIG_PATH, ntfyPush } from "./trade-bot.mjs";
import { startWatch } from "./watch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HEARTBEAT_MS = 60 * 1000;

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
  const inventory = startInventory({ db, log: (...args) => log("[讀庫存]", ...args), onWatchError: restartSoon });
  log("讀庫存功能就緒");

  const push = ntfyPush();
  startWatch({ db, push, log: (...args) => log("[帳號監控]", ...args), onWatchError: restartSoon });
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

  const beat = async () => {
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
    } catch (error) {
      log("回報在線狀態失敗：", error.message);
    }
  };
  beat();
  setInterval(beat, HEARTBEAT_MS);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
