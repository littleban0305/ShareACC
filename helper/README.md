# ShareACC 網站小助理

放在家裡的舊手機上跑，一支程式做這幾件事：

1. **讀 Steam 庫存**：網站按「立即讀取」、庫存超過 6 小時沒更新、管理頁上架時，小助理用手機的網路去跟 Steam 讀庫存，再寫回網站。v2.3 起這是網站**唯一**的讀庫存方式。小助理平常閒著等請求，有人送出請求就馬上醒來讀；小助理 offline 時送的請求會排隊，它一啟動（看門狗叫醒、開機自動啟動、你手動開）就先讀完。手機關機或 Termux 被完全關掉時叫不醒。 v2.8.2 起使用者的物品欄連交易冷卻中（剛交易過來 7 天內不能交易）的物品也會存，網站顯示「冷卻中」；管理頁上架用的只讀現在能交易的。
2. **交易機器人（選用）**：有 `bot-config.json` 才會開，自動送 Steam 交易報價出貨，設定方式在第五節。
3. **讀租借帳號資料**（v2.7）：管理頁「租借帳號」新增帳號時只填 SteamID64，小助理會去讀 Steam 公開個人檔案（`steamcommunity.com/profiles/<SteamID64>/?xml=1`，不用 API 金鑰），寫回名稱、頭像、個人檔案是否公開、有沒有 VAC 封鎖紀錄、帳號建立日期。管理員每次打開名冊都會請它重讀一次（同一個帳號 10 分鐘內只讀一次）；小助理 offline 時會排隊，上線後補讀。跟偵測帳號被改設定共用同一個排隊，每次讀之間隔 3 秒，避免被 Steam 限流。
4. **偵測放入的物品、處理鎖定**（v2.8）：管理員登記要放進租借帳號的物品後，小助理讀主帳號和租借帳號的物品欄（每 5 分鐘一次，或管理員按「現在檢查」），物品從主帳號不見、租借帳號出現同名同磨損值的物品，就標成可鎖定並通知管理員。租戶按「申請鎖定」時，小助理檢查租約、確認點數夠，再扣點、鎖定、通知租戶和管理員。**主帳號和租借帳號的 Steam 物品欄都要設成公開**，不然讀不到。

小助理每分鐘回報一次在線狀態。網站頁尾、設定頁的 Steam 庫存卡片、管理頁都會顯示：綠點 **網站小助理 online**，超過 3 分鐘沒回報就變紅點 **網站小助理 offline**。

Steam 會擋雲端主機（Cloudflare、GitHub），但不會擋家用 Wi-Fi 或行動網路，所以要用手機跑。手機只需要連網，不用開任何連接埠，也不用 Cloudflare Tunnel。

## 從舊的「中繼站」換過來（之前有裝過的才要看）

舊版的 `relay` 資料夾在 v1.4 改名成 `helper`，原本的 `relay.mjs`、`bot.mjs` 合併成一支 `helper.mjs`。舊手機上照這樣搬：

1. 在 Termux 按 `Ctrl + C` 停掉正在跑的中繼站。
2. 依序貼上（會把舊資料夾裡的金鑰、機器人設定搬到新資料夾，沒有的檔案會跳過）：

```bash
cd ~/ShareACC
git pull
mkdir -p helper
for f in serviceAccount.json bot-config.json bot.maFile; do [ -f relay/$f ] && mv relay/$f helper/; done
[ -d relay/bot-data ] && mv relay/bot-data helper/
cd helper
npm install
./start.sh
```

3. 開機自動啟動照第四節跑一次 `./setup-keepalive.sh`，會順便把舊的開機腳本換掉。

4. 確認 `~/ShareACC/relay` 裡已經沒有重要檔案後，可以刪掉：`rm -rf ~/ShareACC/relay`

## 一、手機安裝 Termux（只做一次）

1. 到 F-Droid 下載 **Termux**（Google Play 上的版本太舊，不要用）：https://f-droid.org/packages/com.termux/
2. 再裝 **Termux:Boot**（開機自動啟動用）：https://f-droid.org/packages/com.termux.boot/ 。要跟 Termux 從同一個地方下載（都用 F-Droid），不然裝不起來。裝完先打開它一次。
3. 打開 Termux，依序貼上：

```bash
pkg update -y && pkg upgrade -y
pkg install -y nodejs git
termux-setup-storage
git clone https://github.com/littleban0305/ShareACC.git
cd ShareACC/helper
npm install
```

`termux-setup-storage` 會跳出權限視窗，按允許。

## 二、放入 Firebase 服務帳戶金鑰（只做一次）

1. 電腦打開 Firebase Console → 你的專案 → 左上齒輪「專案設定」→「服務帳戶」分頁。
2. 按「產生新的私密金鑰」，會下載一個 `.json` 檔。
3. 把這個檔案傳到小助理手機的「下載」資料夾（用 LINE 傳給自己、USB 或 Google 雲端硬碟都可以）。
4. 在 Termux 執行（檔名換成你下載的名字）：

```bash
cp ~/storage/downloads/你的檔名.json ~/ShareACC/helper/serviceAccount.json
```

這個金鑰等於整個資料庫的管理員權限：**不要傳給別人、不要上傳到 GitHub**（專案的 `.gitignore` 已經排除它了）。

## 三、啟動

```bash
cd ~/ShareACC/helper
./start.sh
```

看到「網站小助理啟動」和「讀庫存功能就緒」就成功了，網站頁尾會出現綠點「網站小助理 online」。程式當掉或斷網時，`start.sh` 會自己重開；每次重開也會順便更新到 GitHub 上的最新版本。

## 四、讓它一直開著（v2.3）

1. **關掉電池最佳化**：手機設定 → 應用程式 → Termux → 電池 → 選「不受限制」（或「不要最佳化」）。vivo 手機另外到 設定 → 電池 → 背景耗電管理（名稱可能略有不同）→ Termux → 允許背景高耗電。
2. 通知欄的 Termux 通知不要滑掉。`start.sh` 會自動開啟 wake lock（喚醒鎖：螢幕關掉時手機也不會睡著）。
3. 確認第一節的 Termux:Boot 已經裝好、打開過一次，然後在 Termux 跑一次：

```bash
cd ~/ShareACC/helper
./setup-keepalive.sh
```

它會裝 `cronie`（定時執行程式的工具），然後設定好兩件事：

- **開機自動啟動**：手機重開機後，Termux:Boot 會在背景啟動小助理。
- **看門狗**：每 15 分鐘檢查一次，小助理沒在跑（例如 Termux 視窗被關掉）就在背景叫醒它；卡住超過 5 分鐘沒反應就重開。

之後 `./start.sh` 照常用：如果背景已經有一個小助理在跑，會先把它關掉再由你這個視窗執行，不會變成兩個。背景執行的紀錄在 `~/helper.log`，看最新的用 `tail -f ~/helper.log`（`Ctrl + C` 離開）。

接上充電器、連家裡 Wi-Fi 放著就好。

## 五、交易機器人（選用）

裝好之後，網站的訂單就能自動出貨：

- **購買訂單**（只用點數付款、商品是從 Steam 庫存上架的）：買家一下單，機器人就自動送出 Steam 交易報價。
- 買家在 Steam 按接受 → 訂單自動完成、扣點數、扣庫存、寫錢包紀錄、通知買家；拒絕或 24 小時沒接受 → 訂單自動取消，不扣點數。
- 自訂商品、機器人庫存找不到的物品、Steam 出錯：訂單會標成「需要手動處理」並通知管理員，修好後可以按「重新交給小助理」。
- **賣回**（v1.6）：租戶在訂單卡片按「賣回」→ 機器人送交易報價向租借帳號要回那件物品（機器人不給東西）→ 對方在 Steam 接受後，自動退當初點數價格的 80%（管理頁可改）、寫點數紀錄、通知；拒絕或沒接受就不退。租借帳號的 Steam 庫存要設成**公開**，機器人才找得到物品。

### 兩種模式

| | 全自動 | 半自動（不用 maFile） |
|---|---|---|
| 帳號 | 另開一個機器人帳號（要消費滿 5 美元） | 直接用你現有的主帳號 |
| 驗證器 | 用 SDA 綁，拿得到密鑰 | 保留官方 Steam App 的驗證器，不用移除 |
| 送報價 | 機器人自己確認 | 機器人送出後，你要在手機 Steam App →「確認」按一下，管理頁也會收到通知 |
| 設定 | 下面第 1～4 步全部 | 跳過第 1、2 步，`bot-config.json` 只填 `accountName`、`password`，刪掉 `maFile` 那行 |

半自動第一次啟動要在 Termux 手動跑 `node helper.mjs`，它會問 Steam App 上的驗證碼，輸入一次之後就會記住登入狀態（存在 `bot-data/`，大約半年後才要再輸入）。半自動預設**不會**拒絕別人送給你的報價，因為那是你的主帳號；機器人只會送已經上架的物品。

### 1. 準備機器人帳號

建議**另外開一個 Steam 帳號**專門當機器人，把要賣的物品放進去。這個帳號要符合：

- 不是受限帳號：在 Steam 商店累積消費滿 5 美元（儲值錢包也算）。
- 庫存設成公開（個人檔案 → 隱私設定 → 庫存：公開）。
- 有 Steam 手機驗證器，而且拿得到驗證器的密鑰（shared_secret、identity_secret）。官方 Steam App 拿不到，所以要用下面的 SDA 綁。

> 如果想用現有的帳號，而且它已經用官方 Steam App 開了驗證器，就要先移除再改用 SDA 綁，**Steam 會因此鎖交易 15 天**，所以才建議開新帳號。

### 2. 用 Steam Desktop Authenticator（SDA）綁驗證器（在 Windows 電腦做）

1. 下載 SDA：https://github.com/Jessecar96/SteamDesktopAuthenticator/releases （下載最新版的 zip，解壓縮後執行 `Steam Desktop Authenticator.exe`）。
2. 問要不要加密時**留空、不要加密**（加密的話手機上的機器人讀不了）。
3. 按「Setup New Account」，登入機器人帳號，照畫面輸入手機號碼和簡訊驗證碼。
4. 會給你一組 **R 開頭的復原碼**，一定要抄下來收好（之後換手機或出問題要用）。
5. 完成後，SDA 資料夾裡的 `maFiles` 會有一個 `一串數字.maFile` 檔案。

綁好驗證器的前 7 天，Steam 會暫留這個帳號的交易，機器人會回報「機器人帳號的交易會被暫留」，等 7 天過了就好。

### 3. 放到小助理手機

1. 把 `.maFile` 傳到手機的「下載」資料夾（跟服務帳戶金鑰一樣的方法）。
2. 在 Termux 執行（檔名換成你的）：

```bash
cd ~/ShareACC/helper
cp ~/storage/downloads/一串數字.maFile bot.maFile
cp bot-config.example.json bot-config.json
nano bot-config.json
```

3. 在 `nano` 裡填好（改完按 `Ctrl + O`、`Enter` 存檔，再按 `Ctrl + X` 離開）：

| 欄位 | 填什麼 |
|---|---|
| `accountName` | 機器人帳號的登入名稱（不是暱稱） |
| `password` | 機器人帳號的密碼 |
| `maFile` | 保持 `bot.maFile` |
| `autoPurchase` | `true` 購買訂單自動出貨；`false` 全部都要管理員按「交給小助理出貨」 |
| `offerTimeoutMinutes` | 報價多久沒接受就收回，預設 1440（24 小時） |
| `ownerSteamIds` | 你自己主帳號的 SteamID64，例如 `["7656119xxxxxxxxxx"]`。從這些帳號送給機器人的物品（機器人不用給東西）會自動收下，方便補貨 |
| `declineUnknownOffers` | `true` 其他人送來的報價一律拒絕 |
| `ntfyTopic` | 選填。報價要在 Steam App 確認時推播到手機的 ntfy 頻道名稱，見下面「手機推播提醒」；留空就不送 |

`bot-config.json` 和 `bot.maFile` 等於整個機器人帳號的鑰匙：**不要傳給任何人、不要貼到聊天室**。`.gitignore` 已經排除它們，不會被上傳。

### 4. 第一次啟動

```bash
cd ~/ShareACC/helper
git pull
npm install
node helper.mjs
```

看到「已登入 Steam」和「交易功能就緒」就成功了，按 `Ctrl + C` 停掉，之後用 `./start.sh` 啟動（有 `bot-config.json` 就會連交易功能一起開）。管理頁「設定」分頁會顯示「網站小助理 online（購買訂單自動出貨）」。

### 手機推播提醒（選用，半自動模式建議開）

半自動模式每次送出報價都要你到 Steam App 按確認。設定好之後，小助理一送出要確認的報價，手機就會跳通知，寫著哪筆訂單、哪些物品。

1. 手機到 Play 商店裝 **ntfy**（免費、不用註冊）。
2. 打開 ntfy → 右下角「+」→ 頻道名稱（Topic）填一個**只有你知道、很難猜**的名字，例如 `shareacc-k8q2v7xm`（只能用英文、數字、`_`、`-`，6～64 個字）→「訂閱」。誰知道這個名字誰就收得到通知，所以不要用太簡單的。
3. 在舊手機 Termux：

   ```bash
   cd ~/ShareACC/helper
   nano bot-config.json
   ```

   加上一行 `"ntfyTopic": "shareacc-k8q2v7xm",`（換成你的頻道名稱，記得前一行結尾要有逗號），`Ctrl + O`、`Enter` 存檔，`Ctrl + X` 離開。
4. 重開小助理（`Ctrl + C` 停掉，再 `./start.sh`）。看到「報價要確認時會推播到 ntfy App」就成功了。

通知只寫訂單編號和物品名稱，不會有密碼、金鑰或交易連結。收到通知後打開 Steam App →「確認」，**先核對物品和對方帳號**，沒問題再按確認；物品或對象不對就按取消。

### 5. 網站這邊要做的

- 把網站 `steam-config.js` 的 `inventorySteamId` 換成機器人帳號的 SteamID64（機器人啟動時會印出來，傳給 Claude 改就好），這樣管理頁「上架」讀到的才是機器人的庫存（機器人只能送自己庫存裡的東西）。
- Firebase Console → Firestore → 規則：貼上最新的 `firestore.rules` 並發布。

### 注意

- 機器人處理中的訂單不能按「完成出貨」，避免重複出貨；按「取消訂單」會自動收回報價。
- 買家的 Steam 如果會被暫留交易（通常是手機驗證器沒開滿 7 天），機器人會直接取消訂單並說明原因。
- CS2 有交易保護：交易後 7 天內，任一方都能在 Steam 把交易撤銷，物品會各自退回，但網站這邊的訂單和點數不會自動退。遇到的話請手動處理。所以賣回要等物品收到滿 7 天。
- 機器人從賣回收到的物品，7 天內不能再交易，這段時間上架頁也不會出現它們。

## 六、偵測偷改設定（v1.9，v2.1 改成每位租戶各自一個帳號）

小助理每 10 分鐘輪流讀每位租戶租的帳號的**公開**資料，跟管理頁存的「正確設定」比對：名稱、頭像、自訂網址、個人檔案公開狀態、庫存公開狀態，還有庫存有沒有物品不見。名稱和頭像照合約第五條：每個帳號每 7 天第一次換（兩個一起換也算一次）不記違規，小助理會自動更新正確設定並推播告知；7 天內再換才記違規。只讀公開網頁，不需要租借帳號的密碼或 Steam Guard。

1. 小助理更新到最新版並重開（`git pull` → `./start.sh`）。不用 `npm install`，沒有新套件。
2. 網站「管理 → 租戶」點進那位租戶，在「偵測偷改設定」填**他租的帳號的 SteamID64**（17 位數字）→「儲存」。小助理會馬上讀一次。（v2.0 以前在全站設定填過的，會自動搬到當時唯一在租的那位租戶名下，不用重填。）
3. 讀到之後確認畫面上「現在」那欄都正確，按「把現在的設定設為正確設定」（按兩下確認）。
4. 之後抓到變動：手機 ntfy 會跳通知，標題會寫是哪位租戶的帳號（用 `bot-config.json` 的同一個 `ntfyTopic`；沒設定就只記紀錄不推播），網站自動在那位租戶名下記一筆違規。同一個變動只記一次。
5. 如果是你自己改的：按「把現在的設定設為正確設定」更新，再把那筆違規「撤銷」。

注意：
- 租借帳號的庫存要公開，才讀得到物品。
- 刪掉的租戶不會再被檢查。
- 賣回時小助理自己拿走的物品不算「不見」。你自己把物品賣掉或交易走，會被記成物品不見，撤銷就好，或先按「設為正確設定」。

## 常見問題

- **網站一直顯示紅點「網站小助理 offline」**：確認 Termux 裡程式還在跑、手機有網路。有跑過 `./setup-keepalive.sh` 的話，最慢 15 分鐘看門狗會自己叫醒它。小助理每分鐘回報一次在線狀態，超過 3 分鐘沒回報就會顯示 offline。另外要確認 Firestore 規則已經發布最新版（v1.4 改了在線狀態的位置）。
- **「Steam 庫存不是公開的」**：Steam → 個人檔案 → 編輯個人檔案 → 隱私設定，把「庫存」改成公開。
- **「Steam 暫時限流」**：Steam 嫌讀太多次，小助理會等 90 秒後自己重試，不用管它。
- **Termux 常常整個被關掉**：Android 12 以後系統可能會自動關掉 Termux 開的背景程式。先確認第四節的電池設定；還是一樣的話，到「開發人員選項」找「停用子程序限制」（Android 13 以後才有）打開。
- **耗電/記憶體**：閒置時幾乎不吃電，記憶體大約 100 MB（開交易機器人再多約 100 MB），舊手機就夠用。
- **機器人說「Steam 要求電子郵件驗證碼」**：代表這個帳號沒有用 SDA 綁驗證器，回到第五節第 2 步。
- **機器人說「maFile 打不開，可能有加密」**：在 SDA 的「Manage Encryption」把密碼留空移除加密，再重新複製 maFile。
