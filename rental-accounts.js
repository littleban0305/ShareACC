// ShareACC v2.6 租借帳號與租借申請（管理頁「租戶」分頁）
//   rentalAccounts/{id}：租借帳號名冊（Steam 名稱、SteamID64、備註）。絕對不記密碼或 Steam Guard 驗證碼。
//   rentals/{uid}.accountId：這位租戶租的是哪個帳號。同一個帳號同時只能給一位還在租的租戶。
//   rentalApplications/{uid}：有人按「申請租借」。管理員選方案、指派帳號後按「同意」就建租戶，或按「拒絕」。
// 偷改偵測：指派帳號時把那個帳號的 SteamID64 寫進 watchSettings/{uid}（網站小助理照舊讀這裡，不用改），
//   換了帳號就清掉舊的正確設定；同一個帳號原本掛在別的租戶名下的偵測設定會清掉，免得重複記違規。
// 舊資料：v2.5 以前每位租戶的偵測設定自己填 SteamID64。管理員打開網站時自動把它搬成名冊裡的一個帳號，
//   並指派給那位租戶（名稱先用正確設定裡的 Steam 名稱），不用重填。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const STEAM_ID = /^\d{17}$/;

  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let accounts = []; // [{ id, steamName, steamId, note }]
  let accountsLoaded = false;
  let applications = []; // [{ uid, appliedAt }]
  let watchSettings = null; // uid → data
  let editingId = "";
  let migrating = false;
  const choices = new Map(); // 申請卡片上選到一半的方案／帳號：uid → { plan, accountId }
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

  function rentals() {
    return window.eloBills?.adminRentals?.() || [];
  }

  function dateLabel(ms) {
    return new Date(Number(ms) || Date.now()).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric" });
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
    button.textContent = text("accounts.confirm");
    confirmTimers.set(button, window.setTimeout(() => {
      button.classList.remove("is-confirming");
      button.textContent = button.dataset.label;
    }, 3000));
    return false;
  }

  // ---------- 給其他模組用 ----------

  function get(id) {
    return accounts.find((account) => account.id === id) || null;
  }

  function label(id) {
    const account = get(id);
    return account ? text("accounts.label", { name: account.steamName, id: account.steamId }) : "";
  }

  // 這個帳號現在給哪位還在租的租戶（不算 exceptUid）
  function holder(id, exceptUid = "") {
    if (!id) return null;
    return rentals().find((rental) => rental.accountId === id && !rental.endMonth && rental.uid !== exceptUid) || null;
  }

  function isFree(id, uid = "") {
    return Boolean(get(id)) && !holder(id, uid);
  }

  // 下拉選單：uid 可以選的帳號（沒人在租的，加上自己現在這個）
  function fillSelect(select, uid = "", selected = "") {
    const choices = [...accounts].filter((account) => isFree(account.id, uid))
      .sort((a, b) => a.steamName.localeCompare(b.steamName, "zh-Hant"));
    const placeholder = element("option", "", text(accounts.length ? (choices.length ? "accounts.pickPlaceholder" : "accounts.pickAllUsed") : "accounts.pickNone"));
    placeholder.value = "";
    select.replaceChildren(placeholder, ...choices.map((account) => {
      const option = element("option", "", label(account.id));
      option.value = account.id;
      return option;
    }));
    select.value = choices.some((account) => account.id === selected) ? selected : "";
  }

  // 指派帳號後同步偷改偵測：watchSettings/{uid}.steamId 換成這個帳號的；換帳號就清掉舊的正確設定
  async function sync(uid, accountId) {
    if (!canAdmin() || !uid) return;
    const steamId = get(accountId)?.steamId || "";
    const now = Date.now();
    const remove = firebase.firestore.FieldValue.delete();
    const current = watchSettings?.get(uid) || null;
    if ((current?.steamId || "") !== steamId) {
      const data = { steamId, checkRequestedAt: now, updatedAt: now };
      if (current) Object.assign(data, { baseline: remove, legacyIds: remove });
      await db().collection("watchSettings").doc(uid).set(data, { merge: true });
    }
    if (!steamId || !watchSettings) return;
    // 同一個帳號以前掛在別人（已結束的租戶）名下的偵測設定清掉，免得小助理重複記違規
    for (const [otherUid, other] of watchSettings) {
      if (otherUid === uid || other.steamId !== steamId) continue;
      await db().collection("watchSettings").doc(otherUid).set({ steamId: "", baseline: remove, legacyIds: remove, updatedAt: now }, { merge: true });
    }
  }

  // ---------- 舊資料搬家：每位租戶自己填的 SteamID64 → 名冊 ----------

  async function migrate() {
    if (migrating || !canAdmin() || !accountsLoaded || !watchSettings || !window.eloBills?.adminRentalsLoaded?.()) return;
    const todo = rentals().filter((rental) => !rental.accountId && STEAM_ID.test(watchSettings.get(rental.uid)?.steamId || ""));
    if (!todo.length) return;
    migrating = true;
    try {
      for (const rental of todo) {
        const settings = watchSettings.get(rental.uid);
        let account = accounts.find((entry) => entry.steamId === settings.steamId);
        if (!account) {
          const now = Date.now();
          const steamName = String(settings.baseline?.name || "").trim().slice(0, 40) || text("accounts.defaultName");
          const reference = db().collection("rentalAccounts").doc();
          await reference.set({ steamName, steamId: settings.steamId, note: "", createdAt: now, updatedAt: now });
          account = { id: reference.id, steamName, steamId: settings.steamId, note: "" };
          accounts = [...accounts, account];
        }
        // 帳號已經給別的在租租戶就不搬（管理員自己處理）
        if (!rental.endMonth && holder(account.id, rental.uid)) continue;
        await db().collection("rentals").doc(rental.uid).update({ accountId: account.id, updatedAt: Date.now() });
      }
    } catch (error) {
      console.warn("Rental account migration failed:", error);
    } finally {
      migrating = false;
    }
  }

  // ---------- 租借帳號名冊 ----------

  function setFormStatus(key, kind, values) {
    const status = $("#account-form-status");
    status.textContent = key ? text(key, values) : "";
    status.dataset.kind = kind || "";
  }

  function resetForm() {
    editingId = "";
    $("#account-form").reset();
    $("#account-steamid").readOnly = false;
    $("#account-form-title").textContent = text("accounts.addTitle");
    $("#account-form-cancel").hidden = true;
    setFormStatus("", "");
  }

  function accountCard(account) {
    const card = element("article", "order-card rental-account-card");
    card.dataset.accountId = account.id;
    const head = element("div", "order-head");
    const using = holder(account.id);
    head.append(
      element("strong", "order-number", account.steamName),
      element("span", `order-status ${using ? "bill-status-paid" : "bill-status-ended"}`,
        using ? text("accounts.usedBy", { name: window.eloTenants?.nameOf?.(using.uid) || using.name || "" }) : text("accounts.free"))
    );
    card.append(head);
    const info = [text("accounts.steamIdLine", { id: account.steamId })];
    if (account.note) info.push(account.note);
    card.append(element("div", "order-buyer", info.join(" · ")));
    const actions = element("div", "order-actions");
    const edit = element("button", "admin-ghost-button", text("accounts.edit"));
    edit.type = "button";
    edit.dataset.accountAction = "edit";
    const remove = element("button", "admin-faq-delete", text("accounts.remove"));
    remove.type = "button";
    remove.dataset.accountAction = "remove";
    remove.disabled = Boolean(rentals().some((rental) => rental.accountId === account.id));
    if (remove.disabled) remove.title = text("accounts.removeBlocked");
    actions.append(edit, remove);
    card.append(actions);
    return card;
  }

  function renderAccounts() {
    if (!canAdmin()) return;
    const sorted = [...accounts].sort((a, b) => a.steamName.localeCompare(b.steamName, "zh-Hant"));
    $("#account-list").replaceChildren(...sorted.map(accountCard));
    $("#account-empty").hidden = sorted.length > 0;
  }

  $("#account-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!canAdmin()) return;
    const steamName = $("#account-name").value.trim();
    const steamId = $("#account-steamid").value.trim();
    const note = $("#account-note").value.trim();
    if (!steamName) return setFormStatus("accounts.errorName", "error");
    if (!STEAM_ID.test(steamId)) return setFormStatus("accounts.errorId", "error");
    if (accounts.some((account) => account.steamId === steamId && account.id !== editingId)) return setFormStatus("accounts.errorDuplicate", "error");
    const submit = $("#account-form-submit");
    submit.disabled = true;
    setFormStatus("accounts.saving", "info");
    try {
      const now = Date.now();
      const data = { steamName: steamName.slice(0, 40), steamId, note: note.slice(0, 100), updatedAt: now };
      if (editingId) {
        await db().collection("rentalAccounts").doc(editingId).update(data);
      } else {
        await db().collection("rentalAccounts").add({ ...data, createdAt: now });
      }
      toast(text(editingId ? "accounts.updated" : "accounts.added", { name: data.steamName }));
      resetForm();
    } catch (error) {
      setFormStatus("accounts.saveError", "error", { message: error.message });
    } finally {
      submit.disabled = false;
    }
  });

  $("#account-form-cancel").addEventListener("click", resetForm);

  $("#account-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-account-action]");
    if (!button || !canAdmin()) return;
    const account = get(button.closest("[data-account-id]")?.dataset.accountId);
    if (!account) return;
    if (button.dataset.accountAction === "edit") {
      editingId = account.id;
      $("#account-name").value = account.steamName;
      $("#account-steamid").value = account.steamId;
      $("#account-note").value = account.note || "";
      // 有人租著的帳號不能改 SteamID64（要改就先換帳號或結束租借），不然偵測會對不上
      $("#account-steamid").readOnly = Boolean(rentals().some((rental) => rental.accountId === account.id));
      $("#account-form-title").textContent = text("accounts.editTitle", { name: account.steamName });
      $("#account-form-cancel").hidden = false;
      setFormStatus("", "");
      $("#account-form").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (rentals().some((rental) => rental.accountId === account.id)) return toast(text("accounts.removeBlocked"));
    if (!armConfirm(button)) return;
    try {
      await db().collection("rentalAccounts").doc(account.id).delete();
      if (editingId === account.id) resetForm();
      toast(text("accounts.removed", { name: account.steamName }));
    } catch (error) {
      toast(text("accounts.saveError", { message: error.message }));
    }
  });

  // ---------- 租借申請 ----------

  function applicationCard(application) {
    const uid = application.uid;
    const card = element("article", "order-card rental-application-card");
    card.dataset.applicationUid = uid;
    const head = element("div", "order-head tenant-person");
    head.append(
      window.eloTenants?.avatar?.(uid) || element("span", ""),
      element("strong", "order-number", window.eloTenants?.nameOf?.(uid) || `…${uid.slice(-6)}`),
      element("span", "order-time", text("applications.appliedAt", { date: dateLabel(application.appliedAt) }))
    );
    card.append(head);

    const fields = element("div", "rental-application-fields");
    const planSelect = element("select", "admin-select");
    planSelect.dataset.applicationPlan = "";
    planSelect.setAttribute("aria-label", text("tenants.pickPlan"));
    ["standard", "vip"].forEach((plan) => {
      const option = element("option", "", window.eloBills?.planOption?.(plan) || plan);
      option.value = plan;
      planSelect.append(option);
    });
    const chosen = choices.get(uid) || {};
    if (chosen.plan) planSelect.value = chosen.plan;
    const accountSelect = element("select", "admin-select");
    accountSelect.dataset.applicationAccount = "";
    accountSelect.setAttribute("aria-label", text("tenants.pickAccount"));
    fillSelect(accountSelect, uid, chosen.accountId || "");
    fields.append(planSelect, accountSelect);
    card.append(fields);

    const actions = element("div", "order-actions");
    const approve = element("button", "admin-primary-button", text("applications.approve"));
    approve.type = "button";
    approve.dataset.applicationAction = "approve";
    const decline = element("button", "admin-ghost-button", text("applications.decline"));
    decline.type = "button";
    decline.dataset.applicationAction = "decline";
    const status = element("span", "order-action-status");
    status.setAttribute("role", "status");
    actions.append(approve, decline, status);
    card.append(actions);
    return card;
  }

  function renderApplications() {
    if (!canAdmin()) return;
    const list = $("#application-list");
    // 正在選方案／帳號時不要重畫，免得選到一半被洗掉
    if (list.contains(document.activeElement) && document.activeElement.matches("select")) return;
    const tenantUids = new Set(rentals().map((rental) => rental.uid));
    const pending = applications.filter((application) => !tenantUids.has(application.uid))
      .sort((a, b) => (Number(a.appliedAt) || 0) - (Number(b.appliedAt) || 0));
    list.replaceChildren(...pending.map(applicationCard));
    $("#application-block").hidden = pending.length === 0;
  }

  $("#application-list").addEventListener("change", (event) => {
    const card = event.target.closest("[data-application-uid]");
    if (!card) return;
    choices.set(card.dataset.applicationUid, {
      plan: card.querySelector("[data-application-plan]").value,
      accountId: card.querySelector("[data-application-account]").value
    });
  });

  $("#application-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-application-action]");
    if (!button || !canAdmin()) return;
    const card = button.closest("[data-application-uid]");
    const uid = card?.dataset.applicationUid;
    if (!uid) return;
    const status = card.querySelector(".order-action-status");
    const fail = (key, values) => {
      status.textContent = text(key, values);
      status.dataset.kind = "error";
      button.disabled = false;
    };
    const approve = button.dataset.applicationAction === "approve";
    const plan = card.querySelector("[data-application-plan]").value;
    const accountId = card.querySelector("[data-application-account]").value;
    if (approve && !accountId) return fail("tenants.errorAccount");
    if (approve && !isFree(accountId, uid)) return fail("tenants.errorAccountTaken");
    if (!armConfirm(button)) return;
    button.disabled = true;
    status.textContent = text("accounts.saving");
    status.dataset.kind = "info";
    try {
      if (approve) await window.eloBills.createRental(uid, plan, accountId);
      await db().collection("rentalApplications").doc(uid).delete();
      await window.eloOrders?.notify?.(uid,
        text(approve ? "applications.notifyApprovedTitle" : "applications.notifyDeclinedTitle"),
        text(approve ? "applications.notifyApprovedBody" : "applications.notifyDeclinedBody", { account: get(accountId)?.steamName || "" }),
        approve ? "#plan" : "#rules", `${uid}_application`);
      toast(text(approve ? "applications.approved" : "applications.declined"));
    } catch (error) {
      fail("accounts.saveError", { message: error.message });
    }
  });

  // ---------- 監聽 ----------

  function changed() {
    renderAccounts();
    renderApplications();
    migrate();
    window.dispatchEvent(new Event("eloaccountsdata"));
  }

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    accounts = [];
    accountsLoaded = false;
    applications = [];
    watchSettings = null;
  }

  function startListeners() {
    stopListeners();
    if (!canAdmin()) return;
    resetForm();
    listeners.push(db().collection("rentalAccounts").onSnapshot((snapshot) => {
      const next = [];
      snapshot.forEach((document) => {
        const data = document.data();
        next.push({ id: document.id, steamName: String(data.steamName || ""), steamId: String(data.steamId || ""), note: String(data.note || "") });
      });
      accounts = next;
      accountsLoaded = true;
      changed();
    }, (error) => console.warn("Rental accounts unavailable:", error)));
    listeners.push(db().collection("rentalApplications").onSnapshot((snapshot) => {
      const next = [];
      snapshot.forEach((document) => next.push({ uid: document.id, appliedAt: Number(document.data().appliedAt) || 0 }));
      applications = next;
      changed();
    }, (error) => console.warn("Rental applications unavailable:", error)));
    listeners.push(db().collection("watchSettings").onSnapshot((snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, document.data()));
      watchSettings = next;
      migrate();
    }, (error) => console.warn("Watch settings unavailable:", error)));
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const next = Boolean(detail.isAdmin) !== isAdmin || Boolean(detail.emailVerified) !== adminVerified;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (next) startListeners();
  });
  window.addEventListener("elofirebaseready", () => { if (isAdmin) startListeners(); });
  window.addEventListener("eloadmindata", () => {
    renderAccounts();
    renderApplications();
    migrate();
  });
  window.addEventListener("elotenantprofiles", () => {
    renderAccounts();
    renderApplications();
  });

  window.eloAccounts = {
    get,
    label,
    holder,
    isFree,
    fillSelect,
    sync,
    applicationCount: () => {
      const tenantUids = new Set(rentals().map((rental) => rental.uid));
      return applications.filter((application) => !tenantUids.has(application.uid)).length;
    }
  };
})();
