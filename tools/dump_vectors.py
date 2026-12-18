"""Dumps byte-exact outputs of the original Python drivers (Desk Hub's deskhub
package: mouse.py, keyboard.py, matrix.py) so test/vectors.test.js can check the
JavaScript port against them.

    python tools/dump_vectors.py <folder that holds the deskhub package> > test/vectors.json
"""
import json
import sys

sys.path.insert(0, sys.argv[1])
from deskhub import keyboard, matrix, mouse  # noqa: E402

DEVICE_INFO = bytes.fromhex(
    'aa bb b0 36 09 20 13 01 04 01 30 02 80 04 01 15 50 04 01 01 04 05 50 04 01 00 04 0c 50 04 00 01 05 0c 10 50 04 01 20'
    ' 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 40 00 40 00 01')
BLOCK = bytes.fromhex(
    '00 00 01 50 01 01 00 ff 00 00 00 00 01 50 03 01 00 ff 00 00 00 01 50 03 01 00 ff 00 00 00 01 28 02 01 00 ff 00 00'
    ' 01 00 00 00 01 00 00 00 b4 00 00 b4 00 00 00 00 00 00 00 00 00 01 00 00 00 00')
STATE = keyboard.KeyboardState('ok', '', block=BLOCK, **keyboard.parse_device(DEVICE_INFO))

EDITS = [
    {},
    {'light': 0},
    {'light': 7, 'brightness': 12, 'speed': 1},
    {'light': 4, 'brightness': 40, 'speed': 4, 'colorful': False, 'color': (1, 2, 3), 'polling': 8000,
     'nkro': False, 'mac': True, 'win_lock': True, 'snap_tap': True, 'sleep': 600, 'deep_sleep': 3600},
    {'matrix': 0},
    {'matrix': 5, 'matrix_brightness': 80, 'matrix_speed': 0, 'matrix_colorful': False, 'matrix_color': (9, 200, 77)},
    {'polling': 1000, 'sleep': 60, 'deep_sleep': 2700},
]
CAMEL = {'win_lock': 'winLock', 'snap_tap': 'snapTap', 'deep_sleep': 'deepSleep', 'matrix_brightness': 'matrixBrightness',
         'matrix_speed': 'matrixSpeed', 'matrix_colorful': 'matrixColorful', 'matrix_color': 'matrixColor'}


def h(data):
    return bytes(data).hex()


out = {
    'mouse_frames': [[cmd, h(data), h(mouse.frame(cmd, data))] for cmd, data in (
        (0x30, b''), (0x13, b''), (0x02, mouse.rate_data(125)), (0x07, mouse.power_data(10, 20)),
        (0x03, mouse.dpi_data((800, 1600, 2400, 6400, 12000), 2)), (0x03, mouse.dpi_data((400,), 0)),
        (0x03, mouse.dpi_data((50, 10000, 10100, 11900, 12000), 4)))],
    'mouse_dpi_codes': [[dpi, mouse.dpi_code(dpi)] for dpi in mouse.DPI_VALUES],
    'keyboard_frames': [[cmd, offset, h(data), length, h(keyboard.frame(cmd, offset, data, length)[1:])]
                        for cmd, offset, data, length in (
                            (0x10, 0, b'', None), (0x14, 56, b'', 8), (0x15, 0, BLOCK[:56], None),
                            (0x3F, 1000, bytes(range(56)), None), (0x30, 0, b'', 56))],
    'edits': [[{CAMEL.get(k, k): list(v) if isinstance(v, tuple) else v for k, v in edit.items()},
               h(keyboard.edit_block(STATE, **edit))] for edit in EDITS],
    'presets': {name: [[list(dot) for dot in frame] for frame in matrix.preset(name, 16, 12, 32)]
                for name in matrix.PRESETS if name != '火焰'},
    'presets_small': {name: [[list(dot) for dot in frame] for frame in matrix.preset(name, 5, 3, 4)]
                      for name in matrix.PRESETS if name != '火焰'},
    'encode': h(keyboard.encode_frames(STATE, matrix.preset('彩虹', 16, 12, 3))),
    'json': matrix.dump_json('test', matrix.preset('愛心', 16, 12, 2), 3),
}
json.dump(out, sys.stdout, ensure_ascii=False)
