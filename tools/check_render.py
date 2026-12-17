# -*- coding: utf-8 -*-
"""Deterministic render verification for the Smart Mobility app screenshot."""
import sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
from PIL import Image

import os
# Screenshot path defaults to <repo>/build/browser-test.png; override with argv[1].
shot = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'build', 'browser-test.png')
img = Image.open(shot).convert('RGB')
w, h = img.size
print(f'size: {w}x{h}')

# 1) Brand bar: top-left area should be dark blue (#0b3d66 ~ (11,61,102))
bar = img.crop((10, 10, 380, 60))
px = list(bar.getdata())
dark_blue = sum(1 for r, g, b in px if r < 40 and 40 < g < 90 and 80 < b < 130)
print(f'1) brand-bar dark-blue px: {dark_blue}/{len(px)} ({100*dark_blue//len(px)}%) ->', 'PASS' if dark_blue > len(px)*0.5 else 'FAIL')

# 2) Sidebar list cards: white cards against light-gray bg in left column
cards = img.crop((8, 420, 392, 880))
px2 = list(cards.getdata())
white = sum(1 for r, g, b in px2 if r > 235 and g > 235 and b > 235)
print(f'2) sidebar white-card px: {white}/{len(px2)} ({100*white//len(px2)}%) ->', 'PASS' if white > len(px2)*0.3 else 'FAIL')

# 3) Map area: right side should have varied map-tile colors (not blank)
map_area = img.crop((450, 150, w-10, h-10))
px3 = list(map_area.getdata())
colors = set()
for p in px3[::37]:
    colors.add((p[0]//24, p[1]//24, p[2]//24))
print(f'3) map-area distinct color buckets: {len(colors)} ->', 'PASS' if len(colors) > 25 else 'FAIL (blank map?)')

# 4) Vehicle markers: blue circles (#0b6edf ~ (11,110,223)) on the map
marker_blue = sum(1 for r, g, b in px3 if 0 <= r <= 40 and 85 <= g <= 135 and 195 <= b <= 245)
print(f'4) marker-blue px: {marker_blue} ->', 'PASS' if marker_blue > 50 else 'FAIL')

# 5) Geofence circle: light blue stroke pixels
fence = sum(1 for r, g, b in px3 if 0 <= r <= 30 and 90 <= g <= 130 and 200 <= b <= 240)
print(f'5) fence/marker blue-family px: {fence} (info)')

# 6) Vehicle list text rows present? (dark text pixels in sidebar)
text = sum(1 for r, g, b in px2 if r < 90 and g < 90 and b < 90)
print(f'6) sidebar dark-text px: {text} ->', 'PASS' if text > 400 else 'FAIL')

print('\nDone.')
