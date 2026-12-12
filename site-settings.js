// ShareACC v2.5 全站設定
//   siteSettings/site：暫停營運（只有管理員能用網站）、暫停說明、公告（每頁最上面）
//   siteSettings/texts：管理員改過的網站文字（只存改過的那幾筆，其他用 content.js 的預設）
//   disabledUsers/{uid}：被撤銷的帳號，打開網站只會看到通知
//   userMeta/{uid}：登入時順手記下頭像網址、加入時間、最近上線，給管理頁「使用者」看
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const TEXT_CACHE = "shareacc.textOverrides";
  const MAX_ROWS = 60;

  const state = {
    site: { maintenance: false, maintenanceMessage: "", announcement: "" },
    overrides: {},
    user: null,
    isAdmin: false,
    adminVerified: false,
    disabled: null,
    started: false,
    stopDisabled: null,
    disabledFor: "",
    metaWrittenFor: ""
  };

  const db = () => window.eloFirebaseDb || null;
  const canAdmin = () => state.isAdmin && state.adminVerified && Boolean(db());

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function setStatus(node, message, kind = "") {
    node.textContent = message;
    node.dataset.kind = kind;
  }

  // ---------- 暫停營運、撤銷帳號、公告 ----------

  function renderGate() {
    const block = $("#site-block");
    const action = $("#site-block-action");
    const showDisabled = Boolean(state.disabled) && Boolean(state.user) && !state.isAdmin;
    const showMaintenance = state.site.maintenance && !state.isAdmin;
    if (showDisabled) {
      $("#site-block-title").textContent = text("siteAdmin.disabledScreenTitle");
      $("#site-block-text").textContent = state.disabled.reason
        ? `${text("users.disabledReason", { reason: state.disabled.reason })}\n${text("siteAdmin.disabledScreenDefault")}`
        : text("siteAdmin.disabledScreenDefault");
      action.textContent = text("siteAdmin.signOut");
      action.dataset.action = "signout";
      action.hidden = false;
    } else if (showMaintenance) {
      $("#site-block-title").textContent = text("siteAdmin.maintenanceScreenTitle");
      $("#site-block-text").textContent = state.site.maintenanceMessage || text("siteAdmin.maintenanceScreenDefault");
      action.textContent = text(state.user ? "siteAdmin.signOut" : "siteAdmin.maintenanceAdminLogin");
      action.dataset.action = state.user ? "signout" : "login";
      action.hidden = false;
    }
    const blocked = showDisabled || showMaintenance;
    block.hidden = !blocked;
    document.body.classList.toggle("site-is-blocked", blocked);

    const lines = [];
    if (state.isAdmin && state.site.maintenance) lines.push(text("siteAdmin.maintenanceBanner"));
    if (state.site.announcement) lines.push(state.site.announcement);
    const banner = $("#site-banner");
    banner.textContent = lines.join("　·　");
    banner.hidden = !lines.length;
    banner.dataset.kind = state.isAdmin && state.site.maintenance ? "warning" : "info";
  }

  $("#site-block-action").addEventListener("click", (event) => {
    if (event.currentTarget.dataset.action === "signout") {
      window.eloFirebaseAuth?.signOut?.();
      return;
    }
    // 登入視窗蓋在暫停畫面上面
    $("#profile-login")?.click();
  });

  // ---------- 網站文字 ----------

  function applyOverrides(overrides) {
    const clean = {};
    Object.entries(overrides && typeof overrides === "object" ? overrides : {}).forEach(([key, value]) => {
      if (typeof value === "string" && value.trim()) clean[key] = value;
    });
    const before = JSON.stringify(state.overrides);
    state.overrides = clean;
    try {
      localStorage.setItem(TEXT_CACHE, JSON.stringify(clean));
    } catch {
      // 存不進去就每次重讀
    }
    if (before === JSON.stringify(clean)) return;
    window.eloApplyTextOverrides?.(clean);
    renderGate();
    window.dispatchEvent(new Event("elotextchange"));
  }

  try {
    state.overrides = JSON.parse(localStorage.getItem(TEXT_CACHE) || "{}") || {};
  } catch {
    state.overrides = {};
  }

  // ---------- 監聽 ----------

  function start() {
    if (state.started || !db()) return;
    state.started = true;
    db().collection("siteSettings").doc("site").onSnapshot((snapshot) => {
      const data = snapshot.exists ? snapshot.data() : {};
      state.site = {
        maintenance: data.maintenance === true,
        maintenanceMessage: String(data.maintenanceMessage || ""),
        announcement: String(data.announcement || "")
      };
      renderGate();
      fillSiteForm();
    }, (error) => console.warn("Site settings unavailable:", error));
    db().collection("siteSettings").doc("texts").onSnapshot((snapshot) => {
      applyOverrides(snapshot.exists ? snapshot.data().overrides : {});
      if (!textsDirty()) resetDraft();
    }, (error) => console.warn("Site texts unavailable:", error));
    watchDisabled();
    writeMeta();
  }

  function watchDisabled() {
    const uid = state.user?.uid || "";
    if (uid === state.disabledFor) return;
    state.stopDisabled?.();
    state.stopDisabled = null;
    state.disabledFor = uid;
    state.disabled = null;
    renderGate();
    if (!uid || !db()) return;
    state.stopDisabled = db().collection("disabledUsers").doc(uid).onSnapshot((snapshot) => {
      state.disabled = snapshot.exists ? { reason: String(snapshot.data().reason || "") } : null;
      renderGate();
    }, () => {
      state.disabled = null;
      renderGate();
    });
  }

  // 登入時記下頭像網址和加入時間（只記 https 的網址；自己上傳的頭像只存在那台裝置，管理頁看不到）
  async function writeMeta() {
    const user = state.user;
    if (!user || !db() || state.metaWrittenFor === user.uid) return;
    state.metaWrittenFor = user.uid;
    const photoURL = /^https:\/\//.test(user.photoURL || "") ? String(user.photoURL).slice(0, 1000) : "";
    const created = Date.parse(user.metadata?.creationTime || "");
    try {
      await db().collection("userMeta").doc(user.uid).set({
        photoURL,
        createdAt: Number.isFinite(created) ? created : Date.now(),
        lastSeenAt: Date.now()
      });
    } catch (error) {
      console.warn("User meta not saved:", error);
    }
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    state.user = detail.user || null;
    state.isAdmin = Boolean(detail.isAdmin);
    state.adminVerified = Boolean(detail.emailVerified);
    start();
    watchDisabled();
    writeMeta();
    renderGate();
    if (canAdmin()) {
      fillSiteForm(true);
      renderTexts();
    }
  });
  window.addEventListener("elofirebaseready", start);
  start();

  // ---------- 管理頁「設定」：暫停營運、公告 ----------

  function fillSiteForm(force = false) {
    const form = [$("#site-maintenance"), $("#site-maintenance-message"), $("#site-announcement")];
    if (!force && form.includes(document.activeElement)) return;
    $("#site-maintenance").checked = state.site.maintenance;
    $("#site-maintenance-message").value = state.site.maintenanceMessage;
    $("#site-announcement").value = state.site.announcement;
  }

  $("#site-settings-save").addEventListener("click", async (event) => {
    const status = $("#site-settings-status");
    if (!canAdmin()) return;
    const button = event.currentTarget;
    button.disabled = true;
    setStatus(status, text("siteAdmin.saving"), "info");
    try {
      await db().collection("siteSettings").doc("site").set({
        maintenance: $("#site-maintenance").checked,
        maintenanceMessage: $("#site-maintenance-message").value.trim().slice(0, 300),
        announcement: $("#site-announcement").value.trim().slice(0, 200),
        updatedAt: Date.now()
      });
      document.activeElement?.blur?.();
      setStatus(status, text("siteAdmin.saved"), "success");
    } catch (error) {
      setStatus(status, text("siteAdmin.saveError", { message: error.message }), "error");
    } finally {
      button.disabled = false;
    }
  });

  // ---------- 管理頁「設定」：網站文字 ----------

  let draft = {};

  // 所有可以改的文字（規則條文在「規則」分頁改，這裡不列）
  function allEntries() {
    const entries = [];
    const walk = (node, path) => {
      Object.entries(node).forEach(([name, value]) => {
        const key = path ? `${path}.${name}` : name;
        if (key === "rules.articles") return;
        if (typeof value === "string") entries.push({ key, section: key.split(".")[0], value });
        else if (value && typeof value === "object") walk(value, key);
      });
    };
    walk(window.ELOSKIN2_DEFAULT_TEXT || {}, "");
    return entries;
  }

  function resetDraft() {
    draft = { ...state.overrides };
    renderTexts();
  }

  function textsDirty() {
    return JSON.stringify(draft) !== JSON.stringify(state.overrides);
  }

  function placeholders(value) {
    return [...new Set(String(value).match(/\{\w+\}/g) || [])];
  }

  function fillSections() {
    const select = $("#site-texts-section");
    if (select.options.length) return;
    const all = element("option", "", text("siteAdmin.textsAllSections"));
    all.value = "";
    select.append(all);
    Object.keys(window.ELOSKIN2_DEFAULT_TEXT || {}).forEach((section) => {
      const option = element("option", "", section);
      option.value = section;
      select.append(option);
    });
  }

  function renderTexts() {
    const list = $("#site-texts-list");
    if (!list || !canAdmin()) return;
    if (list.contains(document.activeElement) && document.activeElement.matches("textarea")) return;
    fillSections();
    const query = $("#site-texts-search").value.trim().toLowerCase();
    const section = $("#site-texts-section").value;
    const onlyChanged = $("#site-texts-changed").checked;
    const entries = allEntries();
    const matches = entries.filter((entry) => (!section || entry.section === section)
      && (!onlyChanged || entry.key in draft)
      && (!query || entry.key.toLowerCase().includes(query) || entry.value.toLowerCase().includes(query)
        || (draft[entry.key] || "").toLowerCase().includes(query)));
    const shown = matches.slice(0, MAX_ROWS);
    const changed = Object.keys(draft).length;
    $("#site-texts-count").textContent = matches.length > MAX_ROWS
      ? text("siteAdmin.textsMore", { shown: MAX_ROWS })
      : text("siteAdmin.textsCount", { shown: shown.length, total: entries.length, changed });
    list.replaceChildren(...shown.map((entry) => {
      const row = element("div", "site-text-row");
      row.dataset.key = entry.key;
      row.classList.toggle("is-changed", entry.key in draft);
      const head = element("div", "site-text-head");
      head.append(element("code", "site-text-key", entry.key));
      if (entry.key in draft) {
        const reset = element("button", "admin-ghost-button site-text-reset", text("siteAdmin.textsReset"));
        reset.type = "button";
        head.append(reset);
      }
      const input = element("textarea", "order-admin-note-input site-text-input");
      input.rows = entry.value.length > 40 ? 2 : 1;
      input.value = draft[entry.key] ?? entry.value;
      input.setAttribute("aria-label", entry.key);
      row.append(head, input);
      if (entry.key in draft) row.append(element("p", "site-text-default", text("siteAdmin.textsDefault", { text: entry.value })));
      return row;
    }));
    $("#site-texts-save").disabled = !textsDirty();
  }

  $("#site-texts-search").addEventListener("input", renderTexts);
  $("#site-texts-section").addEventListener("change", renderTexts);
  $("#site-texts-changed").addEventListener("change", renderTexts);
  $("#admin-tab-settings").addEventListener("click", renderTexts);

  $("#site-texts-list").addEventListener("input", (event) => {
    const input = event.target.closest(".site-text-input");
    if (!input) return;
    const row = input.closest(".site-text-row");
    const key = row.dataset.key;
    const fallback = allEntries().find((entry) => entry.key === key)?.value ?? "";
    if (!input.value.trim() || input.value === fallback) delete draft[key];
    else draft[key] = input.value;
    row.classList.toggle("is-changed", key in draft);
    $("#site-texts-save").disabled = !textsDirty();
  });

  // 打完一筆離開時才重畫（顯示「還原」和預設文字），打字中不重畫
  $("#site-texts-list").addEventListener("focusout", () => window.setTimeout(renderTexts, 0));

  $("#site-texts-list").addEventListener("click", (event) => {
    const reset = event.target.closest(".site-text-reset");
    if (!reset) return;
    delete draft[reset.closest(".site-text-row").dataset.key];
    renderTexts();
  });

  $("#site-texts-save").addEventListener("click", async (event) => {
    const status = $("#site-texts-status");
    if (!canAdmin()) return;
    const defaults = new Map(allEntries().map((entry) => [entry.key, entry.value]));
    for (const [key, value] of Object.entries(draft)) {
      const missing = placeholders(defaults.get(key) || "").find((name) => !value.includes(name));
      if (missing) {
        setStatus(status, text("siteAdmin.textsPlaceholderMissing", { key, name: missing }), "error");
        return;
      }
    }
    const button = event.currentTarget;
    button.disabled = true;
    setStatus(status, text("siteAdmin.saving"), "info");
    try {
      await db().collection("siteSettings").doc("texts").set({ overrides: { ...draft }, updatedAt: Date.now() });
      setStatus(status, text("siteAdmin.textsSaved"), "success");
    } catch (error) {
      button.disabled = false;
      setStatus(status, text("siteAdmin.saveError", { message: error.message }), "error");
    }
  });
})();
