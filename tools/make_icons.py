# -*- coding: utf-8 -*-
"""Draw the Smart Mobility app icons (192/512 + maskable) with Pillow."""
import sys
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
from PIL import Image, ImageDraw

def rounded_rect(d, box, r, fill):
    d.rounded_rectangle(box, radius=r, fill=fill)

def make_icon(size, pad_frac=0.0, out='icon.png'):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = size
    # background rounded square with vertical gradient (approx: two bands)
    top = (11, 61, 102, 255)      # #0b3d66
    bot = (10, 92, 150, 255)      # #0a5c96
    grad = Image.new('RGBA', (s, s))
    gd = ImageDraw.Draw(grad)
    for y in range(s):
        t = y / max(1, s - 1)
        col = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(4))
        gd.line([(0, y), (s, y)], fill=col)
    mask = Image.new('L', (s, s), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.19), fill=255)
    img.paste(grad, (0, 0), mask)

    # --- bus body ---
    bx0, by0 = s * 0.265, s * 0.234
    bx1, by1 = s * 0.735, s * 0.684
    rounded_rect(d, [bx0, by0, bx1, by1], r=s * 0.055, fill=(255, 255, 255, 255))
    # windshield
    rounded_rect(d, [bx0 + s*0.031, by0 + s*0.058, bx1 - s*0.031, by0 + s*0.246],
                r=s * 0.03, fill=(159, 211, 241, 255))
    # side windows
    wy0 = by0 + s * 0.281
    rounded_rect(d, [bx0 + s*0.008, wy0, bx0 + s*0.204, wy0 + s*0.117],
                r=s * 0.02, fill=(207, 230, 245, 255))
    rounded_rect(d, [bx1 - s*0.212, wy0, bx1 - s*0.008, wy0 + s*0.117],
                r=s * 0.02, fill=(207, 230, 245, 255))
    # wheels
    for cx in (bx0 + s * 0.078, bx1 - s * 0.078):
        cy = by1 - s * 0.002
        d.ellipse([cx - s*0.058, cy - s*0.058, cx + s*0.058, cy + s*0.058],
                  fill=(18, 50, 71, 255))
        d.ellipse([cx - s*0.023, cy - s*0.023, cx + s*0.023, cy + s*0.023],
                  fill=(232, 244, 251, 255))
    # location pin
    pin_x, pin_top = s * 0.5, s * 0.703
    r_pin = s * 0.121
    d.ellipse([pin_x - r_pin, pin_top, pin_x + r_pin, pin_top + 2*r_pin],
              fill=(255, 255, 255, 255))
    d.polygon([(pin_x - r_pin*0.92, pin_top + r_pin*1.55),
               (pin_x + r_pin*0.92, pin_top + r_pin*1.55),
               (pin_x, s * 0.965)], fill=(255, 255, 255, 255))
    d.ellipse([pin_x - r_pin*0.36, pin_top + r_pin*0.64 - r_pin*0.36,
               pin_x + r_pin*0.36, pin_top + r_pin*0.64 + r_pin*0.36],
              fill=(11, 110, 223, 255))

    img.save(out)
    print('wrote', out, img.size)

make_icon(192, out='public/icons/icon-192.png')
make_icon(512, out='public/icons/icon-512.png')
make_icon(512, out='public/icons/maskable-512.png')
print('done')
