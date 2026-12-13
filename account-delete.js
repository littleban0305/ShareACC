// ShareACC v2.8.41「設定」頁：刪除我的帳號
//   按兩下確認後寫 accountDeletions/{uid}，網站小助理刪掉登入帳號和所有資料，刪完自動登出。
//   還在租或有沒繳的帳單不能刪（請找管理員）；管理員帳號看不到這張卡。
//   小助理沒上線的話申請會先排隊，20 秒後先幫他登出，小助理上線就會刪。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const WAIT_MS = 20000;

  const card = $("#account-delete-card");
  const button = $("#account-delete-button");
  const status = $("#account-delete-status");
  if (!card || !button || !status) return;

  let user = null;
  let stopWatch = null;
  let deletion = null;
  let sent = false;
  let waitTimer = 0;
  let confirmTimer = 0;

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);

  function setStatus(message, kind = "") {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function resetConfirm() {
    window.clearTimeout(confirmTimer);
    button.classList.remove("is-confirming");
  }

  function render() {
    resetConfirm();
    button.disabled = false;
    if (deletion && deletion.status !== "blocked") {
      button.hidden = true;
      setStatus(text("accountDelete.pending"), "info");
      return;
    }
    button.hidden = false;
    button.textContent = text(deletion ? "accountDelete.retry" : "accountDelete.button");
    if (deletion?.status === "blocked") setStatus(text("accountDelete.blocked", { message: deletion.message || "" }), "error");
    else setStatus("");
  }

  async function signOutDeleted(message) {
    window.clearTimeout(waitTimer);
    sent = false;
    toast(message);
    try {
      await window.firebase?.auth?.().signOut();
    } catch (error) {
      console.warn("Sign out after delete failed:", error);
    }
  }

  function watch(uid) {
    stopWatch?.();
    stopWatch = db().collection("accountDeletions").doc(uid).onSnapshot((snapshot) => {
      const data = snapshot.exists ? snapshot.data() : null;
      if (!data && deletion && sent) {
        // 申請被小助理刪掉了 = 已經刪完
        deletion = null;
        signOutDeleted(text("accountDelete.done"));
        return;
      }
      deletion = data ? { status: String(data.status || ""), message: String(data.message || "") } : null;
      if (deletion?.status === "blocked") {
        sent = false;
        window.clearTimeout(waitTimer);
      }
      render();
    }, (error) => console.warn("accountDeletions unavailable:", error));
  }

  button.addEventListener("click", async () => {
    if (!user || !db()) return;
    const check = window.eloBills?.selfDeleteCheck?.() ?? "";
    if (check) {
      resetConfirm();
      button.textContent = text(deletion ? "accountDelete.retry" : "accountDelete.button");
      setStatus(text(check === "loading" ? "accountDelete.loading" : "accountDelete.renting"), "error");
      return;
    }
    if (!button.classList.contains("is-confirming")) {
      const label = button.textContent;
      button.classList.add("is-confirming");
      button.textContent = text("accountDelete.confirm");
      confirmTimer = window.setTimeout(() => {
        button.classList.remove("is-confirming");
        button.textContent = label;
      }, 4000);
      return;
    }
    resetConfirm();
    button.disabled = true;
    setStatus(text("accountDelete.sending"), "info");
    try {
      const now = Date.now();
      const name = String(window.eloUserProfile?.displayName || "").slice(0, 30);
      sent = true;
      await db().collection("accountDeletions").doc(user.uid).set({ uid: user.uid, by: "self", name, status: "pending", message: "", createdAt: now, updatedAt: now });
      window.clearTimeout(waitTimer);
      waitTimer = window.setTimeout(() => {
        if (sent && deletion && deletion.status !== "blocked") signOutDeleted(text("accountDelete.queued"));
      }, WAIT_MS);
    } catch (error) {
      sent = false;
      button.disabled = false;
      button.textContent = text(deletion ? "accountDelete.retry" : "accountDelete.button");
      setStatus(error.code === "permission-denied" ? text("accountDelete.denied") : text("accountDelete.error", { message: error.message }), "error");
    }
  });

  window.addEventListener("eloauthchange", (event) => {
    const detail = event.detail || {};
    const next = detail.user && !detail.isAdmin ? detail.user : null;
    if (next?.uid === user?.uid) return;
    stopWatch?.();
    stopWatch = null;
    window.clearTimeout(waitTimer);
    user = next;
    deletion = null;
    sent = false;
    card.hidden = !user;
    render();
    if (user && db()) watch(user.uid);
  });
  window.addEventListener("elofirebaseready", () => {
    if (user && db() && !stopWatch) watch(user.uid);
  });
})();
