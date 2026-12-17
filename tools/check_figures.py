# -*- coding: utf-8 -*-
"""Deterministic verification for the 4 paper figure screenshots."""
import sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
from PIL import Image

import os
# Build dir defaults to <repo>/build; override with argv[1] on other machines.
BUILD = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'build')

def check(name, tests):
    img = Image.open(f'{BUILD}\\{name}').convert('RGB')
    w, h = img.size
    print(f'\n=== {name} ({w}x{h}) ===')
    ok = True
    for label, crop, test in tests:
        region = img.crop(crop)
        px = list(region.getdata())
        passed, detail = test(px)
        print(f'  {label}: {"PASS" if passed else "FAIL"} ({detail})')
        if not passed:
            ok = False
    return ok

def is_white(p): return p[0] > 235 and p[1] > 235 and p[2] > 235
def is_darktext(p): return p[0] < 90 and p[1] < 90 and p[2] < 90
def is_blue(p): return p[0] <= 40 and 85 <= p[1] <= 135 and 195 <= p[2] <= 245
def is_brandblue(p): return p[0] < 40 and 40 < p[1] < 90 and 80 < p[2] < 130
def is_mapvaried(px):
    colors = set()
    for p in px[::37]:
        colors.add((p[0]//24, p[1]//24, p[2]//24))
    return colors

def count(px, pred):
    return sum(1 for p in px if pred(p))

results = []

# Fig 1: Helsinki default view — sidebar cards + map + markers
results.append(check('fig1-helsinki.png', [
    ('brand bar', (10, 10, 380, 60), lambda px: (count(px, is_brandblue) > len(px)*0.5, f'{count(px, is_brandblue)} brand-blue px')),
    ('vehicle cards', (8, 420, 392, 880), lambda px: (count(px, is_white) > len(px)*0.3, f'{count(px, is_white)} white px')),
    ('map varied', (450, 150, 1390, 890), lambda px: (len(is_mapvaried(px)) > 25, f'{len(is_mapvaried(px))} color buckets')),
    ('markers', (450, 150, 1390, 890), lambda px: (count(px, is_blue) > 50, f'{count(px, is_blue)} marker-blue px')),
]))

# Fig 2: Geofence — same + fence circle stroke (thin blue ring, lighter)
def fence_test(px):
    # fence stroke is a semi-transparent blue ring; look for light-blue-ish stroke px
    n = sum(1 for r, g, b in px if 100 <= r <= 190 and 150 <= g <= 200 and 210 <= b <= 250)
    return n > 30, f'{n} fence-stroke px'
results.append(check('fig2-geofence.png', [
    ('brand bar', (10, 10, 380, 60), lambda px: (count(px, is_brandblue) > len(px)*0.5, f'{count(px, is_brandblue)} px')),
    ('vehicle cards', (8, 420, 392, 880), lambda px: (count(px, is_white) > len(px)*0.3, f'{count(px, is_white)} white px')),
    ('map varied', (450, 150, 1390, 890), lambda px: (len(is_mapvaried(px)) > 25, f'{len(is_mapvaried(px))} buckets')),
    ('fence ring', (450, 150, 1390, 890), fence_test),
]))

# Fig 3: Netherlands — zoomed-out country view, many markers
results.append(check('fig3-netherlands.png', [
    ('brand bar', (10, 10, 380, 60), lambda px: (count(px, is_brandblue) > len(px)*0.5, f'{count(px, is_brandblue)} px')),
    ('map varied', (450, 150, 1390, 890), lambda px: (len(is_mapvaried(px)) > 25, f'{len(is_mapvaried(px))} buckets')),
    ('markers many', (450, 150, 1390, 890), lambda px: (count(px, is_blue) > 200, f'{count(px, is_blue)} marker-blue px (2500 vehicles country-wide)')),
]))

# Fig 4: Trips view — delay badges (green/red text) in list, no map markers needed
def delay_badge_test(px):
    green = sum(1 for r, g, b in px if g > 120 and r < 100 and b < 100)
    red = sum(1 for r, g, b in px if r > 150 and g < 90 and b < 90)
    return (green + red) > 40, f'{green} green + {red} red badge px'
results.append(check('fig4-trips.png', [
    ('brand bar', (10, 10, 380, 60), lambda px: (count(px, is_brandblue) > len(px)*0.5, f'{count(px, is_brandblue)} px')),
    ('trip cards', (8, 420, 392, 880), lambda px: (count(px, is_white) > len(px)*0.3, f'{count(px, is_white)} white px')),
    ('delay badges', (8, 420, 392, 880), delay_badge_test),
]))

print('\n' + ('ALL FIGURE CHECKS PASSED' if all(results) else 'SOME CHECKS FAILED'))
sys.exit(0 if all(results) else 1)
