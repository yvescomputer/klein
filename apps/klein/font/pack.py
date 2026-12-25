"""Cuts the built fonts into web files: the characters in characters.txt, all features. The iPhone app takes the
whole fonts, so those are copied beside them. pack.py <built> <out>"""
import shutil
import sys
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont
from build import CHARS, FAMILY

built, out = map(Path, sys.argv[1:3]); out.mkdir(parents=True, exist_ok=True)
for name in (FAMILY, f'{FAMILY}-Italic', f'{FAMILY}Mono', f'{FAMILY}Mono-Italic'):
    shutil.copyfile(built / f'{name}.ttf', out / f'{name}.ttf')
    for part, chars in CHARS.items():
        font = TTFont(built / f'{name}.ttf'); have = set(font.getBestCmap())
        lost = {c for c in chars if c not in have} - ({0x132, 0x133} if 'Mono' in name else set())   # Ĳ and ĳ have no place in a mono
        if lost: sys.exit(f'{name} {part} lacks {sorted(map(hex, lost))}')
        o = subset.Options(); o.layout_features, o.flavor, o.name_IDs, o.notdef_outline = ['*'], 'woff2', ['*'], True
        s = subset.Subsetter(o); s.populate(unicodes=chars); s.subset(font)
        face = FAMILY.lower() + ('-mono' if 'Mono' in name else ''); target = out / f"{face}-{part}{'-italic' if 'Italic' in name else ''}.woff2"
        subset.save_font(font, str(target), o); print(target.name, target.stat().st_size)
