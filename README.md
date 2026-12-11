# ShareACC v1.0

同學專屬的 Steam 帳號（含 CS2 Premier）月租網站，由 ELOSKIN2 改造而成。原本的 ELOSKIN2 資料夾完全沒動。

付款在學校當面交，網站只負責帳單通知與記錄，不做線上金流。

## 一、第一次架設（照順序做）

### 1. 建立新的 Firebase 專案
1. 打開 https://console.firebase.google.com →「新增專案」，名稱填 `shareacc`（Google Analytics 可以關掉）。
2. 左邊「Build → Authentication」→「開始使用」→ 登入方式分頁，開啟 **Google** 和 **電子郵件/密碼**。
3. 左邊「Build → Firestore Database」→「建立資料庫」→ 位置選 `asia-east1（台灣）`→ 用「正式版模式」。
4. Firestore →「規則」分頁 → 把 `firestore.rules` 整份貼上 →「發布」。
5. 專案設定（左上齒輪）→「一般」→ 最下面「你的應用程式」按 `</>` 新增網頁應用程式 → 複製 `apiKey`、`authDomain`、`projectId`、`appId`。

### 2. 填 config.js
把上一步複製的四個值貼進 `config.js` 的 `firebase` 裡。`adminEmails` 已經是你的 Gmail；要換管理員的話，`firestore.rules` 最上面的 `isAdmin()` 也要一起改。

### 3. 放上 GitHub Pages
1. GitHub 新增 repo，名稱 `ShareACC`（Public）。
2. 在 `F:\app_web\ShareACC` 用 PowerShell：
   ```powershell
   git init
   git add .
   git commit -m "ShareACC v1.0"
   git branch -M main
   git remote add origin https://github.com/littleban0305/ShareACC.git
   git push -u origin main
   ```
3. repo →「Settings → Pages」→ Source 選 **GitHub Actions**。推上去後會自動發布到 `https://littleban0305.github.io/ShareACC/`。
4. 回 Firebase →「Authentication → 設定 → 授權網域」→ 新增 `littleban0305.github.io`。

### 4. 自己先測一次
用管理員的 Gmail 登入 → 看到「管理」就代表成功。再用另一個帳號填新租戶表單，回管理頁核准試試看。

## 二、檔案

| 檔案 | 用途 |
|---|---|
| `index.html` | 所有頁面：首頁、規則、商店、預約、申請、我的、通知、管理 |
| `config.js` | Firebase 設定、管理員 Email、合約數字（月租、寬限期、點數…） |
| `content.js` | 網站上所有文字（沿用 ELOSKIN2 的 `data-copy` + `t()` 做法） |
| `contract.js` | 合約 v2.0 全文（規則頁） |
| `billing.js` | 帳單計算：寬限期、逾期費、停權判斷（都用台灣時間） |
| `core.js` | Firebase 初始化、登入、頁面切換、通知、共用小工具 |
| `account.js` | 我的：租約、新租戶表單、點數、帳單、通知 |
| `shop.js` | 點數商店（價格由管理員設定，上架才會出現） |
| `requests.js` | 申請：指定造型、入帳造型、免費改名、課金、代打練等、退租 |
| `booking.js` | 預約時段（一格一小時，同一格只能一人） |
| `admin.js` | 管理頁：租戶、帳單、申請、商品、點數、公告 |
| `firestore.rules` | 安全規則，**每次改完都要貼到 Firebase 發布** |
| `style.css` | 樣式（沿用 ELOSKIN2 的深色＋萊姆綠） |

## 三、Firestore 集合

| 集合 | 內容 | 誰能寫 |
|---|---|---|
| `users` | 網站暱稱、Email | 本人 |
| `tenants` | 租約：狀態、起始月、預先入帳造型、鎖定、代打練等 | 本人只能在審核中/退回/結束時填表；其他只有管理員 |
| `bills` | 帳單（id = `uid_年-月`） | 管理員 |
| `points`、`pointLedger` | 點數餘額、點數紀錄 | 管理員 |
| `shopItems` | 商店商品（管理員定價） | 管理員 |
| `requests` | 所有申請（商店兌換也是） | 本人送出、只能取消；管理員處理 |
| `bookings` | 預約（id = `日期-小時`，例如 `20261211-20`） | 租用中的本人 |
| `notifications` | 站內通知 | 本人只能發給管理員 |
| `announcements` | 公告、規則修改 | 管理員 |

## 四、規則怎麼對應到網站

- **試用月**：核准那個月是試用月，不開帳單；回鍋的人沒有試用月。
- **帳單**：管理員打開管理頁時，自動補開還沒開的月租帳單（Firebase 免費方案不能排程）。
- **逾期**：1～7 號寬限期；8 號算逾期第 1 天，每天 +NT5；逾期超過 14 天，管理頁會提示「可以停權」，按不按由你決定（合約寫「甲方可停止」）。
- **收款**：按「已收款」時，逾期費會固定下來；寬限期內收款會自動送 30 點。
- **點數**：核准時自動送首租 100 點（只送一次）。商店兌換要等管理員按「完成」才扣點，點數不夠會擋住。
- **現金付款**：課金、代打勝場、違約金、選「現金」的商品，都會加到最新一張未繳帳單；沒有未繳帳單就另開一張「其他費用」。
- **免費改名**：每 7 天一次，改成自己的預設名稱；要指定別的名稱或頭像，請在商店上架「名稱／頭像」商品（可以設定「購買時要填的欄位」）。
- **造型**：要開放提出或保留的造型，請上架到商店、分類選「武器造型」。提出後會自動下架；有設定保留價格才會出現「保留」按鈕。
- **規則修改**：在公告勾「這是規則修改」，會顯示 7 天後生效並通知所有租戶；租戶可以勾「不同意新規則」免違約金退租。

> ⚠️ `config.js` 的數字改了以後，`firestore.rules` 裡有兩個寫死的數字也要一起改：退租違約金 `100`、預先入帳造型數 `3`（`lockIndex < 3`、`preload.size() <= 3`）。

## 五、v1.0 先不做的

- **自動交易機器人**：機器人要登入同一個 Steam 帳號，會把正在玩的同學踢下線。之後可以做成只在沒人預約的時段運作。
- **Steam 登入、讀 Steam 庫存的中繼站**：需要 Cloudflare Worker 和服務帳戶金鑰，第一版用 Google/Email 登入、手動上架就夠了。
- **點數兌換碼**：之後可以從 ELOSKIN2 的 `coupons.js` 改過來。

## 六、安全提醒

- Steam 帳號密碼、Steam Guard 驗證碼**不要**放進網站或程式碼。
- `config.js` 裡的 Firebase 網頁設定是公開的沒關係，真正保護資料的是 `firestore.rules`。

## 版本紀錄

- **v1.0**（2026-12-11）：從 ELOSKIN2 改造。登入、通知、錢包改成點數、商店改成管理員定價的點數商店；新增租約、帳單、預約、申請、規則頁、管理頁。
