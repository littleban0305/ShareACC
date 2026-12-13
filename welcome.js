// ShareACC v2.8.28 歡迎視窗：租借申請通過後，租戶第一次打開網站時跳一次
//   大標題「歡迎」→ 租的帳號頭像和名稱 →「帳號密碼請私訊甲方取得」（網站不存密碼）→ 領取首次租借 20 點 → 完成
// - 看過了沒記在 Firestore 的 welcomeSeen/{uid}（換手機、換瀏覽器也不會再跳），按「完成」才記
// - 領點：一次寫三筆（pointRewards/{uid}_welcome、錢包 +20、明細 walletTransactions/{uid}_welcome），
//   firestore.rules 檢查只有租戶能領、只能 +20、只能一次；送點紀錄跟管理員手動送的是同一筆，兩邊加起來也只會送一次
(() => {
  const text = window.eloText;
  const $ = (selector) => document.querySelector(selector);
  const WELCOME_POINTS = 20; // 跟 bills.js 的 WELCOME_REWARD、firestore.rules 一樣

  const modal = $("#welcome-modal");
  const claimButton = $("#welcome-claim");
  const status = $("#welcome-status");
  const db = () => window.eloFirebaseDb || null;
  let checkedUid = "";
  let checking = false;
  let claimed = false;

  function setStatus(message = "", kind = "") {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function renderClaim() {
    claimButton.textContent = claimed ? text("welcome.claimed") : text("welcome.claim", { points: WELCOME_POINTS });
    claimButton.disabled = claimed;
    claimButton.classList.toggle("is-claimed", claimed);
  }

  function renderAccount(account) {
    const name = account.name || text("accounts.defaultName");
    $("#welcome-name").textContent = name;
    const picture = $("#welcome-avatar");
    picture.replaceChildren();
    const initial = document.createElement("span");
    initial.className = "welcome-avatar-initial";
    initial.textContent = Array.from(name)[0] || "?";
    picture.append(initial);
    if (account.avatar) {
      const image = document.createElement("img");
      image.alt = "";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => image.remove());
      image.src = account.avatar;
      picture.append(image);
    }
  }

  async function maybeShow() {
    const user = window.eloAuthUser;
    if (!user || window.eloIsAdmin || !db()) return;
    const account = window.eloBills?.rentalAccount?.();
    if (!account?.tenant) return;
    if (checking || checkedUid === user.uid) {
      if (!modal.hidden) renderAccount(account);
      return;
    }
    checking = true;
    try {
      const seen = await db().collection("welcomeSeen").doc(user.uid).get();
      checkedUid = user.uid;
      if (seen.exists || window.eloAuthUser?.uid !== user.uid) return;
      const reward = await db().collection("pointRewards").doc(`${user.uid}_welcome`).get();
      claimed = reward.exists;
      renderAccount(window.eloBills.rentalAccount() || account);
      renderClaim();
      setStatus();
      modal.hidden = false;
    } catch (error) {
      console.warn("Welcome check failed:", error);
    } finally {
      checking = false;
    }
  }

  claimButton.addEventListener("click", async () => {
    const user = window.eloAuthUser;
    if (claimed || !user || !db()) return;
    claimButton.disabled = true;
    // v2.8.35：領取時不在下面顯示灰字，直接在按鈕上顯示，成功就變「已領取」；只有失敗才顯示錯誤
    claimButton.textContent = text("welcome.claiming");
    setStatus();
    const rewardReference = db().collection("pointRewards").doc(`${user.uid}_welcome`);
    const walletReference = db().collection("wallets").doc(user.uid);
    const entryReference = db().collection("walletTransactions").doc(`${user.uid}_welcome`);
    try {
      await db().runTransaction(async (transaction) => {
        const reward = await transaction.get(rewardReference);
        if (reward.exists) throw Object.assign(new Error("already"), { already: true });
        const wallet = await transaction.get(walletReference);
        const balance = (wallet.exists ? Number(wallet.data().balance) || 0 : 0) + WELCOME_POINTS;
        const now = Date.now();
        transaction.set(rewardReference, { uid: user.uid, kind: "welcome", month: "", amount: WELCOME_POINTS, createdAt: now });
        transaction.set(walletReference, { balance, updatedAt: now });
        transaction.set(entryReference, {
          uid: user.uid, amount: WELCOME_POINTS, balanceAfter: balance, type: "reward", refId: rewardReference.id,
          note: text("welcome.ledgerNote"), createdAt: now
        });
      });
      claimed = true;
      setStatus();
    } catch (error) {
      if (error.already) {
        claimed = true;
        setStatus();
      } else {
        setStatus(text("welcome.claimError", { message: error.message }), "error");
      }
    }
    renderClaim();
  });

  $("#welcome-done").addEventListener("click", async () => {
    modal.hidden = true;
    const user = window.eloAuthUser;
    if (!user || !db()) return;
    try {
      await db().collection("welcomeSeen").doc(user.uid).set({ seenAt: Date.now() });
    } catch (error) {
      console.warn("Welcome seen save failed:", error);
    }
  });

  window.addEventListener("eloauthchange", () => {
    if (window.eloAuthUser?.uid !== checkedUid) {
      checkedUid = "";
      modal.hidden = true;
    }
    maybeShow();
  });
  window.addEventListener("elomyrentalchange", maybeShow);
  maybeShow();
})();
