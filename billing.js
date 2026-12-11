// ShareACC v1.0 — 帳單計算（台灣時間）
// 合約第二條：每月 1 號繳費，1～7 號是寬限期，8 號起每天 +NT5，逾期超過 14 天可停權
(() => {
  const DAY = 86400000;
  const TZ_OFFSET = 8 * 3600000; // 台灣 UTC+8，沒有日光節約
  const rules = () => window.SACC_CONFIG.rules;

  // 把時間換成台灣的年月日時
  function parts(ms = Date.now()) {
    const d = new Date(ms + TZ_OFFSET);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), wd: d.getUTCDay() };
  }

  // 台灣時間某天 00:00 的毫秒值
  function taipeiMidnight(y, m, d) {
    return Date.UTC(y, m - 1, d) - TZ_OFFSET;
  }

  const pad = (n) => String(n).padStart(2, "0");

  function monthKey(ms = Date.now()) {
    const p = parts(ms);
    return `${p.y}-${pad(p.m)}`;
  }

  function dayKey(ms = Date.now()) {
    const p = parts(ms);
    return `${p.y}${pad(p.m)}${pad(p.d)}`;
  }

  function addMonths(key, n) {
    const [y, m] = key.split("-").map(Number);
    const total = y * 12 + (m - 1) + n;
    return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
  }

  // startKey 到 endKey（都包含）之間的所有月份
  function monthRange(startKey, endKey) {
    const list = [];
    for (let key = startKey; key <= endKey && list.length < 240; key = addMonths(key, 1)) list.push(key);
    return list;
  }

  // 逾期從寬限期隔天（8 號）00:00 開始算
  function lateStart(month) {
    const [y, m] = month.split("-").map(Number);
    return taipeiMidnight(y, m, rules().graceDays + 1);
  }

  // 逾期天數：8 號當天算第 1 天
  function lateDays(bill, at = Date.now()) {
    if (bill.kind !== "monthly") return 0;
    const time = bill.status === "paid" ? bill.paidAt : at;
    const start = lateStart(bill.month);
    if (time < start) return 0;
    return Math.floor((time - start) / DAY) + 1;
  }

  function extrasTotal(bill) {
    return (bill.extras || []).reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  }

  function lateFee(bill, at = Date.now()) {
    if (bill.status === "waived") return 0;
    if (bill.status === "paid") return bill.lateFee || 0;
    return lateDays(bill, at) * rules().lateFeePerDay;
  }

  function total(bill, at = Date.now()) {
    if (bill.status === "waived") return 0;
    return (bill.base || 0) + extrasTotal(bill) + lateFee(bill, at);
  }

  function canSuspend(bill, at = Date.now()) {
    return bill.status === "unpaid" && lateDays(bill, at) > rules().suspendAfterLateDays;
  }

  // 已付清的月租數（試用月不會有帳單，所以不會算進去）
  function paidMonths(bills) {
    return bills.filter((bill) => bill.kind === "monthly" && bill.status === "paid").length;
  }

  // 這個承租人「應該要有」的月租帳單月份：試用月的下個月 ～ 這個月
  function dueMonths(tenant, at = Date.now()) {
    if (!tenant.startMonth) return [];
    const last = tenant.endMonth && tenant.endMonth < monthKey(at) ? tenant.endMonth : monthKey(at);
    const first = addMonths(tenant.startMonth, 1);
    return first > last ? [] : monthRange(first, last);
  }

  function isTrial(tenant, at = Date.now()) {
    return tenant?.status === "active" && tenant.startMonth === monthKey(at);
  }

  window.SACC_BILLING = {
    DAY, parts, taipeiMidnight, monthKey, dayKey, addMonths, monthRange,
    lateStart, lateDays, extrasTotal, lateFee, total, canSuspend, paidMonths, dueMonths, isTrial
  };
})();
