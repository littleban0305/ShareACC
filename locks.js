// ShareACC v2.8 鎖定物品
// 「已鎖定」＝這件物品保留給那位租戶，不會被賣掉、不會給別人。租戶在商店買的物品本來就算已鎖定（訂單的 delivered 記著它在租借帳號裡的編號）。
// 租戶：個人頁物品欄 → 物品詳細資料 →「申請鎖定」（lockRequests/{uid}_{assetId}）。
//   管理員登記過價格的物品：網站小助理直接扣點、鎖定、通知管理員；沒有價格的：通知管理員，等管理員定價同意或拒絕。
//   只有物品欄是自己租的那個帳號（交易連結填租借帳號的）才會出現按鈕。
// 管理員：租戶 → 租借帳號卡片 →「登記放入的物品」：從主帳號物品欄挑一件、填點數（rentalItems，moving）。
//   放進租借帳號後小助理會偵測到，改成可鎖定（ready）並通知管理員。租戶分頁上方「鎖定申請」處理沒有價格的申請。
// 扣點只有小助理或管理員能做，Firestore 規則擋住租戶自己改點數、鎖定狀態或價格。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const STEAM_ICON_BASE = "https://community.cloudflare.steamstatic.com/economy/image/";
  const MAIN_STALE_MS = 10 * 60 * 1000;
  const PICK_LIMIT = 60;

  let user = null;
  let isAdmin = false;
  let adminVerified = false;
  let rental = null; // 租戶自己的 rentals/{uid}
  let records = []; // rentalItems：租戶只拿到自己帳號的，管理員拿到全部
  let requests = []; // lockRequests：租戶只拿到自己的，管理員拿到全部
  let shopCache = null; // 商店買的物品編號（資料變了就重算）
  let tenantListeners = [];
  let adminListeners = [];
  const busy = new Set();
  const confirmTimers = new WeakMap();

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);
  const canAdmin = () => isAdmin && adminVerified && Boolean(db());

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
  }

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function changed() {
    shopCache = null;
    window.dispatchEvent(new Event("elolockschange"));
    refreshSlots();
    renderAdmin();
  }

  // 按一次變成「再按一次確認」，3 秒內再按才算
  function armConfirm(button, label) {
    if (button.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(button));
      button.classList.remove("is-confirming");
      button.textContent = button.dataset.label;
      return true;
    }
    button.dataset.label = button.textContent;
    button.classList.add("is-confirming");
    button.textContent = label || text("locks.confirm");
    confirmTimers.set(button, window.setTimeout(() => {
      button.classList.remove("is-confirming");
      button.textContent = button.dataset.label;
    }, 3000));
    return false;
  }

  // ---------- 租戶 ----------

  function myInventory() {
    return window.eloOwnInventory?.() || { steamId: "", items: [] };
  }

  // 物品欄是不是他現在租的那個帳號
  function rentingThisInventory() {
    if (!user || !rental || rental.endMonth || !rental.accountId) return false;
    const steamId = myInventory().steamId;
    return Boolean(steamId) && steamId === rental.accountSteamId;
  }

  // 「在遊戲中檢視」連結去掉擁有者和物品編號後剩下的部分，交易過後也不會變，可以拿來認同一件物品
  function inspectKey(link) {
    const value = String(link || "");
    if (!value) return "";
    const key = value.replace(/[SAM]\d+(?=[ADM])/g, "");
    return key === value && /[SA]\d{5,}/.test(value) ? "" : key;
  }

  // 商店買的物品：
  //   1. 小助理出貨的訂單有 delivered，直接用它記的物品編號
  //   2. v2.8.2：管理員手動出貨的訂單沒有物品編號，就在租借帳號物品欄裡找同一件：
  //      先比「在遊戲中檢視」連結（同一件物品交易後也一樣），比不到再比名稱（商品還在的話也要磨損、磨損值一樣），
  //      已經登記過（rentalItems）或已經對到別的訂單的物品不重複算。訂單從舊到新對。
  function shopAssets() {
    if (shopCache) return shopCache;
    const assets = new Set();
    const orders = (window.eloOrders?.userOrders?.() || [])
      .filter((order) => order.type === "purchase" && order.status === "completed")
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    orders.forEach((order) => {
      (order.delivered || []).forEach((entry) => { if (entry.assetId) assets.add(String(entry.assetId)); });
    });
    const registered = new Set(records.filter((record) => record.assetId && record.status !== "moving").map((record) => record.assetId));
    const candidates = (myInventory().items || []).filter((item) => !assets.has(String(item.assetId)) && !registered.has(String(item.assetId)));
    const products = window.eloApp?.products || [];
    const take = (match) => {
      const index = candidates.findIndex(match);
      if (index < 0) return false;
      assets.add(String(candidates[index].assetId));
      candidates.splice(index, 1);
      return true;
    };
    for (const order of orders) {
      const items = Array.isArray(order.items) ? order.items : [];
      items.forEach((orderItem, itemIndex) => {
        const deliveredCount = (order.delivered || []).filter((entry) => Number(entry.itemIndex) === itemIndex && entry.assetId).length;
        const units = Math.max(0, (Number(orderItem?.quantity) || 0) - deliveredCount);
        if (!units) return;
        const key = inspectKey(orderItem.inspect);
        const product = products.find((entry) => entry.listingId && entry.listingId === orderItem.listingId);
        const name = String(orderItem.name || "").trim();
        for (let unit = 0; unit < units; unit += 1) {
          if (key && take((item) => inspectKey(item.details?.x) === key)) continue;
          if (!name) continue;
          take((item) => item.name.trim() === name
            && (!product?.marketHashName || item.marketHashName === product.marketHashName)
            && (!Number.isFinite(product?.details?.f) || !Number.isFinite(item.details?.f) || Math.abs(item.details.f - product.details.f) < 1e-7));
        }
      });
    }
    shopCache = assets;
    return assets;
  }

  // 這件物品的鎖定狀態
  function lockState(assetId) {
    if (!rentingThisInventory()) return { kind: "none" };
    const id = String(assetId);
    if (shopAssets().has(id)) return { kind: "shop" };
    const record = records.find((item) => item.assetId === id && item.status !== "moving");
    if (record?.status === "locked") return { kind: record.lockedBy === user.uid ? "locked" : "taken" };
    const price = record?.status === "ready" && Number.isInteger(record.price) ? record.price : null;
    const request = requests.find((item) => item.assetId === id);
    if (request && ["pending", "needsAdmin"].includes(request.status)) return { kind: request.status, price, request };
    if (request && request.status === "done") return { kind: "locked" };
    return { kind: "open", price, request: request || null };
  }

  function isLocked(assetId) {
    return ["shop", "locked"].includes(lockState(assetId).kind);
  }

  function slotInner(assetId) {
    const state = lockState(assetId);
    if (state.kind === "none") return "";
    const line = (message, kind = "") => `<p class="lock-line${kind ? ` is-${kind}` : ""}">${escapeHtml(message)}</p>`;
    if (state.kind === "shop") return line(text("locks.stateShop"), "locked");
    if (state.kind === "locked") return line(text("locks.stateLocked"), "locked");
    if (state.kind === "taken") return line(text("locks.stateTaken"));
    const cancel = `<button class="admin-ghost-button" type="button" data-lock-cancel="${escapeHtml(assetId)}">${escapeHtml(text("locks.cancel"))}</button>`;
    if (state.kind === "pending") return line(text(state.price === null ? "locks.statePendingUnknown" : "locks.statePending", { price: state.price })) + cancel;
    if (state.kind === "needsAdmin") return line(text("locks.stateNeedsAdmin")) + cancel;
    const failed = state.request && ["failed", "declined"].includes(state.request.status)
      ? line(text(state.request.status === "declined" ? "locks.stateDeclined" : "locks.stateFailed", { message: state.request.message || "" }), "error")
      : "";
    const label = state.price === null ? text("locks.request") : text("locks.requestPaid", { price: state.price });
    const hint = line(text(state.price === null ? "locks.hintUnknown" : "locks.hintPaid", { price: state.price }));
    return `${failed}${hint}<button class="admin-primary-button" type="button" data-lock-request="${escapeHtml(assetId)}">${escapeHtml(label)}</button>`;
  }

  // 物品詳細資料的「申請鎖定」區塊（app.js 開物品視窗時放進去）
  function actionMarkup(item) {
    if (!item?.assetId || !rentingThisInventory()) return "";
    return `<div class="lock-slot" data-lock-slot="${escapeHtml(item.assetId)}">${slotInner(item.assetId)}</div>`;
  }

  function badgeMarkup(assetId) {
    return isLocked(assetId) ? `<span class="lock-badge">${escapeHtml(text("locks.badge"))}</span>` : "";
  }

  function refreshSlots() {
    document.querySelectorAll("[data-lock-slot]").forEach((slot) => {
      if (!slot.querySelector(".is-confirming")) slot.innerHTML = slotInner(slot.dataset.lockSlot);
    });
  }

  async function requestLock(button) {
    const assetId = button.dataset.lockRequest;
    const item = myInventory().items.find((entry) => entry.assetId === assetId);
    const state = lockState(assetId);
    if (!item || state.kind !== "open" || !db()) return;
    const label = state.price === null ? text("locks.confirmUnknown") : text("locks.confirmPaid", { price: state.price });
    if (!armConfirm(button, label)) return;
    const id = `${user.uid}_${assetId}`;
    if (busy.has(id)) return;
    busy.add(id);
    button.disabled = true;
    try {
      const reference = db().collection("lockRequests").doc(id);
      if (state.request) await reference.delete();
      const now = Date.now();
      await reference.set({
        uid: user.uid,
        accountId: rental.accountId,
        steamId: myInventory().steamId,
        assetId,
        name: String(item.name || item.marketHashName).slice(0, 120),
        marketHashName: String(item.marketHashName || "").slice(0, 200),
        iconUrl: /^https:\/\//.test(item.iconUrl || "") && item.iconUrl.length <= 500 ? item.iconUrl : "",
        status: "pending",
        createdAt: now,
        updatedAt: now
      });
      if (state.price === null) {
        const who = window.eloUserProfile?.displayName || rental.name || "";
        await window.eloOrders?.notify?.("admin", text("locks.notifyAdminTitle"), text("locks.notifyAdminBody", { name: who, item: item.name }), "#admin", "");
      }
      toast(text(state.price === null ? "locks.sentUnknown" : "locks.sentPaid"));
    } catch (error) {
      toast(text("locks.error", { message: error.message }));
    } finally {
      busy.delete(id);
      refreshSlots();
    }
  }

  async function cancelLock(button) {
    const assetId = button.dataset.lockCancel;
    if (!user || !db() || !armConfirm(button)) return;
    try {
      await db().collection("lockRequests").doc(`${user.uid}_${assetId}`).delete();
      toast(text("locks.cancelled"));
    } catch (error) {
      toast(text("locks.error", { message: error.message }));
    }
  }

  document.addEventListener("click", (event) => {
    const request = event.target.closest("[data-lock-request]");
    if (request) return void requestLock(request);
    const cancel = event.target.closest("[data-lock-cancel]");
    if (cancel) cancelLock(cancel);
  });

  function stopTenant() {
    tenantListeners.forEach((stop) => stop());
    tenantListeners = [];
    rental = null;
    if (!canAdmin()) {
      records = [];
      requests = [];
    }
  }

  let recordsFor = "";
  let stopRecords = null;
  function watchMyRecords() {
    const accountId = rental && !rental.endMonth ? rental.accountId || "" : "";
    if (accountId === recordsFor) return;
    stopRecords?.();
    stopRecords = null;
    recordsFor = accountId;
    records = [];
    if (!accountId || !db()) return changed();
    stopRecords = db().collection("rentalItems").where("accountId", "==", accountId).onSnapshot((snapshot) => {
      records = snapshot.docs.map(normalizeRecord);
      changed();
    }, (error) => console.warn("Rental items unavailable:", error));
  }

  function startTenant() {
    stopTenant();
    stopRecords?.();
    stopRecords = null;
    recordsFor = "";
    if (!user || !db() || canAdmin()) return changed();
    tenantListeners.push(db().collection("rentals").doc(user.uid).onSnapshot((snapshot) => {
      rental = snapshot.exists ? snapshot.data() : null;
      watchMyRecords();
      changed();
    }, (error) => console.warn("Rental unavailable:", error)));
    tenantListeners.push(db().collection("lockRequests").where("uid", "==", user.uid).onSnapshot((snapshot) => {
      requests = snapshot.docs.map(normalizeRequest);
      changed();
    }, (error) => console.warn("Lock requests unavailable:", error)));
    tenantListeners.push(() => { stopRecords?.(); stopRecords = null; recordsFor = ""; });
  }

  function normalizeRecord(document) {
    const data = document.data();
    return {
      ...data,
      id: document.id,
      accountId: String(data.accountId || ""),
      assetId: String(data.assetId || ""),
      mainAssetId: String(data.mainAssetId || ""),
      name: String(data.name || data.marketHashName || ""),
      price: Number.isInteger(data.price) ? data.price : null,
      status: String(data.status || ""),
      lockedBy: String(data.lockedBy || "")
    };
  }

  function normalizeRequest(document) {
    const data = document.data();
    return { ...data, id: document.id, assetId: String(data.assetId || ""), status: String(data.status || ""), uid: String(data.uid || "") };
  }

  // ---------- 管理員 ----------

  function accountName(accountId) {
    return window.eloAccounts?.nameOf?.(accountId) || "";
  }

  function tenantName(uid) {
    const found = (window.eloBills?.adminRentals?.() || []).find((item) => item.uid === uid);
    return window.eloTenants?.nameOf?.(uid) || found?.name || "";
  }

  function iconOf(url) {
    const picture = element("span", "lock-item-art");
    if (/^https:\/\//.test(url || "")) {
      const image = element("img", "");
      image.alt = "";
      image.loading = "lazy";
      image.src = url;
      picture.append(image);
    }
    return picture;
  }

  function formatTime(ms) {
    return new Date(Number(ms) || 0).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  // 租借帳號卡片裡的「物品登記」（rental-accounts.js 畫卡片時呼叫）
  function accountSection(account) {
    const section = element("div", "lock-account");
    const head = element("div", "lock-account-head");
    head.append(element("strong", "", text("locks.accountTitle")));
    const add = element("button", "admin-ghost-button", text("locks.register"));
    add.type = "button";
    add.dataset.lockRegister = account.id;
    head.append(add);
    section.append(head);
    const order = { moving: 0, ready: 1, locked: 2 };
    const mine = records.filter((record) => record.accountId === account.id)
      .sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    if (!mine.length) section.append(element("p", "account-sub", text("locks.accountEmpty")));
    mine.forEach((record) => {
      const row = element("div", "lock-row");
      row.dataset.lockRecord = record.id;
      const info = element("div", "lock-row-info");
      info.append(element("strong", "", record.name), element("span", "", text("locks.points", { price: record.price ?? 0 })));
      let status = "";
      if (record.status === "moving") status = record.checkMessage || text("locks.statusMoving");
      else if (record.status === "ready") status = text("locks.statusReady");
      else status = text("locks.statusLocked", { name: tenantName(record.lockedBy) || text("locks.someone") });
      info.append(element("span", `lock-row-status is-${record.status}`, status));
      if (record.status === "moving" && record.checkedAt) info.append(element("span", "lock-row-time", text("locks.checkedAt", { time: formatTime(record.checkedAt) })));
      const actions = element("div", "lock-row-actions");
      if (record.status === "moving") {
        const check = element("button", "admin-ghost-button", text("locks.checkNow"));
        check.type = "button";
        check.dataset.lockAction = "check";
        actions.append(check);
      }
      if (record.status !== "locked") {
        const remove = element("button", "admin-faq-delete", text("locks.unregister"));
        remove.type = "button";
        remove.dataset.lockAction = "remove";
        actions.append(remove);
      }
      row.append(iconOf(record.iconUrl), info, actions);
      section.append(row);
    });
    return section;
  }

  function openRequests() {
    return requests.filter((request) => ["pending", "needsAdmin"].includes(request.status))
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  }

  function knownPrice(request) {
    const record = records.find((item) => item.accountId === request.accountId && item.assetId === request.assetId && item.status === "ready");
    return record && Number.isInteger(record.price) ? record.price : null;
  }

  function requestCard(request) {
    const card = element("article", "order-card lock-request-card");
    card.dataset.lockRequestId = request.id;
    const head = element("div", "order-head");
    const person = element("span", "lock-row");
    const info = element("div", "lock-row-info");
    info.append(element("strong", "", request.name || ""), element("span", "", text("locks.requestBy", {
      name: tenantName(request.uid) || text("locks.someone"),
      account: accountName(request.accountId),
      time: formatTime(request.createdAt)
    })));
    person.append(iconOf(request.iconUrl), info);
    head.append(person);
    card.append(head);
    const price = knownPrice(request);
    // v2.8.7：小助理還沒到物品欄確認過的，名稱和圖片是租戶自己送的，提醒管理員
    if (price === null && request.verified !== true) {
      card.append(element("p", "order-note order-price-warning", text("locks.unverified")));
    }
    const fields = element("div", "lock-request-fields");
    if (price === null) {
      const label = element("label", "admin-field");
      label.append(element("span", "admin-field-label", text("locks.fieldPrice")));
      const input = element("input", "");
      input.type = "number";
      input.inputMode = "numeric";
      input.min = "0";
      input.max = "10000000";
      input.step = "1";
      input.dataset.lockPrice = "";
      label.append(input);
      fields.append(label);
    } else {
      fields.append(element("p", "account-sub", text(request.status === "pending" ? "locks.knownPricePending" : "locks.knownPrice", { price })));
    }
    card.append(fields);
    const actions = element("div", "order-actions");
    const decline = element("button", "admin-faq-delete", text("locks.decline"));
    decline.type = "button";
    decline.dataset.lockDecision = "decline";
    const approve = element("button", "admin-primary-button", text("locks.approve"));
    approve.type = "button";
    approve.dataset.lockDecision = "approve";
    actions.append(decline, approve);
    card.append(actions);
    card.append(element("p", "account-status lock-request-status"));
    return card;
  }

  function renderAdmin() {
    if (!canAdmin()) return;
    const list = openRequests();
    $("#lock-request-block").hidden = list.length === 0;
    $("#lock-request-list").replaceChildren(...list.map(requestCard));
  }

  // v2.8.51：在商店買的物品本來就算已鎖定，管理員核准前先查訂單，免得同一件扣兩次點數
  async function boughtInShop(request) {
    const snapshot = await db().collection("orders").where("uid", "==", request.uid).get();
    return snapshot.docs.some((document) => {
      const order = document.data();
      return order.type === "purchase" && order.status === "completed"
        && (order.delivered || []).some((entry) => String(entry.assetId || "") === String(request.assetId));
    });
  }

  async function approve(request, price, status) {
    if (await boughtInShop(request)) throw new Error(text("locks.shopBought"));
    const reference = db().collection("lockRequests").doc(request.id);
    const walletRef = db().collection("wallets").doc(request.uid);
    const existing = records.find((item) => item.accountId === request.accountId && item.assetId === request.assetId && item.status !== "moving");
    const recordRef = existing ? db().collection("rentalItems").doc(existing.id) : db().collection("rentalItems").doc();
    await db().runTransaction(async (transaction) => {
      const fresh = await transaction.get(reference);
      if (!fresh.exists || !["pending", "needsAdmin"].includes(fresh.data().status)) throw new Error(text("locks.alreadyHandled"));
      const record = await transaction.get(recordRef);
      if (record.exists && record.data().status === "locked") throw new Error(text("locks.alreadyLocked"));
      const wallet = await transaction.get(walletRef);
      const balance = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
      if (balance < price) throw new Error(text("locks.short", { balance, price }));
      const now = Date.now();
      transaction.set(walletRef, { balance: balance - price, updatedAt: now });
      transaction.set(db().collection("walletTransactions").doc(`lock_${request.id}`), {
        uid: request.uid,
        amount: -price,
        balanceAfter: balance - price,
        type: "lock",
        refId: request.id,
        note: text("locks.ledgerNote", { name: request.name || "" }).slice(0, 200),
        createdAt: now
      });
      if (record.exists) {
        transaction.update(recordRef, { status: "locked", price, lockedBy: request.uid, lockedAt: now, updatedAt: now });
      } else {
        transaction.set(recordRef, {
          accountId: request.accountId,
          name: String(request.name || request.marketHashName || "").slice(0, 120) || "?",
          marketHashName: String(request.marketHashName || "").slice(0, 200),
          iconUrl: /^https:\/\//.test(request.iconUrl || "") ? request.iconUrl : "",
          price,
          status: "locked",
          fromSteamId: "",
          mainAssetId: "",
          assetId: request.assetId,
          lockedBy: request.uid,
          lockedAt: now,
          checkMessage: "",
          source: "request",
          createdAt: now,
          updatedAt: now
        });
      }
      transaction.update(reference, { status: "done", price, message: "", updatedAt: now });
    });
    await window.eloOrders?.notify?.(request.uid, text("locks.notifyLockedTitle"), text("locks.notifyLockedBody", { item: request.name || "", price }), "#profile", "");
    status.textContent = "";
    toast(text("locks.approved", { item: request.name || "", price }));
  }

  $("#lock-request-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-lock-decision]");
    if (!button || !canAdmin()) return;
    const card = button.closest("[data-lock-request-id]");
    const request = requests.find((item) => item.id === card?.dataset.lockRequestId);
    if (!request || busy.has(request.id)) return;
    const status = card.querySelector(".lock-request-status");
    if (button.dataset.lockDecision === "approve") {
      const known = knownPrice(request);
      const raw = card.querySelector("[data-lock-price]")?.value.trim() ?? "";
      const price = known ?? (/^\d+$/.test(raw) ? Number(raw) : NaN);
      if (!Number.isInteger(price) || price < 0 || price > 10000000) {
        status.textContent = text("locks.errorPrice");
        status.dataset.kind = "error";
        return;
      }
      if (known === null && request.verified !== true
        && !(await window.eloModal.confirm(text("locks.unverifiedConfirm", { price })))) return;
      if (!armConfirm(button, text("locks.confirmApprove", { price }))) return;
      busy.add(request.id);
      button.disabled = true;
      try {
        await approve(request, price, status);
      } catch (error) {
        status.textContent = text("locks.error", { message: error.message });
        status.dataset.kind = "error";
        button.disabled = false;
      } finally {
        busy.delete(request.id);
      }
      return;
    }
    if (!armConfirm(button)) return;
    busy.add(request.id);
    try {
      await db().collection("lockRequests").doc(request.id).update({ status: "declined", message: text("locks.declinedMessage"), updatedAt: Date.now() });
      await window.eloOrders?.notify?.(request.uid, text("locks.notifyDeclinedTitle"), text("locks.notifyDeclinedBody", { item: request.name || "" }), "#profile", "");
      toast(text("locks.declined"));
    } catch (error) {
      status.textContent = text("locks.error", { message: error.message });
      status.dataset.kind = "error";
    } finally {
      busy.delete(request.id);
    }
  });

  // 名冊卡片上的「現在檢查」「取消登記」
  $("#account-list").addEventListener("click", async (event) => {
    const add = event.target.closest("[data-lock-register]");
    if (add && canAdmin()) return void openRegister(add.dataset.lockRegister);
    const button = event.target.closest("[data-lock-action]");
    if (!button || !canAdmin()) return;
    const record = records.find((item) => item.id === button.closest("[data-lock-record]")?.dataset.lockRecord);
    if (!record) return;
    try {
      if (button.dataset.lockAction === "check") {
        button.disabled = true;
        await db().collection("rentalItems").doc(record.id).update({ checkRequestedAt: Date.now(), updatedAt: Date.now() });
        toast(text("locks.checkRequested"));
        return;
      }
      if (!armConfirm(button)) return;
      await db().collection("rentalItems").doc(record.id).delete();
      toast(text("locks.unregistered", { item: record.name }));
    } catch (error) {
      toast(text("locks.error", { message: error.message }));
    }
  });

  // 租戶網站上要知道他租的帳號 SteamID64，才能判斷物品欄是不是那個帳號：管理員打開網站時補寫到 rentals/{uid}
  // v2.8.1：把租戶租的帳號的 SteamID64 和交易連結（管理員在名冊填的）抄到 rentals/{uid}，租戶網站讀物品欄、出貨都用這個。
  // 租約已經結束（結束月份過了）或沒指派帳號就清空，Firestore 規則就不會再要求訂單送到租借帳號。
  let syncing = false;
  let syncAgain = false;
  let warnedRules = false;
  const failedExtras = new Set();
  async function syncAccountSteamIds() {
    if (!canAdmin()) return;
    if (syncing) {
      syncAgain = true;
      return;
    }
    const accounts = window.eloAccounts;
    if (!accounts?.get || !accounts.loaded?.() || !window.eloBills?.adminRentalsLoaded?.()) return;
    syncing = true;
    try {
      const month = window.eloBills.currentMonth();
      for (const item of window.eloBills.adminRentals() || []) {
        const ended = /^\d{4}-\d{2}$/.test(item.endMonth || "") && item.endMonth < month;
        const account = !ended && item.accountId ? accounts.get(item.accountId) : null;
        // 指派的帳號在名冊裡找不到（例如還沒讀完）就先不動
        if (!ended && item.accountId && !account) continue;
        const steamId = account?.steamId || "";
        const tradeUrl = steamId ? String(account.tradeUrl || "") : "";
        // v2.8.28：也同步帳號名稱、頭像（歡迎視窗）和交易限制到什麼時候
        const name = steamId ? String(account.steamName || "").slice(0, 100) : "";
        const avatar = steamId && /^https:\/\//.test(account.avatar || "") ? String(account.avatar).slice(0, 300) : "";
        const lockUntil = steamId ? Math.max(0, Math.round(Number(account.tradeLockUntil) || 0)) : 0;
        // v2.8.32：分兩次寫。SteamID64、交易連結（租戶能不能用）先寫；名稱、頭像、交易限制另外寫，
        // 這樣規則還是舊版時（不認得新欄位），也不會連租戶資格一起失敗；失敗會提醒管理員發布規則
        try {
          if ((item.accountSteamId || "") !== steamId || (item.accountTradeUrl || "") !== tradeUrl) {
            await db().collection("rentals").doc(item.uid).update({ accountSteamId: steamId, accountTradeUrl: tradeUrl, updatedAt: Date.now() });
          }
        } catch (error) {
          console.warn("Sync rental account failed:", error);
          continue;
        }
        const extra = { accountName: name, accountAvatar: avatar, accountTradeLockUntil: lockUntil };
        const signature = `${item.uid}|${JSON.stringify(extra)}`;
        if ((item.accountName || "") === name && (item.accountAvatar || "") === avatar
          && (Number(item.accountTradeLockUntil) || 0) === lockUntil) continue;
        if (failedExtras.has(signature)) continue; // 同樣的內容失敗過就不一直重試（重新整理頁面會再試）
        try {
          await db().collection("rentals").doc(item.uid).update({ ...extra, updatedAt: Date.now() });
        } catch (error) {
          failedExtras.add(signature);
          console.warn("Sync rental account details failed:", error);
          if (!warnedRules) {
            warnedRules = true;
            toast(text(error.code === "permission-denied" ? "locks.syncRulesOld" : "locks.syncFailed", { message: error.message }));
          }
        }
      }
    } finally {
      syncing = false;
      if (syncAgain) {
        syncAgain = false;
        syncAccountSteamIds();
      }
    }
  }

  // ---------- 登記放入的物品（從主帳號物品欄挑） ----------

  const modal = $("#lock-register-modal");
  document.body.append(modal);
  let registerAccount = "";
  let mainItems = [];
  let mainSavedAt = 0;
  let mainSteamId = "";
  let picked = null;
  let stopMain = null;

  function setRegisterStatus(message, kind = "") {
    $("#lock-register-status").textContent = message;
    $("#lock-register-status").dataset.kind = kind;
  }

  function renderPicker() {
    const term = $("#lock-register-search").value.trim().toLocaleLowerCase("zh-Hant");
    const registered = new Set(records.filter((record) => record.status === "moving").map((record) => record.mainAssetId));
    const visible = mainItems.filter((item) => !registered.has(item.a))
      .filter((item) => !term || `${item.n} ${item.m}`.toLocaleLowerCase("zh-Hant").includes(term))
      .slice(0, PICK_LIMIT);
    $("#lock-register-grid").replaceChildren(...visible.map((item) => {
      const button = element("button", `lock-pick${picked?.a === item.a ? " is-picked" : ""}`);
      button.type = "button";
      button.dataset.lockPick = item.a;
      button.append(iconOf(item.i ? STEAM_ICON_BASE + item.i : ""));
      const label = element("span", "lock-pick-name", item.n || item.m);
      button.append(label);
      const summary = window.eloItemDetails?.summary?.(item) || "";
      if (summary) button.append(element("span", "lock-pick-detail", summary));
      return button;
    }));
    $("#lock-register-empty").hidden = visible.length > 0;
    $("#lock-register-picked").textContent = picked ? text("locks.picked", { item: picked.n || picked.m }) : text("locks.pickFirst");
    $("#lock-register-submit").disabled = !picked;
  }

  async function requestMainInventory() {
    const steamId = window.ELOSKIN2_STEAM_CONFIG?.inventorySteamId || "";
    if (!steamId) return;
    await db().collection("inventoryRequests").doc("admin").set({ steamId, status: "pending", message: "", requestedAt: Date.now() }, { merge: true });
  }

  function openRegister(accountId) {
    registerAccount = accountId;
    picked = null;
    $("#lock-register-title").textContent = text("locks.registerTitle", { account: accountName(accountId) });
    $("#lock-register-search").value = "";
    $("#lock-register-market").value = "";
    $("#lock-register-price").value = "";
    setRegisterStatus(text("locks.mainLoading"), "info");
    modal.hidden = false;
    document.body.classList.add("admin-modal-open");
    renderPicker();
    stopMain?.();
    let asked = false;
    stopMain = db().collection("adminInventory").doc("main").onSnapshot(async (snapshot) => {
      const data = snapshot.exists ? snapshot.data() : null;
      mainItems = Array.isArray(data?.items) ? data.items.filter((item) => item && item.a && item.m) : [];
      mainSavedAt = Number(data?.savedAt) || 0;
      mainSteamId = String(data?.steamId || "");
      setRegisterStatus(mainSavedAt ? text("locks.mainLoaded", { count: mainItems.length, time: formatTime(mainSavedAt) }) : text("locks.mainLoading"), "info");
      renderPicker();
      if (!asked && Date.now() - mainSavedAt > MAIN_STALE_MS) {
        asked = true;
        try {
          await requestMainInventory();
        } catch (error) {
          setRegisterStatus(text("locks.error", { message: error.message }), "error");
        }
      }
    }, (error) => setRegisterStatus(text("locks.error", { message: error.message }), "error"));
  }

  function closeRegister() {
    if (modal.hidden) return;
    modal.hidden = true;
    stopMain?.();
    stopMain = null;
    if (document.querySelectorAll(".admin-modal-backdrop:not([hidden])").length === 0) document.body.classList.remove("admin-modal-open");
  }

  $("#lock-register-close").addEventListener("click", closeRegister);
  modal.addEventListener("click", (event) => { if (event.target === modal) closeRegister(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !modal.hidden) closeRegister(); });
  $("#lock-register-search").addEventListener("input", renderPicker);
  $("#lock-register-grid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-lock-pick]");
    if (!button) return;
    picked = mainItems.find((item) => item.a === button.dataset.lockPick) || null;
    renderPicker();
    $("#lock-register-market").focus({ preventScroll: true });
  });

  // v2.8.12：填 Steam 市價就自動算點數（×1.5，取 5 的倍數，最低 5 點）；點數還是可以自己改
  $("#lock-register-market").addEventListener("input", () => {
    const points = window.eloPricing?.fromMarket($("#lock-register-market").value);
    if (points === null || points === undefined) return setRegisterStatus(text("admin.twdInvalid"), "error");
    if ($("#lock-register-status").textContent === text("admin.twdInvalid")) {
      setRegisterStatus(mainSavedAt ? text("locks.mainLoaded", { count: mainItems.length, time: formatTime(mainSavedAt) }) : text("locks.mainLoading"), "info");
    }
    if (points !== "") $("#lock-register-price").value = String(points);
  });

  $("#lock-register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!canAdmin() || !picked || !registerAccount) return;
    const raw = $("#lock-register-price").value.trim();
    if (!/^\d+$/.test(raw) || Number(raw) > 10000000) return setRegisterStatus(text("locks.errorPrice"), "error");
    const submit = $("#lock-register-submit");
    submit.disabled = true;
    try {
      const now = Date.now();
      const details = {};
      ["w", "f", "p", "q", "rc"].forEach((key) => { if (picked[key] !== undefined && picked[key] !== null && picked[key] !== "") details[key] = picked[key]; });
      await db().collection("rentalItems").add({
        accountId: registerAccount,
        name: String(picked.n || picked.m).slice(0, 120),
        marketHashName: String(picked.m).slice(0, 200),
        iconUrl: picked.i ? (STEAM_ICON_BASE + picked.i).slice(0, 500) : "",
        details,
        price: Number(raw),
        status: "moving",
        fromSteamId: /^\d{17}$/.test(mainSteamId) ? mainSteamId : "",
        mainAssetId: String(picked.a),
        assetId: "",
        lockedBy: "",
        lockedAt: 0,
        checkMessage: "",
        checkedAt: 0,
        checkRequestedAt: now,
        source: "register",
        createdAt: now,
        updatedAt: now
      });
      toast(text("locks.registered", { item: picked.n || picked.m }));
      closeRegister();
    } catch (error) {
      setRegisterStatus(text("locks.error", { message: error.message }), "error");
    } finally {
      submit.disabled = !picked;
    }
  });

  function stopAdmin() {
    adminListeners.forEach((stop) => stop());
    adminListeners = [];
  }

  function startAdmin() {
    stopAdmin();
    if (!canAdmin()) return;
    stopTenant();
    adminListeners.push(db().collection("rentalItems").onSnapshot((snapshot) => {
      records = snapshot.docs.map(normalizeRecord);
      changed();
    }, (error) => console.warn("Rental items unavailable:", error)));
    adminListeners.push(db().collection("lockRequests").onSnapshot((snapshot) => {
      requests = snapshot.docs.map(normalizeRequest);
      changed();
    }, (error) => console.warn("Lock requests unavailable:", error)));
  }

  function restart() {
    if (canAdmin()) startAdmin();
    else {
      stopAdmin();
      startTenant();
    }
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const nextUser = detail.user || null;
    const same = nextUser?.uid === user?.uid && Boolean(detail.isAdmin) === isAdmin && Boolean(detail.emailVerified) === adminVerified;
    user = nextUser;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (!same) {
      records = [];
      requests = [];
      restart();
    }
  });
  window.addEventListener("elofirebaseready", restart);
  window.addEventListener("eloordersupdated", changed);
  window.addEventListener("eloinventorychange", changed);
  window.addEventListener("eloadmindata", syncAccountSteamIds);
  window.addEventListener("eloaccountsdata", syncAccountSteamIds);
  window.addEventListener("elotenantprofiles", renderAdmin);

  window.eloLocks = { actionMarkup, badgeMarkup, accountSection, isLocked, lockState };
})();
