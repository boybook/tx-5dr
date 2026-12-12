"""Draw the macOS menu bar (tray) template icon from the app icon's two marks:
the TX badge, with its letters cut out, and the radio waves above it.

macOS draws the tray icon 18 pt tall and, as a template image, colours it to
match the menu bar, so only the alpha channel matters. Coordinates below are
in points of that 18 pt image.

    python3 scripts/draw-macos-tray-icon.py src-tauri/icons/tray-macos-template.png 36
"""
import math
import sys

from PIL import Image, ImageChops, ImageDraw

OUT_H = int(sys.argv[2]) if len(sys.argv) > 2 else 36
SS = 16                      # supersampling per output pixel
U = OUT_H / 18 * SS          # pixels per point on the big canvas
W_PT, H_PT = 22.5, 18

big = Image.new('L', (round(W_PT * U), round(H_PT * U)), 0)
d = ImageDraw.Draw(big)
p = lambda v: round(v * U)

# Badge
bx0, by0, bx1, by1, br = 0.75, 6.25, 16.25, 16.75, 2.6
d.rounded_rectangle([p(bx0), p(by0), p(bx1), p(by1)], radius=p(br), fill=255)

# Letters (cut out). Their outer edges are centred in the badge, but the T is
# open below its bar and the X is not, so that would look right-heavy: shift
# them left by LETTER_SHIFT to centre them by eye.
LETTER_SHIFT = float(sys.argv[3]) if len(sys.argv) > 3 else -0.2
sw = 1.75
ty0, ty1 = 8.6, 14.4
# T
tl, tr = 2.7 + LETTER_SHIFT, 8.3 + LETTER_SHIFT
tc = (tl + tr) / 2
d.rectangle([p(tl), p(ty0), p(tr), p(ty0 + sw)], fill=0)
d.rectangle([p(tc - sw / 2), p(ty0), p(tc + sw / 2), p(ty1)], fill=0)
# X: two thick diagonals clipped to the letter box
xl, xr = 9.0 + LETTER_SHIFT, 14.3 + LETTER_SHIFT
mask = Image.new('L', big.size, 0)
md = ImageDraw.Draw(mask)
md.line([(p(xl), p(ty0)), (p(xr), p(ty1))], fill=255, width=p(sw * 1.08))
md.line([(p(xr), p(ty0)), (p(xl), p(ty1))], fill=255, width=p(sw * 1.08))
clip = Image.new('L', big.size, 0)
ImageDraw.Draw(clip).rectangle([p(xl - 0.3), p(ty0), p(xr + 0.3), p(ty1)], fill=255)
cut = ImageChops.multiply(mask, clip)
big = ImageChops.subtract(big, cut)
d = ImageDraw.Draw(big)

# Waves: quarter arcs opening to the upper right, round caps
cx, cy = 16.6, 5.4
aw = 1.6
for r in (2.7, 5.2):
    box = [p(cx - r), p(cy - r), p(cx + r), p(cy + r)]
    d.arc(box, start=-90, end=0, fill=255, width=p(aw))
    for ang in (-90, 0):
        a = math.radians(ang)
        ex, ey = cx + (r - aw / 2) * math.cos(a), cy + (r - aw / 2) * math.sin(a)
        d.ellipse([p(ex - aw / 2), p(ey - aw / 2), p(ex + aw / 2), p(ey + aw / 2)], fill=255)

small = big.resize((round(W_PT * OUT_H / 18), OUT_H), Image.LANCZOS)
out = Image.new('RGBA', small.size, (0, 0, 0, 0))
out.putalpha(small)
out.save(sys.argv[1])
print(out.size)
