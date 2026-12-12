# ShareACC v2.3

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
| 網站小助理 | 家裡舊手機（`helper/`） | 一支程式：讀 Steam 庫存（Steam 會擋雲端主機，所以用家用網路讀）＋選用的交易機器人（送交易報價自動出貨）＋每 10 分鐘偵測租借帳號有沒有被偷改設定。網站用綠點 online／紅點 offline 顯示它在不在線；安裝說明見 [helper/README.md](./helper/README.md) |
| 點數 | — | 1 點 = NT1 |

## 主要檔案

- `index.html`：所有頁面（首頁、商店、個人、儲值、通知、管理、規則）
- `content.js`：網站上所有文字。改文案只要改這裡，HTML 用 `data-copy` 系列屬性、JS 用 `t("區塊.鍵名")` 讀取
- `app.js`：商店、個人頁（庫存讀取、網站小助理狀態）、手機選單
- `auth.js`：Firebase 初始化、登入、個人資料
- `admin.js`：管理頁（商品、「上架商品」跳出視窗、分頁切換）
- `tenants.js`：管理頁「租戶」分頁（v2.0）：租戶卡片、點進租戶看帳單／訂單／儲值／帳號監控／違規／點數紀錄、其他使用者
- `orders.js`：購買訂單、通知
- `sellback.js`：賣回換點數（訂單卡片上的「賣回」按鈕、儲值頁的「CS2 皮膚儲值」、管理頁「設定」分頁的退幾成設定）
- `wallet.js`：點數錢包與儲值
- `watch.js`：偵測偷改設定（v2.1 起每位租戶各自一組：租戶頁裡的帳號監控和違規紀錄、帳單頁的違規紀錄）；小助理那邊是 `helper/watch.mjs`
- `bills.js`、`bills.css`：月租帳單（帳單頁 `#bills`、管理頁「租戶」、自動發帳單通知、準時繳費送點、首次租借送點）
- `rules.js`、`rules.css`：規則頁（合約 v2.0）。v2.1 起條文從 Firestore `siteSettings/rules` 讀，還沒存過就用 `content.js` 的 `rules`
- `rules-admin.js`：管理頁「規則」分頁，編輯合約條文（v2.1）
- `item-details.js`：從 Steam 資料抓磨損等級、磨損值、圖案編號、StatTrak™、貼紙、吊飾、命名牌（網站和網站小助理共用）
- `firestore.rules`：Firestore 安全規則，**每次改完都要到 Firebase Console → Firestore → 規則 貼上並發布**
- `mobile.css`：手機版（720px 以下）排版

## Firestore 集合

| 集合 | 內容 |
|---|---|
| `listings` | 上架商品 |
| `orders`、`notifications` | 訂單、通知 |
| `wallets`、`walletTransactions`、`topups` | 點數餘額、紀錄、儲值申請 |
| `userProfiles` | 顯示名稱、Steam 交易連結（管理員可讀，新增租戶時挑人用） |
| `userInventories` | 使用者的 Steam 庫存（只有網站小助理能寫，網站只能讀） |
| `inventoryRequests`、`helperStatus`、`adminInventory` | 讀庫存請求、網站小助理的在線狀態（`helperStatus/main`）、管理頁上架用庫存 |
| `productFavorites`、`productFavoriteCounts` | 收藏 |
| `rentals`、`bills` | 租戶（開始月、第一期帳單、月租、已發過的通知）、繳費紀錄（文件 id = `uid_YYYY-MM`） |
| `sellBacks`、`siteSettings/sellBack` | 賣回申請（文件 id = `訂單id_第幾項_第幾件`，同一件只會有一筆）、賣回退幾成（預設 80%） |
| `watchSettings`、`watchStates`、`violations` | 每位租戶租的帳號監控設定（文件 id = 租戶 uid）、小助理讀到的結果、違規紀錄（v2.1；舊的 `siteSettings/accountWatch` 只留著搬資料用） |
| `siteSettings/rules` | 合約條文（管理頁「規則」分頁存的） |
| `pointRewards` | 送過的點數（準時繳費 `uid_YYYY-MM`、首次租借 `uid_welcome`），只能新增不能改刪，避免重複送 |

## Cloudflare Worker（Steam 登入）

`steam-auth-worker.js` 只負責 Steam 登入（讀庫存由網站小助理處理）。更新時把整份貼進 Cloudflare Dashboard → Workers & Pages → `eloskin2` 的編輯器並部署。需要的設定：

- 變數 `ALLOWED_ORIGINS`：`https://littleban0305.github.io`
- Secret `FIREBASE_SERVICE_ACCOUNT_EMAIL`、`FIREBASE_PRIVATE_KEY`：Firebase 服務帳戶的 `client_email` 和 `private_key`
- Secret `STEAM_STATE_SECRET`：自己產生的隨機字串（至少 32 位元組）

## 待辦與已知問題

統一記在 Claude Docs 的「ELOSKIN2 專案分析」文件。

## 版本紀錄

- **v2.3**（2026-12-12）：網站只靠網站小助理讀庫存。刪掉書籤、剪貼簿、手動貼上這些讀法（設定頁和管理頁上架都是），也不再把庫存存在瀏覽器裡，一律從雲端讀小助理寫回來的結果；Firestore 規則改成只有小助理能寫 `userInventories`。小助理 offline 時也能按「立即讀取」，請求會排隊，小助理醒來就先處理；小助理每分鐘也會主動查一次排隊的請求，讀到一半被關掉的請求 5 分鐘後會重讀，連續 5 分鐘連不上 Firestore 會自己重開。新增 `helper/setup-keepalive.sh`（開機自動啟動＋每 15 分鐘看門狗 `helper/watchdog.sh`），`start.sh` 會先關掉背景已經在跑的小助理，保證只有一個。
- **v2.1.1**（2026-12-12）：手機版導覽列改成固定在畫面底部、一直顯示的分頁列，項目跟電腦版導覽列一樣（首頁、商店、規則，管理員多一個管理）。拿掉手機版的漢堡選單和它裡面多出來的項目（儲值、帳單、通知、個人頁面、收藏庫、設定），這些照電腦版從右上角的點數、鈴鐺、頭像進去。頁面底部留出分頁列的高度，彈出視窗和購物車蓋在分頁列上面，iPhone 底部的安全區域有留空間。Firestore 規則和小助理都沒改。
- **v2.1**（2026-12-12）：管理頁再整理＋手機版排版。「上架」分頁拿掉，改成「商品」分頁右上角「上架商品」按鈕，按下跳出視窗（原本的自創物品、從 Steam 庫存匯入都在裡面）。新增「設定」分頁放網站總設定（網站小助理狀態、賣回退幾成）。偵測偷改設定搬進每位租戶的頁面，每位租戶各自設定自己租的帳號 SteamID64、正確設定、監控狀態和違規；小助理會輪流檢查每個帳號，原本那一組設定自動搬到目前那位租戶名下，不用重設。新增「規則」分頁，可以改每一條的標題和內容、新增、刪除、上下移動，存到 Firestore，規則頁改讀這份。手機版用 360／390／430px 每頁檢查過：修正租戶頁被監控區撐寬、上架視窗被頂欄蓋住（手機上改成全螢幕）、首頁標題被武器圖蓋住、購物車超出畫面、管理頁「設定」分頁被擠出去，按鈕放大到約 40px 高。Firestore 規則有改，要重新發布；小助理要更新。
- **v2.0**（2026-12-12）：管理頁重整。「訂單」「儲值」「帳單」三個分頁合併成「租戶」：最上面是設定區（網站小助理狀態、賣回比例、租借帳號監控），下面是租戶卡片（名稱、本期帳單狀態、點數、待處理數量）和「新增租戶」按鈕（可以從註冊的使用者挑，也可以貼 ID）；點進租戶看他的帳單與設定、訂單與賣回、儲值申請、違規紀錄、點數紀錄。不是租戶的人的訂單／儲值和還沒指定租戶的違規放在「其他使用者」。待確認訂單、待處理賣回、待審儲值、新違規會在卡片和分頁標籤上顯示數字。Firestore 規則有改（管理員可以讀 `userProfiles`），要重新發布；小助理沒改。
- **v1.9.3**（2026-12-12）：刪掉常見問題（Q&A）：首頁區塊、管理頁 Q&A 分頁、預設問題文字、相關程式和樣式都拿掉；規則頁的收合樣式搬到 `rules.css`。Firestore 規則刪掉 `siteSettings/faq`，要重新發布（不發布也不影響網站）。小助理沒改。
- **v1.9.2**（2026-12-12）：刪掉多餘的介紹文字，保持網站簡潔：拿掉首頁 FAQ 副標題、偷改設定區塊的說明段落；縮短 CS2 皮膚儲值、儲值方式、帳單、個人資料設定的提示。合約和規則條文沒動。Firestore 規則和小助理都沒改。
- **v1.9.1**（2026-12-12）：偵測偷改設定照合約第五條，名稱和頭像每 7 天第一次換（兩個一起換算一次）不記違規，小助理自動更新正確設定並推播告知，7 天內再換才記；拿掉 Steam 等級檢查；刪掉 `steam-config.js` 沒用到的 `tradeOfferUrl`。Firestore 規則沒改，小助理要更新重開。
- **v1.9**（2026-12-12）：偵測偷改設定。網站小助理（`helper/watch.mjs`）每 10 分鐘讀租借帳號的公開資料（名稱、頭像、自訂網址、個人檔案公開狀態、庫存公開狀態、庫存有沒有物品不見；v1.9.1 拿掉 Steam 等級），跟管理頁「帳單」最上面存的正確設定比對；有變動就推播到 ntfy，並在 `violations` 自動記一筆違規（同一個變動只記一次，金額預設 0 由管理員填，可以撤銷）。租戶在帳單頁看得到自己的違規紀錄。Firestore 規則有改（新增 `siteSettings/accountWatch`、`accountWatch`、`violations`），要重新發布；小助理要更新重開。
- **v1.8**（2026-12-12）：儲值頁的「CS2 皮膚儲值」上線。選了之後列出可以賣回的物品（在商店用點數買、收到滿 7 天、還沒賣回的），每件顯示能退幾點（照管理頁設定的賣回比例），按「賣回」走 v1.6 同一套流程：網站小助理送交易報價向租借帳號要回物品，接受後才把點數加進錢包。和訂單卡片上的賣回按鈕共用同一筆紀錄（`sellBacks/{訂單id}_{第幾項}_{第幾件}`），不會重複賣。Firestore 規則和小助理都沒改。
- **v1.7**（2026-12-12）：網站只賣 CS2。拿掉 ROBLOX RIVALS 和「其他商品」：商店的「遊戲」篩選、Rivals 小遊戲篩選、「競爭者」和「Rivals 道具」分類、首頁對應的分類格子、管理頁上架表單的「遊戲」欄和自訂類別欄。商店一律顯示 CS2 的篩選（類型、磨損、稀有度、StatTrak、貼紙、吊飾）。Firestore 規則改成商品的 `game` 只能是 `CS2`、`category` 只能是 CS2 的八種分類（要重新發布規則）。以前上架的非 CS2 商品不會出現在商店，管理頁還看得到，可以刪掉。
- **v1.6.1**（2026-12-12）：網站小助理送出要在 Steam App 手動確認的報價時，可以推播到手機的 ntfy App（`bot-config.json` 選填 `ntfyTopic`，設定見 `helper/README.md`「手機推播提醒」）。網站和 Firestore 規則沒改。
- v1.6（2026-12-12）：賣回換點數。從網站商店用點數買的物品，在訂單卡片按「賣回」→ 網站小助理送交易報價向租借帳號要回那件物品 → 對方在 Steam 接受後才退點，退當初點數價格的 80%（管理頁「訂單」上方可以改）；拒絕或逾時不退。物品收到滿 7 天才能賣回（Steam 交易保護），按鈕會顯示還要等幾天；同一件不能重複賣。小助理購買完成時會記下物品送到租借帳號後的新 assetid。新增集合 `sellBacks`、`siteSettings/sellBack`，`firestore.rules` 有改，要重新發布；舊手機的小助理要更新。
- v1.5.1（2026-12-12）：刪掉交易頁（網頁、交易訂單、相關程式和樣式）和禮券功能（兌換禮券頁、管理頁「禮券」、購物車選券、禮品訂單、`coupons.js`、`coupons.css`、集合 `coupons`、`userCoupons` 的規則）；網站小助理也拿掉交易訂單和禮券的處理，只出貨購買訂單。商店購買、點數、帳單不變。`firestore.rules` 有改，要重新發布。
- v1.5（2026-12-12）：點數獎勵。寬限期內（每月 7 號以前，含 7 號）按「已收款」自動送租戶 30 點並寫進點數紀錄，帳單顯示「準時 +30 點」，逾期不送；租戶卡片新增「送首次租借 50 點」按鈕（每人一次）；合約第三條首次租借改成 50 點。新增集合 `pointRewards`，`firestore.rules` 有改，要重新發布。
- v1.4（2026-12-12）：刪掉 SteamAnalyst 市價功能（金鑰、市價顯示、`prices.js`、`marketPrices`、`userSecrets`），商品改由管理員上架定價；庫存中繼站和交易機器人合併成「網站小助理」（`relay/` 改名 `helper/`，主程式 `helper.mjs`），網站頁尾、庫存卡片、管理頁顯示綠點 online／紅點 offline；交易頁因為要靠市價估價，先隱藏。`firestore.rules` 有改，要重新發布。
- v1.3.4（2026-12-11）：Steam 交易連結改成選填，商店下單不用先填（交易頁和禮品券還是要）。Firestore 規則有改，要重新發布。
- v1.3.3（2026-12-11）：禮券代碼範例改成 SHARE-2026；儲值說明和範例改成當面付現金的寫法。
- v1.3.2（2026-12-11）：修正市價換算，物品庫總值、物品詳細視窗市價、交易頁估價改成 1 點 = NT1（原本多算約 33 倍）。
- v1.3.1（2026-12-11）：商店、購物車、訂單、儲值、交易頁的金額單位從「EC」改成「點」。
- v1.3（2026-12-11）：新增月租帳單。每月 1 號出帳、1～7 號寬限、逾期每天加 NT5、逾期超過 14 天標示可停權；管理頁「帳單」新增租戶、按「已收款」；管理員打開網站時自動發帳單通知。新增 Firestore 集合 `rentals`、`bills`（規則要重新發布）。
- v1.2（2026-12-11）：新增線上規則頁（導覽列「規則」，`#rules`），放租借合約 v2.0 第一到十一條，可點開收合。
- v1.1.1（2026-12-11）：改用新網址 littleban0305.github.io/ShareACC。
- v1.1（2026-12-11）：改回 ELOSKIN2 原本的功能，名稱、文字、logo 換成 ShareACC；EC → 點數（1 點 = NT1）；Firebase 換成 shareacc 專案；Steam 登入先隱藏。
- v1.0：自己重寫的版本（已撤掉）。
