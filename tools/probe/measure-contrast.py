#!/usr/bin/env python3
"""Contrast of the diff panel's ink, measured against the washes found in a screenshot.

`getComputedStyle` never shows a paper gradient (it is a background *image*), and an ancestor's
`opacity` multiplies into whatever happens to be behind it — so neither the declared colour nor the
computed background tells you what the eye receives. The washes are read out of the screenshot; the
inks are parsed out of app.css, so this yardstick cannot drift from the stylesheet.

usage: measure-contrast.py <screenshot.png> [gutter-x] [path/to/app.css]
"""
import sys

import numpy as np
from PIL import Image

path = sys.argv[1]
gx = int(sys.argv[2]) if len(sys.argv) > 2 else 470
img = np.asarray(Image.open(path).convert("RGB")).astype(float)
h = img.shape[0]

# the ink the stylesheet puts on each row, read out of app.css so this yardstick cannot drift from it
import re

css = open(sys.argv[3] if len(sys.argv) > 3 else "public/app.css").read()


def var(name):
    m = re.search(rf"{name}:\s*#([0-9a-f]{{6}})", css)
    return tuple(int(m.group(1)[i:i + 2], 16) for i in (0, 2, 4)) if m else (0, 0, 0)


INKS = {
    "added text": var("--accent-ink"),
    "removed text": var("--red"),
    "context text": var("--ink-faint"),
    "hunk label": var("--brass-deep"),
}


def lum(c):
    c = np.asarray(c, float) / 255.0
    c = np.where(c <= 0.03928, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def ratio(fg, bg):
    a, b = float(lum(fg)), float(lum(bg))
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


# group the rows down the gutter column by the colour they are painted in
groups = []
for y in range(200, min(h, 900)):
    c = tuple(img[y, gx].round(0).astype(int))
    if groups and max(abs(c[i] - groups[-1][0][i]) for i in range(3)) <= 5:
        groups[-1][1].append(y)
    else:
        groups.append((c, [y]))
seen = {c: {"start": ys[0], "end": ys[-1], "n": len(ys)} for c, ys in groups}
washes = {c: v for c, v in seen.items() if v["n"] >= 6}
paper = max(washes, key=lambda c: washes[c]["n"])

print(f"{path.split('/')[-1]} — {len(washes)} washes down x={gx}")
for c, v in sorted(washes.items(), key=lambda kv: -kv[1]["n"]):
    kind = "paper" if c == paper else ("added wash" if c[1] > c[0] + 2 else "removed wash" if c[0] > c[1] + 2 else "other")
    print(f"  y {v['start']:>4}–{v['end']:<4} ×{v['n']:<4} {c}  {kind}")
print("against the paper itself:")
for name, ink in INKS.items():
    r = ratio(ink, paper)
    print(f"  {name:<13} {ink}  {r:5.2f}:1  {'PASS' if r >= 4.5 else 'large/UI only' if r >= 3 else 'FAIL'}")
