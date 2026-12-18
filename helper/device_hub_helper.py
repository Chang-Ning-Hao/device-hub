"""device-hub 本機小程式：把 Chrome 拿不到的 HID 介面，透過本機 WebSocket 交給網頁。

AULA SC380 的設定介面（usage page FF02）在報告描述裡沒有宣告用途，Windows 上的
Chrome 因此看不到任何報告，WebHID 用不了它。這個程式用 hidapi 開啟介面，網頁端的
device-hub（src/bridge.js）把它包成和 WebHID 一樣的 HIDDevice，驅動不用改。

只開放 ALLOWED 裡的裝置與廠商自訂介面（usage page FF00 以上），不碰鍵盤、滑鼠移動
這類輸入介面；只接受 ORIGINS 裡的網頁連線，而且只聽 127.0.0.1。

    python device_hub_helper.py [--port 47380] [--origin https://example.com]
"""

import argparse
import asyncio
import ctypes
import json
import logging
import sys
import threading
from pathlib import Path

import hid
import websockets

VERSION = '0.1.0'
PORT = 47380

# (vendorId, productId) -> 說明。只有這些裝置會交給網頁。
ALLOWED = {
    (0x089D, 0x062F): 'AULA SC380 2.4G 接收器',
    (0x088D, 0x062E): 'AULA SC380 USB 線',
}

ORIGINS = {
    'https://chang-ning-hao.github.io',
}

log = logging.getLogger('device-hub')


def origin_ok(origin, extra):
    if not origin:
        return False
    if origin in ORIGINS or origin in extra:
        return True
    # 本機開發：http://localhost:任意埠、http://127.0.0.1:任意埠
    for host in ('http://localhost', 'http://127.0.0.1'):
        if origin == host or origin.startswith(host + ':'):
            return True
    return False


# ---- 報告 ID：Windows 用 HidP 讀，其他系統當成沒有報告 ID ----

class _Caps(ctypes.Structure):
    _fields_ = [('Usage', ctypes.c_ushort), ('UsagePage', ctypes.c_ushort),
                ('InputReportByteLength', ctypes.c_ushort), ('OutputReportByteLength', ctypes.c_ushort),
                ('FeatureReportByteLength', ctypes.c_ushort), ('Reserved', ctypes.c_ushort * 17),
                ('NumberLinkCollectionNodes', ctypes.c_ushort),
                ('NumberInputButtonCaps', ctypes.c_ushort), ('NumberInputValueCaps', ctypes.c_ushort),
                ('NumberInputDataIndices', ctypes.c_ushort),
                ('NumberOutputButtonCaps', ctypes.c_ushort), ('NumberOutputValueCaps', ctypes.c_ushort),
                ('NumberOutputDataIndices', ctypes.c_ushort),
                ('NumberFeatureButtonCaps', ctypes.c_ushort), ('NumberFeatureValueCaps', ctypes.c_ushort),
                ('NumberFeatureDataIndices', ctypes.c_ushort)]


class _ValueCaps(ctypes.Structure):
    # HIDP_VALUE_CAPS 與 HIDP_BUTTON_CAPS 前段相同，只用到 ReportID；大小取兩者較大的 72 位元組。
    _fields_ = [('UsagePage', ctypes.c_ushort), ('ReportID', ctypes.c_ubyte), ('rest', ctypes.c_ubyte * 69)]


def _report_ids(path):
    """回傳 (輸入報告 ID 清單, 輸出報告 ID 清單)。有長度卻沒宣告用途時當作報告 0。"""
    if sys.platform != 'win32':
        return [0], [0]
    k32, hidll = ctypes.windll.kernel32, ctypes.windll.hid
    k32.CreateFileW.restype = ctypes.c_void_p
    handle = k32.CreateFileW(path.decode(errors='replace'), 0, 3, None, 3, 0, None)
    if not handle or handle == ctypes.c_void_p(-1).value:
        return [0], [0]
    pp = ctypes.c_void_p()
    try:
        if not hidll.HidD_GetPreparsedData(ctypes.c_void_p(handle), ctypes.byref(pp)):
            return [0], [0]
        caps = _Caps()
        hidll.HidP_GetCaps(pp, ctypes.byref(caps))

        def ids(kind, buttons, values, length):
            found = set()
            for getter, count in ((hidll.HidP_GetButtonCaps, buttons), (hidll.HidP_GetValueCaps, values)):
                if not count:
                    continue
                arr = (_ValueCaps * count)()
                n = ctypes.c_ushort(count)
                getter(kind, arr, ctypes.byref(n), pp)
                found.update(a.ReportID for a in arr[:n.value])
            if not found and length:
                found.add(0)
            return sorted(found)

        return (ids(0, caps.NumberInputButtonCaps, caps.NumberInputValueCaps, caps.InputReportByteLength),
                ids(1, caps.NumberOutputButtonCaps, caps.NumberOutputValueCaps, caps.OutputReportByteLength))
    finally:
        if pp:
            hidll.HidD_FreePreparsedData(pp)
        k32.CloseHandle(ctypes.c_void_p(handle))


_ids_cache = {}


def scan():
    """目前插著、允許交給網頁的介面：{id: 描述}。"""
    found = {}
    for d in hid.enumerate():
        key = (d['vendor_id'], d['product_id'])
        if key not in ALLOWED or d['usage_page'] < 0xFF00:
            continue
        path = d['path']
        if path not in _ids_cache:
            _ids_cache[path] = _report_ids(path)
        inputs, outputs = _ids_cache[path]
        dev_id = path.decode(errors='replace')
        found[dev_id] = {
            'id': dev_id,
            'vendorId': d['vendor_id'],
            'productId': d['product_id'],
            'productName': d['product_string'] or ALLOWED[key],
            'collections': [{
                'usagePage': d['usage_page'],
                'usage': d['usage'],
                'inputReports': [{'reportId': i} for i in inputs],
                'outputReports': [{'reportId': i} for i in outputs],
            }],
        }
    return found


class Opened:
    """一個開著的介面，背景執行緒讀輸入報告後交回 asyncio。"""

    def __init__(self, info, send_input):
        self.info = info
        self.numbered = any(r['reportId'] for r in info['collections'][0]['inputReports'])
        self.dev = hid.device()
        self.dev.open_path(info['id'].encode())
        self.running = True
        self.thread = threading.Thread(target=self._read, args=(send_input,), daemon=True)
        self.thread.start()

    def _read(self, send_input):
        while self.running:
            try:
                data = self.dev.read(256, 50)
            except (OSError, ValueError):
                break
            if data:
                report_id = data[0] if self.numbered else 0
                send_input(report_id, bytes(data[1:] if self.numbered else data))
        self.running = False

    def write(self, report_id, data):
        n = self.dev.write([report_id] + list(data))
        if n < 0:
            raise OSError('寫入失敗')

    def close(self):
        self.running = False
        self.thread.join(timeout=1)
        try:
            self.dev.close()
        except Exception:
            pass


async def session(ws, extra_origins):
    origin = ws.request.headers.get('Origin')
    if not origin_ok(origin, extra_origins):
        log.warning('拒絕來源 %s', origin)
        await ws.close(4003, 'origin not allowed')
        return
    log.info('網頁已連線：%s', origin)
    loop = asyncio.get_running_loop()
    opened = {}
    devices = scan()

    async def send(message):
        try:
            await ws.send(json.dumps(message))
        except websockets.ConnectionClosed:
            pass

    def input_from(dev_id):
        def push(report_id, data):
            loop.call_soon_threadsafe(asyncio.ensure_future, send(
                {'op': 'input', 'id': dev_id, 'reportId': report_id, 'data': data.hex()}))
        return push

    async def watch():
        nonlocal devices
        while True:
            await asyncio.sleep(1.5)
            now = await asyncio.to_thread(scan)
            if now.keys() != devices.keys():
                for gone in devices.keys() - now.keys():
                    if gone in opened:
                        await asyncio.to_thread(opened.pop(gone).close)
                devices = now
                await send({'op': 'devices', 'devices': list(devices.values())})

    await send({'op': 'hello', 'version': VERSION, 'devices': list(devices.values())})
    watcher = asyncio.create_task(watch())
    try:
        async for raw in ws:
            msg = json.loads(raw)
            op, seq, dev_id = msg.get('op'), msg.get('seq'), msg.get('id')
            try:
                if op == 'open':
                    if dev_id not in devices:
                        raise OSError('裝置不在清單裡')
                    if dev_id not in opened:
                        opened[dev_id] = await asyncio.to_thread(Opened, devices[dev_id], input_from(dev_id))
                elif op == 'close':
                    if dev_id in opened:
                        await asyncio.to_thread(opened.pop(dev_id).close)
                elif op == 'send':
                    if dev_id not in opened:
                        raise OSError('裝置沒有開啟')
                    await asyncio.to_thread(opened[dev_id].write, int(msg['reportId']), bytes.fromhex(msg['data']))
                else:
                    raise ValueError(f'不認得的指令 {op}')
                await send({'op': 'ok', 'seq': seq})
            except Exception as error:  # noqa: BLE001 - 錯誤原樣交回網頁
                await send({'op': 'error', 'seq': seq, 'message': str(error) or type(error).__name__})
    finally:
        watcher.cancel()
        for dev in opened.values():
            await asyncio.to_thread(dev.close)
        log.info('網頁已離線')


async def main():
    parser = argparse.ArgumentParser(description='device-hub 本機小程式')
    parser.add_argument('--port', type=int, default=PORT)
    parser.add_argument('--origin', action='append', default=[], help='另外允許的網頁來源，可重複')
    args = parser.parse_args()
    # pythonw 沒有主控台，紀錄改寫到小程式旁邊的 helper.log。
    target = {'stream': sys.stderr} if sys.stderr else {
        'filename': str(Path(__file__).with_name('helper.log')), 'encoding': 'utf-8'}
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(message)s', datefmt='%H:%M:%S', **target)
    extra = set(args.origin)
    async with websockets.serve(lambda ws: session(ws, extra), '127.0.0.1', args.port, max_size=1 << 20):
        log.info('device-hub 本機小程式 %s 在 ws://127.0.0.1:%d 等待網頁連線', VERSION, args.port)
        for info in scan().values():
            log.info('  找到 %s（%04X:%04X）', info['productName'], info['vendorId'], info['productId'])
        await asyncio.Future()


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
