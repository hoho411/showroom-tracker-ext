# SHOWROOM 即時掉塔／送禮統計 Chrome 擴充功能

一個輕量、免安裝執行環境的 **Chrome 擴充功能（Manifest V3）**，適用於所有 `showroom-live.com/r/*` 直播間，幫你即時追蹤：

- **官方壇上 1–15 名即時順位**（自動對齊直播畫面壇上名單與順序）
- **每位觀眾本場已抓到的 G 數與塔數（`🗼×N`）**
- **即時掉塔／送禮流水帳**（支援塔類禮物高亮）
- **一鍵匯出 CSV**（含 UTF-8 BOM，Excel 直接打開不亂碼）

> 本專案僅供個人學習與觀賞輔助使用，與 SHOWROOM 官方無任何關聯。

---

## 功能一覽

- **全房間通用**：打開任何 `https://www.showroom-live.com/r/*` 直播頁都會自動啟用，切換房間會自動清空上一場並重新連線。
- **雙頁籤顯示**：
  - **壇上即時 (1-15)**：每 5 秒同步官方 `/api/live/stage_user_list`（備援 `/api/live/summary_ranking`），有人送禮後 1.5 秒也會立即更新，並疊加即時抓到的 G 數、塔數與主要禮物摘要。
  - **即時掉塔流水**：透過 SHOWROOM WebSocket 即時顯示每筆送禮時間、用戶、禮物、數量與分數。
- **主數字顯示切換**：可一鍵切換 **`主顯 G`**（優先顯示本場已抓 G 數）或 **`主顯 pt`**（優先顯示官方積分）。
- **門檻篩選**：可切換 `全部禮物`、`僅付費 (>0G)`、`≥ 500G`、`僅塔 / ≥ 10,000G`。
- **2.5x 活動加成開關**：切換顯示基礎 G 數或 2.5 倍活動貢獻估算值（`pt`）。
- **可拖曳／縮小面板**：標題列可自由拖曳，按 `−` 可縮小成右上角懸浮按鈕。
- **斷線自動重連**：支援開播狀態偵測與自動重連，未開播時也可按 `↻` 手動重試。

---

## 安裝教學（Chrome / Edge / Brave 等 Chromium 瀏覽器）

### 方法 A：從 GitHub Releases 下載（推薦）

1. 到本專案的 **Releases** 頁面，下載最新版本的 `showroom-tracker-ext.zip`。
2. 將 ZIP 檔案**完整解壓縮**到一個固定資料夾（例如 `C:\showroom-tracker-ext`），**之後不要刪除或移動這個資料夾**。
3. 打開 Chrome，在網址列輸入：
   ```text
   chrome://extensions/
   ```
   *(Edge 請開 `edge://extensions/`；Brave 請開 `brave://extensions/`)*
4. 開啟右上角的 **「開發人員模式」**。
5. 點選左上角 **「載入未封裝項目」**。
6. 選擇你剛才解壓縮出來的資料夾（裡面要有 `manifest.json`、`content.js`、`panel.css`）。
7. 打開或重新整理任何一個 `https://www.showroom-live.com/r/...` 直播頁面，右上角就會出現浮動統計面板！

### 方法 B：使用 Git 下載

```bash
git clone https://github.com/hoho411/showroom-tracker-ext.git
```

接著依照方法 A 的第 3～7 步載入該資料夾即可。

---

## 更新方式

1. 下載新版檔案並覆蓋原本資料夾內的檔案（或執行 `git pull`）。
2. 到 `chrome://extensions/` 找到 **SHOWROOM 即時掉塔／送禮統計**，點一下 **重新整理（↻）** 圖示。
3. 重新整理已開啟的直播分頁。

---

## 常見問題（FAQ）

### Q1. 為什麼有人在壇上，但顯示「尚未抓到禮物」或 G 數比實際少？
- SHOWROOM 官方 API **不會公開**每位觀眾歷史實付了多少 G。
- 本插件的 G 數是靠「開啟分頁後即時監聽 WebSocket + `gift_log` 補漏」逐筆累加估算。
- 若想盡量貼近實際 G 數，請在**開播時就打開該直播分頁**；中途才打開的話，超過 `gift_log` 保留範圍的舊禮物會漏算。

### Q2. 關掉直播分頁後還會繼續紀錄嗎？
- 不會。擴充功能只在該直播分頁開啟時運作。

### Q3. 這個插件會讀取我的帳號密碼或發送訊息嗎？
- 不會。插件只會讀取該直播頁的公開房間／禮物／排名資訊與接收即時廣播事件，並將你的面板偏好設定（篩選條件、縮小狀態等）保存在瀏覽器本機 `chrome.storage.local`。

### Q4. 之後如果插件突然抓不到資料怎麼辦？
- 由於使用的是 SHOWROOM 網頁前端的內部介面，而非官方對外公開 API，若官方未來修改欄位格式，可能需要更新 `content.js` 的解析邏輯。

---

## 檔案結構

```text
showroom-tracker-ext/
├── manifest.json   # Chrome 擴充功能 Manifest V3 設定
├── content.js      # 房間偵測、WebSocket 監聽、官方壇上同步與 UI 邏輯
├── panel.css       # 浮動面板樣式
├── README.md       # 使用說明與安裝教學
├── LICENSE         # MIT 授權條款
└── .gitignore
```

---

## 授權

本專案採用 [MIT License](LICENSE)。
