// ShareACC v2.6 申請租借（導覽列「租借」，不是租戶的人看到的頁面）
//   不是租戶的人打開「租借」只看到這頁：一個「申請租借」按鈕和一行說明，看不到規則、帳單、方案。
//   按下去寫 rentalApplications/{uid}（不用填 ID，用登入的帳號），並通知管理員；送出後可以撤回。
//   管理員同意（選方案、指派帳號）後就變成租戶，這頁會自動換成規則／帳單／方案。
// v2.8.3：申請前先在上面的方案卡片選標準或 VIP，選的方案跟申請一起送出（plan），通知管理員；
//   管理頁「租借申請」會預選這個方案，管理員還是可以改。送出後卡片鎖住，顯示申請的是哪個方案。
// v2.8.53：租約已經結束的人（方案頁「重新申請租借」）也用這頁再申請一次；還有沒繳清的帳單就不能申請。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);

  let currentUser = null;
  let stop = null;
  let application = null;
  let loaded = false;
  let picked = ""; // 還沒送出前選的方案：standard / vip

  const db = () => window.eloFirebaseDb || null;
  const toast = (message) => window.eloApp?.showToast(message);

  function dateLabel(ms) {
    return new Date(Number(ms) || Date.now()).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric" });
  }

  const PLANS = ["standard", "vip"];
  const planName = (plan) => window.eloBills?.planName?.(plan) || plan;

  // 方案卡片：還沒申請時可以點選；申請中鎖住，標出申請的方案
  function renderCards() {
    const locked = Boolean(application);
    const selected = locked ? (PLANS.includes(application.plan) ? application.plan : "") : picked;
    document.querySelectorAll("#apply-plans .plan-card").forEach((card) => {
      const on = card.dataset.plan === selected;
      card.classList.toggle("is-selected", on);
      card.classList.toggle("is-locked", locked);
      card.setAttribute("aria-checked", String(on));
      card.setAttribute("aria-disabled", String(locked));
      card.tabIndex = locked ? -1 : 0;
      const pick = card.querySelector(".plan-pick");
      if (pick) {
        pick.textContent = text(on ? (locked ? "apply.appliedPlan" : "apply.picked") : "apply.pick");
        pick.hidden = locked && !on;
      }
    });
  }

  function render() {
    renderCards();
    const button = $("#apply-button");
    const info = $("#apply-text");
    button.disabled = false;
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
    // v2.8.53：租約結束後再申請。管理員核准後又變成在租的租戶，就換回方案頁；還有沒繳清的帳單先不能申請
    const again = window.eloBills?.isTenant?.() === true ? window.eloBills?.reapplyState?.() : "";
    if (again === null) {
      info.textContent = "";
      button.hidden = true;
      if (!$("#page-apply")?.hidden) {
        history.replaceState(null, "", "#plan");
        window.eloApp?.navigateTo?.("plan", false);
      }
      return;
    }
    button.hidden = false;
    if (!application && again === "unpaid") {
      info.textContent = text("plan.reapplyUnpaid");
      button.hidden = true;
      return;
    }
    if (application) {
      info.textContent = text("apply.pending", {
        date: dateLabel(application.appliedAt), name: PLANS.includes(application.plan) ? planName(application.plan) : text("apply.button")
      });
      button.textContent = text("apply.withdraw");
      button.dataset.action = "withdraw";
    } else {
      info.textContent = "";
      button.textContent = picked ? text("apply.buttonPlan", { name: planName(picked) }) : text("apply.pickFirst");
      button.disabled = !picked;
      button.dataset.action = "apply";
    }
  }

  function pickCard(card) {
    if (!card || application || !PLANS.includes(card.dataset.plan)) return;
    picked = card.dataset.plan;
    render();
  }

  $("#apply-plans").addEventListener("click", (event) => pickCard(event.target.closest(".plan-card")));
  $("#apply-plans").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const card = event.target.closest(".plan-card");
    if (!card) return;
    event.preventDefault();
    pickCard(card);
  });
  window.addEventListener("eloapplyplans", renderCards);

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
    // v2.8.45：送出前先看規則，選「同意」才繼續
    let rulesAgreedAt = null;
    if (action === "apply") {
      if (!PLANS.includes(picked)) return;
      rulesAgreedAt = await window.eloModal?.rulesAgree?.();
      if (!rulesAgreedAt) return;
    }
    button.disabled = true;
    try {
      const reference = db().collection("rentalApplications").doc(currentUser.uid);
      if (action === "apply") {
        if (!PLANS.includes(picked)) return;
        const plan = picked;
        await reference.set({ uid: currentUser.uid, appliedAt: Date.now(), plan, rulesAgreedAt });
        const name = window.eloUserProfile?.displayName || currentUser.displayName || "";
        await window.eloOrders?.notify?.("admin", text("apply.notifyAdminTitle"), text("apply.notifyAdminBody", { name, plan: planName(plan) }), "#admin", `${currentUser.uid}_application`)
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
  window.addEventListener("elomyrentalchange", render);
  window.addEventListener("elomybillschange", render);
  window.addEventListener("elopagechange", (event) => { if (event.detail?.page === "apply") render(); });
  render();
})();
