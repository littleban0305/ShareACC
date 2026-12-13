// ShareACC v2.5 全站設定
//   siteSettings/site：暫停營運（只有管理員能用網站）、暫停說明、公告（每頁最上面）
//   siteSettings/texts：v2.8.40 起不用了（網站文字修改功能拿掉），管理員打開網站時順手刪掉舊的那份
//   disabledUsers/{uid}：被撤銷的帳號，打開網站只會看到通知
//   userMeta/{uid}：登入時順手記下頭像網址、加入時間、最近上線，給管理頁「使用者」看
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);

  const state = {
    site: { maintenance: false, maintenanceMessage: "", announcement: "" },
    user: null,
    isAdmin: false,
    adminVerified: false,
    disabled: null,
    started: false,
    stopDisabled: null,
    disabledFor: "",
    metaWrittenFor: "",
    textsCleaned: false
  };

  const db = () => window.eloFirebaseDb || null;
  const canAdmin = () => state.isAdmin && state.adminVerified && Boolean(db());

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

  // v2.8.40：舊的「網站文字」改動（siteSettings/texts）不再使用，管理員打開網站時刪掉
  async function removeOldTexts() {
    if (state.textsCleaned || !canAdmin()) return;
    state.textsCleaned = true;
    try {
      await db().collection("siteSettings").doc("texts").delete();
    } catch (error) {
      state.textsCleaned = false;
      console.warn("Old site texts not removed:", error);
    }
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
    watchDisabled();
    writeMeta();
    removeOldTexts();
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
      removeOldTexts();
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
})();
