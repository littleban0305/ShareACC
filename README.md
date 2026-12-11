# ShareACC v1.3.4

同學專屬的 CS2 Premier 帳號月租網站。由 ELOSKIN2 複製而來，功能和 ELOSKIN2 一樣，只把名稱和內容換成 ShareACC（EC 改成點數，1 點 = NT1）。網址：https://littleban0305.github.io/ShareACC/

- Firebase 專案：`shareacc-8c4b1`
- Steam 登入先關掉了（要另外為新的 Firebase 專案部署 Cloudflare Worker 才能用）

推送到 `main` 後，GitHub Actions（`.github/workflows/pages.yml`）會自動發布到 GitHub Pages。

## 架構

| 部分 | 放哪裡 | 用途 |
|---|---|---|
| 網站 | GitHub Pages（這個 repo） | 純前端，沒有自己的伺服器 |
| 資料庫、登入 | Firebase（Spark 免費方案） | Auth：Email、Google、Steam；Firestore 存所有資料 |
| Steam 登入 | Cloudflare Worker（`steam-auth-worker.js`） | Steam OpenID 驗證後簽發 Firebase Custom Token |
| 讀 Steam 庫存 | 家裡手機的中繼站（`relay/`） | Steam 會擋雲端主機，所以用家用網路讀；說明見 [relay/README.md](./relay/README.md) |
| 自動出貨 | 同一支手機的交易機器人（`relay/bot.mjs`） | 送 Steam 交易報價、買家接受後自動完成訂單；設定見 [relay/README.md](./relay/README.md) 第五節 |
| 市價 | SteamAnalyst API | 每位使用者在個人頁貼自己的免費金鑰；查到的價格存進 `marketPrices` 大家共用 |
| 點數 | — | 1 點 = NT1 |

## 主要檔案

- `index.html`：所有頁面（首頁、商店、交易、個人、儲值、通知、管理）
- `content.js`：網站上所有文字。改文案只要改這裡，HTML 用 `data-copy` 系列屬性、JS 用 `t("區塊.鍵名")` 讀取
- `app.js`：商店、交易、個人頁（金鑰、庫存讀取）、手機選單
- `auth.js`：Firebase 初始化、登入、個人資料
- `admin.js`：管理頁（商品、上架、訂單、儲值、Q&A）
- `orders.js`：購買與交易訂單、通知
- `wallet.js`：點數錢包與儲值
- `bills.js`、`bills.css`：月租帳單（帳單頁 `#bills`、管理頁「帳單」、自動發帳單通知）
- `rules.js`、`rules.css`：規則頁（合約 v2.0），條文寫在 `content.js` 的 `rules`，改合約只要改那裡
- `coupons.js`：折價券、禮品券（管理頁「禮券」建立，使用者在「兌換禮券」頁兌換、購物車選券）
- `prices.js`：SteamAnalyst 查價（每分鐘 30 次、24 小時 100 次排隊）
- `inventory-import.js`：書籤、剪貼簿讀庫存
- `item-details.js`：從 Steam 資料抓磨損等級、磨損值、圖案編號、StatTrak™、貼紙、吊飾、命名牌（網站和中繼站共用）
- `firestore.rules`：Firestore 安全規則，**每次改完都要到 Firebase Console → Firestore → 規則 貼上並發布**
- `mobile.css`：手機版（720px 以下）排版

## Firestore 集合

| 集合 | 內容 |
|---|---|
| `listings` | 上架商品 |
| `siteSettings/faq` | 首頁 Q&A |
| `orders`、`notifications` | 訂單、通知 |
| `wallets`、`walletTransactions`、`topups` | 點數餘額、紀錄、儲值申請 |
| `userProfiles` | 顯示名稱、Steam 交易連結 |
| `userSecrets` | 使用者自己的 SteamAnalyst 金鑰（只有本人讀寫） |
| `userInventories` | 使用者的 Steam 庫存（同步到不同裝置） |
| `inventoryRequests`、`relayStatus`、`adminInventory` | 中繼站的請求、中繼站和交易機器人的在線狀態（`relayStatus/inventory`、`relayStatus/bot`）、管理頁上架用庫存 |
| `marketPrices` | 共用的 SteamAnalyst 價格快取 |
| `productFavorites`、`productFavoriteCounts` | 收藏 |
| `rentals`、`bills` | 租戶（開始月、第一期帳單、月租、已發過的通知）、繳費紀錄（文件 id = `uid_YYYY-MM`） |
| `coupons`、`userCoupons` | 禮券（代碼當文件 id，只有知道代碼才讀得到）、使用者領到的券 |

## Cloudflare Worker（Steam 登入）

`steam-auth-worker.js` 只負責 Steam 登入（讀庫存已經改由中繼站處理）。更新時把整份貼進 Cloudflare Dashboard → Workers & Pages → `eloskin2` 的編輯器並部署。需要的設定：

- 變數 `ALLOWED_ORIGINS`：`https://littleban0305.github.io`
- Secret `FIREBASE_SERVICE_ACCOUNT_EMAIL`、`FIREBASE_PRIVATE_KEY`：Firebase 服務帳戶的 `client_email` 和 `private_key`
- Secret `STEAM_STATE_SECRET`：自己產生的隨機字串（至少 32 位元組）

## 待辦與已知問題

統一記在 Claude Docs 的「ELOSKIN2 專案分析」文件。

## 版本紀錄

- **v1.3.4**（2026-12-11）：Steam 交易連結改成選填，商店下單不用先填（交易頁和禮品券還是要）。Firestore 規則有改，要重新發布。
- v1.3.3（2026-12-11）：禮券代碼範例改成 SHARE-2026；儲值說明和範例改成當面付現金的寫法。
- v1.3.2（2026-12-11）：修正市價換算，物品庫總值、物品詳細視窗市價、交易頁估價改成 1 點 = NT1（原本多算約 33 倍）。
- v1.3.1（2026-12-11）：商店、購物車、訂單、儲值、交易頁的金額單位從「EC」改成「點」。
- v1.3（2026-12-11）：新增月租帳單。每月 1 號出帳、1～7 號寬限、逾期每天加 NT5、逾期超過 14 天標示可停權；管理頁「帳單」新增租戶、按「已收款」；管理員打開網站時自動發帳單通知。新增 Firestore 集合 `rentals`、`bills`（規則要重新發布）。
- v1.2（2026-12-11）：新增線上規則頁（導覽列「規則」，`#rules`），放租借合約 v2.0 第一到十一條，可點開收合。
- v1.1.1（2026-12-11）：改用新網址 littleban0305.github.io/ShareACC。
- v1.1（2026-12-11）：改回 ELOSKIN2 原本的功能，名稱、文字、logo 換成 ShareACC；EC → 點數（1 點 = NT1）；Firebase 換成 shareacc 專案；Steam 登入先隱藏。
- v1.0：自己重寫的版本（已撤掉）。
