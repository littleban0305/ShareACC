// 賣回換點數（ShareACC v1.6）
//   sellBacks/{訂單id}_{第幾項}_{第幾件}：租戶按「賣回」建立，同一件只會有一筆
//   siteSettings/sellBack：管理頁設定退當初點數價格的幾 %（預設 80%）
// 流程：租戶按賣回 → 網站小助理送交易報價向租借帳號要回那件物品 → 對方接受後才退點；拒絕或逾時不退。
// CS2 交易保護：物品收到滿 7 天才能賣回，按鈕會顯示還要等幾天。
// 退點、送報價都由小助理（helper/bot-core.mjs）處理，這支只負責顯示和建立申請。
// v1.8：儲值頁的「CS2 皮膚儲值」列出同樣的物品，用同一筆 sellBacks 紀錄，和訂單卡片上的賣回按鈕不會重複。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const DEFAULT_RATE = 80;
  const HOLD_MS = 7 * 24 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const HELPER_ONLINE_MS = 3 * 60 * 1000;

  let currentUser = null;
  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let rate = DEFAULT_RATE;
  let rateLoaded = false;
  let helper = null;
  const mine = new Map();
  const everyone = new Map();
  const confirmTimers = new WeakMap();

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function sellId(orderId, itemIndex, unit) {
    return `${orderId}_${itemIndex}_${unit}`;
  }

  function findSell(id) {
    return everyone.get(id) || mine.get(id) || null;
  }

  function refundOf(price) {
    return Math.floor((Number(price) || 0) * rate / 100);
  }

  function sellable(item) {
    return Boolean(item?.listingId) && Number.isInteger(item.price) && item.price > 0;
  }

  function receivedAt(order, itemIndex, unit) {
    const delivered = (order.delivered || []).find((entry) => entry.itemIndex === itemIndex && entry.unit === unit);
    return Number(delivered?.receivedAt || order.updatedAt || order.createdAt) || 0;
  }

  function helperOnline() {
    return Date.now() - (Number(helper?.lastSeen) || 0) < HELPER_ONLINE_MS && Boolean(helper?.loggedIn);
  }

  function button(action, label, className = "admin-ghost-button") {
    const node = element("button", className, label);
    node.type = "button";
    node.dataset.sellbackAction = action;
    node.dataset.label = label;
    return node;
  }

  function statusText(sell, mode) {
    const bot = sell.bot || {};
    if (sell.status === "completed") return { content: text("sellBack.done", { points: (Number(bot.refund) || 0).toLocaleString() }), kind: "success" };
    if (sell.status === "cancelled") return { content: (mode === "admin" || !bot.internal) && bot.message ? bot.message : text("sellBack.cancelled"), kind: "error" };
    // v2.8.19：使用者那邊不顯示小助理的處理過程；只有報價送出後要用租借帳號接受時才提醒
    if (mode !== "admin" && bot.state !== "sent") return { content: text("sellBack.processing"), kind: "info" };
    if (sell.status === "pending" || !bot.state) {
      return { content: text(helperOnline() ? "sellBack.pending" : "sellBack.pendingOffline"), kind: "info" };
    }
    if (bot.state === "sending") return { content: text("sellBack.sending"), kind: "info" };
    if (bot.state === "sent") return { content: text(mode === "admin" ? "sellBack.sentAdmin" : "sellBack.sent", { points: (Number(bot.refund) || 0).toLocaleString() }), kind: "info" };
    if (bot.state === "confirming") return { content: text("sellBack.confirming"), kind: "info" };
    if (bot.state === "escrow") return { content: bot.message || text("sellBack.escrow"), kind: "info" };
    if (bot.state === "manual") return { content: mode === "admin" ? bot.message : text("sellBack.manual"), kind: "error" };
    return { content: bot.message || text("sellBack.pending"), kind: "info" };
  }

  function unitRow(order, item, itemIndex, unit, mode) {
    const id = sellId(order.id, itemIndex, unit);
    const sell = findSell(id);
    if (mode === "admin" && !sell) return null;
    const row = element("div", "sellback-row");
    Object.assign(row.dataset, { sellId: id, orderId: order.id, itemIndex: String(itemIndex), unit: String(unit) });
    const quantity = Number(item.quantity) || 1;
    row.append(element("span", "sellback-name", quantity > 1 ? text("sellBack.unitName", { name: item.name, n: unit + 1 }) : item.name));

    const status = element("span", "sellback-status");
    const actions = element("span", "sellback-actions");
    if (sell) {
      const { content, kind } = statusText(sell, mode);
      status.textContent = content;
      status.dataset.kind = kind;
      if (["pending", "processing"].includes(sell.status) && sell.bot?.state === "sent" && /^\d{1,20}$/.test(String(sell.bot.offerId || ""))) {
        const link = element("a", "order-trade-link", text("orders.botOpenOffer"));
        link.href = `https://steamcommunity.com/tradeoffer/${sell.bot.offerId}/`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        status.append(" ", link);
      }
      if (["pending", "processing"].includes(sell.status)) actions.append(button("cancel", text("sellBack.cancel"), "admin-faq-delete"));
    }
    if (mode === "user" && (!sell || sell.status === "cancelled")) {
      const wait = receivedAt(order, itemIndex, unit) + HOLD_MS - Date.now();
      if (wait > 0) {
        const waiting = element("button", "admin-ghost-button", text("sellBack.wait", { days: Math.ceil(wait / DAY_MS) }));
        waiting.type = "button";
        waiting.disabled = true;
        waiting.title = text("sellBack.waitHint");
        actions.append(waiting);
      } else {
        actions.append(button(sell ? "retry" : "sell", text(sell ? "sellBack.retry" : "sellBack.sell", { points: refundOf(item.price).toLocaleString() }), "admin-primary-button"));
      }
    }
    row.append(status, actions);
    return row;
  }

  // 已完成的購買訂單下面加一塊「賣回」；orders.js 畫訂單卡片時呼叫
  function section(order, mode) {
    if (order.type !== "purchase" || order.status !== "completed") return null;
    if (mode === "user" && !rateLoaded) return null;
    const rows = [];
    (order.items || []).forEach((item, itemIndex) => {
      if (!sellable(item)) return;
      const quantity = Math.min(100, Number(item.quantity) || 1);
      for (let unit = 0; unit < quantity; unit += 1) rows.push(unitRow(order, item, itemIndex, unit, mode));
    });
    const visible = rows.filter(Boolean);
    if (!visible.length) return null;
    const box = element("div", "order-sellback");
    box.append(element("span", "order-group-label", text(mode === "admin" ? "sellBack.adminTitle" : "sellBack.title", { rate })), ...visible);
    return box;
  }

  // ---------- 儲值頁：CS2 皮膚儲值 ----------

  function renderWallet() {
    const list = $("#skin-topup-list");
    if (!list) return;
    const intro = $("#skin-topup-intro");
    if (intro) intro.textContent = text("sellBack.walletIntro", { rate });
    const orders = (window.eloOrders?.userOrders?.() || [])
      .filter((order) => order.type === "purchase" && order.status === "completed")
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    const rows = [];
    if (currentUser && rateLoaded) {
      orders.forEach((order) => {
        (order.items || []).forEach((item, itemIndex) => {
          if (!sellable(item)) return;
          const quantity = Math.min(100, Number(item.quantity) || 1);
          for (let unit = 0; unit < quantity; unit += 1) {
            if (findSell(sellId(order.id, itemIndex, unit))?.status === "completed") continue;
            rows.push(unitRow(order, item, itemIndex, unit, "user"));
          }
        });
      });
    }
    list.replaceChildren(...rows.filter(Boolean));
    list.hidden = rows.length === 0;
    const empty = $("#skin-topup-empty");
    if (empty) empty.hidden = rows.length > 0 || !rateLoaded;
  }

  window.addEventListener("eloordersupdated", renderWallet);
  window.addEventListener("elosellbackupdated", renderWallet);

  function armConfirm(target) {
    if (target.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(target));
      return true;
    }
    target.classList.add("is-confirming");
    target.textContent = text("sellBack.confirm");
    confirmTimers.set(target, window.setTimeout(() => {
      target.classList.remove("is-confirming");
      target.textContent = target.dataset.label;
    }, 3000));
    return false;
  }

  async function runAction(target) {
    const row = target.closest(".sellback-row");
    if (!row || !currentUser || !db()) return;
    const action = target.dataset.sellbackAction;
    // v2.8.5：賣回（含重試）要開始租借帳號後才能用；取消不用
    // v2.8.28：租的帳號被 Steam 限制交易時，賣回、皮膚儲值先暫停
    if (action !== "cancel" && window.eloTenantGate && !window.eloTenantGate.tradeCheck()) return;
    if (!armConfirm(target)) return;
    target.disabled = true;
    const reference = db().collection("sellBacks").doc(row.dataset.sellId);
    const now = Date.now();
    try {
      if (action === "sell") {
        await reference.set({
          uid: currentUser.uid,
          orderId: row.dataset.orderId,
          itemIndex: Number(row.dataset.itemIndex),
          unit: Number(row.dataset.unit),
          status: "pending",
          createdAt: now,
          updatedAt: now
        });
      } else if (action === "retry") {
        await reference.update({ status: "pending", bot: firebase.firestore.FieldValue.delete(), updatedAt: now });
      } else if (action === "cancel") {
        await reference.update({ status: "cancelled", updatedAt: now });
      }
      if (action !== "cancel") {
        toast(text("sellBack.requested"));
        const name = row.querySelector(".sellback-name")?.textContent || "";
        window.eloOrders?.notify("admin", text("sellBack.adminNotifyTitle"), text("sellBack.adminNotifyBody", { name }), "#admin", row.dataset.orderId)
          .catch((error) => console.warn("Sell-back notification failed:", error));
      }
    } catch (error) {
      toast(text("sellBack.error", { message: error.message }));
      target.disabled = false;
      target.classList.remove("is-confirming");
      target.textContent = target.dataset.label;
    }
  }

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-sellback-action]");
    if (target) runAction(target);
  });

  // ---------- 管理頁：退幾成 ----------

  function renderRateSetting() {
    const input = $("#admin-sellback-rate");
    if (input && document.activeElement !== input) input.value = String(rate);
  }

  $("#admin-sellback-save")?.addEventListener("click", async () => {
    const input = $("#admin-sellback-rate");
    const status = $("#admin-sellback-status");
    const value = Number(input.value);
    if (!Number.isInteger(value) || value < 0 || value > 100) {
      status.textContent = text("sellBack.adminRateInvalid");
      status.dataset.kind = "error";
      return;
    }
    try {
      await db().collection("siteSettings").doc("sellBack").set({ rate: value, updatedAt: Date.now() });
      status.textContent = text("sellBack.adminRateSaved", { rate: value });
      status.dataset.kind = "success";
    } catch (error) {
      status.textContent = text("sellBack.error", { message: error.message });
      status.dataset.kind = "error";
    }
  });

  // ---------- 監聽 ----------

  function changed() {
    window.dispatchEvent(new Event("elosellbackupdated"));
  }

  function fill(map, snapshot) {
    map.clear();
    snapshot.forEach((document) => map.set(document.id, { id: document.id, ...document.data() }));
    changed();
  }

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    mine.clear();
    everyone.clear();
    rateLoaded = false;
  }

  function startListeners() {
    stopListeners();
    if (!currentUser || !db()) return;
    listeners.push(db().collection("siteSettings").doc("sellBack").onSnapshot((snapshot) => {
      const value = snapshot.exists ? Number(snapshot.data().rate) : NaN;
      rate = Number.isInteger(value) && value >= 0 && value <= 100 ? value : DEFAULT_RATE;
      rateLoaded = true;
      renderRateSetting();
      changed();
    }, (error) => {
      console.warn("Sell-back settings unavailable:", error);
      rateLoaded = true;
      changed();
    }));
    listeners.push(db().collection("sellBacks").where("uid", "==", currentUser.uid).onSnapshot(
      (snapshot) => fill(mine, snapshot),
      (error) => console.warn("Sell-backs unavailable:", error)
    ));
    listeners.push(db().collection("helperStatus").doc("main").onSnapshot((snapshot) => {
      helper = snapshot.exists ? snapshot.data() : null;
      changed();
    }, (error) => console.warn("Helper status unavailable:", error)));
    if (isAdmin && adminVerified) {
      listeners.push(db().collection("sellBacks").onSnapshot(
        (snapshot) => fill(everyone, snapshot),
        (error) => console.warn("Admin sell-backs unavailable:", error)
      ));
    }
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const nextUser = detail.user || null;
    const different = nextUser?.uid !== currentUser?.uid || Boolean(detail.isAdmin) !== isAdmin
      || Boolean(detail.emailVerified) !== adminVerified;
    currentUser = nextUser;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (different) startListeners();
  });

  window.addEventListener("elofirebaseready", () => {
    if (currentUser) startListeners();
  });

  window.eloSellBack = { section, renderWallet, all: () => [...everyone.values()] };
})();
