// ShareACC v2.6 申請租借（導覽列「租借」，不是租戶的人看到的頁面）
//   不是租戶的人打開「租借」只看到這頁：一個「申請租借」按鈕和一行說明，看不到規則、帳單、方案。
//   按下去寫 rentalApplications/{uid}（不用填 ID，用登入的帳號），並通知管理員；送出後可以撤回。
//   管理員同意（選方案、指派帳號）後就變成租戶，這頁會自動換成規則／帳單／方案。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);

  let currentUser = null;
  let stop = null;
  let application = null;
  let loaded = false;

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);

  function dateLabel(ms) {
    return new Date(Number(ms) || Date.now()).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric" });
  }

  function render() {
    const button = $("#apply-button");
    const info = $("#apply-text");
    if (!currentUser) {
      info.textContent = text("apply.guest");
      button.textContent = text("nav.account");
      button.dataset.action = "login";
      button.hidden = false;
      return;
    }
    if (!loaded || window.eloBills?.isTenant?.() === null) {
      info.textContent = text("apply.loading");
      button.hidden = true;
      return;
    }
    button.hidden = false;
    if (application) {
      info.textContent = text("apply.pending", { date: dateLabel(application.appliedAt) });
      button.textContent = text("apply.withdraw");
      button.dataset.action = "withdraw";
    } else {
      info.textContent = text("apply.hint");
      button.textContent = text("apply.button");
      button.dataset.action = "apply";
    }
  }

  $("#apply-button").addEventListener("click", async () => {
    const button = $("#apply-button");
    const action = button.dataset.action;
    if (action === "login") {
      $("#profile-shortcut")?.click();
      return;
    }
    if (!currentUser || !db()) return;
    const status = $("#apply-status");
    status.textContent = "";
    button.disabled = true;
    try {
      const reference = db().collection("rentalApplications").doc(currentUser.uid);
      if (action === "apply") {
        await reference.set({ uid: currentUser.uid, appliedAt: Date.now() });
        const name = window.eloUserProfile?.displayName || currentUser.displayName || "";
        await window.eloOrders?.notify?.("admin", text("apply.notifyAdminTitle"), text("apply.notifyAdminBody", { name }), "#admin", `${currentUser.uid}_application`)
          .catch((error) => console.warn("Application notice failed:", error));
        toast(text("apply.sent"));
      } else if (action === "withdraw") {
        await reference.delete();
        toast(text("apply.withdrawn"));
      }
    } catch (error) {
      status.dataset.kind = "error";
      status.textContent = text("apply.error", { message: error.message });
    } finally {
      button.disabled = false;
      render();
    }
  });

  function listen() {
    if (stop) stop();
    stop = null;
    application = null;
    loaded = false;
    render();
    if (!currentUser || !db()) return;
    stop = db().collection("rentalApplications").doc(currentUser.uid).onSnapshot((snapshot) => {
      application = snapshot.exists ? snapshot.data() : null;
      loaded = true;
      render();
    }, (error) => {
      console.warn("Rental application unavailable:", error);
      loaded = true;
      render();
    });
  }

  window.addEventListener("eloauthchange", (event) => {
    const nextUser = event.detail?.user || null;
    const changed = nextUser?.uid !== currentUser?.uid;
    currentUser = nextUser;
    if (changed) listen();
  });
  window.addEventListener("elofirebaseready", () => { if (currentUser) listen(); });
  window.addEventListener("elorentalstatus", render);
  render();
})();
