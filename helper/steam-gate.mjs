// v2.8.19 Steam 排隊：小助理所有跟 steamcommunity.com 要資料的動作（讀庫存、帳號監控、名冊、鎖定、送交易報價）
// 都排同一條隊，每次至少隔 GAP_MS；任何一個被 Steam 限流（HTTP 429），全部一起休息，不再繼續敲 Steam。
// 以前每個功能各自排隊，剛好同時讀 Steam 時會一口氣打很多次，容易被限流。

export const GAP_MS = 5000;
export const COOLDOWNS_MS = [2 * 60 * 1000, 5 * 60 * 1000, 10 * 60 * 1000]; // 連續被限流就休息更久
const STRIKE_RESET_MS = 30 * 60 * 1000; // 30 分鐘沒再被限流，就從頭算

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isRateLimit(error) {
  if (!error) return false;
  if (error.rateLimited) return true;
  if (Number(error.code) === 429 || Number(error.statusCode) === 429 || Number(error.eresult) === 84) return true;
  return /\b429\b|too many requests|ratelimit/i.test(String(error.message || ""));
}

export function createGate({ gapMs = GAP_MS, cooldownsMs = COOLDOWNS_MS, now = () => Date.now(), wait = sleep, log = () => {} } = {}) {
  let tail = Promise.resolve();
  let last = -Infinity;
  let pausedUntil = 0;
  let strikes = 0;
  let lastStrikeAt = -Infinity;

  function limited() {
    const time = now();
    strikes = time - lastStrikeAt < STRIKE_RESET_MS ? Math.min(strikes + 1, cooldownsMs.length) : 1;
    lastStrikeAt = time;
    pausedUntil = Math.max(pausedUntil, time + cooldownsMs[strikes - 1]);
    log(`Steam 限流，所有讀 Steam 的動作暫停 ${Math.round(cooldownsMs[strikes - 1] / 1000)} 秒`);
  }

  // 排隊執行一個跟 Steam 要資料的動作
  function run(task) {
    const result = tail.then(async () => {
      const until = Math.max(pausedUntil, last + gapMs);
      if (until > now()) await wait(until - now());
      try {
        return await task();
      } catch (error) {
        if (isRateLimit(error)) limited();
        throw error;
      } finally {
        last = now();
      }
    });
    tail = result.catch(() => {});
    return result;
  }

  // 包住 fetch：只有 steamcommunity.com 要排隊，其他（Firebase 等）照常
  function wrapFetch(baseFetch) {
    return (url, options) => {
      if (!/^https:\/\/steamcommunity\.com\//.test(String(url?.url || url))) return baseFetch(url, options);
      return run(async () => {
        const response = await baseFetch(url, options);
        if (response?.status === 429) limited();
        return response;
      });
    };
  }

  return { run, wrapFetch, limited, pausedUntil: () => pausedUntil };
}

// 整支小助理共用一條隊（helper.mjs 把 fetch 包起來，trade-bot.mjs 送報價、讀庫存也用它）
export const steamGate = createGate({ log: (...args) => console.log(`[${new Date().toLocaleString("zh-TW", { hour12: false })}] [Steam 排隊]`, ...args) });
