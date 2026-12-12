// 偵測偷改設定（ShareACC v1.9，v2.1 改成每位租戶各自一個帳號）
//   watchSettings/{租戶uid}：管理頁租戶頁的設定（那位租戶租的帳號 SteamID64、正確設定 baseline）
//   watchStates/{租戶uid}：網站小助理每 10 分鐘讀到的那個帳號公開資料（helper/watch.mjs）
//   violations/{id}：小助理抓到的變動，自動記一筆違規，記在那位租戶名下（同一個變動只記一次）
//   siteSettings/accountWatch、accountWatch/state：v2.0 以前全站一組的舊資料。
//     這裡和小助理誰先跑到，就把它搬到當時唯一在租的那位租戶名下（legacyIds = true，違規 id 照舊）
// 管理頁「租戶」→ 點某位租戶：填 SteamID64、看正確設定和現在的差別、「設為正確設定」、處理違規（填金額、已收款、撤銷）。
// 租戶的帳單頁：看自己的違規紀錄（撤銷的不顯示）。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const FIELDS = ["name", "avatar", "customUrl", "privacy", "inventory"];
  const FREE_CHANGE_MS = 7 * 24 * 60 * 60 * 1000; // 合約第五條：每 7 天可免費換一次名稱與頭像

  let currentUser = null;
  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let settingsMap = null; // uid → watchSettings
  let statesMap = new Map(); // uid → watchStates
  let legacy = null; // siteSettings/accountWatch（舊）
  let legacyLoaded = false;
  let legacyState = null; // accountWatch/state（舊）
  let rentalsLoaded = false;
  let migrating = false;
  let settings = null; // 目前看的這位租戶
  let state = null;
  let violations = [];
  let mine = [];
  let rentals = [];
  const confirmTimers = new WeakMap();

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);
  const canAdmin = () => isAdmin && adminVerified && Boolean(db());

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function formatTime(ms) {
    return new Date(Number(ms) || 0).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function fieldLabel(field) {
    return text(`watch.field.${field}`);
  }

  function valueText(field, value) {
    if (value === undefined || value === null) return text("watch.unknown");
    const raw = String(value);
    if (field === "privacy") return ["public", "friendsonly", "private"].includes(raw) ? text(`watch.privacy.${raw}`) : raw;
    if (field === "inventory") return text(raw === "public" ? "watch.inventoryPublic" : "watch.inventoryPrivate");
    if (field === "customUrl" && !raw) return text("watch.none");
    return raw || text("watch.empty");
  }

  // 頭像顯示成小圖，其他顯示文字
  function valueNode(field, value) {
    if (field === "avatar" && /^https:\/\//.test(String(value || ""))) {
      const image = element("img", "watch-avatar");
      image.src = value;
      image.alt = fieldLabel("avatar");
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      return image;
    }
    return element("span", "", valueText(field, value));
  }

  function changeNode(field, from, to) {
    const line = element("span", "watch-change");
    line.append(element("strong", "", `${fieldLabel(field)}：`), valueNode(field, from), element("span", "watch-arrow", " → "), valueNode(field, to));
    return line;
  }

  function armConfirm(button) {
    if (button.classList.contains("is-confirming")) {
      window.clearTimeout(confirmTimers.get(button));
      button.classList.remove("is-confirming");
      button.textContent = button.dataset.label;
      return true;
    }
    button.dataset.label = button.textContent;
    button.classList.add("is-confirming");
    button.textContent = text("watch.confirm");
    confirmTimers.set(button, window.setTimeout(() => {
      button.classList.remove("is-confirming");
      button.textContent = button.dataset.label;
    }, 3000));
    return false;
  }

  function setStatus(key, kind, values) {
    const status = $("#watch-status");
    if (!status) return;
    status.textContent = key ? text(key, values) : "";
    status.dataset.kind = kind || "";
  }

  // ---------- 管理頁 ----------

  const taipeiMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit" });

  function currentUid() {
    return window.eloTenants?.current?.() || "";
  }

  function settingsRef(uid) {
    return db().collection("watchSettings").doc(uid);
  }

  // 目前這位租戶的設定和讀取結果。剛從舊資料搬來、小助理還沒讀過時，先顯示舊的讀取結果
  function pickCurrent() {
    const uid = currentUid();
    settings = uid ? settingsMap?.get(uid) || null : null;
    state = uid ? statesMap.get(uid) || null : null;
    if (!state && settings?.legacyIds && legacyState?.steamId === settings.steamId) state = legacyState;
  }

  // 舊的全站設定搬到這個月唯一在租的租戶名下（不只一位或沒有人就不搬，管理員自己在租戶頁填）
  async function migrateLegacy() {
    if (migrating || !canAdmin() || !legacyLoaded || !rentalsLoaded || !settingsMap) return;
    if (!legacy || legacy.migratedTo || !/^\d{17}$/.test(String(legacy.steamId || ""))) return;
    const month = taipeiMonth.format(new Date()).slice(0, 7);
    const active = rentals.filter((rental) => String(rental.startMonth || "") <= month && (!rental.endMonth || String(rental.endMonth) >= month));
    if (active.length !== 1 || !active[0].uid) return;
    const uid = String(active[0].uid);
    migrating = true;
    try {
      const now = Date.now();
      if (!settingsMap.has(uid)) {
        const copy = { steamId: legacy.steamId, legacyIds: true, checkRequestedAt: now, updatedAt: now };
        ["baseline", "baselineAt", "itemsResetAt"].forEach((key) => { if (legacy[key] !== undefined) copy[key] = legacy[key]; });
        await settingsRef(uid).set(copy);
      }
      await db().collection("siteSettings").doc("accountWatch").set({ migratedTo: uid, updatedAt: now }, { merge: true });
    } catch (error) {
      console.warn("Account watch migration failed:", error);
    } finally {
      migrating = false;
    }
  }

  function stateMatches() {
    return Boolean(state?.current) && state.steamId === settings?.steamId;
  }

  function renderAdmin() {
    const box = $("#admin-watch");
    if (!box || !canAdmin()) return;
    pickCurrent();
    const uid = currentUid();
    const input = $("#watch-steamid");
    if (document.activeElement !== input) input.value = settings?.steamId || "";
    const hasId = /^\d{17}$/.test(settings?.steamId || "");
    $("#watch-check").disabled = !hasId;

    // 上次檢查
    const checked = $("#watch-checked");
    if (!hasId) checked.textContent = text("watch.needId");
    else if (!state || state.steamId !== settings.steamId || !state.checkedAt) checked.textContent = text("watch.notChecked");
    else checked.textContent = text("watch.checkedAt", { time: formatTime(state.checkedAt), count: state.itemCount ?? "—" });
    const free = $("#watch-free");
    const lastFree = Number(state?.lastFreeChangeAt) || 0;
    const rental = (window.eloBills?.adminRentals?.() || []).find((entry) => entry.uid === uid);
    const vip = Boolean(rental) && window.eloBills?.planOf?.(rental, window.eloBills.currentMonth()) === "vip";
    free.hidden = !hasId || (!vip && (!lastFree || state.steamId !== settings.steamId));
    if (!free.hidden && vip) {
      free.textContent = text("watch.freeVip");
    } else if (!free.hidden) {
      const next = lastFree + FREE_CHANGE_MS;
      free.textContent = text(next > Date.now() ? "watch.freeUsed" : "watch.freeReady", { time: formatTime(lastFree), next: formatTime(next) });
    }

    // 警告
    const alerts = [];
    const baseline = settings?.baseline || null;
    if (state?.error && state.steamId === settings?.steamId) alerts.push(element("p", "watch-alert watch-alert-error", text("watch.error", { message: state.error })));
    if (hasId && stateMatches() && !baseline) alerts.push(element("p", "watch-alert", text("watch.noBaseline")));
    if (baseline && stateMatches()) {
      FIELDS.forEach((field) => {
        const from = baseline[field];
        const to = state.current[field];
        if (from === undefined || from === null || to === undefined || to === null || String(from) === String(to)) return;
        const alert = element("p", "watch-alert watch-alert-error");
        alert.append(changeNode(field, from, to));
        alerts.push(alert);
      });
    }
    violations.filter((item) => item.kind === "item" && item.status === "open" && item.uid === uid).forEach((item) => {
      alerts.push(element("p", "watch-alert watch-alert-error", text("watch.itemMissing", { name: item.from })));
    });
    $("#watch-alerts").replaceChildren(...alerts);

    // 正確設定 vs 現在
    const table = $("#watch-table");
    if (hasId && (baseline || stateMatches())) {
      const head = element("div", "watch-row watch-row-head");
      head.append(element("span", "", ""), element("span", "", text("watch.colBaseline")), element("span", "", text("watch.colCurrent")));
      const rows = FIELDS.map((field) => {
        const row = element("div", "watch-row");
        const from = baseline?.[field];
        const to = stateMatches() ? state.current[field] : undefined;
        if (from !== undefined && from !== null && to !== undefined && to !== null && String(from) !== String(to)) row.classList.add("is-changed");
        const fromCell = element("span", "");
        fromCell.append(baseline ? valueNode(field, from) : element("span", "", text("watch.notSet")));
        const toCell = element("span", "");
        toCell.append(valueNode(field, to));
        row.append(element("strong", "", fieldLabel(field)), fromCell, toCell);
        return row;
      });
      table.replaceChildren(head, ...rows);
      table.hidden = false;
    } else {
      table.replaceChildren();
      table.hidden = true;
    }
    $("#watch-set-baseline").disabled = !stateMatches();

    // 違規紀錄
    const sorted = violations.filter((item) => window.eloTenants?.matches(item.uid || "") ?? true).sort((a, b) => (Number(b.detectedAt) || 0) - (Number(a.detectedAt) || 0));
    $("#watch-violations").replaceChildren(...sorted.map((item) => violationCard(item, "admin")));
    $("#watch-violations-empty").hidden = sorted.length > 0;
  }

  function statusLabel(item) {
    if (item.status === "paid") return text("watch.statusPaid");
    if (item.status === "revoked") return text("watch.statusRevoked");
    return text("watch.statusOpen");
  }

  function violationCard(item, mode) {
    const card = element("article", `order-card watch-violation watch-${item.status}`);
    card.dataset.violationId = item.id;
    const head = element("div", "order-head");
    head.append(
      element("strong", "order-number", item.kind === "item" ? text("watch.itemTitle") : fieldLabel(item.field)),
      element("span", `order-status watch-status-${item.status}`, statusLabel(item))
    );
    card.append(head);
    const body = element("div", "order-totals");
    if (item.kind === "item") body.append(element("span", "", text("watch.itemMissing", { name: item.from })));
    else body.append(changeNode(item.field, item.from, item.to));
    card.append(body);
    const amount = Number(item.amount) || 0;
    const meta = element("p", "order-note", text(mode === "admin" ? "watch.metaAdmin" : "watch.metaUser", {
      time: formatTime(item.detectedAt),
      name: item.name || text("watch.noTenant"),
      amount: amount ? text("watch.amount", { amount: amount.toLocaleString() }) : text("watch.amountPending")
    }));
    card.append(meta);
    if (mode !== "admin") return card;

    const actions = element("div", "watch-actions");
    if (!item.uid) {
      const select = element("select", "admin-select");
      select.dataset.watchAssign = "";
      select.append(Object.assign(element("option", "", text("watch.assignPlaceholder")), { value: "" }));
      rentals.forEach((rental) => select.append(Object.assign(element("option", "", rental.name || rental.uid), { value: rental.uid })));
      actions.append(select);
    }
    const amountInput = element("input", "watch-amount");
    Object.assign(amountInput, { type: "number", min: "0", step: "1", inputMode: "numeric", value: String(amount) });
    amountInput.setAttribute("aria-label", text("watch.amountLabel"));
    const save = element("button", "admin-ghost-button", text("watch.saveAmount"));
    save.type = "button";
    save.dataset.watchAction = "amount";
    actions.append(element("span", "watch-amount-label", text("watch.amountLabel")), amountInput, save);
    if (item.status === "open") {
      const paid = element("button", "admin-primary-button", text("watch.markPaid"));
      paid.type = "button";
      paid.dataset.watchAction = "paid";
      const revoke = element("button", "admin-faq-delete", text("watch.revoke"));
      revoke.type = "button";
      revoke.dataset.watchAction = "revoked";
      actions.append(paid, revoke);
    } else {
      const reopen = element("button", "admin-ghost-button", text("watch.reopen"));
      reopen.type = "button";
      reopen.dataset.watchAction = "open";
      actions.append(reopen);
    }
    card.append(actions);
    return card;
  }

  async function updateViolation(id, data) {
    await db().collection("violations").doc(id).update({ ...data, updatedAt: Date.now() });
  }

  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-watch-action]");
    if (!button || !canAdmin()) return;
    const card = button.closest("[data-violation-id]");
    const item = violations.find((entry) => entry.id === card?.dataset.violationId);
    if (!item) return;
    const action = button.dataset.watchAction;
    try {
      if (action === "amount") {
        const value = Number(card.querySelector(".watch-amount").value);
        if (!Number.isInteger(value) || value < 0 || value > 100000) {
          toast(text("watch.amountInvalid"));
          return;
        }
        await updateViolation(item.id, { amount: value });
        toast(text("watch.saved"));
      } else {
        if (["paid", "revoked"].includes(action) && !armConfirm(button)) return;
        await updateViolation(item.id, { status: action });
        toast(text(`watch.done.${action}`));
      }
    } catch (error) {
      toast(text("watch.saveError", { message: error.message }));
    }
  });

  document.addEventListener("change", async (event) => {
    const select = event.target.closest("[data-watch-assign]");
    if (!select || !canAdmin() || !select.value) return;
    const id = select.closest("[data-violation-id]")?.dataset.violationId;
    const rental = rentals.find((entry) => entry.uid === select.value);
    if (!id || !rental) return;
    try {
      await updateViolation(id, { uid: rental.uid, name: String(rental.name || "").slice(0, 30) });
      toast(text("watch.assigned", { name: rental.name || rental.uid }));
    } catch (error) {
      toast(text("watch.saveError", { message: error.message }));
    }
  });

  $("#watch-save-id")?.addEventListener("click", async () => {
    if (!canAdmin()) return;
    const uid = currentUid();
    if (!uid) return;
    const steamId = $("#watch-steamid").value.trim();
    if (steamId && !/^\d{17}$/.test(steamId)) {
      setStatus("watch.idInvalid", "error");
      return;
    }
    const now = Date.now();
    const data = { steamId, checkRequestedAt: now, updatedAt: now };
    // 換帳號就把舊的正確設定清掉
    if (steamId !== (settings?.steamId || "")) {
      data.baseline = firebase.firestore.FieldValue.delete();
      data.legacyIds = firebase.firestore.FieldValue.delete();
    }
    try {
      await settingsRef(uid).set(data, { merge: true });
      setStatus(steamId ? "watch.idSaved" : "watch.idCleared", "success");
    } catch (error) {
      setStatus("watch.saveError", "error", { message: error.message });
    }
  });

  $("#watch-check")?.addEventListener("click", async () => {
    const uid = currentUid();
    if (!canAdmin() || !uid || !settings?.steamId) return;
    try {
      const now = Date.now();
      await settingsRef(uid).set({ steamId: settings.steamId, checkRequestedAt: now, updatedAt: now }, { merge: true });
      setStatus("watch.checkRequested", "success");
    } catch (error) {
      setStatus("watch.saveError", "error", { message: error.message });
    }
  });

  $("#watch-set-baseline")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const uid = currentUid();
    if (!canAdmin() || !uid || !stateMatches()) return;
    if (!armConfirm(button)) return;
    const baseline = {};
    FIELDS.forEach((field) => {
      const value = state.current[field];
      if (value !== undefined && value !== null) baseline[field] = String(value);
    });
    const now = Date.now();
    try {
      await settingsRef(uid).set({
        steamId: settings.steamId, baseline, baselineAt: now, itemsResetAt: now, checkRequestedAt: now, updatedAt: now
      }, { merge: true });
      setStatus("watch.baselineSaved", "success");
    } catch (error) {
      setStatus("watch.saveError", "error", { message: error.message });
    }
  });

  // ---------- 租戶：帳單頁的違規紀錄 ----------

  function renderMine() {
    const section = $("#bills-violations-section");
    if (!section) return;
    const visible = mine.filter((item) => item.status !== "revoked")
      .sort((a, b) => (Number(b.detectedAt) || 0) - (Number(a.detectedAt) || 0));
    section.hidden = !currentUser || visible.length === 0;
    $("#bills-violations").replaceChildren(...visible.map((item) => violationCard(item, "user")));
  }

  // ---------- 監聽 ----------

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    settingsMap = null;
    statesMap = new Map();
    legacy = null;
    legacyLoaded = false;
    legacyState = null;
    rentalsLoaded = false;
    settings = null;
    state = null;
    violations = [];
    mine = [];
    rentals = [];
  }

  function startListeners() {
    stopListeners();
    renderMine();
    if (!currentUser || !db()) return;
    listeners.push(db().collection("violations").where("uid", "==", currentUser.uid).onSnapshot((snapshot) => {
      mine = [];
      snapshot.forEach((document) => mine.push({ id: document.id, ...document.data() }));
      renderMine();
    }, (error) => console.warn("Violations unavailable:", error)));
    if (!canAdmin()) return;
    listeners.push(db().collection("watchSettings").onSnapshot((snapshot) => {
      settingsMap = new Map();
      snapshot.forEach((document) => settingsMap.set(document.id, document.data()));
      renderAdmin();
      migrateLegacy();
    }, (error) => console.warn("Account watch settings unavailable:", error)));
    listeners.push(db().collection("watchStates").onSnapshot((snapshot) => {
      statesMap = new Map();
      snapshot.forEach((document) => statesMap.set(document.id, document.data()));
      renderAdmin();
    }, (error) => console.warn("Account watch states unavailable:", error)));
    listeners.push(db().collection("siteSettings").doc("accountWatch").onSnapshot((snapshot) => {
      legacy = snapshot.exists ? snapshot.data() : null;
      legacyLoaded = true;
      migrateLegacy();
    }, (error) => console.warn("Old account watch settings unavailable:", error)));
    listeners.push(db().collection("accountWatch").doc("state").onSnapshot((snapshot) => {
      legacyState = snapshot.exists ? snapshot.data() : null;
      renderAdmin();
    }, (error) => console.warn("Old account watch state unavailable:", error)));
    listeners.push(db().collection("violations").onSnapshot((snapshot) => {
      violations = [];
      snapshot.forEach((document) => violations.push({ id: document.id, ...document.data() }));
      renderAdmin();
      window.dispatchEvent(new Event("eloadmindata"));
    }, (error) => console.warn("Admin violations unavailable:", error)));
    listeners.push(db().collection("rentals").onSnapshot((snapshot) => {
      rentals = [];
      snapshot.forEach((document) => rentals.push(document.data()));
      rentalsLoaded = true;
      renderAdmin();
      migrateLegacy();
    }, (error) => console.warn("Rentals unavailable:", error)));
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
  // 管理頁「租戶」切換租戶時重畫這位租戶的帳號監控和違規紀錄
  window.addEventListener("elotenantview", renderAdmin);

  window.eloWatch = { violations: () => violations };
})();
