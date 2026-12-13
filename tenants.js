// ShareACC v2.0 管理頁「租戶」分頁
//   上面：設定（小助理狀態、賣回比例、租借帳號監控）＋租戶卡片（帳單狀態、點數、待處理數量）
//   點進租戶：帳單與設定、訂單與賣回、儲值申請、違規紀錄、點數紀錄
//   「其他使用者」：不是租戶的人的訂單／儲值，和還沒指定租戶的違規
// 各區塊還是由原本的 orders.js、wallet.js、bills.js、watch.js 畫，
// v2.6：卡片顯示租戶自己的頭像和名稱（userProfiles），不用另外取名；待處理數量包含租借申請。
// 這裡只決定現在看哪一位（window.eloTenants.matches），切換時發 elotenantview 讓它們重畫。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const OTHERS = "__others__";

  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let view = { kind: "list", uid: "" };
  let wallets = new Map();
  let profiles = new Map(); // uid → { name, photo }
  let ledger = [];
  let stopLedger = null;
  let renderQueued = false;

  const db = () => window.eloFirebaseDb || null;
  const canAdmin = () => isAdmin && adminVerified && Boolean(db());

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function shortId(id) {
    return String(id || "").slice(-6);
  }

  function formatTime(ms) {
    if (!ms) return "";
    return new Date(ms).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function rentals() {
    return window.eloBills?.adminRentals?.() || [];
  }

  function tenantUids() {
    return new Set(rentals().map((rental) => rental.uid));
  }

  // 給其他模組用：這筆資料要不要顯示在現在打開的租戶頁
  function matches(uid) {
    const id = uid || "";
    if (view.kind === "tenant") return id === view.uid;
    if (view.kind === "others") return !tenantUids().has(id);
    return false;
  }

  // 待處理：待確認訂單、待處理賣回、待審儲值、新違規、申請取消租借、申請換方案
  function pendingCount(test) {
    const orders = (window.eloOrders?.adminOrders?.() || []).filter((order) => order.status === "pending" && test(order.uid || ""));
    const sells = (window.eloSellBack?.all?.() || []).filter((sell) => sell.status === "pending" && test(sell.uid || ""));
    const topups = (window.eloWallet?.adminTopups?.() || []).filter((topup) => topup.status === "pending" && test(topup.uid || ""));
    const violations = (window.eloWatch?.violations?.() || []).filter((item) => item.status === "open" && test(item.uid || ""));
    const cancels = rentals().filter((rental) => !rental.endMonth && window.eloBills?.cancelRequested?.(rental.uid) && test(rental.uid));
    const plans = rentals().filter((rental) => !rental.endMonth && window.eloBills?.planRequest?.(rental.uid) && test(rental.uid));
    return orders.length + sells.length + topups.length + violations.length + cancels.length + plans.length;
  }

  function hasOthers(uids) {
    const outside = (entry) => !uids.has(entry.uid || "");
    return (window.eloOrders?.adminOrders?.() || []).some(outside)
      || (window.eloWallet?.adminTopups?.() || []).some(outside)
      || (window.eloWatch?.violations?.() || []).some(outside);
  }

  function badge(count) {
    const node = element("span", "admin-tab-badge tenant-card-badge", String(count));
    node.hidden = count === 0;
    return node;
  }

  // 租戶名稱：使用者自己的名稱，讀不到才用租戶資料裡的舊名稱
  function nameOf(uid) {
    const rental = rentals().find((entry) => entry.uid === uid);
    return profiles.get(uid)?.name || rental?.name || `…${shortId(uid)}`;
  }

  // 頭像：有登入帳號的頭像就顯示圖，沒有（或載入失敗）就顯示名稱第一個字
  function avatar(uid) {
    const box = element("span", "tenant-avatar");
    const initial = element("span", "tenant-avatar-initial", Array.from(nameOf(uid).replace(/^…/, ""))[0] || "?");
    box.append(initial);
    const photo = profiles.get(uid)?.photo || "";
    if (photo) {
      const image = element("img", "");
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => image.remove());
      image.src = photo;
      box.append(image);
    }
    return box;
  }

  function balanceText(uid) {
    return text("tenants.balance", { points: (wallets.get(uid) ?? 0).toLocaleString() });
  }

  function billTag(rental) {
    const summary = window.eloBills?.adminSummary?.(rental);
    if (!summary) return element("span", "order-status", "");
    if (summary.unpaidCount) {
      return element("span", `order-status bill-status-${summary.worst}`, text(summary.worst === "overdue" ? "bills.tagOverdue" : "bills.tagUnpaid", { count: summary.unpaidCount }));
    }
    return element("span", `order-status bill-status-${summary.ended ? "ended" : "paid"}`, text(summary.ended ? "bills.tagEnded" : "bills.tagClear"));
  }

  function tenantCard(rental) {
    const card = element("button", "tenant-card");
    card.type = "button";
    card.dataset.tenant = rental.uid;
    const head = element("span", "tenant-card-head");
    const person = element("span", "tenant-person");
    person.append(avatar(rental.uid), element("strong", "", nameOf(rental.uid)));
    head.append(person, badge(pendingCount((uid) => uid === rental.uid)));
    const info = element("span", "tenant-card-info");
    info.append(billTag(rental));
    // v2.8.45：已付幾個月（最少 6 個月）
    const progress = window.eloBills?.progress?.(rental);
    if (progress) info.append(element("span", "order-status tenant-progress-tag", progress));
    if (window.eloBills?.planOf?.(rental, window.eloBills.currentMonth()) === "vip") info.append(element("span", "order-status tenant-vip-tag", text("plan.tagVip")));
    if (!rental.endMonth && !rental.leaveMonth && window.eloBills?.cancelRequested?.(rental.uid)) info.append(element("span", "order-status bill-status-late", text("plan.tagRequested")));
    if (!rental.endMonth && rental.leaveMonth) info.append(element("span", "order-status bill-status-late", text("plan.tagLeaving")));
    const planRequest = !rental.endMonth && window.eloBills?.planRequest?.(rental.uid);
    if (planRequest) info.append(element("span", "order-status bill-status-late", text(planRequest.plan === "vip" ? "plan.tagChangeVip" : "plan.tagChangeStandard")));
    info.append(element("span", "tenant-card-points", balanceText(rental.uid)));
    card.append(head, info);
    return card;
  }

  function othersCard(uids) {
    const card = element("button", "tenant-card tenant-card-others");
    card.type = "button";
    card.dataset.tenant = OTHERS;
    const head = element("span", "tenant-card-head");
    head.append(element("strong", "", text("tenants.others")), badge(pendingCount((uid) => !uids.has(uid))));
    card.append(head);
    return card;
  }

  function renderCards() {
    if (!canAdmin()) return;
    const uids = tenantUids();
    const sorted = [...rentals()].sort((a, b) => (Boolean(a.endMonth) - Boolean(b.endMonth))
      || nameOf(a.uid).localeCompare(nameOf(b.uid), "zh-Hant"));
    const cards = sorted.map(tenantCard);
    if (hasOthers(uids)) cards.push(othersCard(uids));
    $("#tenant-grid").replaceChildren(...cards);
    $("#tenant-empty").hidden = sorted.length > 0;

    const total = pendingCount(() => true) + (window.eloAccounts?.applicationCount?.() || 0);
    const tabBadge = $("#admin-tenants-badge");
    tabBadge.textContent = total;
    tabBadge.hidden = total === 0;
  }

  function renderDetailHead() {
    if (view.kind === "tenant") {
      const rental = rentals().find((entry) => entry.uid === view.uid);
      $("#tenant-title").replaceChildren(avatar(view.uid), element("span", "", rental ? nameOf(view.uid) : `…${shortId(view.uid)}`));
      $("#tenant-balance").textContent = balanceText(view.uid);
    } else if (view.kind === "others") {
      $("#tenant-title").textContent = text("tenants.othersTitle");
      $("#tenant-balance").textContent = "";
    }
  }

  function renderLedger() {
    const sorted = [...ledger].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    $("#tenant-ledger").replaceChildren(...sorted.map((entry) => {
      const row = element("div", "wallet-ledger-row");
      const amount = Number(entry.amount) || 0;
      row.append(
        element("span", "wallet-ledger-note", entry.note || ""),
        element("time", "wallet-ledger-time", formatTime(entry.createdAt)),
        element("strong", amount >= 0 ? "is-income" : "is-expense", `${amount >= 0 ? "+" : ""}${amount.toLocaleString()} 點`)
      );
      return row;
    }));
    $("#tenant-ledger-empty").hidden = sorted.length > 0;
  }

  function watchLedger(uid) {
    if (stopLedger) stopLedger();
    stopLedger = null;
    ledger = [];
    renderLedger();
    if (!uid || !canAdmin()) return;
    stopLedger = db().collection("walletTransactions").where("uid", "==", uid).onSnapshot((snapshot) => {
      const next = [];
      snapshot.forEach((document) => next.push({ id: document.id, ...document.data() }));
      ledger = next;
      renderLedger();
    }, (error) => console.warn("Tenant ledger unavailable:", error));
  }

  function setView(next, scroll = true) {
    view = next;
    const inDetail = view.kind !== "list";
    $("#tenant-home").hidden = inDetail;
    $("#tenant-detail").hidden = !inDetail;
    $("#tenant-rental-block").hidden = view.kind !== "tenant";
    $("#tenant-points-block").hidden = view.kind !== "tenant";
    $("#admin-watch").hidden = view.kind !== "tenant";
    watchLedger(view.kind === "tenant" ? view.uid : "");
    renderDetailHead();
    renderCards();
    window.dispatchEvent(new Event("elotenantview"));
    if (scroll) $("#admin-tenants-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- 新增租戶：從註冊的使用者挑 ----------

  function renderPicker() {
    const select = $("#rental-pick");
    const uids = tenantUids();
    const choices = [...profiles.entries()]
      .filter(([uid]) => !uids.has(uid))
      .map(([uid, profile]) => [uid, profile.name])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1]), "zh-Hant"));
    const placeholder = element("option", "", text(choices.length ? "tenants.pickPlaceholder" : "tenants.pickNone"));
    placeholder.value = "";
    const options = choices.map(([uid, name]) => {
      const option = element("option", "", `${name}（…${shortId(uid)}）`);
      option.value = uid;
      return option;
    });
    select.replaceChildren(placeholder, ...options);
  }

  // ---------- 事件 ----------

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    window.requestAnimationFrame(() => {
      renderQueued = false;
      if (!canAdmin()) return;
      // 租戶被刪掉了就回清單
      if (view.kind === "tenant" && !tenantUids().has(view.uid)) {
        setView({ kind: "list", uid: "" }, false);
        return;
      }
      renderCards();
      renderDetailHead();
    });
  }

  $("#tenant-grid").addEventListener("click", (event) => {
    const card = event.target.closest("[data-tenant]");
    if (!card) return;
    const id = card.dataset.tenant;
    setView(id === OTHERS ? { kind: "others", uid: "" } : { kind: "tenant", uid: id });
  });

  $("#tenant-back").addEventListener("click", () => setView({ kind: "list", uid: "" }));
  $("#tenant-add").addEventListener("click", () => {
    renderPicker();
    window.eloBills?.openForm?.();
  });
  $("#admin-tab-tenants").addEventListener("click", () => {
    if (view.kind !== "list") setView({ kind: "list", uid: "" }, false);
  });

  window.addEventListener("elorentalformopen", renderPicker);
  window.addEventListener("elorentalsaved", (event) => {
    const uid = event.detail?.uid;
    if (uid) window.setTimeout(() => setView({ kind: "tenant", uid }), 300);
  });
  window.addEventListener("eloadmindata", queueRender);
  window.addEventListener("eloaccountsdata", queueRender);
  window.addEventListener("elosellbackupdated", queueRender);
  window.addEventListener("elopagechange", (event) => {
    if (event.detail?.page === "admin") queueRender();
  });

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    if (stopLedger) stopLedger();
    stopLedger = null;
    wallets = new Map();
    profiles = new Map();
    ledger = [];
  }

  function startListeners() {
    stopListeners();
    if (!canAdmin()) return;
    listeners.push(db().collection("wallets").onSnapshot((snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, Math.max(0, Number(document.data().balance) || 0)));
      wallets = next;
      queueRender();
    }, (error) => console.warn("Tenant wallets unavailable:", error)));
    // 新增租戶時挑人用；Firestore 規則還沒發布 v2.0 版之前讀不到，就只能貼 ID
    listeners.push(db().collection("userProfiles").onSnapshot((snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => {
        const data = document.data();
        const photo = String(data.photoURL || "");
        next.set(document.id, { name: String(data.displayName || "").slice(0, 30), photo: /^https:\/\//.test(photo) ? photo : "" });
      });
      profiles = next;
      renderPicker();
      queueRender();
      window.dispatchEvent(new Event("elotenantprofiles"));
    }, (error) => {
      console.warn("User profiles unavailable:", error);
      profiles = new Map();
      renderPicker();
    }));
    setView({ kind: "list", uid: "" }, false);
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const changed = Boolean(detail.isAdmin) !== isAdmin || Boolean(detail.emailVerified) !== adminVerified;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (changed) startListeners();
  });
  window.addEventListener("elofirebaseready", () => { if (isAdmin) startListeners(); });

  window.eloTenants = { matches, current: () => (view.kind === "tenant" ? view.uid : ""), nameOf, avatar };
})();
