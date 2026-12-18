# device-hub 本機小程式

網站在 Windows 上拿不到 AULA SC380 的設定介面。這個小程式代為開啟它，再轉交給網頁，網頁上的操作完全一樣。

## 為什麼需要

SC380 的設定介面（usage page FF02，接收器和 USB 線都是）在報告描述裡只寫了長度，沒有宣告用途。Windows 上的 Chrome 是從用途推算報告格式的，所以它看不到這個介面的任何報告，也不會把它列進選擇視窗。一般的 HID 程式庫（hidapi）沒有這個限制，可以直接收發。

## 安裝與執行

需要 Python 3.10 以上。

```powershell
pip install -r requirements.txt
python device_hub_helper.py
```

看到「在 ws://127.0.0.1:47380 等待網頁連線」後，到網站頁尾按「本機小程式：啟用」。Chrome 可能會詢問是否允許網站存取本機網路上的裝置，請選允許。

不想開著主控台視窗，可以改用 `start-helper.cmd`，它用 `pythonw` 在背景執行。要開機自動執行，把 `start-helper.cmd` 的捷徑放進「啟動」資料夾（Win+R 輸入 `shell:startup`）。

## 安全性

- 只聽 `127.0.0.1`，其他電腦連不到。
- 只接受網站本身（`https://chang-ning-hao.github.io`）與 `http://localhost`、`http://127.0.0.1` 的連線；其他網頁會被拒絕。要加別的來源用 `--origin`。
- 只交出 SC380 接收器（089D:062F）與 USB 線（088D:062E）的廠商自訂介面，不會碰鍵盤或滑鼠移動等輸入介面。

## 協定

WebSocket 上一行一個 JSON。網頁端是 `src/bridge.js`，它把每個介面包成和 WebHID 一樣的 HIDDevice，驅動不需要修改。

| 方向 | 訊息 |
| --- | --- |
| 小程式 → 網頁 | `{op:'hello', version, devices}`、裝置變動時 `{op:'devices', devices}` |
| 網頁 → 小程式 | `{op:'open'|'close', id, seq}`、`{op:'send', id, reportId, data(hex), seq}` |
| 小程式 → 網頁 | `{op:'ok'|'error', seq, message?}`、`{op:'input', id, reportId, data(hex)}` |
