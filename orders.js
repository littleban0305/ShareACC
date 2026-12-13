(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const TWD_PER_EC = 1; // ShareACC：1 點 = NT1
  const STATUSES = ["pending", "processing", "completed", "cancelled"];
  const OPEN_STATUSES = ["pending", "processing"];
  const MAX_ORDER_ITEMS = 10;

  let currentUser = null;
  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let userOrders = [];
  let adminOrders = [];
  const notificationSources = { user: new Map(), admin: new Map() };
  const seenNotificationIds = new Set();
  const primedSources = new Set();
  let promptShownThisPage = false;
  const confirmTimers = new WeakMap();
  // 網站小助理（helper/helper.mjs）回報的在線狀態，交易功能登入 Steam 後才能出貨
  const BOT_ONLINE_MS = 3 * 60 * 1000;
  const BOT_ACTIVE = ["sending", "confirming", "sent", "escrow"];
  let botStatus = null;

  const app = () => window.eloApp;
  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => app()?.showToast(message);

  // ---------- Helpers ----------

  function statusLabel(status) {
    const key = { pending: "Pending", processing: "Processing", completed: "Completed", cancelled: "Cancelled" }[status] || "Pending";
    return text(`orders.status${key}`);
  }

  function typeLabel(type) {
    return text("orders.typePurchase");
  }

  function shortId(id) {
    return String(id).slice(-6).toUpperCase();
  }

  function formatTime(ms) {
    const date = new Date(Number(ms) || 0);
    return date.toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function formatTwd(ec) {
    return (Math.round(ec * TWD_PER_EC * 100) / 100).toLocaleString();
  }

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function buyerName() {
    const profileName = window.eloUserProfile?.displayName;
    return String(profileName || currentUser?.displayName || currentUser?.email?.split("@")[0] || "玩家").slice(0, 30);
  }

  function armConfirm(button, confirmKey, resetKey) {
    if (button.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(button));
      return true;
    }
    button.classList.add("is-confirming");
    button.textContent = text(confirmKey);
    confirmTimers.set(button, window.setTimeout(() => {
      button.classList.remove("is-confirming");
      button.textContent = text(resetKey);
    }, 3000));
    return false;
  }

  async function notify(to, title, body, link, orderId) {
    await db().collection("notifications").add({
      to,
      from: currentUser.uid,
      title: String(title).slice(0, 100),
      body: String(body).slice(0, 300),
      link,
      orderId: orderId || "",
      read: false,
      createdAt: Date.now()
    });
  }

  function requireSignedIn(statusElement) {
    if (currentUser && db()) return true;
    if (statusElement) {
      statusElement.textContent = text("orders.loginRequired");
      statusElement.dataset.kind = "error";
    }
    toast(text("orders.loginRequired"));
    app()?.closeCart?.();
    $("#profile-shortcut")?.click();
    return false;
  }

  function orderCharge(order) {
    return Number(order.total) || 0;
  }

  function openOrdersCharge() {
    return userOrders.filter((order) => OPEN_STATUSES.includes(order.status)).reduce((sum, order) => sum + orderCharge(order), 0);
  }

  function hasEnoughBalance(charge, statusElement) {
    const available = window.eloWallet?.available?.() ?? 0;
    if (charge <= available) return true;
    const message = text("orders.insufficientBalance", { need: charge.toLocaleString(), available: available.toLocaleString() });
    if (statusElement) {
      statusElement.textContent = message;
      statusElement.dataset.kind = "error";
    }
    toast(message);
    return false;
  }

  function orderItem(product, quantity) {
    return {
      listingId: product.listingId || "",
      name: product.name,
      price: product.price,
      quantity,
      imageUrl: product.iconUrl || "",
      ...(window.eloItemDetails?.safeInspect(product.details) ? { inspect: window.eloItemDetails.safeInspect(product.details) } : {})
    };
  }

  async function createOrder(order) {
    const reference = db().collection("orders").doc();
    await reference.set(order);
    await notify("admin", text("notifications.newOrderTitle"), text("notifications.newOrderBody", {
      name: order.buyerName,
      type: typeLabel(order.type),
      total: order.total.toLocaleString()
    }), "#admin", reference.id);
    return reference;
  }

  // ---------- Submitting orders ----------

  async function submitPurchase() {
    const status = $("#cart-status");
    if (!requireSignedIn(status)) return;
    // v2.8.5：開始租借帳號後才能下單（Firestore 規則也會擋）；v2.8.28：租的帳號被 Steam 限制交易時先暫停
    if (window.eloTenantGate && !window.eloTenantGate.tradeCheck()) return;
    const entries = app().cartEntries();
    if (!entries.length) return;
    // v2.6.2：Firestore 規則一筆訂單最多檢查 10 種商品
    if (entries.length > MAX_ORDER_ITEMS) {
      status.textContent = text("orders.tooManyItems", { max: MAX_ORDER_ITEMS });
      status.dataset.kind = "error";
      return;
    }
    for (const { product, quantity } of entries) {
      if (!Number.isInteger(product.price)) {
        status.textContent = text("orders.unpriced", { name: product.name });
        status.dataset.kind = "error";
        return;
      }
      if (product.stock < quantity) {
        status.textContent = text("orders.stockShort", { name: product.name });
        status.dataset.kind = "error";
        return;
      }
    }
    // v2.8.1：商品送到管理員指派的租借帳號（名冊裡填的交易連結）；Firestore 規則也會檢查
    const rental = window.eloBills?.rentalAccount ? window.eloBills.rentalAccount() : { tenant: false };
    if (!rental?.tenant || !rental.tradeUrl) {
      status.textContent = text(rental ? "orders.needRentalTradeUrl" : "orders.rentalLoading");
      status.dataset.kind = "error";
      return;
    }
    const items = entries.map(({ product, quantity }) => orderItem(product, quantity));
    const now = Date.now();
    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const order = {
      type: "purchase",
      uid: currentUser.uid,
      buyerName: buyerName(),
      tradeUrl: rental.tradeUrl,
      items,
      offerItems: [],
      total,
      offerTotal: 0,
      note: "",
      adminNote: "",
      status: "pending",
      createdAt: now,
      updatedAt: now
    };
    if (!hasEnoughBalance(orderCharge(order), status)) return;
    const checkout = $("#checkout");
    checkout.disabled = true;
    status.textContent = text("orders.submitting");
    status.dataset.kind = "info";
    try {
      await createOrder(order);
      app().clearCart();
      status.textContent = "";
      app().closeCart();
      toast(text("orders.submitted"));
    } catch (error) {
      status.textContent = text("orders.submitError", { message: error.message });
      status.dataset.kind = "error";
    } finally {
      checkout.disabled = false;
    }
  }

  // ---------- Order cards ----------

  function helperOnline() {
    return Date.now() - (Number(botStatus?.lastSeen) || 0) < BOT_ONLINE_MS;
  }

  function botOnline() {
    return helperOnline() && Boolean(botStatus?.loggedIn);
  }

  // 小助理出貨處理到哪裡了
  function botLine(order, mode) {
    const bot = order.bot;
    // v2.8.19：使用者那邊不顯示小助理的處理過程，只看訂單狀態（處理中／已完成／已取消）
    if (mode !== "admin" || !bot?.state) return null;
    const line = element("p", `order-note order-bot order-bot-${bot.state}`);
    const message = String(bot.message || "");
    let content;
    if (bot.state === "sending") content = text("orders.botSending");
    else if (bot.state === "retry") content = message || text("orders.botRetrying");
    else if (bot.state === "confirming") content = mode === "admin" && message ? message : text("orders.botConfirming");
    else if (bot.state === "sent") content = text("orders.botSent");
    else if (bot.state === "accepted") content = text("orders.botAccepted");
    else if (bot.state === "manual") content = mode === "admin" ? message : text("orders.botManualUser");
    else content = message || text("orders.botStopped");
    line.append(element("span", "order-note-label", `${text("orders.botLabel")}：`), document.createTextNode(content));
    if (["sent", "confirming", "escrow"].includes(bot.state) && /^\d{1,20}$/.test(String(bot.offerId || ""))) {
      const link = element("a", "order-trade-link", text("orders.botOpenOffer"));
      link.href = `https://steamcommunity.com/tradeoffer/${bot.offerId}/`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      line.append(" ", link);
    }
    return line;
  }

  function itemRow(item, quantityLabel = true) {
    const row = element("div", "order-item");
    const art = element("div", "order-item-art");
    if (/^https:\/\//.test(item.imageUrl || "")) {
      const image = document.createElement("img");
      image.src = item.imageUrl;
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      art.append(image);
    }
    const name = element("span", "order-item-name", item.name);
    name.title = item.detail ? `${item.name}\n${item.detail}` : item.name;
    if (item.detail) name.append(element("small", "order-item-detail", item.detail));
    // 交易訂單裡的物品，或從 Steam 匯入上架的商品，都附上「在遊戲中檢視」
    const inspect = window.eloItemDetails?.safeInspect({ x: item.inspect || item.steam?.details?.x || "" });
    if (inspect) {
      const link = element("a", "inspect-link", text("inspect.short"));
      link.href = inspect;
      link.setAttribute("aria-label", text("inspect.aria", { name: item.name }));
      name.append(link);
    }
    const meta = element("span", "order-item-meta");
    const value = Number.isInteger(item.price) ? item.price : Number(item.value) || 0;
    meta.textContent = [
      quantityLabel && item.quantity > 1 ? text("orders.quantity", { count: item.quantity }) : "",
      value ? `${value.toLocaleString()} 點` : ""
    ].filter(Boolean).join(" · ");
    row.append(art, name, meta);
    return row;
  }

  function itemGroup(labelKey, items, quantityLabel) {
    const group = element("div", "order-group");
    group.append(element("span", "order-group-label", text(labelKey)));
    items.forEach((item) => group.append(itemRow(item, quantityLabel)));
    return group;
  }

  function buildOrderCard(order, mode) {
    const card = element("article", `order-card status-${order.status}`);
    card.dataset.orderId = order.id;

    const head = element("div", "order-head");
    head.append(
      element("strong", "order-number", text("orders.orderNumber", { id: shortId(order.id) })),
      element("span", "order-type", typeLabel(order.type)),
      element("span", `order-status order-status-${order.status}`, statusLabel(order.status)),
      element("time", "order-time", formatTime(order.createdAt))
    );
    card.append(head);

    if (mode === "admin") {
      const buyer = element("div", "order-buyer");
      buyer.append(element("span", "", `${text("orders.buyer")}：${order.buyerName}`));
      if (/^https:\/\/steamcommunity\.com\//.test(order.tradeUrl || "")) {
        const link = element("a", "order-trade-link", text("orders.openTradeUrl"));
        link.href = order.tradeUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        buyer.append(link);
      }
      card.append(buyer);
    }

    const body = element("div", "order-body");
    body.append(itemGroup(mode === "admin" ? "orders.buyerGets" : "orders.youGet", order.items || [], true));
    card.append(body);

    // v2.6.2：訂單上的價格跟商店現在的價格不一樣（可能被改過），提醒管理員
    const mismatched = mode === "admin" && OPEN_STATUSES.includes(order.status) ? priceMismatches(order) : [];
    if (mismatched.length) {
      card.append(element("p", "order-note order-price-warning", text("orders.priceMismatch", { names: mismatched.join("、") })));
    }

    const totals = element("div", "order-totals");
    totals.append(element("strong", "", `${text("orders.total")} ${Number(order.total || 0).toLocaleString()} 點（${text("orders.approxTwd", { twd: formatTwd(order.total || 0) })}）`));
    card.append(totals);

    if (order.note) {
      const note = element("p", "order-note");
      note.append(element("span", "order-note-label", `${text("orders.buyerNote")}：`), document.createTextNode(order.note));
      card.append(note);
    }
    const bot = botLine(order, mode);
    if (bot) card.append(bot);
    // 賣回換點數（sellback.js）
    const sellBack = window.eloSellBack?.section(order, mode);
    if (sellBack) card.append(sellBack);
    if (mode === "user" && order.adminNote) {
      const note = element("p", "order-note order-admin-note");
      note.append(element("span", "order-note-label", `${text("orders.adminNote")}：`), document.createTextNode(order.adminNote));
      card.append(note);
    }

    const actions = element("div", "order-actions");
    if (mode === "admin") {
      if (OPEN_STATUSES.includes(order.status)) {
        const noteInput = document.createElement("input");
        noteInput.type = "text";
        noteInput.maxLength = 300;
        noteInput.className = "order-admin-note-input";
        noteInput.placeholder = text("orders.adminNotePlaceholder");
        noteInput.setAttribute("aria-label", text("orders.adminNote"));
        noteInput.value = order.adminNote || "";
        actions.append(noteInput);
        const botBusy = BOT_ACTIVE.includes(order.bot?.state);
        // 小助理在線就可以把訂單交給它送 Steam 報價；小助理處理中時不能手動完成，避免重複出貨
        if (botOnline() && !order.bot && order.status === "pending") actions.append(actionButton("bot", "orders.botSend", "admin-primary-button"));
        if (botOnline() && order.bot && !botBusy) actions.append(actionButton("bot", "orders.botRetry", "admin-ghost-button"));
        if (order.status === "pending") actions.append(actionButton("processing", "orders.accept", "admin-ghost-button"));
        if (order.status === "processing" && !botBusy) actions.append(actionButton("completed", "orders.complete", "admin-primary-button"));
        actions.append(actionButton("cancelled", "orders.cancel", "admin-faq-delete"));
      } else if (order.adminNote) {
        const note = element("p", "order-note order-admin-note");
        note.append(element("span", "order-note-label", `${text("orders.adminNote")}：`), document.createTextNode(order.adminNote));
        card.append(note);
      }
    } else if (order.status === "pending") {
      actions.append(actionButton("cancelled", "orders.cancel", "admin-faq-delete"));
    }
    const status = element("span", "order-action-status");
    status.setAttribute("role", "status");
    actions.append(status);
    if (actions.children.length > 1) card.append(actions);
    return card;
  }

  function actionButton(nextStatus, labelKey, className) {
    const button = element("button", className, text(labelKey));
    button.type = "button";
    button.dataset.orderAction = nextStatus;
    button.dataset.labelKey = labelKey;
    return button;
  }

  function renderProfileOrders() {
    const list = $("#profile-orders-list");
    const sorted = [...userOrders].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    list.replaceChildren(...sorted.map((order) => buildOrderCard(order, "user")));
    $("#profile-orders-count").textContent = sorted.length;
    $("#profile-orders-empty").hidden = sorted.length > 0;
    // 個人頁只放最新 5 筆
    $("#preview-orders-list").replaceChildren(...sorted.slice(0, 5).map((order) => buildOrderCard(order, "user")));
    $("#preview-orders-count").textContent = sorted.length;
    $("#preview-orders-empty").hidden = sorted.length > 0;
  }

  function renderAdminOrders() {
    const filter = $("#admin-order-filter").value;
    const list = $("#admin-order-list");
    if (list.contains(document.activeElement) && document.activeElement.matches("input")) return;
    const matching = adminOrders
      .filter((order) => window.eloTenants?.matches(order.uid) ?? true)
      .filter((order) => filter === "all" || (filter === "open" ? OPEN_STATUSES.includes(order.status) : order.status === filter))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    list.replaceChildren(...matching.map((order) => buildOrderCard(order, "admin")));
    $("#admin-order-empty").hidden = matching.length > 0;
    $("#admin-order-count").textContent = text("orders.count", { total: matching.length });
  }

  // v2.0：管理頁「租戶」切換租戶時重畫
  window.addEventListener("elotenantview", () => { if (isAdmin && adminVerified) renderAdminOrders(); });

  $("#admin-order-filter").addEventListener("change", renderAdminOrders);

  window.addEventListener("elosellbackupdated", () => {
    renderProfileOrders();
    if (isAdmin && adminVerified) renderAdminOrders();
  });

  function renderBotStatus() {
    const label = $("#admin-bot-status");
    if (!label) return;
    const online = helperOnline();
    const key = !online ? "orders.botOffline"
      : !botStatus.loggedIn ? "orders.botNotReady"
      : botStatus.autoPurchase ? "orders.botOnlineAuto" : "orders.botOnline";
    label.textContent = text(key);
    label.dataset.kind = online ? "success" : "muted";
  }

  // 訂單裡每項的價格和商店目前價格比對，回傳不一樣的商品名稱
  function priceMismatches(order) {
    const products = window.eloApp?.products || [];
    const result = [];
    for (const item of order.items || []) {
      if (!item.listingId) continue;
      const product = products.find((entry) => entry.listingId === item.listingId);
      if (product && Number.isInteger(product.price) && product.price !== Number(item.price)) result.push(item.name);
    }
    if (Number(order.total) !== (order.items || []).reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1), 0)) {
      result.push(text("orders.total"));
    }
    return result;
  }

  async function completeOrder(transaction, reference, order) {
    const fresh = await transaction.get(reference);
    if (!fresh.exists || fresh.data().status !== "processing") throw new Error("order_changed");
    const totals = new Map();
    for (const item of order.items || []) {
      if (!item.listingId) continue;
      totals.set(item.listingId, (totals.get(item.listingId) || 0) + (Number(item.quantity) || 1));
    }
    const listingReferences = [...totals.keys()].map((id) => db().collection("listings").doc(id));
    const listingSnapshots = [];
    for (const listingReference of listingReferences) listingSnapshots.push(await transaction.get(listingReference));
    const walletReference = db().collection("wallets").doc(order.uid);
    const wallet = await transaction.get(walletReference);
    const balance = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
    const charge = orderCharge(order);
    if (balance < charge) {
      throw new Error(text("orders.buyerInsufficient", { balance: balance.toLocaleString(), charge: charge.toLocaleString() }));
    }

    const now = Date.now();
    let clamped = false;
    listingSnapshots.forEach((snapshot, index) => {
      if (!snapshot.exists) return;
      const stock = Number(snapshot.data().stock) || 0;
      const quantity = totals.get(listingReferences[index].id);
      if (stock < quantity) clamped = true;
      transaction.update(listingReferences[index], { stock: Math.max(0, stock - quantity), updatedAt: now });
    });
    if (charge > 0) {
      transaction.set(walletReference, { balance: balance - charge, updatedAt: now });
      transaction.set(db().collection("walletTransactions").doc(), {
        uid: order.uid,
        amount: -charge,
        balanceAfter: balance - charge,
        type: order.type,
        refId: order.id,
        note: text("orders.ledgerNote", { type: typeLabel(order.type), id: shortId(order.id) }),
        createdAt: now
      });
    }
    return { clamped, now };
  }

  async function changeStatus(card, requestedStatus, mode) {
    let nextStatus = requestedStatus;
    const order = (mode === "admin" ? adminOrders : userOrders).find((item) => item.id === card.dataset.orderId);
    if (!order) return;
    const status = card.querySelector(".order-action-status");
    const buttons = card.querySelectorAll("[data-order-action]");
    buttons.forEach((button) => { button.disabled = true; });
    status.textContent = text("orders.updating");
    status.dataset.kind = "info";
    const adminNote = mode === "admin" ? (card.querySelector(".order-admin-note-input")?.value.trim().slice(0, 300) || "") : order.adminNote || "";
    const reference = db().collection("orders").doc(order.id);
    try {
      let clamped = false;
      if (mode === "admin" && nextStatus === "bot") {
        await reference.update({ status: "processing", botRequested: true, bot: null, adminNote, updatedAt: Date.now() });
        if (order.status === "processing") {
          status.textContent = text("orders.botQueued");
          status.dataset.kind = "success";
          return;
        }
        nextStatus = "processing";
      } else if (mode === "admin" && nextStatus === "completed") {
        await db().runTransaction(async (transaction) => {
          const result = await completeOrder(transaction, reference, order);
          clamped = result.clamped;
          transaction.update(reference, { status: nextStatus, adminNote, updatedAt: result.now });
        });
      } else if (mode === "admin") {
        await reference.update({ status: nextStatus, adminNote, updatedAt: Date.now() });
      } else {
        await reference.update({ status: "cancelled", updatedAt: Date.now() });
      }
      if (mode === "admin") {
        const action = text({ processing: "notifications.actionProcessing", completed: "notifications.actionCompleted", cancelled: "notifications.actionCancelled" }[nextStatus]);
        const values = { type: typeLabel(order.type), id: shortId(order.id), action, note: adminNote };
        await notify(order.uid, text("notifications.statusTitle", { status: statusLabel(nextStatus) }),
          text(adminNote ? "notifications.statusBodyWithNote" : "notifications.statusBody", values), "#profile", order.id);
      } else {
        await notify("admin", text("notifications.cancelledTitle"),
          text("notifications.cancelledBody", { name: order.buyerName, id: shortId(order.id) }), "#admin", order.id);
      }
      if (clamped) toast(text("orders.stockClamped"));
    } catch (error) {
      status.textContent = text("orders.updateError", { message: error.message });
      status.dataset.kind = "error";
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  function handleOrderClick(mode) {
    return async (event) => {
      const button = event.target.closest("[data-order-action]");
      if (!button) return;
      const card = button.closest(".order-card");
      const nextStatus = button.dataset.orderAction;
      if (nextStatus === "cancelled" && !armConfirm(button, "orders.cancelConfirm", button.dataset.labelKey)) return;
      if (mode === "admin" && (nextStatus === "completed" || nextStatus === "bot")) {
        const order = adminOrders.find((item) => item.id === card.dataset.orderId);
        const mismatched = order ? priceMismatches(order) : [];
        if (mismatched.length && !(await window.eloModal.confirm(text("orders.priceMismatchConfirm", { names: mismatched.join("、") })))) return;
      }
      changeStatus(card, nextStatus, mode);
    };
  }

  $("#admin-order-list").addEventListener("click", handleOrderClick("admin"));
  $("#profile-orders-list").addEventListener("click", handleOrderClick("user"));
  $("#preview-orders-list").addEventListener("click", handleOrderClick("user"));

  // ---------- Notifications ----------

  function allNotifications() {
    return [...notificationSources.user.values(), ...notificationSources.admin.values()]
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  function renderNotifications() {
    const items = allNotifications();
    const unread = items.filter((item) => !item.read).length;
    const badge = $("#notification-count");
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.hidden = unread === 0;
    $("#notifications-guest").hidden = Boolean(currentUser);
    $("#notifications-read-all").hidden = !currentUser || unread === 0;
    const list = $("#notification-list");
    list.hidden = !currentUser;
    list.replaceChildren(...items.map((item) => {
      const row = element("button", `notification-item${item.read ? "" : " is-unread"}`);
      row.type = "button";
      row.dataset.notificationId = item.id;
      row.dataset.source = item.source;
      const dot = element("span", "notification-dot");
      dot.setAttribute("aria-hidden", "true");
      const content = element("span", "notification-content");
      content.append(element("strong", "", item.title), element("span", "", item.body));
      row.append(dot, content, element("time", "notification-time", formatTime(item.createdAt)));
      return row;
    }));
    $("#notifications-empty").hidden = !currentUser || items.length > 0;
  }

  function markRead(item) {
    if (item.read) return Promise.resolve();
    item.read = true;
    return db().collection("notifications").doc(item.id).update({ read: true }).catch((error) => {
      console.warn("Mark notification read failed:", error);
    });
  }

  // v2.7：通知是彈出視窗，按鈴鐺打開；按 X、按視窗外面或 Esc 關掉
  const notificationsPopup = $("#notifications-popup");
  let notificationsReturnFocus = null;

  function openNotifications() {
    window.eloPendingNotifications = false;
    renderNotifications();
    if (!notificationsPopup.hidden) return;
    notificationsReturnFocus = document.activeElement;
    notificationsPopup.hidden = false;
    document.body.classList.add("notifications-open");
    window.setTimeout(() => $("#notifications-close").focus({ preventScroll: true }), 50);
  }

  function closeNotifications(restoreFocus = true) {
    if (notificationsPopup.hidden) return;
    notificationsPopup.hidden = true;
    document.body.classList.remove("notifications-open");
    if (restoreFocus && notificationsReturnFocus?.isConnected) notificationsReturnFocus.focus({ preventScroll: true });
    notificationsReturnFocus = null;
  }

  $("#open-notifications").addEventListener("click", openNotifications);
  $("#notifications-close").addEventListener("click", () => closeNotifications());
  notificationsPopup.addEventListener("click", (event) => {
    if (event.target === notificationsPopup) closeNotifications();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !notificationsPopup.hidden) closeNotifications();
  });
  window.addEventListener("eloopennotifications", openNotifications);

  $("#notification-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-notification-id]");
    if (!row) return;
    const item = notificationSources[row.dataset.source]?.get(row.dataset.notificationId);
    if (!item) return;
    markRead(item);
    renderNotifications();
    if (item.link && /^#[a-z]+$/.test(item.link)) {
      closeNotifications(false);
      history.pushState(null, "", item.link);
      window.dispatchEvent(new Event("hashchange"));
      if (item.link === "#admin") $("#admin-tab-tenants")?.click();
    }
  });

  $("#notifications-read-all").addEventListener("click", async () => {
    await Promise.all(allNotifications().filter((item) => !item.read).map(markRead));
    renderNotifications();
  });

  $("#notifications-login").addEventListener("click", () => {
    closeNotifications(false);
    $("#profile-shortcut")?.click();
  });

  function showSystemNotification(item) {
    toast(item.title);
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try {
      const notification = new Notification(item.title, { body: item.body, icon: "assets/logo/logo.png", tag: item.id });
      notification.onclick = () => {
        window.focus();
        openNotifications();
        notification.close();
      };
    } catch (error) {
      console.warn("System notification failed:", error);
    }
  }

  function handleNotificationSnapshot(source, snapshot) {
    const map = notificationSources[source];
    map.clear();
    const fresh = [];
    snapshot.forEach((document) => {
      const data = document.data();
      const item = {
        id: document.id,
        source,
        title: String(data.title || ""),
        body: String(data.body || ""),
        link: String(data.link || ""),
        read: data.read === true,
        createdAt: Number(data.createdAt) || 0
      };
      map.set(item.id, item);
      if (!seenNotificationIds.has(item.id)) {
        seenNotificationIds.add(item.id);
        if (primedSources.has(source) && !item.read) fresh.push(item);
      }
    });
    primedSources.add(source);
    fresh.forEach(showSystemNotification);
    renderNotifications();
  }

  // ---------- System notification prompt ----------

  const PROMPT_KEY = "shareacc.notifyPrompt";
  const LATER_DAYS = 30;

  function promptMemory() {
    try { return JSON.parse(localStorage.getItem(PROMPT_KEY) || "null") || {}; } catch { return {}; }
  }

  function rememberPrompt(choice) {
    try { localStorage.setItem(PROMPT_KEY, JSON.stringify({ choice, at: Date.now() })); } catch {}
  }

  async function notificationState() {
    let state = Notification.permission;
    try {
      const status = await navigator.permissions?.query({ name: "notifications" });
      if (status?.state === "granted") state = "granted";
      else if (status?.state === "denied" && state !== "granted") state = "denied";
    } catch {}
    return state;
  }

  // v2.8.11：每台裝置最多問一次。跳出來的當下就記住（沒按任何按鈕、直接離開也算問過）；
  // 按過「允許」就不再問；「稍後」或沒回答，30 天後才可能再問；被封鎖的說明只顯示一次。
  function canAskHere() {
    if (!("Notification" in window) || typeof Notification.requestPermission !== "function") return false;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!ios) return true;
    const standalone = navigator.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches;
    return Boolean(standalone);
  }

  async function maybeShowPrompt() {
    if (promptShownThisPage || !currentUser || !canAskHere()) return;
    promptShownThisPage = true;
    const state = await notificationState();
    if (state === "granted" || !currentUser) return;
    const memory = promptMemory();
    if (memory.choice === "allowed" || memory.choice === "denied") return;
    if ((memory.choice === "later" || memory.choice === "shown")
      && Date.now() - (Number(memory.at) || 0) < LATER_DAYS * 86400000) return;
    const denied = state === "denied";
    rememberPrompt(denied ? "denied" : "shown");
    $("#notify-prompt-text").textContent = text(denied ? "notifications.promptDenied" : "notifications.promptText");
    $("#notify-prompt-allow").hidden = denied;
    $("#notify-prompt-later").textContent = text(denied ? "notifications.promptOk" : "notifications.promptLater");
    $("#notify-prompt").hidden = false;
  }

  $("#notify-prompt-allow").addEventListener("click", async () => {
    $("#notify-prompt").hidden = true;
    rememberPrompt("allowed");
    try {
      const result = await Notification.requestPermission();
      if (result === "denied") rememberPrompt("denied");
    } catch (error) {
      console.warn("Notification permission request failed:", error);
    }
  });

  $("#notify-prompt-later").addEventListener("click", () => {
    $("#notify-prompt").hidden = true;
    const denied = Notification.permission === "denied";
    const memory = promptMemory();
    if (denied || memory.choice !== "denied") rememberPrompt(denied ? "denied" : "later");
  });

  // ---------- Listeners ----------

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    userOrders = [];
    adminOrders = [];
    notificationSources.user.clear();
    notificationSources.admin.clear();
    primedSources.clear();
  }

  function startListeners() {
    stopListeners();
    if (!currentUser || !db()) {
      renderProfileOrders();
      renderNotifications();
      return;
    }
    const uid = currentUser.uid;
    listeners.push(db().collection("orders").where("uid", "==", uid).onSnapshot((snapshot) => {
      const next = [];
      snapshot.forEach((document) => next.push({ id: document.id, ...document.data() }));
      userOrders = next;
      renderProfileOrders();
      window.dispatchEvent(new Event("eloordersupdated"));
    }, (error) => console.warn("Orders unavailable:", error)));
    listeners.push(db().collection("notifications").where("to", "==", uid).onSnapshot(
      (snapshot) => handleNotificationSnapshot("user", snapshot),
      (error) => console.warn("Notifications unavailable:", error)
    ));
    if (isAdmin && adminVerified) {
      listeners.push(db().collection("orders").onSnapshot((snapshot) => {
        const next = [];
        snapshot.forEach((document) => next.push({ id: document.id, ...document.data() }));
        adminOrders = next;
        renderAdminOrders();
        window.dispatchEvent(new Event("eloadmindata"));
      }, (error) => console.warn("Admin orders unavailable:", error)));
      listeners.push(db().collection("helperStatus").doc("main").onSnapshot((snapshot) => {
        const previous = botOnline();
        botStatus = snapshot.exists ? snapshot.data() : null;
        renderBotStatus();
        if (previous !== botOnline()) renderAdminOrders();
      }, (error) => console.warn("Helper status unavailable:", error)));
      // 在線狀態超過 3 分鐘沒更新就算離線
      const timer = window.setInterval(() => {
        const label = $("#admin-bot-status");
        const before = label?.dataset.kind;
        renderBotStatus();
        if (label && before !== label.dataset.kind) renderAdminOrders();
      }, 60 * 1000);
      listeners.push(() => window.clearInterval(timer));
      listeners.push(db().collection("notifications").where("to", "==", "admin").onSnapshot(
        (snapshot) => handleNotificationSnapshot("admin", snapshot),
        (error) => console.warn("Admin notifications unavailable:", error)
      ));
    }
    renderNotifications();
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const nextUser = detail.user || null;
    const changed = nextUser?.uid !== currentUser?.uid || Boolean(detail.isAdmin) !== isAdmin
      || Boolean(detail.emailVerified) !== adminVerified;
    currentUser = nextUser;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    $("#open-notifications").hidden = !currentUser;
    if (changed) startListeners();
    maybeShowPrompt();
  });

  window.addEventListener("elofirebaseready", () => {
    if (currentUser) startListeners();
  });


  window.eloOrders = { submitPurchase, notify, openOrdersCharge, userOrders: () => userOrders, adminOrders: () => adminOrders };
  renderNotifications();
  // 舊的 #notifications 網址在這個檔案載入前就要求打開通知
  if (window.eloPendingNotifications) openNotifications();
})();
