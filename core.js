// ShareACC v1.0 — 核心：Firebase、登入、頁面切換、共用小工具
(() => {
  const config = window.SACC_CONFIG;
  const B = window.SACC_BILLING;
  const t = window.saccText;

  const S = window.SACC = {
    t, B, config,
    db: null,
    auth: null,
    user: null,       // Firebase 登入的使用者
    profile: null,    // users/{uid}
    tenant: null,     // tenants/{uid}，沒有申請過就是 null
    points: 0,        // points/{uid}.balance
    isAdmin: false,
    announcements: [],
    notifications: [],
    pages: {},        // 各頁面模組：SACC.pages.shop = { render() }
    ready: false
  };

  // ---------- 小工具 ----------

  // h("div", { class: "x", onclick }, "文字", 子元素...)
  S.h = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "html") node.innerHTML = value;
      else if (value === true) node.setAttribute(key, "");
      else node.setAttribute(key, value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  };
  const h = S.h;

  S.formatDate = (ms) => {
    if (!ms) return "—";
    const p = B.parts(ms);
    return `${p.y}/${p.m}/${p.d}`;
  };
  S.formatTime = (ms) => {
    if (!ms) return "—";
    const p = B.parts(ms);
    return `${p.m}/${p.d} ${String(p.h).padStart(2, "0")}:${String(new Date(ms).getUTCMinutes()).padStart(2, "0")}`;
  };
  S.formatMonth = (key) => {
    const [y, m] = key.split("-");
    return t("common.monthLabel", { y, m: Number(m) });
  };
  S.nt = (amount) => `NT${Number(amount || 0).toLocaleString()}`;
  S.shortId = (id) => String(id || "").slice(-6).toUpperCase();
  S.userName = () => S.profile?.displayName || S.user?.displayName || S.user?.email || "";

  S.toast = (message, kind = "info") => {
    const toast = document.querySelector("#toast");
    toast.textContent = message;
    toast.dataset.kind = kind;
    toast.hidden = false;
    clearTimeout(S.toast.timer);
    S.toast.timer = setTimeout(() => { toast.hidden = true; }, 3200);
  };

  S.errorText = (error) => {
    if (error?.code === "permission-denied") return t("errors.permission");
    if (error?.code === "unavailable") return t("errors.offline");
    return t("errors.generic", { message: error?.message || error });
  };

  // ---------- 對話框 ----------

  S.openDialog = (title, body) => {
    const dialog = document.querySelector("#dialog");
    document.querySelector("#dialog-title").textContent = title;
    const holder = document.querySelector("#dialog-body");
    holder.replaceChildren(body);
    dialog.hidden = false;
    document.body.classList.add("modal-open");
  };
  S.closeDialog = () => {
    document.querySelector("#dialog").hidden = true;
    document.body.classList.remove("modal-open");
  };
  S.confirm = (title, message, okLabel = t("common.confirm")) => new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      S.closeDialog();
      resolve(value);
    };
    S.openDialog(title, h("div", { class: "form" },
      h("p", { class: "dialog-text" }, message),
      h("div", { class: "form-actions" },
        h("button", { class: "primary-button", type: "button", onclick: () => finish(true) }, okLabel),
        h("button", { class: "ghost-button", type: "button", onclick: () => finish(false) }, t("common.cancel"))
      )
    ));
    S.confirm.cancel = () => finish(false);
  });

  for (const backdrop of document.querySelectorAll(".modal-backdrop")) {
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop || event.target.closest("[data-close-modal]")) {
        backdrop.hidden = true;
        document.body.classList.remove("modal-open");
        if (backdrop.id === "dialog") S.confirm.cancel?.();
      }
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const backdrop of document.querySelectorAll(".modal-backdrop:not([hidden])")) backdrop.hidden = true;
    document.body.classList.remove("modal-open");
    S.confirm.cancel?.();
  });

  // ---------- 通知 ----------

  S.notify = (to, title, body = "", link = "") => S.db.collection("notifications").add({
    to, from: S.user.uid, title, body, link, read: false, createdAt: Date.now()
  }).catch((error) => console.warn("通知送不出去：", error));

  // ---------- 頁面切換 ----------

  const PAGES = ["home", "rules", "shop", "booking", "requests", "account", "notifications", "admin"];
  S.currentPage = () => {
    const name = location.hash.replace("#", "").split("/")[0];
    return PAGES.includes(name) ? name : "home";
  };

  function showPage() {
    let page = S.currentPage();
    if (page === "admin" && S.ready && !S.isAdmin) page = "home";
    for (const section of document.querySelectorAll("[data-page]")) section.hidden = section.dataset.page !== page;
    for (const link of document.querySelectorAll("[data-page-link]")) link.classList.toggle("active", link.dataset.pageLink === page);
    renderPage(page);
    window.scrollTo({ top: 0 });
  }

  function renderPage(page = S.currentPage()) {
    const loggedIn = Boolean(S.user);
    for (const gate of document.querySelectorAll(`#page-${page} [data-login-gate]`)) {
      gate.hidden = loggedIn;
      if (!loggedIn) gate.replaceChildren(
        h("p", {}, t("login.gateText")),
        h("button", { class: "primary-button", type: "button", onclick: S.openLogin }, t("nav.login"))
      );
    }
    for (const block of document.querySelectorAll(`#page-${page} [data-member-only]`)) block.hidden = !loggedIn;
    try {
      S.pages[page]?.render?.();
    } catch (error) {
      console.error(error);
    }
  }
  S.refresh = () => renderPage();

  window.addEventListener("hashchange", showPage);

  // ---------- 首頁、規則頁 ----------

  S.pages.home = {
    render() {
      const r = config.rules;
      document.querySelector("#plan-price").textContent = r.monthlyFee;
      document.querySelector("#plan-list").replaceChildren(...[
        t("home.plan1"), t("home.plan2", { months: r.minPaidMonths, fee: r.earlyExitFee }),
        t("home.plan3", { points: r.welcomePoints }), t("home.plan4", { grace: r.graceDays, points: r.onTimePoints }),
        t("home.plan5", { count: r.preloadSkins })
      ].map((text) => h("li", {}, text)));
      const cta = document.querySelector("#home-cta");
      cta.textContent = S.tenant?.status === "active" ? t("home.ctaBooking") : t("home.ctaApply");
      cta.href = S.tenant?.status === "active" ? "#booking" : "#account";
      renderAnnouncements(document.querySelector("#home-announcements"), true);
      document.querySelector("#home-steps").replaceChildren(
        ...["step1", "step2", "step3", "step4"].map((key) => h("li", {}, h("strong", {}, t(`home.${key}Title`)), h("span", {}, t(`home.${key}Text`))))
      );
    }
  };

  function renderAnnouncements(holder, limit) {
    const list = limit ? S.announcements.slice(0, 3) : S.announcements;
    if (!list.length) {
      holder.replaceChildren(h("p", { class: "empty" }, t("home.noAnnouncements")));
      return;
    }
    holder.replaceChildren(...list.map((item) => {
      const pending = item.effectiveAt && item.effectiveAt > Date.now();
      return h("article", { class: "card announcement" },
        h("div", { class: "card-head" },
          h("strong", {}, item.title),
          pending ? h("span", { class: "tag tag-warn" }, t("home.effectiveOn", { date: S.formatDate(item.effectiveAt) })) : h("span", { class: "muted small" }, S.formatDate(item.createdAt))
        ),
        h("p", { class: "pre" }, item.body)
      );
    }));
  }
  S.renderAnnouncements = renderAnnouncements;

  S.pages.rules = {
    render() {
      renderAnnouncements(document.querySelector("#rules-announcements"), false);
      const contract = window.SACC_CONTRACT;
      document.querySelector("#contract").replaceChildren(
        h("h2", {}, contract.title),
        h("p", { class: "muted" }, contract.intro),
        ...contract.sections.map((section) => h("section", {},
          h("h3", {}, section.title),
          section.items ? h("ol", {}, ...section.items.map((item) => h("li", {}, item))) : h("p", {}, section.text)
        ))
      );
    }
  };

  // ---------- 登入 ----------

  const loginModal = document.querySelector("#login-modal");
  const loginStatus = document.querySelector("#login-status");
  const setLoginStatus = (message, kind = "error") => {
    loginStatus.textContent = message;
    loginStatus.dataset.kind = kind;
  };

  S.openLogin = () => {
    if (!S.auth) {
      S.toast(t("errors.firebaseMissing"), "error");
      return;
    }
    setLoginStatus("");
    loginModal.hidden = false;
    document.body.classList.add("modal-open");
  };
  const closeLogin = () => {
    loginModal.hidden = true;
    document.body.classList.remove("modal-open");
  };

  const authMessages = {
    "auth/invalid-credential": "login.wrongPassword",
    "auth/invalid-login-credentials": "login.wrongPassword",
    "auth/wrong-password": "login.wrongPassword",
    "auth/invalid-email": "login.invalidEmail",
    "auth/too-many-requests": "login.tooMany",
    "auth/network-request-failed": "errors.offline",
    "auth/weak-password": "login.weakPassword",
    "auth/popup-closed-by-user": "login.cancelled",
    "auth/cancelled-popup-request": "login.cancelled",
    "auth/popup-blocked": "login.popupBlocked",
    "auth/unauthorized-domain": "login.unauthorizedDomain",
    "auth/operation-not-allowed": "login.providerDisabled"
  };
  const authError = (error) => authMessages[error.code] ? t(authMessages[error.code]) : t("errors.generic", { message: `${error.code || ""} ${error.message}` });

  document.querySelector("#account-button").addEventListener("click", () => {
    if (S.user) location.hash = "#account";
    else S.openLogin();
  });

  document.querySelector("#google-login").addEventListener("click", async () => {
    setLoginStatus(t("login.working"), "info");
    try {
      const provider = new window.firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await S.auth.signInWithPopup(provider);
      closeLogin();
    } catch (error) {
      setLoginStatus(authError(error));
    }
  });

  // Email 登入：帳號不存在就直接註冊（跟 ELOSKIN2 一樣）
  document.querySelector("#email-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = document.querySelector("#login-email").value.trim();
    const password = document.querySelector("#login-password").value;
    setLoginStatus(t("login.working"), "info");
    try {
      try {
        await S.auth.signInWithEmailAndPassword(email, password);
      } catch (error) {
        if (!["auth/invalid-credential", "auth/invalid-login-credentials", "auth/user-not-found"].includes(error.code)) throw error;
        try {
          await S.auth.createUserWithEmailAndPassword(email, password);
        } catch (createError) {
          if (createError.code === "auth/email-already-in-use") throw error;
          throw createError;
        }
      }
      closeLogin();
    } catch (error) {
      setLoginStatus(authError(error));
    }
  });

  document.querySelector("#password-reset").addEventListener("click", async () => {
    const email = document.querySelector("#login-email").value.trim();
    if (!email) {
      setLoginStatus(t("login.resetNeedEmail"));
      return;
    }
    try {
      await S.auth.sendPasswordResetEmail(email);
      setLoginStatus(t("login.resetSent"), "success");
    } catch (error) {
      setLoginStatus(authError(error));
    }
  });

  // ---------- 即時資料 ----------

  let unsubs = [];
  const stopListeners = () => {
    unsubs.forEach((stop) => stop());
    unsubs = [];
  };

  function listen(query, onData) {
    unsubs.push(query.onSnapshot(onData, (error) => console.warn("讀取失敗：", error)));
  }

  function mergeNotifications(source, snapshot) {
    S.notificationSources = S.notificationSources || {};
    S.notificationSources[source] = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    S.notifications = Object.values(S.notificationSources).flat().sort((a, b) => b.createdAt - a.createdAt);
    const unread = S.notifications.filter((item) => !item.read).length;
    const badge = document.querySelector("#notify-count");
    badge.textContent = unread > 99 ? "99+" : unread;
    badge.hidden = unread === 0;
    S.refresh();
  }

  async function onUser(user) {
    stopListeners();
    S.user = user;
    S.profile = null;
    S.tenant = null;
    S.points = 0;
    S.notifications = [];
    S.notificationSources = {};
    S.isAdmin = Boolean(user && user.emailVerified && config.adminEmails.includes(user.email));

    document.querySelector("#account-button").textContent = user ? t("nav.account") : t("nav.login");
    document.querySelector("#points-chip").hidden = !user;
    document.querySelector("#notify-button").hidden = !user;
    for (const node of document.querySelectorAll("[data-admin-only]")) node.hidden = !S.isAdmin;

    if (user) {
      const uid = user.uid;
      const profileRef = S.db.collection("users").doc(uid);
      try {
        const snapshot = await profileRef.get();
        if (!snapshot.exists) {
          const profile = {
            displayName: (user.displayName || user.email.split("@")[0]).slice(0, 30),
            email: user.email || "",
            createdAt: Date.now(),
            updatedAt: Date.now()
          };
          await profileRef.set(profile);
          S.profile = profile;
        } else {
          S.profile = snapshot.data();
        }
      } catch (error) {
        console.warn("讀不到個人資料：", error);
      }
      listen(profileRef, (doc) => { S.profile = doc.data() || S.profile; S.refresh(); });
      listen(S.db.collection("tenants").doc(uid), (doc) => { S.tenant = doc.exists ? doc.data() : null; S.refresh(); });
      listen(S.db.collection("points").doc(uid), (doc) => {
        S.points = doc.data()?.balance || 0;
        document.querySelector("#points-chip-value").textContent = S.points.toLocaleString();
        S.refresh();
      });
      listen(S.db.collection("notifications").where("to", "==", uid), (snap) => mergeNotifications("me", snap));
      if (S.isAdmin) listen(S.db.collection("notifications").where("to", "==", "admin"), (snap) => mergeNotifications("admin", snap));
    }
    S.ready = true;
    window.dispatchEvent(new Event("sacc:user"));
    showPage();
  }

  // ---------- 啟動 ----------

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`載入失敗：${src}`));
      document.head.append(script);
    });
  }

  async function start() {
    document.querySelector("#footer-version").textContent = `ShareACC ${config.version}`;
    const fb = config.firebase;
    if (!fb.apiKey || !fb.projectId) {
      S.ready = true;
      showPage();
      S.toast(t("errors.firebaseMissing"), "error");
      return;
    }
    try {
      const version = "10.14.1";
      await loadScript(`https://www.gstatic.com/firebasejs/${version}/firebase-app-compat.js`);
      await loadScript(`https://www.gstatic.com/firebasejs/${version}/firebase-auth-compat.js`);
      await loadScript(`https://www.gstatic.com/firebasejs/${version}/firebase-firestore-compat.js`);
      const firebase = window.firebase;
      if (!firebase.apps.length) firebase.initializeApp(fb);
      S.auth = firebase.auth();
      S.db = firebase.firestore();
      await S.auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
      S.db.collection("announcements").orderBy("createdAt", "desc").limit(30).onSnapshot((snap) => {
        S.announcements = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        S.refresh();
      }, (error) => console.warn("公告讀取失敗：", error));
      S.auth.onAuthStateChanged(onUser);
    } catch (error) {
      S.ready = true;
      showPage();
      S.toast(t("errors.generic", { message: error.message }), "error");
    }
  }

  // 等其他頁面模組（account.js、shop.js…）都載入後再開始
  window.addEventListener("DOMContentLoaded", () => {
    showPage();
    start();
  });
})();
