#!/usr/bin/env python3
# Pixel diff of each main screenshot against the PR screenshot with the same name (RGB, >0.3% flagged).
import os, sys
from PIL import Image, ImageChops
OUT = '/Volumes/SSD/qa-aistudio-2332/out'
tot = flagged = 0
for d in sorted(os.listdir(OUT)):
    if '-main-' not in d: continue
    pd = f"{OUT}/{d.replace('-main-', '-pr-')}"
    for f in sorted(os.listdir(f'{OUT}/{d}')):
        if not f.endswith('.png'): continue
        a, b = f'{OUT}/{d}/{f}', f'{pd}/{f}'
        if not os.path.exists(b): print('MISSING in pr', d, f); continue
        A, Bm = Image.open(a).convert('RGB'), Image.open(b).convert('RGB')
        tot += 1
        if A.size != Bm.size: print('SIZE', d, f, A.size, Bm.size); flagged += 1; continue
        diff = ImageChops.difference(A, Bm).convert('L').point(lambda v: 255 if v > 16 else 0)
        n = sum(1 for v in diff.getdata() if v); pct = 100 * n / (A.size[0] * A.size[1])
        if pct > 0.3: flagged += 1; print(f'{pct:5.2f}% {d} {f} bbox={diff.getbbox()}')
print(f'{tot} pairs, {flagged} over 0.3%')
