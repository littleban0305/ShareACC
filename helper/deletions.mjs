// ShareACC 網站小助理：永久刪除帳號（v2.8.41）
// 網站只寫一份申請 accountDeletions/{uid}（管理員在「管理 → 使用者」按、或使用者在「設定」刪自己），
// 真正的刪除由小助理用服務帳戶做，因為網頁沒有權限刪登入帳號，也不該讓網頁能刪別人的資料：
//   1. 檢查：管理員帳號不能刪；使用者自己刪的話，還在租借就不行；有處理中的訂單／賣回就先不刪（免得交易做到一半）
//   2. 刪 Firebase 登入帳號
//   3. 刪他在網站上的所有資料（點數、點數紀錄、訂單、賣回、帳單、租借、申請、通知、收藏、個人資料、物品欄…）
//      他鎖定的物品改回「可鎖定」，收藏數扣回去
//   4. 刪掉申請本身；使用者自己刪的會通知管理員
// 不能刪的時候把申請改成 blocked + 原因，網站會顯示，處理好再按一次就會重試。

export const ADMIN_EMAIL = "littleban0305@gmail.com";

// 用 uid 當文件 id 的集合
const DOCS_BY_ID = [
  "wallets", "userMeta", "userProfiles", "userInventories", "inventoryRequests", "accountLinks",
  "rentals", "cancelRequests", "rentalApplications", "planRequests", "welcomeSeen", "disabledUsers",
  "watchSettings", "watchStates"
];

// 文件裡有 uid 欄位的集合
const DOCS_BY_UID = [
  "orders", "sellBacks", "walletTransactions", "bills", "pointRewards", "lockRequests", "violations", "topups", "steamLinks"
];

const OPEN_STATUSES = new Set(["pending", "processing"]);

export function taipeiMonth(ms) {
  return new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

// 還在租：沒有結束月份，或結束月份還沒過完
export function rentalActive(rental, ms) {
  if (!rental) return false;
  const end = String(rental.endMonth || "");
  return !end || end >= taipeiMonth(ms);
}

export function createDeletions({ db, auth, log = () => {}, now = () => Date.now() }) {
  async function byUid(collection, field, uid) {
    return (await db.collection(collection).where(field, "==", uid).get()).docs;
  }

  async function blockReason(uid, request) {
    let user = null;
    try {
      user = await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
    if (String(user?.email || "").toLowerCase() === ADMIN_EMAIL) return "管理員帳號不能刪除";
    if (request.by === "self") {
      const rental = await db.collection("rentals").doc(uid).get();
      if (rental.exists && rentalActive(rental.data(), now())) return "還在租借中，請先找管理員結束租借";
    }
    for (const collection of ["orders", "sellBacks"]) {
      const open = (await byUid(collection, "uid", uid)).some((document) => OPEN_STATUSES.has(document.data().status));
      if (open) return "還有處理中的訂單或賣回，等它完成或先取消再刪";
    }
    return "";
  }

  async function deleteData(uid) {
    let count = 0;
    const remove = async (reference) => {
      await reference.delete();
      count += 1;
    };
    for (const collection of DOCS_BY_ID) {
      const reference = db.collection(collection).doc(uid);
      if ((await reference.get()).exists) await remove(reference);
    }
    for (const collection of DOCS_BY_UID) {
      for (const document of await byUid(collection, "uid", uid)) {
        if (collection === "topups") {
          const attachments = await document.ref.collection("attachments").get();
          for (const attachment of attachments.docs) await remove(attachment.ref);
        }
        await remove(document.ref);
      }
    }
    for (const field of ["to", "from"]) {
      for (const document of await byUid("notifications", field, uid)) await remove(document.ref);
    }
    // 他鎖定的物品改回可以給別人鎖定
    for (const document of await byUid("rentalItems", "lockedBy", uid)) {
      const update = { lockedBy: "", lockedAt: 0, updatedAt: now() };
      if (document.data().status === "locked") update.status = "ready";
      await document.ref.update(update);
    }
    // 收藏：每個有人收藏的商品看一下有沒有他，有就刪掉並把收藏數扣 1
    const counts = await db.collection("productFavoriteCounts").get();
    for (const counter of counts.docs) {
      const voter = db.collection("productFavorites").doc(counter.id).collection("voters").doc(uid);
      await db.runTransaction(async (tx) => {
        const vote = await tx.get(voter);
        if (!vote.exists) return;
        const current = await tx.get(counter.ref);
        tx.delete(voter);
        tx.update(counter.ref, { count: Math.max(0, (Number(current.data()?.count) || 0) - 1) });
        count += 1;
      });
    }
    return count;
  }

  async function processDeletion(uid) {
    const reference = db.collection("accountDeletions").doc(uid);
    const claimed = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(reference);
      if (!snapshot.exists || snapshot.data().status !== "pending") return null;
      tx.update(reference, { status: "processing", message: "", updatedAt: now() });
      return snapshot.data();
    });
    if (!claimed) return "skipped";
    const name = String(claimed.name || "").slice(0, 30) || uid.slice(-6);
    try {
      const reason = await blockReason(uid, claimed);
      if (reason) {
        await reference.update({ status: "blocked", message: reason, updatedAt: now() });
        log(`沒有刪除 ${name}：${reason}`);
        return "blocked";
      }
      try {
        await auth.deleteUser(uid);
      } catch (error) {
        if (error?.code !== "auth/user-not-found") throw error;
      }
      const removed = await deleteData(uid);
      await reference.delete();
      if (claimed.by === "self") {
        await db.collection("notifications").add({
          to: "admin",
          from: "bot",
          title: "有人刪除了自己的帳號",
          body: `${name} 刪除了自己的帳號，資料都已經清掉了。`.slice(0, 300),
          link: "#admin",
          orderId: "",
          read: false,
          createdAt: now()
        }).catch((error) => log("通知寫入失敗：", error.message));
      }
      log(`已刪除 ${name} 的帳號（${removed} 份資料）`);
      return "done";
    } catch (error) {
      log(`刪除 ${name} 失敗：`, error.message);
      await reference.update({ status: "blocked", message: `刪除失敗：${String(error.message).slice(0, 150)}`, updatedAt: now() }).catch(() => {});
      return "error";
    }
  }

  return { processDeletion, deleteData, blockReason };
}

export function startDeletions({ db, auth, log = () => {}, onWatchError }) {
  const { processDeletion } = createDeletions({ db, auth, log });
  let chain = Promise.resolve();
  const queued = new Set();
  db.collection("accountDeletions").where("status", "==", "pending").onSnapshot((snapshot) => {
    snapshot.docs.forEach((document) => {
      if (queued.has(document.id)) return;
      queued.add(document.id);
      chain = chain.then(() => processDeletion(document.id)).catch((error) => log("刪除帳號出錯：", error.message))
        .finally(() => queued.delete(document.id));
    });
  }, (error) => {
    log("監聽刪除帳號申請失敗：", error.message);
    onWatchError?.(error);
  });
}
