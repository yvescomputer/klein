"""Puts the drawings together: spacing, accents, kerning, features. build.py <folder> builds the four variable fonts."""
import math, sys, unicodedata
from pathlib import Path
from letters import ALL, CY, MARKS, NUM, Face

FAMILY, VERSION = 'Outremer', '1.000'
SLANT = 9.5
RIGHTS = ('Copyright 2026 Yves Computer Company. All rights reserved.', 'Only for Klein and its surfaces. See LICENSE.md.')
HERE = Path(__file__).parent

# Room on each side of a letter, by the shape it shows there: Thin, Regular, Black.
ROOM = {'I': (92, 83, 49), 'O': (55, 48, 25), 'D': (20, 15, 4), 'T': (26, 23, 10), 'R': (10, 6, 0), 'L': (34, 28, 12), 'F': (0, -4, -8),
        'C': (40, 33, 15), 'S': (49, 42, 22), 'A': (49, 42, 22), 'K': (16, 8, 0), 'E': (44, 38, 22), 'P': (52, 42, 22), 'Z': (38, 32, 18),
        'Q': (40, 32, 18), 'H': (50, 44, 28), 'V': (36, 30, 14), 'M': (60, 54, 34), 's': (32, 26, 14)}
NAMES = '''₪ sheqel € Euro ₱ peso ₴ hryvnia ₹ rupee ₽ ruble ™ trademark ↑ arrowup ↓ arrowdown − minus Ꞌ uniA78B ꞌ uniA78C ȷ dotlessj ə schwa Ə Schwa
ʹ uni02B9 ʼ uni02BC ˈ uni02C8 ẞ uni1E9E ′ minute ″ second ‹ guilsinglleft › guilsinglright ⁄ fraction … ellipsis • bullet † dagger „ quotedblbase
‚ quotesinglbase “ quotedblleft ” quotedblright ‘ quoteleft ’ quoteright – endash — emdash Ŧ Tbar ŧ tbar Ǥ Gstroke ǥ gstroke ƒ florin Œ OE œ oe
Ŋ Eng ŋ eng Ł Lslash ł lslash ı dotlessi Đ Eth đ dcroat Ħ Hbar ħ hbar µ mu · periodcentered Ð Eth ð eth Þ Thorn þ thorn ß germandbls Æ AE æ ae
Ø Oslash ø oslash × multiply ÷ divide ¹ onesuperior ² twosuperior ³ threesuperior ª ordfeminine º ordmasculine ¼ onequarter ½ onehalf ¾ threequarters
! exclam " quotedbl # numbersign $ dollar % percent & ampersand ' quotesingle ( parenleft ) parenright * asterisk + plus , comma - hyphen . period
/ slash : colon ; semicolon < less = equal > greater ? question @ at [ bracketleft \\ backslash ] bracketright _ underscore { braceleft | bar } braceright
~ asciitilde ^ asciicircum ¡ exclamdown ¢ cent £ sterling ¤ currency ¥ yen ¦ brokenbar § section © copyright « guillemotleft ¬ logicalnot
® registered ° degree ± plusminus ¶ paragraph » guillemotright ¿ questiondown'''.split()
UNI = dict(zip(NAMES[::2], NAMES[1::2])) | {c: c for c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'} | dict(zip('0123456789', NUM))
COMB = {0x300: 'gravecomb', 0x301: 'acutecomb', 0x302: 'circumflexcomb', 0x303: 'tildecomb', 0x304: 'macroncomb', 0x306: 'brevecomb', 0x307: 'dotaccentcomb',
        0x308: 'dieresiscomb', 0x309: 'hookcomb', 0x30A: 'ringcomb', 0x30B: 'hungarumlautcomb', 0x30C: 'caroncomb', 0x31B: 'horncomb', 0x323: 'dotbelowcomb',
        0x326: 'commaaccentcomb', 0x327: 'cedillacomb', 0x328: 'ogonekcomb'}
LOW = ('horncomb', 'dotbelowcomb', 'commaaccentcomb', 'cedillacomb', 'ogonekcomb')
ALONE = {'´': 'acutecomb', '¨': 'dieresiscomb', '¯': 'macroncomb', '¸': 'cedillacomb', 'ˆ': 'circumflexcomb', 'ˇ': 'caroncomb', '˚': 'ringcomb', '˜': 'tildecomb',
         '˝': 'hungarumlautcomb', '`': 'gravecomb'}
COMMA_BELOW = 'ĢĶĻŅŖķļņŗ'
CHARS = {}
for line in (HERE / 'characters.txt').read_text().split('\n'):
    if '\t' in line: k, v = line.split('\t'); CHARS[k] = [int(x, 16) for x in v.split()]
WANT = sorted({c for v in CHARS.values() for c in v})

def ext(cs):
    ps = [p for q, _ in cs for p in q]; xs, ys = [p[0] for p in ps], [p[1] for p in ps]
    return min(xs), max(xs), min(ys), max(ys)

def flat(cs, n=8):
    """Outlines as short straight lines, for measuring."""
    for q, _ in cs:
        out, i = [q[0][:2]], 1
        while i < len(q):
            if q[i][2] == 'l': out.append(q[i][:2]); i += 1; continue
            a, b, c, d = out[-1], q[i], q[i + 1], (q[i + 2] if i + 2 < len(q) else q[0])
            out += [tuple((1 - t) ** 3 * a[k] + 3 * (1 - t) ** 2 * t * b[k] + 3 * (1 - t) * t * t * c[k] + t ** 3 * d[k] for k in (0, 1)) for t in (j / n for j in range(1, n + 1))]
            i += 3
        yield out + out[:1]

class Master:
    """All glyphs of one weight. name -> cs: slanted outlines, up: upright ones, parts: pieces it is put together from, w: width."""
    def __init__(s, t, mono, italic):
        s.f = f = Face(t, mono, italic); s.mono, s.slant = mono, SLANT if italic else 0; s.tan = math.tan(math.radians(s.slant)); s.G, s.cmap = {}, {}
        for name, (fn, l, r, _) in ALL.items():
            g = f.g(); fn(f, g); x0, x1, *_ = ext(g.outlines()); L, R = s.room(name, l, x0), s.room(name, r); w, dx = L + (x1 - x0) + R, L - x0
            if mono and not isinstance(l, int): w, dx = 600, 300 - (x0 + x1) / 2 + s.nudge(name)
            if name == 'underscore': w, dx = x1 - x0, -x0
            s.put(name, g, dx, w)
        for name, fn in MARKS.items(): g = f.g(); fn(f, g); s.put(name, g, 0, 0)
        s.tabular(); s.composites()
        s.G['space'] = dict(cs=[], parts=[], w=600 if mono else round(f.p(258, 252, 218)), dx=0); s.G['uni00A0'] = dict(s.G['space'])
        box = lambda a, b, c, d: [(a, b, 'l'), (c, b, 'l'), (c, d, 'l'), (a, d, 'l')]
        s.G['.notdef'] = dict(cs=[(box(80, 0, 520, 700), False), (box(130, 50, 470, 650)[::-1], True)], parts=[], w=600, dx=0)
    def room(s, name, k, x0=0):
        if isinstance(k, (int, float)): return k
        if k == 'J': return s.f.p(*ROOM['I']) + x0          # the hook of j hangs under the letter before it
        return s.f.p(*ROOM[k]) * (1.1 if name[0].isupper() and k in 'IO' else 1)
    def nudge(s, name):
        return s.f.p(*{'r': (16, 14, 6), 'f': (12, 10, 6), 't': (-6, -4, 0), 'l': (6, 4, 0), 'j': (-10, -14, -10), 'dotlessj': (-10, -14, -10), 'L': (12, 12, 8),
                       'F': (10, 10, 6), 'J': (-8, -8, -4), 'a': (4, 4, 2)}.get(name, (0, 0, 0)))
    def put(s, name, g, dx, w): g.move(dx); s.G[name] = dict(cs=g.outlines(s.slant, s.f.X / 2), up=g.outlines(), parts=[], w=round(w), dx=dx)
    def tabular(s):
        if s.mono: return
        w = round(s.f.p(592, 624, 694))
        for n in NUM:
            if n != 'one': x0, x1, *_ = ext(s.G[n]['up']); s.G[n + '.tf'] = dict(cs=[], parts=[(n, round(w / 2 - (x0 + x1) / 2), 0)], w=w, dx=0)
        g = s.G['one.tf']; x0, x1, *_ = ext(g['up']); d = round(w / 2 - (x0 + x1) / 2); g['w'] = w
        for k in ('cs', 'up'): g[k] = [([(x + d, y, t) for x, y, t in c], h) for c, h in g[k]]
    def spot(s, b, m):
        """Where accent m goes on letter b."""
        f, G = s.f, s.G[b]; x0, x1, *_ = ext(G['up']); dx = G['dx']; cap = b[0].isupper(); mid = (x0 + x1) / 2
        if b in ('dotlessi', 'dotlessj', 'i', 'j', 'l'): mid = dx + f.v / 2
        if b == 'L': mid = dx + f.V / 2 + f.p(20, 30, 50)
        if b == 'a' and not f.italic: mid = dx + f.W((404, 432, 516), (380, 404, 458)) * .49
        if m == 'horncomb': return x1 - f.p(36, 56, 100), (f.C - f.X if cap else 0)
        if m == 'ogonekcomb': return {'A': x1 - f.p(20, 50, 100), 'a': x1 - f.p(52, 76, 110), 'E': x1 - f.p(50, 60, 80), 'e': x0 + (x1 - x0) * .66, 'U': mid + 20, 'u': x1 - f.v / 2}.get(b, mid), 0
        if m in LOW: return mid, 0
        if m == 'caronalt': return (dx + f.V + f.p(90, 96, 90), -30) if b == 'L' else (x1 + f.p(34, 40, 40), 0)
        if b in 'hk': mid = dx + f.v / 2 + 40
        if b in 'gq': mid = x0 + (x1 - x0) * .48
        return mid, (f.C - f.X - 6 if cap else f.A - f.X if b in 'hlk' else 0)
    def composites(s):
        def compose(name, b, marks, extra=0):
            parts = [(b, 0, 0)]
            for m in marks: dx, dy = s.spot(b, m); parts.append((m, round(dx + dy * s.tan), round(dy)))
            s.G[name] = dict(cs=[], parts=parts, w=s.G[b]['w'] + (0 if s.mono else round(extra)), dx=0)
        for o in WANT:
            c = chr(o)
            if c in UNI: s.cmap[o] = UNI[c]
            elif c in ALONE:
                m = ALONE[c]; n = m.replace('comb', ''); x0, x1, *_ = ext(s.G[m]['up']); w = 600 if s.mono else round(x1 - x0 + 2 * s.f.p(40, 36, 24))
                s.G[n] = dict(cs=[], parts=[(m, round(w / 2 - (x0 + x1) / 2), 0)], w=w, dx=0); s.cmap[o] = n
            elif o in COMB: s.cmap[o] = COMB[o]
            elif o in (0x20, 0xA0, 0xAD): s.cmap[o] = {0x20: 'space', 0xA0: 'uni00A0', 0xAD: 'hyphen'}[o]
            elif c in 'Ĳĳ':
                if s.mono: continue
                n, a, b = ('IJ', 'I', 'J') if c == 'Ĳ' else ('ij', 'i', 'j'); wa = s.G[a]['w']; s.G[n] = dict(cs=[], parts=[(a, 0, 0), (b, wa, 0)], w=wa + s.G[b]['w'], dx=0); s.cmap[o] = n
            else:
                d = unicodedata.normalize('NFD', c)
                if len(d) < 2: s.cmap[o] = None; continue
                b, ms, n, ex = d[0], [COMB[ord(x)] for x in d[1:]], f'uni{o:04X}', 0
                if c in COMMA_BELOW: ms = ['commaaccentcomb']
                if c == 'ģ': ms = ['commaturnedcomb']
                if c in 'ďľťĽ': ms = ['caronalt']; ex = s.f.p(66, 84, 110) if c != 'Ľ' else 0
                if ms[0] not in LOW: b = {'i': 'dotlessi', 'j': 'dotlessj'}.get(b, b)
                compose(n, b, ms, ex); s.cmap[o] = n
        lost = [hex(o) for o, n in s.cmap.items() if n is None]
        if lost: sys.exit(f'not drawn: {lost}')
    # Kerning: bring the white between two letters to what it is between n n, n o and o o.
    def profile(s, name, side):
        w, r = s.G[name]['w'], {}
        for line in flat(s.G[name]['up']):
            for (x0, y0), (x1, y1) in zip(line, line[1:]):
                lo, hi = min(y0, y1), max(y0, y1)
                if hi == lo: continue
                for y in range(math.ceil((lo + 10) / 20) * 20 - 10, int(hi) + 1, 20):
                    x = x0 + (x1 - x0) * (y - y0) / (y1 - y0); d = x if side == 'l' else w - x
                    if y not in r or d < r[y]: r[y] = d
        return r
    def kerning(s, letters):
        f = s.f; cap = f.p(170, 160, 112); P = {n: (s.profile(n, 'l'), s.profile(n, 'r')) for n in letters}; K = {}
        zone = lambda x: (10, f.dh) if x in ('period', 'comma') else (CY(f) - 60, CY(f) + 60) if x == 'hyphen' else (f.A - 230, f.C) if x in HIGH else None
        def white(a, b, top, lo=10):
            A, B = P[a][1], P[b][0]; gaps = [min(A.get(y, 999), cap) + min(B.get(y, 999), cap) for y in range(round(lo / 20) * 20 - 10 if lo > 10 else 10, int(top), 20)]
            return sum(gaps) / len(gaps), min([A[y] + B[y] for y in A if y in B] + [2 * cap])
        ref = {top: ((white(i, i, top)[0] + white(o, o, top)[0] + 2 * white(i, o, top)[0]) / 4, white(o, o, top)[1] * .80) for i, o, top in (('n', 'o', f.X), ('H', 'O', f.C))}
        for a in letters:
            for b in letters:
                p = a if a in PUN else b if b in PUN else None; z = p and zone(p)
                if z:      # next to a point, dash or quote only the height of that mark counts
                    pal = 'HO' if p in HIGH else 'no'; aim = sum(white(*((p, q) if p == a else (q, p)), z[1], z[0])[0] for q in pal) / 2
                    m, near = white(a, b, z[1], z[0]); k = (aim - m) * .75; K[a, b] = round(min(k, 0) if k > -200 else -200); K[a, b] = max(K[a, b], round(min(0, ref[f.X][1] * .9 - near)), -round(f.p(96, 90, 76))); continue
                tall = all(x[0].isupper() or x in FIG for x in (a, b)) or a in HIGH or b in HIGH; top = f.C if tall else f.X; aim, least = ref[top]
                m, near = white(a, b, top); k = (aim - m) * .85
                if k > 0: k = min(k * .35, 14)
                else: k = max(k, min(0, least - near), -f.p(110, 104, 84))
                K[a, b] = round(k)
        return K

FIG = {'one', 'two', 'three', 'four', 'five', 'seven'}
HIGH = {'quoteright', 'quoteleft', 'quotedblright', 'quotedblleft', 'quotesingle', 'quotedbl'}
UP, LOWER = list('ABCDEFGHIJKLMNOPQRSTUVWXYZ'), list('abcdefghijklmnopqrstuvwxyz')
PUN = ['period', 'comma', 'hyphen', 'slash', 'colon', *sorted(HIGH)]
def kern_table(ms):
    """The same pairs for every weight; letters with accents follow the letter under them."""
    kind = {**{x: 'U' for x in UP}, **{x: 'l' for x in LOWER}, **{x: 'n' for x in NUM}, **{x: 'p' for x in PUN}}; skip = {'pp', 'nl', 'ln', 'lU', 'pn', 'np', 'nn', 'nU', 'Un'}
    Ks = [m.kerning(list(kind)) for m in ms]
    keep = [p for p in Ks[1] if kind[p[0]] + kind[p[1]] not in skip and max(abs(Ks[1][p]), abs(Ks[0][p]) * .6, abs(Ks[2][p]) * .8) >= 13]
    return [{p: K[p] for p in keep} for K in Ks]

def feature_text(mono):
    n = ' '.join; t = f"""languagesystem DFLT dflt; languagesystem latn dflt;
@num = [{n(NUM)}]; @numr = [{n(x + '.numr' for x in NUM)}]; @dnom = [{n(x + '.dnom' for x in NUM)}];
feature ccmp {{ sub i' [{n(m for m in COMB.values() if m not in LOW)}] by dotlessi; }} ccmp;
feature numr {{ sub @num by @numr; }} numr; feature dnom {{ sub @num by @dnom; }} dnom;
feature frac {{ lookup f1 {{ sub slash by fraction; }} f1; lookup f2 {{ sub @num by @numr; }} f2; lookup f3 {{ sub [fraction @dnom] @numr' by @dnom; }} f3; }} frac;
"""
    if not mono: tf = n(x + '.tf' for x in NUM); t += f"feature tnum {{ sub @num by [{tf}]; }} tnum; feature pnum {{ sub [{tf}] by @num; }} pnum;\n"
    return t

def ufo(m, style, italic, order, kern):
    import ufoLib2
    from ufoLib2.objects import Anchor, Component, Contour, Point
    u = ufoLib2.Font(); i = u.info; fam = FAMILY + (' Mono' if m.mono else ''); f = m.f
    i.familyName, i.styleName, i.unitsPerEm, i.xHeight, i.capHeight = fam, style, 1000, round(f.X), f.C; i.ascender, i.descender = 1000, -300
    i.openTypeHheaAscender = i.openTypeOS2TypoAscender = i.openTypeOS2WinAscent = 1000; i.openTypeHheaDescender = i.openTypeOS2TypoDescender = -300
    i.openTypeOS2WinDescent = 300; i.openTypeHheaLineGap = i.openTypeOS2TypoLineGap = 0; i.openTypeOS2Selection = [7]; i.italicAngle = -m.slant
    i.versionMajor, i.versionMinor = map(int, VERSION.split('.')); i.copyright, i.openTypeNameLicense = RIGHTS; i.openTypeNameManufacturer = 'Yves Computer Company'
    i.openTypeOS2VendorID = 'YVES'; i.postscriptUnderlinePosition, i.postscriptUnderlineThickness = -110, round(f.p(26, 72, 110)); i.postscriptIsFixedPitch = m.mono
    i.styleMapFamilyName, i.styleMapStyleName = fam, 'italic' if italic else 'regular'
    at = {}
    for o, n in m.cmap.items(): at.setdefault(n, []).append(o)
    for n in order:
        G = m.G[n]; g = u.newGlyph(n); g.width = G['w']; g.unicodes = sorted(at.get(n, []))
        for c, _ in G['cs']:
            k = Contour()
            for j, (x, y, t) in enumerate(c): k.points.append(Point(round(x), round(y), None if t == 'o' else 'curve' if c[j - 1][2] == 'o' else 'line'))
            g.contours.append(k)
        for b, dx, dy in G['parts']: g.components.append(Component(b, (1, 0, 0, 1, dx, dy)))
        here = lambda x, y, a: g.anchors.append(Anchor(round(x + (y - f.X / 2) * m.tan), round(y), a))
        if n in MARKS: here(0, 0 if n in LOW else f.X, '_bottom' if n in LOW else '_top')
        elif len(n) == 1 or n in ('dotlessi', 'dotlessj'):
            dx, dy = m.spot(n, 'acutecomb'); here(dx, f.X + dy, 'top'); here(m.spot(n, 'dotbelowcomb')[0], 0, 'bottom')
    if kern:
        kids = {}
        for n in order:
            p = m.G[n]['parts']
            if p and p[0][0] not in MARKS and not n.endswith('.tf') and n not in ('IJ', 'ij'): kids.setdefault({'dotlessi': 'i', 'dotlessj': 'j'}.get(p[0][0], p[0][0]), []).append(n)
        hooked = {'uni010F', 'uni013E', 'uni0165', 'uni013D'}
        for b in sorted({x for p in kern for x in p}): u.groups[f'public.kern1.{b}'] = [b] + [k for k in kids.get(b, []) if k not in hooked]; u.groups[f'public.kern2.{b}'] = [b] + kids.get(b, [])
        for (a, b), k in kern.items(): u.kerning[f'public.kern1.{a}', f'public.kern2.{b}'] = k
    u.features.text = feature_text(m.mono); u.lib['public.glyphOrder'] = order
    return u

WEIGHTS = (('Thin', 100), ('ExtraLight', 200), ('Light', 300), ('Regular', 400), ('Medium', 500), ('SemiBold', 600), ('Bold', 700), ('ExtraBold', 800), ('Black', 900))
def make(mono, italic, out):
    from fontTools.designspaceLib import DesignSpaceDocument
    import ufo2ft
    ms = [Master(t, mono, italic) for t in (0, 1, 2)]; order = ['.notdef', 'space'] + sorted(k for k in ms[1].G if k not in ('.notdef', 'space'))
    for n in order:
        a, b, c = [[''.join(p[2] for p in q) for q, _ in m.G[n]['cs']] for m in ms]
        if not a == b == c: sys.exit(f'{n} is built differently in one of the weights')
        for lo, hi in zip(ms, ms[1:]):          # halfway between two weights a shape must be about halfway in size, not turned inside out
            for (p, _), (q, _) in zip(lo.G[n]['cs'], hi.G[n]['cs']):
                mid = [((u[0] + v[0]) / 2, (u[1] + v[1]) / 2) for u, v in zip(p, q)]; big = lambda c: abs(sum(u[0] * v[1] - v[0] * u[1] for u, v in zip(c, c[1:] + c[:1])))
                if big(mid) < .72 * min(big(p), big(q)): sys.exit(f'{n} collapses between two weights')
    kern = [None] * 3 if mono else kern_table(ms); ds = DesignSpaceDocument(); fam = FAMILY + (' Mono' if mono else '')
    style = lambda st: (st + (' Italic' if italic else '')).replace('Regular Italic', 'Italic')
    ds.addAxisDescriptor(name='Weight', tag='wght', minimum=100, default=400, maximum=900)
    for m, k, (st, w) in zip(ms, kern, (WEIGHTS[0], WEIGHTS[3], WEIGHTS[8])): ds.addSourceDescriptor(name=st, familyName=fam, styleName=style(st), location={'Weight': w}).font = ufo(m, style(st), italic, order, k)
    for st, w in WEIGHTS: ds.addInstanceDescriptor(familyName=fam, styleName=style(st), location={'Weight': w})
    vf = ufo2ft.compileVariableTTF(ds, useProductionNames=False, flattenComponents=True); p = Path(out) / (FAMILY + ('Mono' if mono else '') + ('-Italic' if italic else '') + '.ttf')
    vf.save(p); return f'{p.name}: {len(order)} glyphs, {len(kern[0] or {})} kerning pairs, {p.stat().st_size} bytes'

if __name__ == '__main__':
    from concurrent.futures import ProcessPoolExecutor
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(4) as ex:
        for j in [ex.submit(make, m, i, out) for m in (False, True) for i in (False, True)]: print(j.result())
