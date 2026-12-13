// ShareACC v2.8.5 只有租戶能用的功能
// 網站主要是租帳號，所以加入購物車、下單、儲值（含 CS2 皮膚儲值）、賣回、申請鎖定都要「開始租借帳號」之後才能用。
// 首頁、商店照樣可以逛。管理員不受影響。Firestore 規則也有擋，這裡只是先擋下來、說明原因。
// 「租戶」＝ rentals/{uid} 有租借帳號的 SteamID64（管理員指派帳號後由 locks.js 同步；租約結束會清空），跟規則判斷一樣。
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const NOTICE_MS = 6000;
  let noticeTimer = 0;

  // ok：可以用；guest：沒登入；loading：還在讀租借資料；setup：是租戶但管理員還沒設定好帳號；none：不是租戶
  function status() {
    if (window.eloIsAdmin) return "ok";
    if (!window.eloAuthUser) return "guest";
    const rental = window.eloBills?.rentalAccount ? window.eloBills.rentalAccount() : { tenant: false };
    if (!rental) return "loading";
    if (rental.tenant) return "ok";
    return window.eloBills?.isTenant?.() ? "setup" : "none";
  }

  function allowed() {
    return status() === "ok";
  }

  function messageKey(current = status()) {
    if (current === "loading") return "tenantGate.loading";
    if (current === "setup") return "tenantGate.setup";
    return "tenantGate.message";
  }

  function goRental() {
    hideNotice();
    // 租借分頁：不是租戶會自動換到「申請租借」
    history.pushState(null, "", "#rules");
    window.eloApp?.navigateTo?.("rules");
  }

  // 畫面下方的小提示（有「去租借」按鈕），不是彈出視窗
  const notice = document.createElement("div");
  notice.className = "tenant-gate-notice";
  notice.id = "tenant-gate-notice";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  notice.hidden = true;
  const noticeText = document.createElement("span");
  const noticeButton = document.createElement("button");
  noticeButton.type = "button";
  noticeButton.className = "admin-primary-button";
  noticeButton.addEventListener("click", goRental);
  notice.append(noticeText, noticeButton);
  document.body.append(notice);

  function hideNotice() {
    window.clearTimeout(noticeTimer);
    notice.hidden = true;
  }

  // 擋下來：可以用就回傳 true；不行就顯示提示並回傳 false
  function check() {
    const current = status();
    if (current === "ok") return true;
    noticeText.textContent = text(messageKey(current));
    noticeButton.textContent = text("tenantGate.go");
    noticeButton.hidden = current === "loading" || current === "setup";
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(hideNotice, NOTICE_MS);
    return false;
  }

  // 頁面上的區塊：data-tenant-only 只給租戶看，data-tenant-gate 是給其他人看的說明（登入的人才顯示）
  function render() {
    const current = status();
    const ok = current === "ok";
    document.querySelectorAll("[data-tenant-only]").forEach((element) => { element.hidden = !ok; });
    document.querySelectorAll("[data-tenant-gate]").forEach((element) => {
      element.hidden = ok || current === "guest";
      const message = element.querySelector("[data-tenant-gate-text]");
      if (message) message.textContent = text(messageKey(current));
      const button = element.querySelector("[data-tenant-gate-go]");
      if (button) button.hidden = current === "loading" || current === "setup";
    });
    if (ok) hideNotice();
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-tenant-gate-go]")) goRental();
  });
  ["eloauthchange", "elomyrentalchange", "elorentalstatus"].forEach((name) => window.addEventListener(name, render));
  window.eloTenantGate = { allowed, check, status, render };
  render();
})();
