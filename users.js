// ShareACC v2.5 管理頁「使用者」分頁：全站帳號
//   每位使用者：頭像、名稱、點數、身分（管理員／租戶／VIP／已撤銷）、加入時間
//   點開：調整點數（要寫原因，記進點數紀錄並通知對方）、撤銷帳號／恢復帳號
// 撤銷只是停用（disabledUsers/{uid}），資料都留著，按「恢復帳號」就能再用。
// v2.8.41 永久刪除帳號：寫 accountDeletions/{uid}，網站小助理刪登入帳號和所有資料，刪完這個人就從清單消失。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);

  let isAdmin = false;
  let adminVerified = false;
  let listeners = [];
  let profiles = new Map();
  let profilePhotos = new Map();
  let metas = new Map();
  let wallets = new Map();
  let disabled = new Map();
  let deletions = new Map();
  let loadError = false;
  let openUid = "";
  let renderQueued = false;
  const confirmTimers = new WeakMap();

  const db = () => window.eloFirebaseDb || null;
  const canAdmin = () => isAdmin && adminVerified && Boolean(db());

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function formatDate(ms) {
    return new Date(ms).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "numeric", day: "numeric" });
  }

  function rentalOf(uid) {
    return (window.eloBills?.adminRentals?.() || []).find((rental) => rental.uid === uid) || null;
  }

  function tenantInfo(uid) {
    const rental = rentalOf(uid);
    const month = window.eloBills?.currentMonth?.() || "";
    if (!rental || (rental.endMonth && rental.endMonth < month)) return { tenant: false, vip: false };
    return { tenant: true, vip: window.eloBills?.planOf?.(rental, month) === "vip" };
  }

  function users() {
    const ids = new Set([...profiles.keys(), ...metas.keys(), ...wallets.keys(), ...disabled.keys()]);
    return [...ids].map((uid) => {
      const meta = metas.get(uid) || {};
      return {
        uid,
        name: profiles.get(uid) || "",
        photoURL: [profilePhotos.get(uid), meta.photoURL].find((url) => /^https:\/\//.test(url || "")) || "",
        createdAt: Number(meta.createdAt) || 0,
        isAdmin: uid === window.eloAuthUser?.uid,
        points: wallets.get(uid) ?? 0,
        disabled: disabled.get(uid) || null,
        deletion: deletions.get(uid) || null,
        ...tenantInfo(uid)
      };
    }).sort((a, b) => (b.tenant - a.tenant) || (b.createdAt - a.createdAt) || a.name.localeCompare(b.name));
  }

  function avatar(user) {
    const wrap = element("span", "user-avatar");
    const initial = element("span", "user-avatar-initial", (user.name || "?").trim().slice(0, 1).toUpperCase());
    wrap.append(initial);
    if (user.photoURL) {
      const image = element("img");
      image.alt = "";
      image.referrerPolicy = "no-referrer";
      image.src = user.photoURL;
      image.addEventListener("error", () => image.remove());
      wrap.append(image);
    }
    return wrap;
  }

  function tag(label, kind) {
    return element("span", `user-tag user-tag-${kind}`, label);
  }

  function setStatus(node, message, kind = "") {
    node.textContent = message;
    node.dataset.kind = kind;
  }

  function buildDetail(user) {
    const detail = element("div", "user-detail");

    const adjust = element("form", "user-adjust");
    adjust.dataset.uid = user.uid;
    const label = element("span", "user-detail-label", text("users.adjustLabel"));
    const amount = element("input", "order-admin-note-input user-adjust-amount");
    amount.type = "text";
    amount.inputMode = "numeric";
    amount.placeholder = text("users.adjustPlaceholder");
    amount.setAttribute("aria-label", text("users.adjustLabel"));
    const reason = element("input", "order-admin-note-input user-adjust-reason");
    reason.type = "text";
    reason.maxLength = 100;
    reason.placeholder = text("users.reasonPlaceholder");
    reason.setAttribute("aria-label", text("users.reasonPlaceholder"));
    const submit = element("button", "admin-primary-button", text("users.adjustSubmit"));
    submit.type = "submit";
    const status = element("span", "order-action-status user-adjust-status");
    status.setAttribute("role", "status");
    adjust.append(label, amount, reason, submit, status);
    detail.append(adjust);

    const access = element("div", "user-access");
    if (user.isAdmin) {
      access.append(element("span", "user-detail-note", text("users.selfNote")));
    } else if (user.disabled) {
      if (user.disabled.reason) access.append(element("span", "user-detail-note", text("users.disabledReason", { reason: user.disabled.reason })));
      const restore = element("button", "admin-ghost-button", text("users.restore"));
      restore.type = "button";
      restore.dataset.action = "restore";
      restore.dataset.uid = user.uid;
      access.append(restore);
    } else {
      const disableReason = element("input", "order-admin-note-input user-disable-reason");
      disableReason.type = "text";
      disableReason.maxLength = 200;
      disableReason.placeholder = text("users.disableReasonPlaceholder");
      disableReason.setAttribute("aria-label", text("users.disableReasonPlaceholder"));
      const disable = element("button", "admin-ghost-button user-disable", text("users.disable"));
      disable.type = "button";
      disable.dataset.action = "disable";
      disable.dataset.uid = user.uid;
      access.append(disableReason, disable);
    }
    const accessStatus = element("span", "order-action-status user-access-status");
    accessStatus.setAttribute("role", "status");
    access.append(accessStatus);
    detail.append(access);
    if (!user.isAdmin) detail.append(buildRemove(user));
    return detail;
  }

  // 永久刪除：送出後等小助理處理；被擋下（例如有處理中的訂單）會顯示原因，可以再按一次
  function buildRemove(user) {
    const box = element("div", "user-access user-remove");
    const deletion = user.deletion;
    if (deletion && deletion.status !== "blocked") {
      box.append(element("span", "user-detail-note", text("users.removePending")));
      return box;
    }
    if (deletion?.status === "blocked") {
      box.append(element("span", "user-detail-note user-remove-blocked", text("users.removeBlocked", { message: deletion.message || "" })));
    } else {
      box.append(element("span", "user-detail-note", text("users.removeNote")));
    }
    const remove = element("button", "admin-ghost-button user-disable user-remove-button", text(deletion ? "users.removeRetry" : "users.remove"));
    remove.type = "button";
    remove.dataset.action = "remove";
    remove.dataset.uid = user.uid;
    const status = element("span", "order-action-status user-remove-status");
    status.setAttribute("role", "status");
    box.append(remove, status);
    return box;
  }

  function buildRow(user) {
    const row = element("article", "user-row");
    row.dataset.uid = user.uid;
    row.classList.toggle("is-disabled", Boolean(user.disabled));
    const head = element("button", "user-head");
    head.type = "button";
    head.setAttribute("aria-expanded", String(openUid === user.uid));
    const info = element("span", "user-info");
    const name = element("strong", "user-name", user.name || text("users.unnamed"));
    const meta = window.eloMeta.make("span", "user-meta", [user.createdAt ? text("users.joined", { date: formatDate(user.createdAt) }) : text("users.joinedUnknown"), user.uid.slice(-6)]);
    info.append(name, meta);
    const tags = element("span", "user-tags");
    if (user.isAdmin) tags.append(tag(text("users.tagAdmin"), "admin"));
    if (user.tenant) tags.append(tag(text("users.tagTenant"), "tenant"));
    if (user.vip) tags.append(tag(text("users.tagVip"), "vip"));
    if (user.disabled) tags.append(tag(text("users.tagDisabled"), "disabled"));
    if (user.deletion && user.deletion.status !== "blocked") tags.append(tag(text("users.tagRemoving"), "disabled"));
    const points = element("span", "user-points", text("users.points", { points: user.points.toLocaleString() }));
    head.append(avatar(user), info, tags, points);
    row.append(head);
    if (openUid === user.uid) row.append(buildDetail(user));
    return row;
  }

  function editingInside(container) {
    const active = document.activeElement;
    return Boolean(active && container.contains(active) && active.matches("input, textarea"));
  }

  function render() {
    renderQueued = false;
    const list = $("#users-list");
    if (!list || !canAdmin()) return;
    if (editingInside(list)) return;
    const all = users();
    const query = $("#users-search").value.trim().toLowerCase();
    const shown = all.filter((user) => !query || user.name.toLowerCase().includes(query) || user.uid.toLowerCase().includes(query));
    $("#users-count").textContent = text("users.count", { count: all.length });
    list.replaceChildren();
    if (loadError && !all.length) {
      list.append(element("p", "admin-empty", text("users.loadError")));
      return;
    }
    if (!shown.length) {
      list.append(element("p", "admin-empty", text(all.length ? "users.noMatch" : "users.empty")));
      return;
    }
    shown.forEach((user) => list.append(buildRow(user)));
  }

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    window.requestAnimationFrame(render);
  }

  $("#users-search").addEventListener("input", queueRender);

  $("#users-list").addEventListener("click", async (event) => {
    const head = event.target.closest(".user-head");
    if (head) {
      const uid = head.closest(".user-row").dataset.uid;
      openUid = openUid === uid ? "" : uid;
      document.activeElement?.blur?.();
      render();
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button || !canAdmin()) return;
    const uid = button.dataset.uid;
    const row = button.closest(".user-row");
    if (button.dataset.action === "remove") {
      if (!button.classList.contains("is-confirming")) {
        const label = button.textContent;
        button.classList.add("is-confirming");
        button.textContent = text("users.removeConfirm");
        confirmTimers.set(button, window.setTimeout(() => {
          button.classList.remove("is-confirming");
          button.textContent = label;
        }, 3000));
        return;
      }
      window.clearTimeout(confirmTimers.get(button));
      const removeStatus = row.querySelector(".user-remove-status");
      const user = users().find((item) => item.uid === uid);
      button.disabled = true;
      setStatus(removeStatus, text("users.removeSending"), "info");
      try {
        const now = Date.now();
        await db().collection("accountDeletions").doc(uid).set({
          uid, by: "admin", name: String(user?.name || "").slice(0, 30), status: "pending", message: "", createdAt: now, updatedAt: now
        });
        document.activeElement?.blur?.();
      } catch (error) {
        button.disabled = false;
        button.classList.remove("is-confirming");
        button.textContent = text("users.removeRetry");
        setStatus(removeStatus, text("users.actionError", { message: error.message }), "error");
      }
      return;
    }
    const status = row.querySelector(".user-access-status");
    if (button.dataset.action === "disable") {
      if (!button.classList.contains("is-confirming")) {
        button.classList.add("is-confirming");
        button.textContent = text("users.disableConfirm");
        confirmTimers.set(button, window.setTimeout(() => {
          button.classList.remove("is-confirming");
          button.textContent = text("users.disable");
        }, 3000));
        return;
      }
      window.clearTimeout(confirmTimers.get(button));
    }
    button.disabled = true;
    try {
      const reference = db().collection("disabledUsers").doc(uid);
      if (button.dataset.action === "disable") {
        const reason = row.querySelector(".user-disable-reason")?.value.trim().slice(0, 200) || "";
        await reference.set({ reason, disabledAt: Date.now() });
      } else {
        await reference.delete();
      }
      document.activeElement?.blur?.();
    } catch (error) {
      button.disabled = false;
      setStatus(status, text("users.actionError", { message: error.message }), "error");
    }
  });

  $("#users-list").addEventListener("submit", async (event) => {
    const form = event.target.closest(".user-adjust");
    if (!form) return;
    event.preventDefault();
    if (!canAdmin()) return;
    const uid = form.dataset.uid;
    const status = form.querySelector(".user-adjust-status");
    const amount = Number(form.querySelector(".user-adjust-amount").value.trim().replace(/^\+/, ""));
    const reason = form.querySelector(".user-adjust-reason").value.trim().slice(0, 100);
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 1000000) {
      setStatus(status, text("users.adjustInvalid"), "error");
      return;
    }
    if (!reason) {
      setStatus(status, text("users.reasonRequired"), "error");
      return;
    }
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    setStatus(status, text("users.adjusting"), "info");
    try {
      const walletReference = db().collection("wallets").doc(uid);
      const ledgerReference = db().collection("walletTransactions").doc();
      let balance = 0;
      await db().runTransaction(async (transaction) => {
        const wallet = await transaction.get(walletReference);
        const current = wallet.exists ? Number(wallet.data().balance) || 0 : 0;
        balance = current + amount;
        if (balance < 0) throw new Error(text("users.adjustNegative", { points: current.toLocaleString() }));
        const now = Date.now();
        transaction.set(walletReference, { balance, updatedAt: now });
        transaction.set(ledgerReference, {
          uid,
          amount,
          balanceAfter: balance,
          type: "adjust",
          refId: "",
          note: text("users.ledgerAdjust", { reason }).slice(0, 200),
          createdAt: now
        });
      });
      form.querySelector(".user-adjust-amount").value = "";
      form.querySelector(".user-adjust-reason").value = "";
      document.activeElement?.blur?.();
      setStatus(status, text("users.adjusted", { points: balance.toLocaleString() }), "success");
      try {
        await window.eloOrders?.notify?.(uid, text("users.notifyAdjustTitle"), text("users.notifyAdjustBody", {
          amount: `${amount > 0 ? "+" : ""}${amount.toLocaleString()}`, reason, points: balance.toLocaleString()
        }), "#wallet", "");
      } catch (error) {
        console.warn("Adjust notification failed:", error);
      }
    } catch (error) {
      setStatus(status, text("users.adjustError", { message: error.message }), "error");
    } finally {
      submit.disabled = false;
    }
  });

  window.addEventListener("eloadmindata", queueRender);
  window.addEventListener("elopagechange", (event) => {
    if (event.detail?.page === "admin") queueRender();
  });
  $("#admin-tab-users").addEventListener("click", queueRender);

  function stopListeners() {
    listeners.forEach((stop) => { if (typeof stop === "function") stop(); });
    listeners = [];
    profiles = new Map();
    profilePhotos = new Map();
    metas = new Map();
    wallets = new Map();
    disabled = new Map();
    deletions = new Map();
    loadError = false;
  }

  function watch(collection, apply) {
    listeners.push(db().collection(collection).onSnapshot((snapshot) => {
      apply(snapshot);
      queueRender();
    }, (error) => {
      console.warn(`${collection} unavailable:`, error);
      loadError = true;
      queueRender();
    }));
  }

  function startListeners() {
    stopListeners();
    if (!canAdmin()) return;
    watch("userProfiles", (snapshot) => {
      const next = new Map();
      const photos = new Map();
      snapshot.forEach((document) => {
        next.set(document.id, String(document.data().displayName || "").slice(0, 30));
        photos.set(document.id, String(document.data().photoURL || ""));
      });
      profiles = next;
      profilePhotos = photos;
    });
    watch("userMeta", (snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, document.data()));
      metas = next;
    });
    watch("wallets", (snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, Math.max(0, Number(document.data().balance) || 0)));
      wallets = next;
    });
    watch("disabledUsers", (snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, { reason: String(document.data().reason || ""), disabledAt: Number(document.data().disabledAt) || 0 }));
      disabled = next;
    });
    // 刪除申請讀不到（規則還沒發布）不影響其他功能，所以不用 watch() 的 loadError
    listeners.push(db().collection("accountDeletions").onSnapshot((snapshot) => {
      const next = new Map();
      snapshot.forEach((document) => next.set(document.id, { status: String(document.data().status || ""), message: String(document.data().message || "") }));
      deletions = next;
      queueRender();
    }, (error) => console.warn("accountDeletions unavailable:", error)));
  }

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const changed = Boolean(detail.isAdmin) !== isAdmin || Boolean(detail.emailVerified) !== adminVerified;
    isAdmin = Boolean(detail.isAdmin);
    adminVerified = Boolean(detail.emailVerified);
    if (changed) startListeners();
  });
  window.addEventListener("elofirebaseready", () => { if (isAdmin) startListeners(); });
})();
