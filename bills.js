// 月租帳單（ShareACC v1.3，v1.5 加上點數獎勵）
//   rentals/{uid}：租戶資料（管理員在管理頁「帳單」新增）
//   bills/{uid}_{YYYY-MM}：繳費紀錄（管理員按「已收款」時建立）
//   pointRewards/{uid}_{YYYY-MM}、pointRewards/{uid}_welcome：送過的點數（只能新增，不能改、不能刪，
//     所以同一期撤銷再按「已收款」、刪掉租戶再加回來，都不會重複送）
// 網站沒有自己的伺服器，所以帳單不用另外「產生」：
//   從租戶的第一期帳單月算到這個月，每個月沒有繳費紀錄就是未繳，
//   逾期天數和滯納金都在打開網頁時用台灣日期現算。
// 帳單通知：管理員打開網站時，自動幫還沒收到通知的租戶發通知（出帳、逾期、逾期超過 14 天）。
// 點數獎勵（合約第三條）：寬限期內按「已收款」自動送 10 點；首次租借 20 點由管理員在租戶卡片按一次（v2.8.7 從 30／50 調低）。
// v2.2 租借 →「方案」：顯示目前方案；取消訂閱＝租戶寫一筆 cancelRequests/{uid}，管理員在租戶頁看到後按「結束租借」。
// v2.4 VIP 方案：月租 NT200，每月準時繳清送 50 點＋準時 10 點，逾期都不送（v2.8.7 調整），可隨時自己改名稱和頭像。
//   租戶在「方案」申請 → planRequests/{uid}；管理員在租戶頁按「同意」→ rentals/{uid}.planHistory 加一筆
//   { month: 下個月, plan }，從那個月起帳單用新月租。planHistory 保留每次換方案的月份，所以舊帳單照舊價錢算。
// v2.6 不是租戶的人看不到規則／帳單／方案（改看「申請租借」頁，rental-apply.js），isTenant() 給 app.js 判斷。
//   新增租戶只要選使用者、方案、租借帳號：開始月＝這個月、第一期帳單＝下個月、月租照方案，名稱和頭像讀使用者自己的資料。
// v2.8.45 最少 6 個付費月＋違約金（合約第一條）：
//   已付幾個月＝有繳費紀錄的月份（試用月沒有帳單所以不算，VIP 月算）。
//   違約金＝還差幾個月滿 6 個月 × 50 元，最多 250 元（已經出帳的月份照常繳，不算在違約金裡）。
//   未滿 6 個月：租戶按「提前解約」→ cancelRequests 記 kind "early"；管理員核准（可勾免違約金）→ 租約馬上結束、rentals.penalty 記違約金。
//   滿 6 個月：按「下個月不續租」→ 管理員核准 → rentals.leaveMonth＝這個月，下個月 1 號起不再出帳，管理員打開網站時自動結束租約。
//   帳單逾期超過 30 天：管理員打開網站時自動當作提前解約（開違約金、結束租約、通知雙方）。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);

  // 合約第二條
  const DEFAULT_RENT = 100;
  const GRACE_LAST_DAY = 7; // 每月 1～7 號繳
  const LATE_FEE_PER_DAY = 5;
  const LATE_FEE_MAX = 100; // v2.8.47：每期逾期費最多 100 元（租借結束後也一樣）
  const SUSPEND_AFTER_DAYS = 14; // 逾期超過 14 天可停權
  const MIN_PAID_MONTHS = 6; // v2.8.45：最少要付 6 個月
  const PENALTY_PER_MONTH = 50; // 提前解約：每少 1 個月 50 元
  const PENALTY_MAX = 250; // 最多 250 元
  const BREACH_AFTER_DAYS = 30; // 逾期超過 30 天自動當作提前解約
  const WAIVE_REASONS = ["rules", "account"]; // 免違約金的原因：不同意規則修改／帳號非乙方原因無法使用
  const MAX_SENT_NOTICES = 60;
  const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;
  const ON_TIME_REWARD = 10; // 準時繳費送的點數
  const WELCOME_REWARD = 20; // 首次租借送的點數
  const VIP_RENT = 200; // VIP 月租
  const VIP_MONTHLY_REWARD = 50; // v2.8.7：VIP 每月準時繳清才送的點數（另外再送 ON_TIME_REWARD，共 60；逾期都不送）
  const PLANS = ["standard", "vip"];
  const MAX_PLAN_HISTORY = 24;

  let currentUser = null;
  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let myRental = null;
  let myRentalLoaded = false;
  let myBills = [];
  let adminRentals = [];
  let adminBills = [];
  let adminRentalsLoaded = false;
  let adminBillsLoaded = false;
  let adminRewards = new Map();
  let myCancel = null;
  let adminCancels = new Map();
  let myPlanRequest = null;
  let adminPlanRequests = new Map();
  let noticesRunning = false;
  const confirmTimers = new WeakMap();

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);
  const canAdmin = () => isAdmin && adminVerified && Boolean(db());

  // ---------- 日期（一律用台灣時間） ----------

  const taipeiFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" });

  function todayYmd(ms = Date.now()) {
    return taipeiFormat.format(new Date(ms)); // 2026-12-11
  }

  function monthOf(ymd) {
    return ymd.slice(0, 7);
  }

  function dayNumber(ymd) {
    const [year, month, day] = ymd.split("-").map(Number);
    return Math.round(Date.UTC(year, month - 1, day) / 86400000);
  }

  function addMonths(month, count) {
    const [year, mon] = month.split("-").map(Number);
    const index = year * 12 + (mon - 1) + count;
    return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}`;
  }

  function monthLabel(month) {
    const [year, mon] = month.split("-").map(Number);
    return text("bills.monthLabel", { year, month: mon });
  }

  function agreedTime(ms) {
    return new Date(Number(ms)).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function dateLabel(ymd) {
    const [, mon, day] = ymd.split("-").map(Number);
    return `${mon}/${day}`;
  }

  // 繳費期限：每月 1～7 號。v2.8.55：再次租借的第一期沒有試用月，期限是核准日起 7 天（rental.firstDue）
  function graceEnd(month, rental = null) {
    if (rental && month === rental.firstBillMonth && /^\d{4}-\d{2}-\d{2}$/.test(rental.firstDue || "")) return rental.firstDue;
    return `${month}-${String(GRACE_LAST_DAY).padStart(2, "0")}`;
  }

  function lateDaysFor(month, ymd, rental = null) {
    return Math.max(0, dayNumber(ymd) - dayNumber(graceEnd(month, rental)));
  }

  // ---------- 帳單計算 ----------

  // 逾期費：每天 5 元，加到 100 元就停
  function lateFeeFor(lateDays) {
    return Math.min(LATE_FEE_MAX, Math.max(0, lateDays) * LATE_FEE_PER_DAY);
  }

  function rentOf(rental) {
    const rent = Number(rental?.rent);
    return Number.isInteger(rent) && rent >= 0 ? rent : DEFAULT_RENT;
  }

  // 某個月用哪個方案：planHistory 裡月份 ≤ 那個月的最後一筆；沒有就是標準方案
  function planOf(rental, month) {
    const history = Array.isArray(rental?.planHistory) ? rental.planHistory : [];
    let plan = "standard";
    [...history]
      .filter((entry) => MONTH_PATTERN.test(entry?.month || "") && PLANS.includes(entry?.plan))
      .sort((a, b) => a.month.localeCompare(b.month))
      .forEach((entry) => { if (entry.month <= month) plan = entry.plan; });
    return plan;
  }

  function rentFor(rental, month) {
    return planOf(rental, month) === "vip" ? VIP_RENT : rentOf(rental);
  }

  function planName(plan) {
    return text(plan === "vip" ? "plan.nameVip" : "plan.nameStandard");
  }

  function firstBillMonth(rental) {
    return MONTH_PATTERN.test(rental.firstBillMonth || "") ? rental.firstBillMonth : addMonths(rental.startMonth, 1);
  }

  // 最後一期：結束月，或核准「下個月不續租」時記的 leaveMonth（v2.8.45）
  function endOf(rental) {
    if (MONTH_PATTERN.test(rental?.endMonth || "")) return rental.endMonth;
    return MONTH_PATTERN.test(rental?.leaveMonth || "") ? rental.leaveMonth : "";
  }

  function lastBillMonth(rental, today) {
    const current = monthOf(today);
    const end = endOf(rental);
    return end && end < current ? end : current;
  }

  // v2.8.53：租約已經結束（最後一個月過了），可以自己再申請租借
  function rentalOver(rental, today = todayYmd()) {
    const end = endOf(rental);
    return Boolean(rental) && MONTH_PATTERN.test(end) && end < monthOf(today);
  }

  // 自己能不能再申請：null＝不是租約結束的人（還在租或沒租過）；"unpaid"＝還有沒繳清的帳單（含違約金）；"ok"＝可以
  function reapplyState() {
    if (!currentUser || !myRentalLoaded || !rentalOver(myRental)) return null;
    return billsFor(myRental, myBills).some((bill) => bill.status !== "paid") ? "unpaid" : "ok";
  }

  // ---------- v2.8.45：最少 6 個付費月、違約金 ----------

  // 已經付了幾個月（這次租約的繳費紀錄）
  function paidMonths(rental, records) {
    const first = firstBillMonth(rental);
    const end = endOf(rental);
    return new Set(records.filter((record) => record.uid === rental.uid && MONTH_PATTERN.test(record.month || "")
      && record.month >= first && (!end || record.month <= end)).map((record) => record.month)).size;
  }

  // 到 month 為止出過幾期帳單（繳了沒都算，因為出帳的那幾期本來就要繳）
  function billedMonths(rental, month) {
    const first = firstBillMonth(rental);
    if (month < first) return 0;
    const [fy, fm] = first.split("-").map(Number);
    const [y, m] = month.split("-").map(Number);
    return (y * 12 + m) - (fy * 12 + fm) + 1;
  }

  // 現在解約要付多少違約金：還差幾個月滿 6 個月 × 50，最多 250
  function penaltyFor(rental, today = todayYmd()) {
    const months = Math.max(0, MIN_PAID_MONTHS - billedMonths(rental, monthOf(today)));
    return { months, amount: Math.min(PENALTY_MAX, months * PENALTY_PER_MONTH) };
  }

  // 違約金帳單（還沒收、沒有免除的才要繳）
  function penaltyBill(rental) {
    const penalty = rental?.penalty;
    if (!penalty || typeof penalty !== "object" || penalty.waived || !(Number(penalty.amount) > 0)) return null;
    const paid = Number(penalty.paidAt) > 0;
    return {
      penalty: true,
      month: `penalty-${rental.uid}`,
      rent: Number(penalty.amount),
      lateDays: 0,
      lateFee: 0,
      total: Number(penalty.amount),
      status: paid ? "paid" : "due",
      record: paid ? { amount: Number(penalty.paidAmount) || 0, paidAt: Number(penalty.paidAt), paidDate: todayYmd(Number(penalty.paidAt)), onTime: true, reward: 0 } : null,
      reason: penalty.reason
    };
  }

  function progressText(rental, records) {
    const paid = paidMonths(rental, records);
    return paid >= MIN_PAID_MONTHS ? text("plan.paidDone", { count: paid }) : text("plan.paidProgress", { count: paid, min: MIN_PAID_MONTHS });
  }

  // 一個月的帳單狀態：paid（已繳）、due（寬限期內）、late（逾期）、overdue（逾期超過 14 天）
  function billFor(rental, month, paidRecord, today) {
    const rent = rentFor(rental, month);
    if (paidRecord) return { month, rent, status: "paid", record: paidRecord };
    const lateDays = lateDaysFor(month, today, rental);
    const lateFee = lateFeeFor(lateDays);
    const status = lateDays === 0 ? "due" : lateDays > SUSPEND_AFTER_DAYS ? "overdue" : "late";
    return { month, rent, lateDays, lateFee, total: rent + lateFee, status, due: graceEnd(month, rental) };
  }

  function billsFor(rental, records, today = todayYmd()) {
    if (!rental || !MONTH_PATTERN.test(rental.startMonth || "")) return [];
    const paid = new Map(records.filter((record) => record.uid === rental.uid).map((record) => [record.month, record]));
    const result = [];
    const last = lastBillMonth(rental, today);
    for (let month = firstBillMonth(rental); month <= last && result.length < 120; month = addMonths(month, 1)) {
      result.push(billFor(rental, month, paid.get(month), today));
    }
    const penalty = penaltyBill(rental);
    if (penalty) result.push(penalty);
    return result;
  }

  const STATUS_RANK = { overdue: 3, late: 2, due: 1, paid: 0 };

  function worstStatus(bills) {
    return bills.reduce((worst, bill) => STATUS_RANK[bill.status] > STATUS_RANK[worst] ? bill.status : worst, "paid");
  }

  function statusText(bill) {
    if (bill.penalty) return text(bill.status === "paid" ? "bills.statusPaid" : "bills.penaltyDue");
    if (bill.status === "due") return text("bills.statusDue", { date: dateLabel(bill.due || graceEnd(bill.month)) });
    if (bill.status === "late") return text("bills.statusLate", { days: bill.lateDays });
    if (bill.status === "overdue") return text("bills.statusOverdue", { days: bill.lateDays });
    return text("bills.statusPaid");
  }

  function paidText(bill) {
    if (!bill.penalty) return paidLine(bill.record);
    return text("bills.penaltyPaidLine", { amount: Number(bill.record.amount || 0).toLocaleString(), date: dateLabel(bill.record.paidDate) });
  }

  function billLabel(bill) {
    return bill.penalty ? text("bills.penaltyLabel") : monthLabel(bill.month);
  }

  function paidLine(record) {
    const values = { amount: Number(record.amount || 0).toLocaleString(), date: dateLabel(record.paidDate || todayYmd(record.paidAt)), days: record.lateDays || 0, points: Number(record.reward) || 0 };
    if (!record.onTime) return text(values.points > 0 ? "bills.paidLineLateReward" : "bills.paidLineLate", values);
    return text(values.points > 0 ? "bills.paidLineOnTimeReward" : "bills.paidLineOnTime", values);
  }

  function amountText(bill) {
    if (bill.penalty) return text("bills.amount", { rent: bill.rent });
    if (bill.lateFee >= LATE_FEE_MAX) return text("bills.amountWithFeeMax", { rent: bill.rent, fee: bill.lateFee, total: bill.total });
    return bill.lateFee > 0
      ? text("bills.amountWithFee", { rent: bill.rent, days: bill.lateDays, fee: bill.lateFee, total: bill.total })
      : text("bills.amount", { rent: bill.rent });
  }

  // ---------- 共用 ----------

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function shortId(id) {
    return String(id).slice(-6).toUpperCase();
  }

  function armConfirm(button, resetText) {
    if (button.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(button));
      return true;
    }
    button.classList.add("is-confirming");
    button.textContent = text("bills.confirm");
    confirmTimers.set(button, window.setTimeout(() => {
      button.classList.remove("is-confirming");
      button.textContent = resetText;
    }, 3000));
    return false;
  }

  async function notify(to, title, body, refId) {
    await window.eloOrders.notify(to, title, body, "#bills", refId);
  }

  function billCard(bill, mode) {
    const card = element("article", `order-card bill-card bill-${bill.status}`);
    card.dataset.month = bill.month;
    const head = element("div", "order-head");
    head.append(
      element("strong", "order-number", billLabel(bill)),
      element("span", `order-status bill-status-${bill.status}`, statusText(bill))
    );
    card.append(head);
    if (bill.status === "paid") {
      card.append(element("div", "order-totals", paidText(bill)));
    } else {
      const totals = element("div", "order-totals");
      totals.append(element("strong", "", amountText(bill)));
      card.append(totals);
      if (mode === "user" && bill.status === "overdue") card.append(element("p", "order-note bill-warning", text("bills.overdueWarning")));
    }
    return card;
  }

  // ---------- 租戶：帳單頁、個人頁小卡 ----------

  // ---------- 租借 → 方案（目前方案、修改方案、取消訂閱） ----------

  function renderPlan() {
    const signedIn = Boolean(currentUser);
    $("#plan-guest").hidden = signedIn;
    $("#plan-content").hidden = !signedIn || !myRental;
    if (!signedIn || !myRental) return;
    const current = monthOf(todayYmd());
    const next = addMonths(current, 1);
    const plan = planOf(myRental, current);
    const nextPlan = planOf(myRental, next);
    $("#plan-name").textContent = planName(plan);
    const sub = [text("plan.monthly", { rent: rentFor(myRental, current) }), text("plan.since", { month: monthLabel(myRental.startMonth) }), progressText(myRental, myBills)];
    if (nextPlan !== plan) sub.push(text("plan.switching", { month: monthLabel(next), name: planName(nextPlan) }));
    // v2.8.50：每一段自己不換行，放不下時整段換到下一行（例如「已付 1 / 6 個月」不會被拆開）
    window.eloMeta.fill($("#plan-sub"), sub);
    // v2.8.53：核准不續租的月份過了（管理員還沒打開網站正式結束）也算結束
    const ended = MONTH_PATTERN.test(myRental.endMonth || "") || rentalOver(myRental);
    // v2.8.51：已經核准不續租的，下個月就沒有租約了，不給換方案
    renderPlanChange(plan, nextPlan, ended || MONTH_PATTERN.test(myRental.leaveMonth || ""));
    const button = $("#plan-cancel");
    if (button.classList.contains("is-confirming")) return;
    if (ended) {
      // v2.8.53：租約結束後可以再申請；還有沒繳清的帳單就先請他繳清
      const again = reapplyState();
      const lines = [text("plan.ended", { month: monthLabel(endOf(myRental)) })];
      if (again === "unpaid") lines.push(text("plan.reapplyUnpaid"));
      $("#plan-cancel-text").textContent = lines.join(" ");
      button.hidden = again !== "ok";
      button.textContent = text("plan.reapply");
      button.dataset.action = "reapply";
      return;
    }
    // v2.8.45：管理員已經核准「下個月不續租」
    if (MONTH_PATTERN.test(myRental.leaveMonth || "")) {
      $("#plan-cancel-text").textContent = text("plan.leaving", { month: monthLabel(addMonths(myRental.leaveMonth, 1)) });
      button.hidden = true;
      return;
    }
    button.hidden = false;
    const penalty = penaltyFor(myRental);
    if (myCancel) {
      const date = dateLabel(todayYmd(Number(myCancel.requestedAt) || Date.now()));
      $("#plan-cancel-text").textContent = myCancel.kind === "early"
        ? text("plan.requestedEarly", { date, amount: Number(myCancel.penalty) || penalty.amount })
        : text("plan.requested", { date });
      button.textContent = text("plan.withdraw");
      button.dataset.action = "withdraw";
    } else if (penalty.amount > 0) {
      // 未滿 6 個月：先講清楚違約金多少，按兩下才送出
      $("#plan-cancel-text").textContent = text("plan.earlyInfo", { min: MIN_PAID_MONTHS, amount: penalty.amount });
      button.textContent = text("plan.cancelEarly");
      button.dataset.action = "cancel";
    } else {
      $("#plan-cancel-text").textContent = text("plan.cancelInfo");
      button.textContent = text("plan.cancel");
      button.dataset.action = "cancel";
    }
  }

  // ---------- 方案卡片（v2.7.2）：標準方案乾淨好懂，VIP 是流光金框的閃卡 ----------
  // 價格和點數都從上面的常數讀，改月租或點數時卡片會跟著變

  const CROWN_SVG = '<svg class="plan-crown" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 8.5 7.5 12 12 5l4.5 7L21 8.5 19 18H5L3 8.5Z" fill="currentColor"/><rect x="5" y="19.2" width="14" height="1.8" rx=".9" fill="currentColor"/></svg>';

  function planCardsData(standardRent) {
    return {
      standard: {
        rent: standardRent,
        // v2.8.28：標準方案列出所有福利；VIP 只列多出來的（第一行說明包含標準方案全部）
        perks: [
          { text: text("plan.perkPremier") },
          { text: text("plan.perkWelcome", { welcome: WELCOME_REWARD }) },
          { text: text("plan.perkOnTime", { bonus: ON_TIME_REWARD }) },
          { text: text("plan.perkSkins") },
          { text: text("plan.perkShop") },
          { text: text("plan.perkLock") },
          { text: text("plan.perkSellBack") }
        ]
      },
      vip: {
        rent: VIP_RENT,
        perks: [
          { text: text("plan.perkIncludesStandard") },
          { text: text("plan.perkNameAvatar"), gold: true }
        ]
      }
    };
  }

  function buildPlanCard(plan, info, options = {}) {
    const card = document.createElement("article");
    card.className = `plan-card is-${plan}${options.current ? " is-current" : ""}`;
    card.dataset.plan = plan;
    const inner = document.createElement("div");
    inner.className = "plan-card-inner";
    if (plan === "vip") {
      const ribbon = document.createElement("span");
      ribbon.className = "plan-ribbon";
      ribbon.textContent = text("plan.recommend");
      inner.append(ribbon);
    }
    const head = document.createElement("div");
    head.className = "plan-card-head";
    if (plan === "vip") head.insertAdjacentHTML("beforeend", CROWN_SVG);
    const name = document.createElement("h3");
    name.textContent = planName(plan);
    head.append(name);
    if (options.current) {
      const tag = document.createElement("span");
      tag.className = "plan-current-tag";
      tag.textContent = text("plan.currentTag");
      head.append(tag);
    }
    const price = document.createElement("p");
    price.className = "plan-price";
    const amount = document.createElement("strong");
    amount.textContent = text("plan.price", { rent: info.rent });
    const per = document.createElement("span");
    per.textContent = text("plan.perMonth");
    price.append(amount, per);
    inner.append(head, price);
    if (plan === "vip") {
      const points = document.createElement("p");
      points.className = "plan-points";
      const big = document.createElement("strong");
      big.textContent = text("plan.vipPoints", { points: VIP_MONTHLY_REWARD + ON_TIME_REWARD });
      const note = document.createElement("small");
      note.textContent = text("plan.vipPointsNote", { base: VIP_MONTHLY_REWARD, bonus: ON_TIME_REWARD });
      points.append(big, note);
      inner.append(points);
    }
    const list = document.createElement("ul");
    list.className = "plan-perks";
    info.perks.forEach((perk) => {
      const item = document.createElement("li");
      if (perk.gold) item.className = "is-gold";
      item.textContent = perk.text;
      list.append(item);
    });
    inner.append(list);
    if (options.selectable) {
      // v2.8.3 申請頁：整張卡可以點來選方案（rental-apply.js 管選了哪張）
      card.classList.add("is-selectable");
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", "false");
      card.tabIndex = 0;
      const pick = document.createElement("span");
      pick.className = "plan-pick";
      pick.textContent = text("apply.pick");
      inner.append(pick);
    }
    if (options.button) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = options.button.className;
      button.textContent = options.button.label;
      button.disabled = Boolean(options.button.disabled);
      if (options.button.action) button.dataset.action = options.button.action;
      inner.append(button);
    }
    card.append(inner);
    return card;
  }

  // 申請頁（還不是租戶）：兩張卡可以選，選好按下面的申請按鈕（v2.8.3）
  function renderApplyPlans() {
    const box = $("#apply-plans");
    if (!box) return;
    const data = planCardsData(DEFAULT_RENT);
    box.replaceChildren(buildPlanCard("vip", data.vip, { selectable: true }), buildPlanCard("standard", data.standard, { selectable: true }));
    window.dispatchEvent(new Event("eloapplyplans"));
  }

  // 租戶的方案頁：目前方案灰按鈕；另一張是申請升級（金色）或改回標準；申請中可以撤回。管理員同意後下個月 1 號生效
  function renderPlanChange(plan, nextPlan, ended) {
    const block = $("#plan-change");
    block.hidden = ended;
    const box = $("#plan-cards");
    if (ended || box.querySelector(".is-confirming")) return;
    const data = planCardsData(rentOf(myRental));
    const info = $("#plan-change-text");
    info.textContent = "";
    const buttonFor = (target) => {
      if (target === plan && nextPlan === plan) return { className: "admin-ghost-button plan-card-button is-muted", label: text("plan.currentTag"), disabled: true };
      if (target === nextPlan) return { className: "admin-ghost-button plan-card-button is-muted", label: text("plan.fromMonth", { month: monthLabel(addMonths(monthOf(todayYmd()), 1)) }), disabled: true };
      if (myPlanRequest?.plan === target) return { className: "admin-ghost-button plan-card-button", label: text("plan.withdraw"), action: "withdraw" };
      if (myPlanRequest) return { className: "admin-ghost-button plan-card-button is-muted", label: text(target === "vip" ? "plan.toVip" : "plan.toStandard"), disabled: true };
      return target === "vip"
        ? { className: "plan-card-button plan-upgrade-button", label: text("plan.toVip"), action: "vip" }
        : { className: "admin-ghost-button plan-card-button", label: text("plan.toStandard"), action: "standard" };
    };
    if (myPlanRequest) {
      info.textContent = text("plan.changeRequested", {
        date: dateLabel(todayYmd(Number(myPlanRequest.requestedAt) || Date.now())), name: planName(myPlanRequest.plan)
      });
    } else if (nextPlan === plan) {
      info.textContent = text("plan.effectiveNote");
    }
    box.replaceChildren(
      buildPlanCard("vip", data.vip, { current: plan === "vip", button: buttonFor("vip") }),
      buildPlanCard("standard", data.standard, { current: plan === "standard", button: buttonFor("standard") })
    );
  }

  $("#plan-cards").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button || button.disabled) return;
    if (!currentUser || !db() || !myRental) return;
    const action = button.dataset.action;
    // v2.8.45：換方案前先看規則，選「同意」才繼續（取代原本的「再按一次確認」）
    let rulesAgreedAt = null;
    if (action !== "withdraw") {
      if (!PLANS.includes(action)) return;
      rulesAgreedAt = await window.eloModal?.rulesAgree?.();
      if (!rulesAgreedAt) return;
    }
    button.disabled = true;
    const status = $("#plan-change-status");
    status.textContent = "";
    try {
      const reference = db().collection("planRequests").doc(currentUser.uid);
      if (action === "withdraw") await reference.delete();
      else await reference.set({ uid: currentUser.uid, plan: action, requestedAt: Date.now(), rulesAgreedAt });
      toast(text(action === "withdraw" ? "plan.withdrawn" : "plan.changeSent"));
    } catch (error) {
      status.dataset.kind = "error";
      status.textContent = text("plan.cancelError", { message: error.message });
    } finally {
      button.disabled = false;
      renderPlan();
    }
  });

  $("#plan-login").addEventListener("click", () => $("#profile-shortcut")?.click());
  $("#plan-cancel").addEventListener("click", async () => {
    const button = $("#plan-cancel");
    if (!currentUser || !db() || !myRental) return;
    const action = button.dataset.action;
    if (action === "reapply") {
      history.pushState(null, "", "#apply");
      window.eloApp?.navigateTo?.("apply");
      return;
    }
    const early = penaltyFor(myRental).amount > 0;
    const reset = text(action === "withdraw" ? "plan.withdraw" : early ? "plan.cancelEarly" : "plan.cancel");
    if (action === "cancel" && !armConfirm(button, reset)) return;
    button.classList.remove("is-confirming");
    button.disabled = true;
    const status = $("#plan-cancel-status");
    status.textContent = "";
    try {
      const reference = db().collection("cancelRequests").doc(currentUser.uid);
      const penalty = penaltyFor(myRental);
      if (action === "cancel") await reference.set({ uid: currentUser.uid, requestedAt: Date.now(), kind: penalty.amount > 0 ? "early" : "normal", penalty: penalty.amount });
      else await reference.delete();
      toast(text(action === "cancel" ? (penalty.amount > 0 ? "plan.cancelEarlySent" : "plan.cancelSent") : "plan.withdrawn"));
    } catch (error) {
      status.dataset.kind = "error";
      status.textContent = text("plan.cancelError", { message: error.message });
    } finally {
      button.disabled = false;
      renderPlan();
    }
  });

  function renderMine() {
    renderPlan();
    const signedIn = Boolean(currentUser);
    $("#bills-guest").hidden = signedIn;
    $("#bills-content").hidden = !signedIn || !myRental;
    const profileStatus = $("#profile-bills-status") || { textContent: "" };
    if (!signedIn) return;
    if (!myRentalLoaded) {
      profileStatus.textContent = "";
      return;
    }
    if (!myRental) {
      profileStatus.textContent = text("bills.profileNotTenant");
      return;
    }

    const today = todayYmd();
    const all = billsFor(myRental, myBills, today);
    const unpaid = all.filter((bill) => bill.status !== "paid");
    const total = unpaid.reduce((sum, bill) => sum + bill.total, 0);
    $("#bills-total").textContent = total.toLocaleString();

    const current = monthOf(today);
    const ended = Boolean(endOf(myRental)) && endOf(myRental) < current;
    let sub;
    if (unpaid.length) sub = text("bills.subUnpaid", { count: unpaid.length });
    else if (ended) sub = text("bills.subEnded");
    else if (current < firstBillMonth(myRental)) sub = current === myRental.startMonth ? "" : text("bills.subNext", { month: monthLabel(firstBillMonth(myRental)) }); // v2.8.38：免費試用月不顯示提示
    else sub = text("bills.subNext", { month: monthLabel(addMonths(current, 1)) });
    $("#bills-summary-sub").textContent = sub;
    $("#bills-summary-sub").hidden = !sub;
    $("#bills-summary-card").dataset.status = worstStatus(unpaid);

    $("#bills-unpaid").replaceChildren(...unpaid.reverse().map((bill) => billCard(bill, "user")));
    $("#bills-unpaid-empty").hidden = unpaid.length > 0;
    const paid = all.filter((bill) => bill.status === "paid").reverse();
    $("#bills-history").replaceChildren(...paid.map((bill) => billCard(bill, "user")));
    $("#bills-history-empty").hidden = paid.length > 0;

    profileStatus.textContent = unpaid.length ? text("bills.profileUnpaid", { total: total.toLocaleString() }) : sub;
  }

  $("#bills-login").addEventListener("click", () => $("#profile-shortcut")?.click());

  // ---------- 管理員：租戶清單 ----------

  const rentalForm = $("#admin-rental-form");
  const rentalStatus = $("#rental-status");

  function setRentalStatus(key, kind, values) {
    rentalStatus.textContent = key ? text(key, values) : "";
    rentalStatus.dataset.kind = kind || "";
  }

  function resetRentalForm() {
    rentalForm.reset();
    delete rentalForm.dataset.uid;
    $("#rental-form-title").textContent = text("bills.adminAddTitle");
    $("#rental-pick-field").hidden = false;
    $("#rental-plan-field").hidden = false;
    $("#rental-user").hidden = true;
    $("#rental-plan").replaceChildren(...PLANS.map((plan) => {
      const option = element("option", "", planOption(plan));
      option.value = plan;
      return option;
    }));
    window.eloAccounts?.fillSelect?.($("#rental-account"));
    const current = monthOf(todayYmd());
    $("#rental-form-note").textContent = text("tenants.formNote", { start: monthLabel(current), first: monthLabel(addMonths(current, 1)) });
  }

  // 方案下拉選單的字：「標準方案（NT100／月）」
  function planOption(plan) {
    return text("tenants.planOption", { name: planName(plan), rent: plan === "vip" ? VIP_RENT : DEFAULT_RENT });
  }

  // v2.0：表單平常收起來，按「新增租戶」或租戶卡片上的「修改」才打開。
  // v2.6：新增＝選使用者、方案、租借帳號；修改＝只換租借帳號（方案由租戶申請、管理員同意）
  function openForm(rental) {
    resetRentalForm();
    setRentalStatus("", "");
    if (rental) {
      const name = window.eloTenants?.nameOf?.(rental.uid) || rental.name || "";
      rentalForm.dataset.uid = rental.uid;
      $("#rental-form-title").textContent = text("bills.editTitle", { name });
      $("#rental-pick-field").hidden = true;
      $("#rental-plan-field").hidden = true;
      $("#rental-user").hidden = false;
      $("#rental-user").textContent = name;
      window.eloAccounts?.fillSelect?.($("#rental-account"), rental.uid, rental.accountId || "");
      $("#rental-form-note").textContent = "";
    }
    rentalForm.hidden = false;
    window.dispatchEvent(new Event("elorentalformopen"));
    rentalForm.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeForm() {
    rentalForm.hidden = true;
    resetRentalForm();
    setRentalStatus("", "");
  }

  $("#rental-cancel").addEventListener("click", closeForm);

  // 新增租戶（「新增租戶」表單和同意租借申請都走這裡）：開始月＝這個月、第一期帳單＝下個月
  async function createRental(uid, plan, accountId) {
    if (!canAdmin()) throw new Error(text("bills.saveError", { message: "" }));
    // v2.8.53：租約已經結束的人可以再租，算新的一次租借（蓋掉舊的租約，從這個月重新算，已付月數也重算）
    if (adminRentals.some((rental) => rental.uid === uid && !rentalOver(rental))) throw new Error(text("tenants.errorExists"));
    const previous = adminRentals.find((rental) => rental.uid === uid);
    // 舊租約還有沒繳清的帳單（含違約金）先不能再租，不然新租約會蓋掉舊的欠款
    if (previous && billsFor(previous, adminBills).some((bill) => bill.status !== "paid")) throw new Error(text("tenants.errorUnpaid"));
    if (!PLANS.includes(plan)) throw new Error(text("tenants.errorPlan"));
    if (!window.eloAccounts?.isFree?.(accountId, uid)) throw new Error(text("tenants.errorAccountTaken"));
    const current = monthOf(todayYmd());
    const now = Date.now();
    const name = String(window.eloTenants?.nameOf?.(uid) || "").slice(0, 30) || `…${shortId(uid)}`;
    const data = {
      uid, name, startMonth: current, firstBillMonth: addMonths(current, 1), endMonth: "", rent: DEFAULT_RENT,
      accountId, sentNotices: [], createdAt: now, updatedAt: now
    };
    // v2.8.55：只有第一次租借有免費試用月。再次租借這個月就是第 1 個付費月，繳費期限是核准日起 7 天
    if (previous) {
      data.firstBillMonth = current;
      data.firstDue = todayYmd(now + (GRACE_LAST_DAY - 1) * 24 * 60 * 60 * 1000);
    }
    if (plan === "vip") data.planHistory = [{ month: current, plan: "vip" }];
    await db().collection("rentals").doc(uid).set(data);
    await window.eloAccounts.sync(uid, accountId);
    window.dispatchEvent(new CustomEvent("elorentalsaved", { detail: { uid } }));
    return name;
  }

  rentalForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!canAdmin()) return;
    const editing = rentalForm.dataset.uid || "";
    const uid = editing || $("#rental-pick").value;
    const plan = $("#rental-plan").value;
    const accountId = $("#rental-account").value;
    if (!uid) return setRentalStatus("tenants.errorPick", "error");
    if (!accountId) return setRentalStatus("tenants.errorAccount", "error");
    if (!window.eloAccounts?.isFree?.(accountId, uid)) return setRentalStatus("tenants.errorAccountTaken", "error");
    const submit = $("#rental-submit");
    submit.disabled = true;
    setRentalStatus("bills.saving", "info");
    try {
      let name = "";
      if (editing) {
        await db().collection("rentals").doc(uid).update({ accountId, updatedAt: Date.now() });
        await window.eloAccounts.sync(uid, accountId);
        name = window.eloTenants?.nameOf?.(uid) || "";
      } else {
        name = await createRental(uid, plan, accountId);
        // 這個人原本有租借申請的話一起清掉
        await db().collection("rentalApplications").doc(uid).delete().catch(() => {});
      }
      closeForm();
      toast(text(editing ? "bills.updated" : "bills.added", { name }));
    } catch (error) {
      setRentalStatus("bills.saveError", "error", { message: error.message });
    } finally {
      submit.disabled = false;
    }
  });

  function rentalCard(rental, bills, today) {
    const unpaid = bills.filter((bill) => bill.status !== "paid");
    const worst = worstStatus(unpaid);
    const current = monthOf(today);
    const ended = MONTH_PATTERN.test(rental.endMonth || "");
    const card = element("article", `order-card rental-card bill-${ended && !unpaid.length ? "ended" : worst}`);
    card.dataset.uid = rental.uid;

    const head = element("div", "order-head");
    head.append(element("strong", "order-number", window.eloTenants?.nameOf?.(rental.uid) || rental.name || shortId(rental.uid)));
    if (unpaid.length) head.append(element("span", `order-status bill-status-${worst}`, text(worst === "overdue" ? "bills.tagOverdue" : "bills.tagUnpaid", { count: unpaid.length })));
    else head.append(element("span", `order-status bill-status-${ended ? "ended" : "paid"}`, text(ended ? "bills.tagEnded" : "bills.tagClear")));
    head.append(element("span", "order-time", `ID …${shortId(rental.uid)}`));
    card.append(head);

    const plan = planOf(rental, current);
    const nextPlan = planOf(rental, addMonths(current, 1));
    const info = [text("bills.infoStart", { month: monthLabel(rental.startMonth) }), `${planName(plan)} ${text("bills.infoRent", { rent: rentFor(rental, current) })}`, progressText(rental, adminBills)];
    const account = window.eloAccounts?.label?.(rental.accountId || "");
    info.push(account ? text("bills.infoAccount", { account }) : text("bills.infoNoAccount"));
    if (nextPlan !== plan && !ended) info.push(text("plan.switching", { month: monthLabel(addMonths(current, 1)), name: planName(nextPlan) }));
    const planRequest = adminPlanRequests.get(rental.uid);
    if (planRequest && !ended) info.push([text("plan.adminChangeRequested", { date: dateLabel(todayYmd(Number(planRequest.requestedAt) || Date.now())), name: planName(planRequest.plan) }),
      Number(planRequest.rulesAgreedAt) ? text("modal.rulesAgreedAt", { time: agreedTime(planRequest.rulesAgreedAt) }) : ""].filter(Boolean).join("，"));
    if (current === rental.startMonth && firstBillMonth(rental) > rental.startMonth) info.push(text("bills.infoTrial"));
    if (ended) info.push(text("bills.infoEnded", { month: monthLabel(rental.endMonth) }));
    const leaving = !ended && MONTH_PATTERN.test(rental.leaveMonth || "");
    if (leaving) info.push(text("plan.adminLeaving", { month: monthLabel(addMonths(rental.leaveMonth, 1)) }));
    const cancel = !ended && !leaving ? adminCancels.get(rental.uid) : null;
    // v2.8.45：違約金照現在重算（不看申請時存的數字），還沒滿 6 個月就是提前解約
    const penaltyNow = cancel ? penaltyFor(rental, today) : null;
    if (cancel) {
      const date = dateLabel(todayYmd(Number(cancel.requestedAt) || Date.now()));
      info.push(penaltyNow.amount > 0 ? text("plan.adminRequestedEarly", { date, amount: penaltyNow.amount }) : text("plan.adminRequested", { date }));
    }
    if (rental.penalty?.waived) info.push(text("bills.penaltyWaived", { reason: text(`bills.waive_${rental.penalty.waiveReason}`) }));
    const welcome = adminRewards.get(`${rental.uid}_welcome`);
    if (welcome) info.push(text("bills.infoWelcome", { points: Number(welcome.amount) || 0 }));
    card.append(window.eloMeta.make("div", "order-buyer", info, { stack: true }));

    if (unpaid.length) {
      const rows = element("div", "bill-rows");
      unpaid.forEach((bill) => {
        const row = element("div", `bill-row bill-${bill.status}`);
        row.dataset.month = bill.month;
        const label = element("div", "bill-row-label");
        label.append(element("strong", "", billLabel(bill)), element("span", `order-status bill-status-${bill.status}`, statusText(bill)), element("span", "bill-row-amount", amountText(bill)));
        const input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.step = "1";
        input.inputMode = "numeric";
        input.className = "order-admin-note-input bill-amount-input";
        input.value = String(bill.total);
        input.setAttribute("aria-label", text("bills.amountAria", { month: billLabel(bill) }));
        const button = element("button", "admin-primary-button", text("bills.markPaid"));
        button.type = "button";
        button.dataset.billAction = "paid";
        row.append(label, input, button);
        rows.append(row);
      });
      card.append(rows);
    }

    const paid = bills.filter((bill) => bill.status === "paid").reverse();
    if (paid.length) {
      const details = element("details", "bill-history");
      details.append(element("summary", "", text("bills.historyCount", { count: paid.length })));
      paid.forEach((bill) => {
        const row = element("div", "bill-row bill-paid");
        row.dataset.month = bill.month;
        row.append(
          element("strong", "", billLabel(bill)),
          element("span", "bill-row-amount", paidText(bill))
        );
        const undo = element("button", "admin-faq-delete", text("bills.undoPaid"));
        undo.type = "button";
        undo.dataset.billAction = "undo";
        row.append(undo);
        details.append(row);
      });
      card.append(details);
    }

    const actions = element("div", "order-actions");
    if (cancel) {
      if (penaltyNow.amount > 0) {
        // 提前解約：可以勾「免違約金」並選原因（合約寫的兩種情況）
        const waive = element("label", "bill-waive");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.dataset.waive = "";
        const select = document.createElement("select");
        select.className = "admin-select bill-waive-reason";
        select.dataset.waiveReason = "";
        WAIVE_REASONS.forEach((reason) => {
          const option = element("option", "", text(`bills.waive_${reason}`));
          option.value = reason;
          select.append(option);
        });
        waive.append(box, element("span", "", text("bills.waive")), select);
        actions.append(waive);
      }
      const approve = element("button", "admin-primary-button", penaltyNow.amount > 0 ? text("plan.approveEarly", { amount: penaltyNow.amount }) : text("plan.approveLeave"));
      approve.type = "button";
      approve.dataset.rentalAction = "cancelApprove";
      const decline = element("button", "admin-ghost-button", text("plan.decline"));
      decline.type = "button";
      decline.dataset.rentalAction = "cancelDecline";
      actions.append(approve, decline);
    }
    if (leaving) {
      const stay = element("button", "admin-ghost-button", text("plan.stay"));
      stay.type = "button";
      stay.dataset.rentalAction = "stay";
      actions.append(stay);
    }
    if (planRequest && !ended) {
      const approve = element("button", "admin-primary-button", text("plan.approve", { name: planName(planRequest.plan) }));
      approve.type = "button";
      approve.dataset.rentalAction = "planApprove";
      const decline = element("button", "admin-ghost-button", text("plan.decline"));
      decline.type = "button";
      decline.dataset.rentalAction = "planDecline";
      actions.append(approve, decline);
    }
    if (!welcome) {
      const gift = element("button", "admin-primary-button", text("bills.giveWelcome", { points: WELCOME_REWARD }));
      gift.type = "button";
      gift.dataset.rentalAction = "welcome";
      actions.append(gift);
    }
    // v2.8.34：讓這位租戶下次打開網站再看一次租借成功視窗（首次 20 點領過就還是「已領取」，不會再送）
    if (!ended) {
      const replay = element("button", "admin-ghost-button", text("bills.welcomeReset"));
      replay.type = "button";
      replay.dataset.rentalAction = "welcomeReset";
      actions.append(replay);
    }
    const edit = element("button", "admin-ghost-button", text("bills.edit"));
    edit.type = "button";
    edit.dataset.rentalAction = "edit";
    const end = element("button", "admin-ghost-button", text(ended ? "bills.resume" : "bills.end"));
    end.type = "button";
    end.dataset.rentalAction = ended ? "resume" : "end";
    const remove = element("button", "admin-faq-delete", text("bills.remove"));
    remove.type = "button";
    remove.dataset.rentalAction = "remove";
    const status = element("span", "order-action-status");
    status.setAttribute("role", "status");
    actions.append(edit, end, remove, status);
    card.append(actions);
    return card;
  }

  function renderAdmin() {
    if (!canAdmin()) return;
    const list = $("#admin-rental-list");
    if (list.contains(document.activeElement) && document.activeElement.matches("input")) return;
    const today = todayYmd();
    const entries = adminRentals.filter((rental) => window.eloTenants?.matches(rental.uid) ?? true).map((rental) => {
      const bills = billsFor(rental, adminBills, today);
      const unpaid = bills.filter((bill) => bill.status !== "paid");
      return { rental, bills, unpaidCount: unpaid.length, rank: STATUS_RANK[worstStatus(unpaid)], ended: Boolean(rental.endMonth) };
    }).sort((a, b) => (a.ended - b.ended) || (b.rank - a.rank) || String(a.rental.name).localeCompare(String(b.rental.name), "zh-Hant"));
    list.replaceChildren(...entries.map((entry) => rentalCard(entry.rental, entry.bills, today)));
  }

  // v2.0：給管理頁「租戶」卡片用的本期帳單摘要
  function adminSummary(rental) {
    const unpaid = billsFor(rental, adminBills, todayYmd()).filter((bill) => bill.status !== "paid");
    return { unpaidCount: unpaid.length, worst: worstStatus(unpaid), ended: MONTH_PATTERN.test(rental.endMonth || "") };
  }

  function adminChanged() {
    renderAdmin();
    window.dispatchEvent(new Event("eloadmindata"));
  }

  $("#admin-rental-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-bill-action], [data-rental-action]");
    if (!button || !canAdmin()) return;
    const card = button.closest(".rental-card");
    const rental = adminRentals.find((item) => item.uid === card.dataset.uid);
    if (!rental) return;
    const status = card.querySelector(".order-action-status");
    const fail = (message) => {
      status.textContent = message;
      status.dataset.kind = "error";
      button.disabled = false;
    };

    const rentalAction = button.dataset.rentalAction;
    if (rentalAction === "edit") {
      openForm(rental);
      return;
    }
    const billAction = button.dataset.billAction;
    const row = button.closest(".bill-row");
    let amount = 0;
    if (billAction === "paid") {
      amount = Number(row.querySelector(".bill-amount-input").value.trim());
      if (!Number.isInteger(amount) || amount < 0 || amount > 100000) {
        status.textContent = text("bills.amountInvalid");
        status.dataset.kind = "error";
        return;
      }
    }
    // 結束租借、刪除、已收款、撤銷都要按兩下確認
    if (rentalAction !== "resume" && !armConfirm(button, button.textContent)) return;

    button.disabled = true;
    status.textContent = text("bills.saving");
    status.dataset.kind = "info";
    // 等太久（例如網路斷了，Firebase 會一直等）就直接顯示錯誤，不要一直停在「儲存中」
    const slowTimer = window.setTimeout(() => {
      if (button.isConnected && button.disabled) fail(text("bills.saveTimeout"));
    }, 15000);
    const rentalReference = db().collection("rentals").doc(rental.uid);
    try {
      if (rentalAction === "end") {
        await rentalReference.update({ endMonth: monthOf(todayYmd()), updatedAt: Date.now() });
        if (adminCancels.has(rental.uid)) await db().collection("cancelRequests").doc(rental.uid).delete().catch(() => {});
        await dropPlanRequest(rental.uid);
        return;
      }
      if (rentalAction === "cancelApprove" || rentalAction === "cancelDecline") {
        await answerCancel(rental, rentalAction === "cancelApprove", card);
        return;
      }
      if (rentalAction === "stay") {
        await rentalReference.update({ leaveMonth: "", updatedAt: Date.now() });
        return;
      }
      if (rentalAction === "resume") {
        // 原本的帳號已經給別人了就先拿掉，請管理員按「修改」重新指派
        const taken = rental.accountId && !window.eloAccounts?.isFree?.(rental.accountId, rental.uid);
        // v2.8.49：記下恢復的時間，租戶會再看到一次租借成功視窗
        const reset = { endMonth: "", leaveMonth: "", resumedAt: Date.now(), updatedAt: Date.now() };
        // v2.8.45：恢復租約時，還沒收的違約金一起拿掉（收過的留著當紀錄）
        if (rental.penalty && !(Number(rental.penalty.paidAt) > 0)) reset.penalty = null;
        await rentalReference.update(taken ? { ...reset, accountId: "" } : reset);
        if (taken) {
          await window.eloAccounts.sync(rental.uid, "");
          toast(text("bills.resumeNoAccount"));
        }
        return;
      }
      if (rentalAction === "remove") {
        await rentalReference.delete();
        return;
      }
      if (rentalAction === "welcome") {
        await giveWelcome(rental);
        return;
      }
      if (rentalAction === "welcomeReset") {
        await db().collection("welcomeSeen").doc(rental.uid).delete();
        // 這筆資料不在管理頁的即時更新裡，卡片不會自己重畫，所以要自己把按鈕和狀態改回來
        button.classList.remove("is-confirming");
        button.textContent = text("bills.welcomeReset");
        button.disabled = false;
        status.textContent = "";
        delete status.dataset.kind;
        toast(text("bills.welcomeResetDone", { name: rental.name || "" }));
        return;
      }
      if (rentalAction === "planApprove" || rentalAction === "planDecline") {
        await answerPlanRequest(rental, rentalAction === "planApprove");
        return;
      }

      const month = row.dataset.month;
      // v2.8.45：違約金的收款記在租戶資料的 penalty 裡
      if (month.startsWith("penalty-")) {
        const now = Date.now();
        await rentalReference.update(billAction === "undo"
          ? { "penalty.paidAt": 0, "penalty.paidAmount": 0, updatedAt: now }
          : { "penalty.paidAt": now, "penalty.paidAmount": amount, updatedAt: now });
        if (billAction !== "undo") await notify(rental.uid, text("bills.penaltyPaidTitle"), text("bills.penaltyPaidBody", { amount: amount.toLocaleString() }), `${rental.uid}_penalty`);
        return;
      }
      const billReference = db().collection("bills").doc(`${rental.uid}_${month}`);
      if (billAction === "undo") {
        await billReference.delete();
        return;
      }

      // 已收款：寬限期內（7 號以前，含 7 號）按就算準時，自動送點；逾期不送。
      // 準時與否只看按下的日期，不看實收金額。同一期送過就不再送（撤銷再按也一樣）。
      const now = Date.now();
      const paidDate = todayYmd(now);
      const lateDays = lateDaysFor(month, paidDate, rental);
      const onTime = lateDays === 0;
      const plan = planOf(rental, month);
      const rewardReference = db().collection("pointRewards").doc(`${rental.uid}_${month}`);
      const vipReference = db().collection("pointRewards").doc(`${rental.uid}_${month}_vip`);
      const walletReference = db().collection("wallets").doc(rental.uid);
      const ledgerReference = db().collection("walletTransactions").doc();
      const vipLedgerReference = db().collection("walletTransactions").doc();
      let record = null;
      let credited = 0;
      await db().runTransaction(async (transaction) => {
        const fresh = await transaction.get(billReference);
        if (fresh.exists) throw new Error(text("bills.alreadyPaid"));
        const reward = onTime ? await transaction.get(rewardReference) : null;
        // v2.8.7：VIP 點數也只有準時才送
        const vipReward = plan === "vip" && onTime ? await transaction.get(vipReference) : null;
        const onTimeCredit = onTime && !reward.exists ? ON_TIME_REWARD : 0;
        const vipCredit = vipReward && !vipReward.exists ? VIP_MONTHLY_REWARD : 0;
        credited = onTimeCredit + vipCredit;
        const wallet = credited ? await transaction.get(walletReference) : null;
        record = {
          uid: rental.uid,
          name: String(rental.name || "").slice(0, 30),
          month,
          rent: rentFor(rental, month),
          plan,
          lateDays,
          lateFee: lateFeeFor(lateDays),
          amount,
          onTime,
          // 這期送了幾點（撤銷後重按會沿用之前送的數字，不會再送）
          reward: (!onTime ? 0 : onTimeCredit || Number(reward.data().amount) || 0)
            + (!vipReward ? 0 : vipCredit || Number(vipReward.data().amount) || 0),
          paidAt: now,
          paidDate,
          createdAt: now
        };
        transaction.set(billReference, record);
        if (credited) {
          const start = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
          const balance = start + credited;
          transaction.set(walletReference, { balance, updatedAt: now });
          if (vipCredit) {
            transaction.set(vipReference, { uid: rental.uid, kind: "vip", month, amount: vipCredit, createdAt: now });
            transaction.set(vipLedgerReference, {
              uid: rental.uid, amount: vipCredit, balanceAfter: start + vipCredit, type: "reward", refId: billReference.id,
              note: text("bills.ledgerVip", { month: monthLabel(month) }), createdAt: now
            });
          }
          if (onTimeCredit) {
            transaction.set(rewardReference, { uid: rental.uid, kind: "onTime", month, amount: onTimeCredit, createdAt: now });
            transaction.set(ledgerReference, {
              uid: rental.uid, amount: onTimeCredit, balanceAfter: balance, type: "reward", refId: billReference.id,
              note: text("bills.ledgerOnTime", { month: monthLabel(month) }), createdAt: now
            });
          }
        }
      });
      await notify(rental.uid, text("bills.notifyPaidTitle", { month: monthLabel(month) }),
        text(!credited ? "bills.notifyPaidBody" : plan === "vip" ? "bills.notifyPaidBodyVip" : "bills.notifyPaidBodyReward", { amount: amount.toLocaleString(), points: credited }), billReference.id);
      window.dispatchEvent(new CustomEvent("elobillpaid", { detail: { id: billReference.id, ...record } }));
    } catch (error) {
      fail(text("bills.saveError", { message: error.message }));
    } finally {
      window.clearTimeout(slowTimer);
    }
  });

  // v2.8.51：租約結束（或核准不續租）時，還沒處理的換方案申請一起拿掉，下個月已經沒有租約了
  async function dropPlanRequest(uid) {
    if (adminPlanRequests.has(uid)) await db().collection("planRequests").doc(uid).delete().catch(() => {});
  }

  // v2.8.45 核准／拒絕取消訂閱：違約金照現在重算。未滿 6 個月＝提前解約（馬上結束、開違約金，可免除）；滿了＝這個月底結束
  async function answerCancel(rental, approve, card) {
    if (!adminCancels.has(rental.uid)) return;
    const today = todayYmd();
    const current = monthOf(today);
    const penalty = penaltyFor(rental, today);
    const now = Date.now();
    let key = "plan.notifyCancelDeclined";
    const values = { amount: penalty.amount, month: monthLabel(addMonths(current, 1)), end: monthLabel(current) };
    if (approve) {
      if (penalty.amount > 0) {
        const waived = Boolean(card.querySelector("[data-waive]")?.checked);
        const reason = card.querySelector("[data-waive-reason]")?.value || "";
        await db().collection("rentals").doc(rental.uid).update({
          endMonth: current,
          leaveMonth: "",
          penalty: { amount: penalty.amount, months: penalty.months, reason: "early", waived, waiveReason: waived && WAIVE_REASONS.includes(reason) ? reason : "", createdAt: now, paidAt: 0, paidAmount: 0 },
          updatedAt: now
        });
        key = waived ? "plan.notifyEarlyWaived" : "plan.notifyEarly";
      } else {
        await db().collection("rentals").doc(rental.uid).update({ leaveMonth: current, updatedAt: now });
        key = "plan.notifyLeave";
      }
    }
    await db().collection("cancelRequests").doc(rental.uid).delete();
    if (approve) await dropPlanRequest(rental.uid);
    await notify(rental.uid, text(`${key}Title`, values), text(`${key}Body`, values), `${rental.uid}_cancel_${current}`);
  }

  // v2.8.45 管理員打開網站時：
  //   - 帳單逾期超過 30 天 → 當作提前解約（開違約金、結束租約、通知租戶和管理員）
  //   - 核准過「下個月不續租」、月份已經過了 → 正式結束租約（拿回帳號）
  async function closeRentals(today) {
    const current = monthOf(today);
    for (const rental of adminRentals) {
      if (MONTH_PATTERN.test(rental.endMonth || "")) continue;
      const reference = db().collection("rentals").doc(rental.uid);
      if (MONTH_PATTERN.test(rental.leaveMonth || "") && rental.leaveMonth < current) {
        await reference.update({ endMonth: rental.leaveMonth, leaveMonth: "", updatedAt: Date.now() });
        continue;
      }
      const late = billsFor(rental, adminBills, today).find((bill) => !bill.penalty && bill.status !== "paid" && bill.lateDays > BREACH_AFTER_DAYS);
      if (!late) continue;
      const penalty = penaltyFor(rental, today);
      const now = Date.now();
      await reference.update({
        endMonth: current,
        leaveMonth: "",
        penalty: { amount: penalty.amount, months: penalty.months, reason: "overdue", waived: false, waiveReason: "", createdAt: now, paidAt: 0, paidAmount: 0 },
        updatedAt: now
      });
      if (adminCancels.has(rental.uid)) await db().collection("cancelRequests").doc(rental.uid).delete().catch(() => {});
      await dropPlanRequest(rental.uid);
      const values = { month: monthLabel(late.month), days: late.lateDays, amount: penalty.amount, name: window.eloTenants?.nameOf?.(rental.uid) || rental.name || "" };
      await notify(rental.uid, text("bills.breachTitle", values), text(penalty.amount > 0 ? "bills.breachBody" : "bills.breachBodyNoFee", values), `${rental.uid}_breach`);
      await notify("admin", text("bills.breachAdminTitle", values), text("bills.breachAdminBody", values), `${rental.uid}_breach`);
    }
  }

  // 同意／拒絕換方案：同意就從下個月 1 號起改用新方案（同一個月重複同意會蓋掉前一次）
  async function answerPlanRequest(rental, approve) {
    const request = adminPlanRequests.get(rental.uid);
    if (!request || !PLANS.includes(request.plan)) return;
    const month = addMonths(monthOf(todayYmd()), 1);
    if (approve) {
      const history = (Array.isArray(rental.planHistory) ? rental.planHistory : [])
        .filter((entry) => MONTH_PATTERN.test(entry?.month || "") && PLANS.includes(entry?.plan) && entry.month !== month)
        .map((entry) => ({ month: entry.month, plan: entry.plan }));
      history.push({ month, plan: request.plan });
      history.sort((a, b) => a.month.localeCompare(b.month));
      await db().collection("rentals").doc(rental.uid).update({ planHistory: history.slice(-MAX_PLAN_HISTORY), updatedAt: Date.now() });
    }
    await db().collection("planRequests").doc(rental.uid).delete();
    const values = { name: planName(request.plan), month: monthLabel(month) };
    await notify(rental.uid, text(approve ? "plan.notifyApprovedTitle" : "plan.notifyDeclinedTitle", values),
      text(approve ? "plan.notifyApprovedBody" : "plan.notifyDeclinedBody", values), `${rental.uid}_plan_${month}`);
  }

  // 首次租借送點：每位租戶只能送一次（pointRewards/{uid}_welcome 存在就不能再送）
  async function giveWelcome(rental) {
    const rewardReference = db().collection("pointRewards").doc(`${rental.uid}_welcome`);
    const walletReference = db().collection("wallets").doc(rental.uid);
    const ledgerReference = db().collection("walletTransactions").doc();
    await db().runTransaction(async (transaction) => {
      const reward = await transaction.get(rewardReference);
      if (reward.exists) throw new Error(text("bills.welcomeAlready"));
      const wallet = await transaction.get(walletReference);
      const now = Date.now();
      const balance = (wallet.exists ? Number(wallet.data().balance) || 0 : 0) + WELCOME_REWARD;
      transaction.set(rewardReference, { uid: rental.uid, kind: "welcome", month: "", amount: WELCOME_REWARD, createdAt: now });
      transaction.set(walletReference, { balance, updatedAt: now });
      transaction.set(ledgerReference, {
        uid: rental.uid, amount: WELCOME_REWARD, balanceAfter: balance, type: "reward", refId: rewardReference.id,
        note: text("bills.ledgerWelcome"), createdAt: now
      });
    });
    await notify(rental.uid, text("bills.notifyWelcomeTitle", { points: WELCOME_REWARD }), text("bills.notifyWelcomeBody", { points: WELCOME_REWARD }), rewardReference.id);
  }

  // ---------- 管理員打開網站時自動發帳單通知 ----------

  const NOTICE_RANK = { bill: 1, late: 2, overdue: 3 };

  async function sendNotices() {
    if (noticesRunning || !canAdmin() || !adminRentalsLoaded || !adminBillsLoaded || !window.eloOrders?.notify) return;
    noticesRunning = true;
    try {
      const today = todayYmd();
      await closeRentals(today);
      for (const rental of adminRentals) {
        const sent = Array.isArray(rental.sentNotices) ? rental.sentNotices : [];
        const newKeys = [];
        for (const bill of billsFor(rental, adminBills, today)) {
          if (bill.status === "paid" || bill.penalty) continue;
          const kind = bill.status === "overdue" ? "overdue" : bill.status === "late" ? "late" : "bill";
          if (sent.includes(`${bill.month}:${kind}`)) continue;
          const values = { month: monthLabel(bill.month), rent: bill.rent, date: dateLabel(bill.due || graceEnd(bill.month)), days: bill.lateDays, total: bill.total };
          await notify(rental.uid, text(`bills.notify_${kind}_title`, values), text(`bills.notify_${kind}_body`, values), `${rental.uid}_${bill.month}`);
          // 一次只發最嚴重的那則，比它輕的當作已發過
          Object.keys(NOTICE_RANK).filter((name) => NOTICE_RANK[name] <= NOTICE_RANK[kind]).forEach((name) => newKeys.push(`${bill.month}:${name}`));
        }
        if (newKeys.length) {
          const merged = [...new Set([...sent, ...newKeys])].slice(-MAX_SENT_NOTICES);
          await db().collection("rentals").doc(rental.uid).update({ sentNotices: merged, updatedAt: Date.now() });
        }
      }
    } catch (error) {
      console.warn("Bill notices failed:", error);
    } finally {
      noticesRunning = false;
    }
  }

  // ---------- Listeners ----------

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    myRental = null;
    myRentalLoaded = false;
    myBills = [];
    adminRentals = [];
    adminBills = [];
    adminRentalsLoaded = false;
    adminBillsLoaded = false;
    adminRewards = new Map();
  }

  function startListeners() {
    stopListeners();
    myCancel = null;
    adminCancels = new Map();
    myPlanRequest = null;
    adminPlanRequests = new Map();
    renderMine();
    announceStatus();
    if (!currentUser || !db()) return;
    const uid = currentUser.uid;
    listeners.push(db().collection("rentals").doc(uid).onSnapshot((snapshot) => {
      myRental = snapshot.exists ? { uid, ...snapshot.data() } : null;
      myRentalLoaded = true;
      renderMine();
      announceStatus();
      window.dispatchEvent(new Event("elomyrentalchange"));
    }, (error) => console.warn("Rental unavailable:", error)));
    listeners.push(db().collection("bills").where("uid", "==", uid).onSnapshot((snapshot) => {
      const next = [];
      snapshot.forEach((document) => next.push({ id: document.id, ...document.data() }));
      myBills = next;
      renderMine();
      window.dispatchEvent(new Event("elomybillschange"));
    }, (error) => console.warn("Bills unavailable:", error)));
    listeners.push(db().collection("cancelRequests").doc(uid).onSnapshot((snapshot) => {
      myCancel = snapshot.exists ? snapshot.data() : null;
      renderPlan();
    }, (error) => console.warn("Cancel request unavailable:", error)));
    listeners.push(db().collection("planRequests").doc(uid).onSnapshot((snapshot) => {
      myPlanRequest = snapshot.exists ? snapshot.data() : null;
      renderPlan();
    }, (error) => console.warn("Plan request unavailable:", error)));
    if (canAdmin()) {
      listeners.push(db().collection("planRequests").onSnapshot((snapshot) => {
        const next = new Map();
        snapshot.forEach((document) => next.set(document.id, document.data()));
        adminPlanRequests = next;
        adminChanged();
      }, (error) => console.warn("Plan requests unavailable:", error)));
      listeners.push(db().collection("cancelRequests").onSnapshot((snapshot) => {
        const next = new Map();
        snapshot.forEach((document) => next.set(document.id, document.data()));
        adminCancels = next;
        adminChanged();
      }, (error) => console.warn("Cancel requests unavailable:", error)));
      resetRentalForm();
      listeners.push(db().collection("rentals").onSnapshot((snapshot) => {
        const next = [];
        snapshot.forEach((document) => next.push({ uid: document.id, ...document.data() }));
        adminRentals = next;
        adminRentalsLoaded = true;
        adminChanged();
        sendNotices();
      }, (error) => console.warn("Admin rentals unavailable:", error)));
      listeners.push(db().collection("bills").onSnapshot((snapshot) => {
        const next = [];
        snapshot.forEach((document) => next.push({ id: document.id, ...document.data() }));
        adminBills = next;
        adminBillsLoaded = true;
        adminChanged();
        sendNotices();
      }, (error) => console.warn("Admin bills unavailable:", error)));
      listeners.push(db().collection("pointRewards").onSnapshot((snapshot) => {
        const next = new Map();
        snapshot.forEach((document) => next.set(document.id, document.data()));
        adminRewards = next;
        adminChanged();
      }, (error) => console.warn("Point rewards unavailable:", error)));
    }
  }

  // v2.6：是不是租戶。沒登入＝false，登入了還在讀＝null。變了就通知 app.js 換頁（租借 ↔ 申請租借）
  function isTenant() {
    if (!currentUser) return false;
    if (!myRentalLoaded) return null;
    return Boolean(myRental);
  }

  // v2.8.1：租戶現在租的帳號（管理員在名冊填的 SteamID64 和交易連結，locks.js 同步到 rentals/{uid}；租約結束會清空）。
  // 物品欄、商店出貨都用這個，不用租戶自己填的交易連結。還在讀＝null。
  function rentalAccount() {
    if (!window.eloAuthUser) return { tenant: false, steamId: "", tradeUrl: "", name: "", avatar: "", tradeLockUntil: 0, key: "", since: 0 };
    if (!currentUser || currentUser.uid !== window.eloAuthUser.uid || !myRentalLoaded) return null;
    const steamId = /^\d{17}$/.test(myRental?.accountSteamId || "") ? myRental.accountSteamId : "";
    // v2.8.51：租約的最後一個月已經過了（管理員還沒打開網站把帳號清掉）也算結束，不能再用點數功能
    const end = endOf(myRental);
    const over = MONTH_PATTERN.test(end) && end < monthOf(todayYmd());
    // v2.8.28：帳號名稱、頭像（歡迎視窗用）、交易限制到什麼時候（locks.js 從名冊同步）
    return {
      tenant: Boolean(steamId) && !over,
      ended: over || (Boolean(myRental) && !steamId && MONTH_PATTERN.test(end)),
      steamId,
      tradeUrl: steamId ? String(myRental.accountTradeUrl || "") : "",
      name: steamId ? String(myRental.accountName || "") : "",
      avatar: steamId && /^https:\/\//.test(myRental.accountAvatar || "") ? myRental.accountAvatar : "",
      tradeLockUntil: steamId ? Number(myRental.accountTradeLockUntil) || 0 : 0,
      // v2.8.49：這一次租借是哪一次（帳號＋租約建立時間＋恢復時間），租借成功視窗每一次都跳一次
      key: steamId ? `${steamId}|${Number(myRental.createdAt) || 0}|${Number(myRental.resumedAt) || 0}` : "",
      since: steamId ? Math.max(Number(myRental.createdAt) || 0, Number(myRental.resumedAt) || 0) : 0
    };
  }

  let lastStatus;
  function announceStatus() {
    const status = isTenant();
    if (status === lastStatus) return;
    lastStatus = status;
    window.dispatchEvent(new CustomEvent("elorentalstatus", { detail: { tenant: status } }));
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const nextUser = detail.user || null;
    const changed = nextUser?.uid !== currentUser?.uid || Boolean(detail.isAdmin) !== isAdmin || Boolean(detail.emailVerified) !== adminVerified;
    currentUser = nextUser;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (changed) startListeners();
    else renderMine();
  });

  window.addEventListener("elofirebaseready", () => { if (currentUser) startListeners(); });
  window.addEventListener("elopagechange", (event) => {
    const page = event.detail?.page;
    if (page === "bills" || page === "profile" || page === "plan") renderMine();
    if (page === "admin") renderAdmin();
  });
  window.addEventListener("elotenantview", renderAdmin);
  // 租借帳號名冊變了：重畫租戶卡片上的帳號，打開中的表單更新可選的帳號
  window.addEventListener("elotenantprofiles", renderAdmin);
  window.addEventListener("eloaccountsdata", () => {
    renderAdmin();
    const select = $("#rental-account");
    if (!rentalForm.hidden && document.activeElement !== select) window.eloAccounts?.fillSelect?.(select, rentalForm.dataset.uid || "", select.value);
  });
  // 跨日、從背景切回來時重算逾期天數，管理員順便補發通知
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    renderMine();
    renderAdmin();
    sendNotices();
  });

  window.eloBills = {
    billsFor,
    todayYmd,
    lateDaysFor,
    adminRentals: () => adminRentals,
    adminSummary,
    cancelRequested: (uid) => adminCancels.has(uid),
    planRequest: (uid) => adminPlanRequests.get(uid) || null,
    planOf,
    planName,
    progress: (rental) => progressText(rental, adminBills),
    currentMonth: () => monthOf(todayYmd()),
    openForm: () => { if (canAdmin()) openForm(null); },
    adminRentalsLoaded: () => adminRentalsLoaded,
    createRental,
    planOption,
    isTenant,
    rentalAccount,
    rentalOver: (rental) => rentalOver(rental),
    reapplyState,
    // v2.8.41 刪除自己的帳號前檢查："loading" 還在讀、"blocked" 還在租或有沒繳的帳單、"" 可以刪
    selfDeleteCheck() {
      if (!myRentalLoaded) return "loading";
      if (!myRental) return "";
      const today = todayYmd();
      const end = endOf(myRental);
      const ended = MONTH_PATTERN.test(end) && end < monthOf(today);
      const unpaid = billsFor(myRental, myBills, today).some((bill) => bill.status !== "paid");
      return ended && !unpaid ? "" : "blocked";
    }
  };
  renderMine();
  renderApplyPlans();
})();
