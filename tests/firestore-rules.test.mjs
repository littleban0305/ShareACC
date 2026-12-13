// ShareACC Firestore 規則測試（v2.6.2，v2.8 加上鎖定物品，v2.8.1 加上租借帳號交易連結，v2.8.5 只有租戶能用，v2.8.7 第二次安全檢查）
// 用法：在另一個資料夾 npm i firebase-tools @firebase/rules-unit-testing firebase，把 firestore.rules 和這個檔案放一起，
// 再跑：npx firebase emulators:exec --only firestore --project demo-shareacc "node firestore-rules.test.mjs firestore.rules"
// （firebase.json 要設定 firestore 模擬器 port 8085）
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, addDoc, query, where, writeBatch } from "firebase/firestore";

const env = await initializeTestEnvironment({
  projectId: "demo-shareacc",
  firestore: { rules: readFileSync(process.argv[2] || "firestore.rules", "utf8"), host: "127.0.0.1", port: 8085 }
});

const ADMIN_EMAIL = "littleban0305@gmail.com";
const admin = () => env.authenticatedContext("adminUid", { email: ADMIN_EMAIL, email_verified: true }).firestore();
const fakeAdmin = () => env.authenticatedContext("evil", { email: ADMIN_EMAIL, email_verified: false }).firestore();
const steamFake = () => env.authenticatedContext("steam:1", { provider: "steam", steamId: "1" }).firestore();
const alice = () => env.authenticatedContext("alice", { email: "a@x.com", email_verified: true }).firestore();
const bob = () => env.authenticatedContext("bob", { email: "b@x.com", email_verified: true }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

const results = [];
async function check(name, expectOk, fn) {
  try {
    await (expectOk ? assertSucceeds(fn()) : assertFails(fn()));
    results.push(["PASS", name]);
  } catch (error) {
    results.push(["FAIL", name, String(error.message).slice(0, 200)]);
  }
}

const now = Date.now();
async function seed(extra) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "wallets/alice"), { balance: 50, updatedAt: now });
    await setDoc(doc(db, "wallets/bob"), { balance: 70, updatedAt: now });
    await setDoc(doc(db, "listings/L1"), { name: "AK", game: "CS2", category: "rifle", description: "", price: 20, stock: 3, tags: [], imageUrl: "", source: "steam", listed: true, createdAt: now });
    await setDoc(doc(db, "orders/bobOrder"), { type: "purchase", uid: "bob", status: "completed", items: [{ listingId: "L1", name: "AK", price: 20, quantity: 1, imageUrl: "" }], total: 20 });
    await setDoc(doc(db, "orders/alicePending"), { type: "purchase", uid: "alice", status: "pending", items: [{ listingId: "L1", name: "AK", price: 20, quantity: 1, imageUrl: "" }], total: 20, adminNote: "", updatedAt: now });
    await setDoc(doc(db, "orders/aliceDone"), { type: "purchase", uid: "alice", status: "completed", items: [{ listingId: "L1", name: "AK", price: 20, quantity: 1, imageUrl: "" }], total: 20 });
    await setDoc(doc(db, "bills/alice_2026-12"), { uid: "alice", month: "2026-12", amount: 100 });
    await setDoc(doc(db, "bills/bob_2026-12"), { uid: "bob", month: "2026-12", amount: 100 });
    await setDoc(doc(db, "rentals/alice"), { uid: "alice", name: "A", rent: 100, accountSteamId: "76561198591653291", accountTradeUrl: "" });
    await setDoc(doc(db, "userProfiles/bob"), { displayName: "Bob", tradeUrl: "" });
    await setDoc(doc(db, "topups/aliceTop"), { uid: "alice", status: "pending", creditedAmount: 0, adminNote: "", requestedAmount: 100 });
    await setDoc(doc(db, "violations/v1"), { uid: "bob", amount: 0, status: "open" });
    await setDoc(doc(db, "notifications/n1"), { to: "bob", from: "adminUid", title: "x", body: "", link: "", orderId: "", read: false, createdAt: now });
    await setDoc(doc(db, "sellBacks/aliceDone_0_0"), { uid: "alice", orderId: "aliceDone", itemIndex: 0, unit: 0, status: "cancelled", createdAt: now, updatedAt: now });
    if (extra) await extra(db);
  });
}

const item = (o = {}) => ({ listingId: "L1", name: "AK", price: 20, quantity: 1, imageUrl: "", ...o });
const order = (o = {}) => ({ type: "purchase", uid: "alice", buyerName: "A", tradeUrl: "", items: [item()], offerItems: [], total: 20, offerTotal: 0, note: "", adminNote: "", status: "pending", createdAt: now, updatedAt: now, ...o });

await seed();
// ----- 點數、帳單、獎勵 -----
await check("租戶不能改自己點數", false, () => setDoc(doc(alice(), "wallets/alice"), { balance: 99999, updatedAt: now }));
await check("租戶不能新增點數紀錄", false, () => addDoc(collection(alice(), "walletTransactions"), { uid: "alice", amount: 999, balanceAfter: 999, type: "adjust", refId: "", note: "", createdAt: now }));
await check("租戶不能自己送獎勵點", false, () => setDoc(doc(alice(), "pointRewards/alice_welcome"), { uid: "alice", kind: "welcome", month: "", amount: 50, createdAt: now }));
await check("租戶不能改帳單", false, () => updateDoc(doc(alice(), "bills/alice_2026-12"), { amount: 0 }));
await check("租戶不能自己建已收款帳單", false, () => setDoc(doc(alice(), "bills/alice_2027-01"), { uid: "alice", name: "A", month: "2027-01", rent: 0, lateDays: 0, lateFee: 0, amount: 0, onTime: true, reward: 1000, paidAt: now, paidDate: "2027-01-01", createdAt: now }));
await check("租戶不能刪帳單", false, () => deleteDoc(doc(alice(), "bills/alice_2026-12")));
await check("租戶不能改自己租約月租", false, () => updateDoc(doc(alice(), "rentals/alice"), { rent: 0 }));
await check("非租戶不能自己變租戶", false, () => setDoc(doc(bob(), "rentals/bob"), { uid: "bob", name: "B", startMonth: "2026-12", firstBillMonth: "2027-01", endMonth: "", rent: 0, sentNotices: [], createdAt: now, updatedAt: now }));
// ----- 看別人的資料 -----
await check("看不到別人點數", false, () => getDoc(doc(alice(), "wallets/bob")));
await check("看得到自己點數", true, () => getDoc(doc(alice(), "wallets/alice")));
await check("看不到別人帳單", false, () => getDoc(doc(alice(), "bills/bob_2026-12")));
await check("看不到別人訂單", false, () => getDoc(doc(alice(), "orders/bobOrder")));
await check("看不到別人個人資料", false, () => getDoc(doc(alice(), "userProfiles/bob")));
await check("不能改別人個人資料", false, () => setDoc(doc(alice(), "userProfiles/bob"), { displayName: "hack", tradeUrl: "" }));
await check("看不到別人通知", false, () => getDoc(doc(alice(), "notifications/n1")));
await check("看不到別人違規", false, () => getDoc(doc(alice(), "violations/v1")));
await check("不能自己新增違規紀錄", false, () => setDoc(doc(alice(), "violations/v2"), { uid: "bob", amount: 0, status: "open" }));
await check("不能冒名發通知給別人", false, () => addDoc(collection(alice(), "notifications"), { to: "bob", from: "alice", title: "x", body: "", link: "", orderId: "", read: false, createdAt: now }));
await check("沒登入看不到點數", false, () => getDoc(doc(anon(), "wallets/alice")));
// ----- 訂單 -----
await check("正常下單可以", true, () => setDoc(doc(alice(), "orders/o1"), order()));
await check("總價改成 0 不行", false, () => setDoc(doc(alice(), "orders/o2"), order({ total: 0 })));
await check("總價跟商品對不上不行", false, () => setDoc(doc(alice(), "orders/o3"), order({ items: [item(), item({ price: 25, quantity: 2 })], total: 20 })));
await check("兩項商品總價正確可以", true, () => setDoc(doc(alice(), "orders/o4"), order({ items: [item(), item({ price: 25, quantity: 2 })], total: 70 })));
await check("數量 0 不行", false, () => setDoc(doc(alice(), "orders/o5"), order({ items: [item({ quantity: 0 })], total: 0 })));
await check("數量負數不行", false, () => setDoc(doc(alice(), "orders/o6"), order({ items: [item({ quantity: -1 })], total: 0 })));
await check("價格小數（規則放行，小助理和管理頁會擋）", true, () => setDoc(doc(alice(), "orders/o7"), order({ items: [item({ price: 0.5, quantity: 2 })], total: 1 })));
await check("商品多塞欄位（規則放行，沒有程式會用到）", true, () => setDoc(doc(alice(), "orders/o8"), order({ items: [item({ refund: 999 })] })));
await check("10 項商品總價正確可以", true, () => setDoc(doc(alice(), "orders/o9"), order({ items: Array.from({ length: 10 }, () => item({ inspect: "steam://run/730/x" })), total: 200 })));
await check("負數數量抵銷總價不行", false, () => setDoc(doc(alice(), "orders/o13"), order({ items: [item(), item({ quantity: -1 })], total: 0 })));
await check("負數價格抵銷總價不行", false, () => setDoc(doc(alice(), "orders/o14"), order({ items: [item(), item({ price: -20 })], total: 0 })));
await check("數量 100 不行", false, () => setDoc(doc(alice(), "orders/o15"), order({ items: [item({ quantity: 100 })], total: 2000 })));
await check("11 項商品不行", false, () => setDoc(doc(alice(), "orders/o10"), order({ items: Array.from({ length: 11 }, () => item()), total: 220 })));
await check("幫別人下單不行", false, () => setDoc(doc(alice(), "orders/o11"), order({ uid: "bob" })));
await check("下單直接設成已完成不行", false, () => setDoc(doc(alice(), "orders/o12"), order({ status: "completed" })));
await check("自己把訂單改成已完成不行", false, () => updateDoc(doc(alice(), "orders/alicePending"), { status: "completed", updatedAt: now }));
await check("自己改訂單總價不行", false, () => updateDoc(doc(alice(), "orders/alicePending"), { total: 0, updatedAt: now }));
await check("自己取消待處理訂單可以", true, () => updateDoc(doc(alice(), "orders/alicePending"), { status: "cancelled", updatedAt: now }));
// ----- 賣回 -----
await seed();
await check("賣回別人的訂單不行", false, () => setDoc(doc(alice(), "sellBacks/bobOrder_0_0"), { uid: "alice", orderId: "bobOrder", itemIndex: 0, unit: 0, status: "pending", createdAt: now, updatedAt: now }));
await check("賣回還沒完成的訂單不行", false, () => setDoc(doc(alice(), "sellBacks/alicePending_0_0"), { uid: "alice", orderId: "alicePending", itemIndex: 0, unit: 0, status: "pending", createdAt: now, updatedAt: now }));
await check("賣回不存在的第二件不行", false, () => setDoc(doc(alice(), "sellBacks/aliceDone_0_1"), { uid: "alice", orderId: "aliceDone", itemIndex: 0, unit: 1, status: "pending", createdAt: now, updatedAt: now }));
await check("自己把賣回改成完成不行", false, () => updateDoc(doc(alice(), "sellBacks/aliceDone_0_0"), { status: "completed", updatedAt: now }));
await check("自己寫賣回退款金額不行", false, () => updateDoc(doc(alice(), "sellBacks/aliceDone_0_0"), { status: "pending", bot: { refund: 9999 }, updatedAt: now }));
await check("賣回失敗後重試可以", true, () => updateDoc(doc(alice(), "sellBacks/aliceDone_0_0"), { status: "pending", updatedAt: now }));
// ----- 儲值 -----
await check("自己核准儲值不行", false, () => updateDoc(doc(alice(), "topups/aliceTop"), { status: "approved", creditedAmount: 9999, updatedAt: now }));
await check("儲值單直接填入帳點數不行", false, () => setDoc(doc(alice(), "topups/t2"), { uid: "alice", userName: "A", message: "hi", requestedAmount: 100, attachmentCount: 0, status: "approved", creditedAmount: 100, adminNote: "", createdAt: now, updatedAt: now }));
// ----- 申請 -----
await check("租戶不能直接改方案文件", false, () => setDoc(doc(alice(), "rentals/alice"), { uid: "alice", name: "A", startMonth: "2026-11", firstBillMonth: "2026-12", endMonth: "", rent: 100, planHistory: [{ plan: "vip" }], sentNotices: [], createdAt: now, updatedAt: now }));
await check("申請 VIP 可以", true, () => setDoc(doc(alice(), "planRequests/alice"), { uid: "alice", plan: "vip", requestedAt: now, rulesAgreedAt: now }));
await check("改別人的方案申請不行", false, () => setDoc(doc(bob(), "planRequests/alice"), { uid: "alice", plan: "vip", requestedAt: now, rulesAgreedAt: now }));
await check("申請租借可以", true, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, rulesAgreedAt: now }));
// ----- 管理員資料 -----
await check("不能改暫停營運", false, () => setDoc(doc(alice(), "siteSettings/site"), { maintenance: false, maintenanceMessage: "", announcement: "", updatedAt: now }));
await check("不能改網站文字", false, () => setDoc(doc(alice(), "siteSettings/texts"), { overrides: {}, updatedAt: now }));
await check("不能改合約條文", false, () => setDoc(doc(alice(), "siteSettings/rules"), { articles: ["x"], updatedAt: now }));
await check("不能改賣回比例", false, () => setDoc(doc(alice(), "siteSettings/sellBack"), { rate: 100, updatedAt: now }));
await check("看不到租借帳號名冊", false, () => getDoc(doc(alice(), "rentalAccounts/a1")));
await check("不能改租借帳號名冊", false, () => setDoc(doc(alice(), "rentalAccounts/a1"), { steamName: "x", steamId: "76561198000000000", note: "", createdAt: now, updatedAt: now }));
await check("看不到監控設定", false, () => getDoc(doc(alice(), "watchSettings/alice")));
await check("不能改監控設定", false, () => setDoc(doc(alice(), "watchSettings/alice"), { steamId: "", updatedAt: now }));
await check("不能寫庫存", false, () => setDoc(doc(alice(), "userInventories/alice"), { items: [] }));
await check("不能改小助理狀態", false, () => setDoc(doc(alice(), "helperStatus/main"), { online: true }));
await check("不能上架商品", false, () => setDoc(doc(alice(), "listings/L2"), { name: "Knife", game: "CS2", category: "knife", description: "", price: 1, stock: 1, tags: [], imageUrl: "", source: "custom", listed: true, createdAt: now }));
await check("不能改商品價格", false, () => updateDoc(doc(alice(), "listings/L1"), { price: 0 }));
await check("不能撤銷別人", false, () => setDoc(doc(alice(), "disabledUsers/bob"), { reason: "", disabledAt: now }));
// ----- 管理員身分 -----
await check("email 沒驗證的假管理員不行", false, () => setDoc(doc(fakeAdmin(), "wallets/evil"), { balance: 999, updatedAt: now }));
await check("Steam 登入的帳號不是管理員", false, () => setDoc(doc(steamFake(), "wallets/steam:1"), { balance: 999, updatedAt: now }));
await check("真管理員可以改點數", true, () => setDoc(doc(admin(), "wallets/alice"), { balance: 60, updatedAt: now }));
await check("真管理員可以完成訂單", true, () => updateDoc(doc(admin(), "orders/alicePending"), { status: "completed", adminNote: "", updatedAt: now }));
await check("管理員也不能再改網站文字（v2.8.40 拿掉）", false, () => setDoc(doc(admin(), "siteSettings/texts"), { overrides: {}, updatedAt: now }));
await check("大家都讀不到舊的網站文字", false, () => getDoc(doc(alice(), "siteSettings/texts")));
await check("管理員可以刪掉舊的網站文字", true, () => deleteDoc(doc(admin(), "siteSettings/texts")));
await check("一般人不能刪網站文字", false, () => deleteDoc(doc(alice(), "siteSettings/texts")));

// ----- 網站設定存在（多一次讀取）時 10 項還算得完 -----
await seed(async (db) => { await setDoc(doc(db, "siteSettings/site"), { maintenance: false, maintenanceMessage: "", announcement: "", updatedAt: now }); });
await check("有網站設定時 10 項商品下單可以", true, () => setDoc(doc(alice(), "orders/s10"), order({ items: Array.from({ length: 10 }, (_, i) => item({ price: 10 + i, quantity: 2, inspect: "steam://run/730/x" })), total: 290 })));
// ----- 撤銷、暫停營運 -----
await seed(async (db) => { await setDoc(doc(db, "disabledUsers/alice"), { reason: "x", disabledAt: now }); });
await check("被撤銷不能下單", false, () => setDoc(doc(alice(), "orders/d1"), order()));
await check("被撤銷不能自己解除", false, () => deleteDoc(doc(alice(), "disabledUsers/alice")));
await check("被撤銷不能申請 VIP", false, () => setDoc(doc(alice(), "planRequests/alice"), { uid: "alice", plan: "vip", requestedAt: now, rulesAgreedAt: now }));
await check("被撤銷不能重試賣回", false, () => updateDoc(doc(alice(), "sellBacks/aliceDone_0_0"), { status: "pending", updatedAt: now }));
await check("被撤銷不能上傳儲值截圖", false, () => setDoc(doc(alice(), "topups/aliceTop/attachments/0"), { dataUrl: "data:image/png;base64,AAAA", name: "a.png", createdAt: now }));
await check("被撤銷不能申請儲值", false, () => setDoc(doc(alice(), "topups/t3"), { uid: "alice", userName: "A", message: "hi", requestedAmount: 100, attachmentCount: 0, status: "pending", creditedAmount: 0, adminNote: "", createdAt: now, updatedAt: now }));
// v2.8.51：被撤銷的帳號不能發通知、新增收藏、申請取消
const note = (from) => ({ to: "admin", from, title: "x", body: "", link: "", orderId: "", read: false, createdAt: now });
await check("被撤銷不能發通知給管理員", false, () => addDoc(collection(alice(), "notifications"), note("alice")));
await check("沒被撤銷可以發通知給管理員", true, () => addDoc(collection(bob(), "notifications"), note("bob")));
const favorite = (db, uid, id) => { const batch = writeBatch(db); batch.set(doc(db, `productFavorites/${id}/voters/${uid}`), { uid }); batch.set(doc(db, `productFavoriteCounts/${id}`), { count: 1 }); return batch.commit(); };
await check("被撤銷不能新增收藏", false, () => favorite(alice(), "alice", "fav1"));
await check("沒被撤銷可以新增收藏", true, () => favorite(bob(), "bob", "fav2"));
await check("被撤銷不能申請取消", false, () => setDoc(doc(alice(), "cancelRequests/alice"), { uid: "alice", requestedAt: now, kind: "normal", penalty: 0 }));
await seed(async (db) => { await setDoc(doc(db, "siteSettings/site"), { maintenance: true, maintenanceMessage: "", announcement: "", updatedAt: now }); });
await check("暫停營運時管理員照樣可以下單", true, () => setDoc(doc(admin(), "orders/m0"), order({ uid: "adminUid" })));
await check("暫停營運不能下單", false, () => setDoc(doc(alice(), "orders/m1"), order()));
await check("暫停營運時管理員照樣可以", true, () => setDoc(doc(admin(), "listings/L3"), { name: "X", game: "CS2", category: "item", description: "", price: 1, stock: 1, tags: [], imageUrl: "", source: "custom", listed: true, createdAt: now }));
await check("暫停營運不能賣回", false, () => setDoc(doc(alice(), "sellBacks/aliceDone_0_0x"), { uid: "alice", orderId: "aliceDone", itemIndex: 0, unit: 0, status: "pending", createdAt: now, updatedAt: now }));

// ----- v2.8.51 租約最後一個月過了就不能再用點數功能 -----
const endedSeed = (extra) => seed(async (db) => { await setDoc(doc(db, "rentals/alice"), { uid: "alice", name: "A", rent: 100, accountSteamId: "76561198591653291", accountTradeUrl: "", endMonth: "", ...extra }); });
await endedSeed({ endMonth: "2020-01" });
await check("租約月份過了不能下單", false, () => setDoc(doc(alice(), "orders/e1"), order()));
await endedSeed({ leaveMonth: "2020-01" });
await check("不續租的月份過了不能下單", false, () => setDoc(doc(alice(), "orders/e2"), order()));
const thisMonth = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 7);
await endedSeed({ endMonth: thisMonth });
await check("最後一個月當月還能下單", true, () => setDoc(doc(alice(), "orders/e4"), order()));
await endedSeed({ endMonth: "2099-12" });
await check("租約還沒到最後一個月可以下單", true, () => setDoc(doc(alice(), "orders/e3"), order()));

// ----- v2.8.53 租約結束後可以再申請 -----
const applyAlice = () => setDoc(doc(alice(), "rentalApplications/alice"), { uid: "alice", appliedAt: now, rulesAgreedAt: now, plan: "standard" });
await endedSeed({ endMonth: "2020-01" });
await check("租約結束後可以再申請", true, applyAlice);
await endedSeed({ leaveMonth: "2020-01" });
await check("不續租的月份過了可以再申請", true, applyAlice);
await endedSeed({ endMonth: thisMonth });
await check("最後一個月還沒過不能再申請", false, applyAlice);
await endedSeed({ endMonth: "" });
await check("還在租不能申請", false, applyAlice);
await endedSeed({ endMonth: "2020-01" });
await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "disabledUsers/alice"), { reason: "x", disabledAt: now }); });
await check("租約結束但被撤銷不能再申請", false, applyAlice);

// ----- v2.8 鎖定物品 -----
const lockSeed = async (db) => {
  await setDoc(doc(db, "rentals/alice"), { uid: "alice", name: "A", rent: 100, endMonth: "", accountId: "acc1", accountSteamId: "76561198591653291" });
  await setDoc(doc(db, "rentals/bob"), { uid: "bob", name: "B", rent: 100, endMonth: "2026-11", accountId: "acc2" });
  await setDoc(doc(db, "rentalItems/r1"), { accountId: "acc1", name: "AK", marketHashName: "AK", price: 30, status: "ready", assetId: "900", createdAt: now, updatedAt: now });
  await setDoc(doc(db, "rentalItems/r2"), { accountId: "acc2", name: "M4", marketHashName: "M4", price: 30, status: "ready", assetId: "901", createdAt: now, updatedAt: now });
  await setDoc(doc(db, "lockRequests/alice_800"), { uid: "alice", accountId: "acc1", steamId: "76561198591653291", assetId: "800", name: "x", marketHashName: "x", iconUrl: "", status: "done", price: 30, createdAt: now, updatedAt: now });
};
const lockReq = (o = {}) => ({ uid: "alice", accountId: "acc1", steamId: "76561198591653291", assetId: "900", name: "AK", marketHashName: "AK", iconUrl: "", status: "pending", createdAt: now, updatedAt: now, ...o });
const rentalItem = (o = {}) => ({ accountId: "acc1", name: "AK", marketHashName: "AK", iconUrl: "", details: { f: 0.25 }, price: 30, status: "moving", fromSteamId: "76561199883868233", mainAssetId: "500", assetId: "", lockedBy: "", lockedAt: 0, checkMessage: "", checkedAt: 0, checkRequestedAt: now, source: "register", createdAt: now, updatedAt: now, ...o });
await seed(lockSeed);
await check("租戶可以申請鎖定自己租的帳號裡的物品", true, () => setDoc(doc(alice(), "lockRequests/alice_900"), lockReq()));
await check("租戶申請時不能自己寫價格", false, () => setDoc(doc(alice(), "lockRequests/alice_901"), lockReq({ assetId: "901", price: 0 })));
await check("租戶不能直接把申請改成已完成", false, () => setDoc(doc(alice(), "lockRequests/alice_902"), lockReq({ assetId: "902", status: "done" })));
await check("租戶不能改申請狀態", false, () => updateDoc(doc(alice(), "lockRequests/alice_900"), { status: "done", updatedAt: now }));
await check("不能替別人申請", false, () => setDoc(doc(alice(), "lockRequests/bob_903"), lockReq({ uid: "bob", assetId: "903" })));
await check("文件 id 要對上物品", false, () => setDoc(doc(alice(), "lockRequests/alice_999"), lockReq({ assetId: "904" })));
await check("不能申請別的帳號", false, () => setDoc(doc(alice(), "lockRequests/alice_905"), lockReq({ assetId: "905", accountId: "acc2" })));
await check("租借結束的不能申請", false, () => setDoc(doc(bob(), "lockRequests/bob_906"), lockReq({ uid: "bob", assetId: "906", accountId: "acc2" })));
await check("不是租戶不能申請", false, () => setDoc(doc(steamFake(), "lockRequests/steam:1_907"), lockReq({ uid: "steam:1", assetId: "907" })));
await check("租戶可以撤回還沒完成的申請", true, () => deleteDoc(doc(alice(), "lockRequests/alice_900")));
await check("已經鎖定的申請不能刪", false, () => deleteDoc(doc(alice(), "lockRequests/alice_800")));
await check("租戶看得到自己帳號的登記", true, () => getDocs(query(collection(alice(), "rentalItems"), where("accountId", "==", "acc1"))));
await check("租戶看不到別的帳號的登記", false, () => getDoc(doc(alice(), "rentalItems/r2")));
await check("租戶不能自己把物品改成已鎖定", false, () => updateDoc(doc(alice(), "rentalItems/r1"), { status: "locked", lockedBy: "alice", updatedAt: now }));
await check("租戶不能改價格", false, () => updateDoc(doc(alice(), "rentalItems/r1"), { price: 0, updatedAt: now }));
await check("租戶不能自己新增登記", false, () => setDoc(doc(alice(), "rentalItems/r9"), rentalItem({ status: "locked", lockedBy: "alice", price: 0 })));
await check("租戶不能寫自己的鎖定點數紀錄", false, () => setDoc(doc(alice(), "walletTransactions/lock_x"), { uid: "alice", amount: 30, balanceAfter: 999, type: "lock", refId: "x", note: "", createdAt: now }));
await check("管理員可以登記物品", true, () => setDoc(doc(admin(), "rentalItems/r3"), rentalItem()));
await check("管理員登記價格不能是負數", false, () => setDoc(doc(admin(), "rentalItems/r4"), rentalItem({ price: -1 })));
await check("假管理員不能登記", false, () => setDoc(doc(fakeAdmin(), "rentalItems/r5"), rentalItem()));
await check("管理員可以同意鎖定（改申請）", true, () => updateDoc(doc(admin(), "lockRequests/alice_800"), { status: "done", price: 40, message: "", updatedAt: now }));
await check("管理員可以記鎖定扣點", true, () => setDoc(doc(admin(), "walletTransactions/lock_y"), { uid: "alice", amount: -30, balanceAfter: 20, type: "lock", refId: "y", note: "鎖定：AK", createdAt: now }));
await check("管理員可以把租借帳號 SteamID 補到租戶資料", true, () => setDoc(doc(admin(), "rentals/carol"), { uid: "carol", name: "C", startMonth: "2026-12", firstBillMonth: "2027-01", endMonth: "", rent: 100, sentNotices: [], accountId: "acc3", accountSteamId: "76561198591653291", createdAt: now, updatedAt: now }));

// ----- v2.8.1 租借帳號交易連結 -----
const RENT_URL = "https://steamcommunity.com/tradeoffer/new/?partner=631387563&token=AbC-12";
const OWN_URL = "https://steamcommunity.com/tradeoffer/new/?partner=123&token=zz";
await seed(async (db) => {
  await setDoc(doc(db, "rentals/alice"), { uid: "alice", name: "A", rent: 100, endMonth: "", accountId: "acc1", accountSteamId: "76561198591653291", accountTradeUrl: RENT_URL });
  await setDoc(doc(db, "rentals/bob"), { uid: "bob", name: "B", rent: 100, endMonth: "2026-11", accountId: "", accountSteamId: "", accountTradeUrl: "" });
});
await check("租戶下單送到租借帳號", true, () => setDoc(doc(alice(), "orders/t1"), order({ tradeUrl: RENT_URL })));
await check("租戶不能送到自己的交易連結", false, () => setDoc(doc(alice(), "orders/t2"), order({ tradeUrl: OWN_URL })));
await check("租戶不能不填交易連結", false, () => setDoc(doc(alice(), "orders/t3"), order({ tradeUrl: "" })));
await check("租約結束的人不能下單（v2.8.5）", false, () => setDoc(doc(bob(), "orders/t4"), order({ uid: "bob", tradeUrl: OWN_URL })));
await check("不是租戶不能下單（v2.8.5）", false, () => setDoc(doc(steamFake(), "orders/t5"), order({ uid: "steam:1", tradeUrl: OWN_URL })));
await check("租戶看不到名冊的交易連結", false, () => getDoc(doc(alice(), "rentalAccounts/acc1")));
await check("租戶不能改自己租約上的交易連結", false, () => updateDoc(doc(alice(), "rentals/alice"), { accountTradeUrl: OWN_URL, updatedAt: now }));
await check("管理員可以在名冊填交易連結", true, () => setDoc(doc(admin(), "rentalAccounts/acc9"), { steamId: "76561198591653291", note: "", tradeUrl: RENT_URL, createdAt: now, updatedAt: now }));
await check("名冊的交易連結格式要對", false, () => setDoc(doc(admin(), "rentalAccounts/acc8"), { steamId: "76561198591653291", note: "", tradeUrl: "https://evil.example/tradeoffer/new/?partner=1&token=a", createdAt: now, updatedAt: now }));
await check("管理員可以把交易連結同步到租約", true, () => setDoc(doc(admin(), "rentals/carol"), { uid: "carol", name: "C", startMonth: "2026-12", firstBillMonth: "2027-01", endMonth: "", rent: 100, sentNotices: [], accountId: "acc3", accountSteamId: "76561198591653291", accountTradeUrl: RENT_URL, createdAt: now, updatedAt: now }));
await check("租約的交易連結格式要對", false, () => setDoc(doc(admin(), "rentals/dave"), { uid: "dave", name: "D", startMonth: "2026-12", firstBillMonth: "2027-01", endMonth: "", rent: 100, sentNotices: [], accountId: "acc3", accountSteamId: "76561198591653291", accountTradeUrl: "javascript:alert(1)", createdAt: now, updatedAt: now }));
await check("第一次登入自動建立個人資料（不填交易連結）", true, () => setDoc(doc(alice(), "userProfiles/alice"), { displayName: "Alice", tradeUrl: "" }));
await check("之後只改名稱", true, () => setDoc(doc(alice(), "userProfiles/alice"), { displayName: "Alice2" }, { merge: true }));

// ----- v2.8.5 只有租戶能用 -----
await seed(async (db) => {
  await setDoc(doc(db, "orders/bobDone"), { type: "purchase", uid: "bob", status: "completed", items: [{ listingId: "L1", name: "AK", price: 20, quantity: 1, imageUrl: "" }], total: 20 });
  await setDoc(doc(db, "sellBacks/bobDone_0_0"), { uid: "bob", orderId: "bobDone", itemIndex: 0, unit: 0, status: "cancelled", createdAt: now, updatedAt: now });
});
const topup = (uid) => ({ uid, userName: "X", message: "hi", requestedAmount: 100, attachmentCount: 0, status: "pending", creditedAmount: 0, adminNote: "", createdAt: now, updatedAt: now });
await check("租戶可以申請儲值", true, () => setDoc(doc(alice(), "topups/g1"), topup("alice")));
await check("不是租戶不能申請儲值", false, () => setDoc(doc(bob(), "topups/g2"), topup("bob")));
await check("不是租戶不能賣回", false, () => setDoc(doc(bob(), "sellBacks/bobDone_0_1"), { uid: "bob", orderId: "bobDone", itemIndex: 0, unit: 0, status: "pending", createdAt: now, updatedAt: now }));
await check("不是租戶不能重試賣回", false, () => updateDoc(doc(bob(), "sellBacks/bobDone_0_0"), { status: "pending", updatedAt: now }));
await check("租戶可以請小助理讀自己租的帳號", true, () => setDoc(doc(alice(), "inventoryRequests/alice"), { steamId: "76561198591653291", status: "pending", message: "", requestedAt: now }));
await check("租戶不能請小助理讀別的帳號", false, () => setDoc(doc(alice(), "inventoryRequests/alice"), { steamId: "76561198000000001", status: "pending", message: "", requestedAt: now }));
await check("不是租戶不能請小助理讀物品欄", false, () => setDoc(doc(bob(), "inventoryRequests/bob"), { steamId: "76561198000000001", status: "pending", message: "", requestedAt: now }));
await check("管理員照樣可以讀上架用的物品欄", true, () => setDoc(doc(admin(), "inventoryRequests/admin"), { steamId: "76561199883868233", status: "pending", message: "", requestedAt: now }));
await check("申請鎖定的帳號要是自己租的", false, () => setDoc(doc(alice(), "lockRequests/alice_950"), lockReq({ assetId: "950", steamId: "76561198000000001" })));

// ----- v2.8.7 第二次安全檢查 -----
await seed(lockSeed);
await check("租戶不能自己標成小助理確認過", false, () => setDoc(doc(alice(), "lockRequests/alice_960"), lockReq({ assetId: "960", verified: true })));
await check("租約結束的人看不到原本帳號的登記", false, () => getDocs(query(collection(bob(), "rentalItems"), where("accountId", "==", "acc2"))));
await check("租約結束的人單筆也看不到", false, () => getDoc(doc(bob(), "rentalItems/r2")));
await check("管理員看得到全部登記", true, () => getDocs(collection(admin(), "rentalItems")));
await check("租戶不能讀全部登記", false, () => getDocs(collection(alice(), "rentalItems")));
await check("管理員可以改申請成等確認", true, () => updateDoc(doc(admin(), "lockRequests/alice_800"), { status: "needsAdmin", updatedAt: now }));
await check("管理員改申請也不能改名稱", false, () => updateDoc(doc(admin(), "lockRequests/alice_800"), { name: "fake", updatedAt: now }));
await seed();
await check("申請租借可以選 VIP", true, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, rulesAgreedAt: now, plan: "vip" }));
await check("申請租借不能亂填方案", false, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, rulesAgreedAt: now, plan: "free" }));
await check("申請租借不能自己帶月租", false, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, rulesAgreedAt: now, plan: "vip", rent: 0 }));
await check("已經是租戶不能再申請", false, () => setDoc(doc(alice(), "rentalApplications/alice"), { uid: "alice", appliedAt: now, rulesAgreedAt: now, plan: "vip" }));
await check("不能替別人申請租借", false, () => setDoc(doc(alice(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, rulesAgreedAt: now }));
await check("看不到別人的租借申請", false, () => getDoc(doc(alice(), "rentalApplications/bob")));
await check("不能自己核准方案（改租約）", false, () => updateDoc(doc(alice(), "rentals/alice"), { rent: 200, planHistory: [], updatedAt: now }));
await check("不能改別人的換方案申請", false, () => setDoc(doc(bob(), "planRequests/alice"), { uid: "alice", plan: "standard", requestedAt: now, rulesAgreedAt: now }));
// v2.8.45 申請前要同意規則
await deleteDoc(doc(bob(), "rentalApplications/bob")).catch(() => {});
await check("申請租借沒同意規則不行", false, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, plan: "vip" }));
await check("申請租借同意時間不能是文字", false, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, plan: "vip", rulesAgreedAt: "now" }));
await check("申請租借有同意規則可以", true, () => setDoc(doc(bob(), "rentalApplications/bob"), { uid: "bob", appliedAt: now, plan: "vip", rulesAgreedAt: now }));
await deleteDoc(doc(alice(), "planRequests/alice")).catch(() => {});
await check("換方案沒同意規則不行", false, () => setDoc(doc(alice(), "planRequests/alice"), { uid: "alice", plan: "standard", requestedAt: now }));
await check("換方案同意時間不能是文字", false, () => setDoc(doc(alice(), "planRequests/alice"), { uid: "alice", plan: "standard", requestedAt: now, rulesAgreedAt: "now" }));
await check("換方案有同意規則可以", true, () => setDoc(doc(alice(), "planRequests/alice"), { uid: "alice", plan: "standard", requestedAt: now, rulesAgreedAt: now }));
await seed(async (db) => {
  await setDoc(doc(db, "rentals/alice"), { uid: "alice", name: "A", rent: 100, endMonth: "", accountId: "acc1", accountSteamId: "76561198591653291" });
  await setDoc(doc(db, "disabledUsers/alice"), { reason: "x", disabledAt: now });
});
await check("被撤銷不能申請鎖定", false, () => setDoc(doc(alice(), "lockRequests/alice_970"), lockReq({ assetId: "970" })));
await check("被撤銷不能請小助理讀物品欄", false, () => setDoc(doc(alice(), "inventoryRequests/alice"), { steamId: "76561198591653291", status: "pending", message: "", requestedAt: now }));

// ----- v2.8.17 新類別 -----
await seed();
const newListing = (category) => ({ name: "X", game: "CS2", category, description: "", price: 5, stock: 1, tags: [], imageUrl: "", source: "custom", listed: true, createdAt: now });
for (const category of ["smg", "shotgun", "machinegun", "zeus", "agent", "sticker", "graffiti", "patch", "charm", "musickit"]) {
  await check(`管理員可以上架${category}`, true, () => setDoc(doc(admin(), `listings/N_${category}`), newListing(category)));
}
await check("不認得的類別不行", false, () => setDoc(doc(admin(), "listings/N_bad"), newListing("weapons")));
await check("管理員可以把舊類別換成新類別", true, () => updateDoc(doc(admin(), "listings/L1"), { category: "smg", updatedAt: now }));

// ----- v2.8.28 歡迎視窗自己領首次租借點數、交易限制日期 -----
// 一次寫三筆：送點紀錄、錢包 +20、明細（跟網站 welcome.js 一樣）
const claim = (db, uid, { before = 50, amount = 20, balance, entryId, rewardAmount } = {}) => {
  const batch = writeBatch(db);
  const after = balance ?? before + amount;
  batch.set(doc(db, `pointRewards/${uid}_welcome`), { uid, kind: "welcome", month: "", amount: rewardAmount ?? amount, createdAt: now });
  batch.set(doc(db, `wallets/${uid}`), { balance: after, updatedAt: now });
  batch.set(doc(db, `walletTransactions/${entryId || `${uid}_welcome`}`), { uid, amount, balanceAfter: after, type: "reward", refId: `${uid}_welcome`, note: "首次租借贈點", createdAt: now });
  return batch.commit();
};
await seed();
await check("租戶看得到自己還沒領的首次點數紀錄（不存在）", true, () => getDoc(doc(alice(), "pointRewards/alice_welcome")));
await check("看不到別人的首次點數紀錄", false, () => getDoc(doc(alice(), "pointRewards/bob_welcome")));
await check("不是租戶不能領首次點數", false, () => claim(bob(), "bob", { before: 70 }));
await check("不能自己設成 +500", false, () => claim(alice(), "alice", { amount: 500 }));
await check("紀錄寫 20 但錢包加 500 也不行", false, () => claim(alice(), "alice", { balance: 550 }));
await check("只寫錢包不寫送點紀錄不行", false, () => setDoc(doc(alice(), "wallets/alice"), { balance: 70, updatedAt: now }));
await check("明細的 id 要固定（不能多開一筆）", false, () => claim(alice(), "alice", { entryId: "random1" }));
await check("租戶領首次 20 點", true, () => claim(alice(), "alice"));
await check("領過不能再領", false, () => claim(alice(), "alice", { before: 70 }));
await check("看得到自己的首次點數紀錄", true, () => getDoc(doc(alice(), "pointRewards/alice_welcome")));
await seed(async (db) => {
  await setDoc(doc(db, "pointRewards/alice_welcome"), { uid: "alice", kind: "welcome", month: "", amount: 20, createdAt: now });
});
await check("管理員手動送過，租戶就不能再自己領", false, () => claim(alice(), "alice"));
await seed();
await check("租戶自己領過，管理員也不能再送", true, () => claim(alice(), "alice"));
await check("（接上）管理員再送首次點數會被擋", false, () => setDoc(doc(admin(), "pointRewards/alice_welcome"), { uid: "alice", kind: "welcome", month: "", amount: 20, createdAt: now }));
await seed(async (db) => {
  await setDoc(doc(db, "disabledUsers/alice"), { reason: "x", disabledAt: now });
});
await check("被撤銷不能領首次點數", false, () => claim(alice(), "alice"));
await seed(async (db) => {
  await setDoc(doc(db, "siteSettings/site"), { maintenance: true });
});
await check("維護中不能領首次點數", false, () => claim(alice(), "alice"));
await seed();
await check("可以記歡迎視窗看過了", true, () => setDoc(doc(alice(), "welcomeSeen/alice"), { seenAt: now }));
await check("看過的紀錄不能改回沒看過（不能自己刪）", false, () => deleteDoc(doc(alice(), "welcomeSeen/alice")));
await check("不能替別人記看過", false, () => setDoc(doc(alice(), "welcomeSeen/bob"), { seenAt: now }));
await check("管理員可以重設歡迎視窗", true, () => deleteDoc(doc(admin(), "welcomeSeen/alice")));
await check("重設後租戶可以再記看過", true, () => setDoc(doc(alice(), "welcomeSeen/alice"), { seenAt: now }));
await check("管理員也不能刪首次點數紀錄", false, () => deleteDoc(doc(admin(), "pointRewards/alice_welcome")));
await check("再租一次：記下看過的是哪一次", true, () => setDoc(doc(alice(), "welcomeSeen/alice"), { seenAt: now, key: "76561198591653291|1|0" }));
await check("看過紀錄的 key 太長不行", false, () => setDoc(doc(alice(), "welcomeSeen/alice"), { seenAt: now, key: "x".repeat(300) }));
await check("不能替別人更新看過", false, () => setDoc(doc(bob(), "welcomeSeen/alice"), { seenAt: now, key: "a" }));
await check("看過紀錄不能塞其他欄位", false, () => setDoc(doc(bob(), "welcomeSeen/bob"), { seenAt: now, points: 99 }));
await check("管理員可以在名冊填交易限制到", true, () => setDoc(doc(admin(), "rentalAccounts/acc9"), { steamId: "76561198591653291", note: "", tradeLockUntil: now + 86400000, createdAt: now, updatedAt: now }));
await check("交易限制要是數字", false, () => setDoc(doc(admin(), "rentalAccounts/acc8"), { steamId: "76561198591653291", note: "", tradeLockUntil: "明天", createdAt: now, updatedAt: now }));
await check("管理員可以把帳號名稱、頭像、交易限制同步到租約", true, () => setDoc(doc(admin(), "rentals/carol"), { uid: "carol", name: "C", startMonth: "2026-12", firstBillMonth: "2027-01", endMonth: "", rent: 100, sentNotices: [], accountId: "acc3", accountSteamId: "76561198591653291", accountTradeUrl: RENT_URL, accountName: "Don't attack me", accountAvatar: "https://avatars.steamstatic.com/x.jpg", accountTradeLockUntil: now + 86400000, createdAt: now, updatedAt: now }));
await check("租戶不能自己清掉交易限制", false, () => updateDoc(doc(alice(), "rentals/alice"), { accountTradeLockUntil: 0, updatedAt: now }));

// ---------- v2.8.41 永久刪除帳號 ----------
const del = (uid, o = {}) => ({ uid, by: "self", name: "X", status: "pending", message: "", createdAt: now, updatedAt: now, ...o });
await seed();
await check("沒在租的人可以申請刪自己", true, () => setDoc(doc(bob(), "accountDeletions/bob"), del("bob")));
await check("看得到自己的刪除申請", true, () => getDoc(doc(bob(), "accountDeletions/bob")));
await check("不能申請刪別人", false, () => setDoc(doc(bob(), "accountDeletions/alice"), del("alice")));
await check("不能冒充管理員申請", false, () => setDoc(doc(bob(), "accountDeletions/carol"), del("carol", { by: "admin" })));
await check("看不到別人的刪除申請", false, () => getDoc(doc(alice(), "accountDeletions/bob")));
await check("還在租的人不能自己刪", false, () => setDoc(doc(alice(), "accountDeletions/alice"), del("alice")));
await check("不能自己把申請改成完成", false, () => updateDoc(doc(bob(), "accountDeletions/bob"), { status: "processing" }));
await check("可以撤回還沒處理的申請", true, () => deleteDoc(doc(bob(), "accountDeletions/bob")));
await check("申請不能塞其他欄位", false, () => setDoc(doc(bob(), "accountDeletions/bob"), del("bob", { points: 1 })));
await check("申請不能一開始就是完成", false, () => setDoc(doc(bob(), "accountDeletions/bob"), del("bob", { status: "done" })));
await check("沒登入不能申請", false, () => setDoc(doc(anon(), "accountDeletions/bob"), del("bob")));
await check("管理員可以申請刪還在租的人", true, () => setDoc(doc(admin(), "accountDeletions/alice"), del("alice", { by: "admin" })));
await check("管理員看得到刪除申請", true, () => getDoc(doc(admin(), "accountDeletions/alice")));
await check("管理員不能申請刪自己", false, () => setDoc(doc(admin(), "accountDeletions/adminUid"), del("adminUid", { by: "admin" })));
await check("管理員也不能用 self 刪自己", false, () => setDoc(doc(admin(), "accountDeletions/adminUid"), del("adminUid")));
await check("沒驗證信箱的假管理員不能刪別人", false, () => setDoc(doc(fakeAdmin(), "accountDeletions/bob"), del("bob", { by: "admin" })));
await check("處理中的申請不能重送", false, () => setDoc(doc(admin(), "accountDeletions/alice"), del("alice", { by: "admin" })));
await seed(async (db) => {
  await setDoc(doc(db, "accountDeletions/bob"), del("bob", { status: "processing" }));
  await setDoc(doc(db, "accountDeletions/carol"), del("carol", { status: "blocked", message: "還有處理中的訂單" }));
  await setDoc(doc(db, "rentals/dave"), { uid: "dave", name: "D", endMonth: "2026-11" });
});
await check("小助理處理中不能撤回", false, () => deleteDoc(doc(bob(), "accountDeletions/bob")));
const carol = () => env.authenticatedContext("carol", { email: "c@x.com", email_verified: true }).firestore();
const dave = () => env.authenticatedContext("dave", { email: "d@x.com", email_verified: true }).firestore();
await check("被擋下的申請可以改回 pending 重試", true, () => setDoc(doc(carol(), "accountDeletions/carol"), del("carol")));
await check("租約已結束的人可以刪自己", true, () => setDoc(doc(dave(), "accountDeletions/dave"), del("dave")));

// ---------- v2.8.43 商品不在物品欄 ----------
await seed(async (db) => {
  await setDoc(doc(db, "listings/L2"), { name: "AK", game: "CS2", category: "rifle", description: "", price: 20, stock: 1, tags: [], imageUrl: "", source: "steam", steam: { marketHashName: "AK", assetIds: ["1"] }, listed: false, missing: { since: now, auto: true, kept: false }, createdAt: now });
});
await check("管理員可以按保留", true, () => updateDoc(doc(admin(), "listings/L2"), { "missing.kept": true, updatedAt: now }));
await check("被下架的商品管理員還能改價格", true, () => updateDoc(doc(admin(), "listings/L2"), { price: 30, updatedAt: now }));
await check("管理員手動上架時清掉標記", true, () => updateDoc(doc(admin(), "listings/L2"), { listed: true, missing: null, updatedAt: now }));
await check("標記不能塞其他欄位", false, () => updateDoc(doc(admin(), "listings/L2"), { missing: { since: now, auto: true, kept: false, x: 1 }, updatedAt: now }));
await check("標記欄位型別要對", false, () => updateDoc(doc(admin(), "listings/L2"), { missing: { since: "昨天", auto: true, kept: false }, updatedAt: now }));
await check("一般使用者不能改標記", false, () => updateDoc(doc(alice(), "listings/L2"), { missing: null }));
// v2.8.44：自動調庫存的記號、同名疊加（steam.copies）
await check("管理員可以記下原本庫存", true, () => updateDoc(doc(admin(), "listings/L2"), { stock: 1, stockAdjust: { from: 3 }, updatedAt: now }));
await check("管理員改庫存時清掉記號", true, () => updateDoc(doc(admin(), "listings/L2"), { stock: 2, stockAdjust: null, updatedAt: now }));
await check("記號不能塞其他欄位", false, () => updateDoc(doc(admin(), "listings/L2"), { stockAdjust: { from: 3, x: 1 }, updatedAt: now }));
await check("記號要是整數", false, () => updateDoc(doc(admin(), "listings/L2"), { stockAdjust: { from: "3" }, updatedAt: now }));
await check("一般使用者不能改記號", false, () => updateDoc(doc(alice(), "listings/L2"), { stockAdjust: null }));
await check("管理員疊加同名物品", true, () => updateDoc(doc(admin(), "listings/L2"), { stock: 3, "steam.assetIds": ["1", "2"], "steam.copies": { 1: { m: "AK (Field-Tested)", d: { f: 0.2 }, i: "" }, 2: { m: "AK (Minimal Wear)", d: { f: 0.1 }, i: "" } }, "steam.shown": "2", updatedAt: now }));
await check("看不到下架中的商品", false, () => getDoc(doc(alice(), "listings/L2")) .then(() => updateDoc(doc(admin(), "listings/L2"), { listed: false, updatedAt: now })).then(() => getDoc(doc(alice(), "listings/L2"))));

// ----- v2.8.45：最少 6 個月、提前解約違約金 -----
const fullRental = (extra = {}) => ({ uid: "dave", name: "D", startMonth: "2026-11", firstBillMonth: "2026-12", endMonth: "", rent: 100, sentNotices: [], createdAt: now, updatedAt: now, ...extra });
const penaltyOf = (extra = {}) => ({ amount: 200, months: 4, reason: "early", waived: false, waiveReason: "", createdAt: now, paidAt: 0, paidAmount: 0, ...extra });
await check("管理員建租戶（沒有新欄位）", true, () => setDoc(doc(admin(), "rentals/dave"), fullRental()));
await check("申請的違約金超過 250 不行", false, () => setDoc(doc(dave(), "cancelRequests/dave"), { uid: "dave", requestedAt: now, kind: "early", penalty: 999 }));
await check("申請種類亂填不行", false, () => setDoc(doc(dave(), "cancelRequests/dave"), { uid: "dave", requestedAt: now, kind: "free" }));
await check("租戶申請提前解約", true, () => setDoc(doc(dave(), "cancelRequests/dave"), { uid: "dave", requestedAt: now, kind: "early", penalty: 200 }));
await check("舊的取消申請（沒有種類）還是可以", true, () => setDoc(doc(alice(), "cancelRequests/alice"), { uid: "alice", requestedAt: now }));
await check("管理員核准提前解約、開違約金", true, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ endMonth: "2027-02", leaveMonth: "", penalty: penaltyOf() })));
await check("管理員收違約金", true, () => updateDoc(doc(admin(), "rentals/dave"), { "penalty.paidAt": now, "penalty.paidAmount": 200, updatedAt: now }));
await check("免違約金要選對原因", true, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ endMonth: "2027-02", penalty: penaltyOf({ waived: true, waiveReason: "account" }) })));
await check("免違約金原因亂填不行", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ penalty: penaltyOf({ waived: true, waiveReason: "lazy" }) })));
await check("違約金超過 250 不行", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ penalty: penaltyOf({ amount: 300 }) })));
await check("違約金不能塞別的欄位", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ penalty: penaltyOf({ note: "x" }) })));
// v2.8.55：再次租借沒有試用月
await check("再次租借：第一期就是起始月、有繳費期限", true, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ firstBillMonth: "2026-11", firstDue: "2026-11-20" })));
await check("第一期不能比起始月早", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ firstBillMonth: "2026-10" })));
await check("繳費期限格式不對不行", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ firstBillMonth: "2026-11", firstDue: "11/20" })));
await check("管理員恢復租約記下時間", true, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ resumedAt: now })));
await check("恢復時間要是數字", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ resumedAt: "今天" })));
await check("管理員核准下個月不續租", true, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ leaveMonth: "2027-05", penalty: null })));
await check("不續租月份格式不對不行", false, () => setDoc(doc(admin(), "rentals/dave"), fullRental({ leaveMonth: "五月" })));
await check("租戶自己不能免違約金", false, () => updateDoc(doc(dave(), "rentals/dave"), { penalty: null }));
await env.cleanup();
for (const r of results) console.log(r.join(" | "));
const failed = results.filter((r) => r[0] === "FAIL").length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
