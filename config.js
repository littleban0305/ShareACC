// ShareACC v1.0 設定檔
// 1. firebase：到 Firebase Console → 專案設定 → 一般 → 你的應用程式，複製 firebaseConfig 貼進來
// 2. adminEmails：管理員的 Google / Email 帳號（要跟 firestore.rules 裡的 isAdmin() 一樣）
// 3. rules：合約 v2.0 的數字。改規則記得先在網站「公告」提前 7 天通知
window.SACC_CONFIG = {
  version: "v1.0",
  firebase: {
    apiKey: "AIzaSyCOJK-JA2pqCRHnmJkJBJBu9WpMRNPlWfA",
    authDomain: "shareacc-8c4b1.firebaseapp.com",
    projectId: "shareacc-8c4b1",
    appId: "1:151692889634:web:606995173f87c60a0c447b"
  },
  adminEmails: ["littleban0305@gmail.com"],
  rules: {
    monthlyFee: 100,          // 月租 NT
    graceDays: 7,             // 寬限期：每月 1～7 號
    lateFeePerDay: 5,         // 逾期每天加收 NT
    suspendAfterLateDays: 14, // 逾期超過幾天可停權
    minPaidMonths: 5,         // 試用後至少要租的付費月數
    earlyExitFee: 100,        // 提前退出違約金 NT
    welcomePoints: 100,       // 首次租借送的點數
    onTimePoints: 30,         // 寬限期內繳清送的點數
    renameCooldownDays: 7,    // 免費改名、改頭像的間隔天數
    boostFeePerWin: 10,       // 代打練等：每勝場 NT
    pickMaxPrice: 50,         // 可免費指定的造型價格上限 NT
    preloadSkins: 3,          // 新簽約可預先入帳的造型數
    maxSlotsPerDay: 4,        // 每人每天最多可預約幾小時
    bookingDaysAhead: 7       // 可以預約幾天內的時段
  }
};