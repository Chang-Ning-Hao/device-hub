# Device Hub

用瀏覽器（WebHID）設定桌面周邊的驅動程式庫。純 ES module，不需要建置，也不用安裝驅動或常駐程式。

控制網站在 [device-hub-web](https://github.com/Chang-Ning-Hao/device-hub-web)。

| 裝置 | 檔案 | 可以做的事 |
| --- | --- | --- |
| AULA SC380 滑鼠（2.4G 接收器 089D:062F、USB 線 088D:062E） | `src/aula-sc380.js` | 讀電量與 DPI 檔位；設定 5 段 DPI、回報率、休眠、按鍵防抖 |
| Ctrl 87 鍵盤（USB 線 36B0:2009） | `src/ctrl87.js` | 讀韌體、電量與全部設定；背光、點陣螢幕、回報率、全鍵無衝、Mac 模式、Win 鎖、Snap Tap、休眠；寫入 GIF 動畫 |
| AL80 鍵盤螢幕（USB 線 28E9:30AF） | `src/al80-screen.js` | 同步時間日期；寫入 96×160 圖片與 GIF 動畫（兩個欄位加開機動畫）、播放速度；切換主頁／圖片／GIF 畫面；刪除圖片與 GIF |
| 點陣圖案 | `src/matrix.js` | 預設動畫、平移、FOCUS LAB 點陣 JSON 匯入匯出 |

SC380 和 Ctrl 87 的協定是從 Desk Hub（Python／hidapi 版）移植過來的，原本是照廠商驅動（`CBMouse.exe`）和 FOCUS LAB 網頁設定工具送出的封包整理而成。AL80 螢幕的協定是從廠商的「AL80 Screen Custom」（`MK856.exe`、`RgDeviceManage.dll`）反組譯整理的。只送那些工具對這些型號會送的指令。

## 使用

```js
import { AulaSC380, Ctrl87, AL80Screen, al80, requestDevice, grantedDevices } from './src/index.js';

// 第一次：要在按鈕的 click 事件裡呼叫，瀏覽器會跳出選擇裝置的視窗
const mouse = await requestDevice(AulaSC380);
await mouse.open();
console.log(await mouse.read());          // { state, level, charging, stages, current, ... }
await mouse.applyDpi([800, 1600, 3200], 1);
await mouse.applyRate(1000);
await mouse.applyPower(6, 8);             // 休眠 6 分鐘、防抖 8 ms

// 之後：已允許過的裝置直接拿到
for (const driver of await grantedDevices()) await driver.open();

const keyboard = await requestDevice(Ctrl87);
await keyboard.open();
const state = await keyboard.read();      // KeyboardState
await keyboard.apply({ light: 4, brightness: 40, color: [255, 120, 0], polling: 8000 });
```

`apply()` 每次都會先從鍵盤讀出最新設定，只改傳入的項目，整塊寫回後再讀一次確認，所以用 Fn 快捷鍵改過的其他設定不會被蓋掉。

```js
const screen = await requestDevice(AL80Screen);
await screen.open();
await screen.syncClock();                            // 用電腦目前的時間
await screen.writePicture(al80.encodePixels(imageData.data));   // 96×160 的 ImageData
await screen.writeGif(frames, { slot: 0, fps: 24 }); // frames：每格 encodePixels() 的結果
await screen.showPage('gif');                        // 'home'、'picture' 或 'gif'
```

`requestAnyDevice()` 會跳出一個列出所有支援裝置的選擇視窗，回傳選到的裝置對應的驅動。

## 加入新裝置

1. 在 `src/` 新增一個驅動檔，類別要有 `static id`、`label`、`summary`、`filters`（給 `navigator.hid.requestDevice` 用）和 `static matches(device)`，以及 `open()`、`close()`、`read()` 等方法。可以照 `aula-sc380.js` 的寫法，用 `hid.js` 的 `Channel` 處理收送。
2. 把它加進 `src/index.js` 的 `DRIVERS`。
3. 在 `test/` 用 `fake-hid.js` 寫測試。

## 本機小程式

`helper/` 是給 WebHID 拿不到的介面用的 Python 小程式（hidapi + WebSocket，只聽 127.0.0.1）。網頁端用 `Bridge` 連上它，拿到的 `RemoteHIDDevice` 和 WebHID 的 HIDDevice 用法相同，可以直接交給驅動：

```js
import { Bridge, driverFor } from 'device-hub';

const bridge = new Bridge().start();
bridge.addEventListener('connect', async ({ device }) => {
  const Driver = driverFor(device);
  if (!Driver) return;
  const driver = new Driver(device);
  await driver.open();
  console.log(await driver.read());
});
```

說明與安全性見 [helper/README.md](helper/README.md)。

## 限制

- 只有 Chrome、Edge 等 Chromium 瀏覽器支援 WebHID，而且網頁必須是 HTTPS 或 localhost。
- 同一個裝置同時只能被一個網頁開啟。AULA 驅動、HaloBattery 這類桌面程式可以和網頁同時使用。
- SC380 的設定介面（usage page FF02，接收器和 USB 線都是）的報告沒有宣告用途，Windows 上的 Chrome 因此看不到它。Windows 上要執行 [本機小程式](helper/)，由它轉交（`src/bridge.js`）。
- SC380 不會回報回報率、休眠和防抖的目前值，只能記住自己上次套用的值。
- Ctrl 87 目前只支援 USB 線連接；韌體 1.13 的「自訂圖案」寫入指令不會真的存下來，所以圖案一律寫成 GIF 動畫，單張就是靜止畫面。
- AL80 螢幕只能寫入，不會回覆，所以讀不到目前顯示的內容；目前只支援 USB 線，2.4G 接收器還沒支援。時間同步已在實機確認，圖片與 GIF 上傳還沒有。
- 按鍵對應、巨集、韌體更新與恢復原廠沒有整合，請使用廠商工具。

## 測試

```powershell
npm test
```

測試用 Node 內建的 `node:test`，以假的 HIDDevice 模擬裝置回應；封包資料取自實機。`test/vectors.json` 是原本 Python 驅動的輸出（`tools/dump_vectors.py` 產生），用來確認移植後的封包、設定區塊與圖案逐位元組相同。
