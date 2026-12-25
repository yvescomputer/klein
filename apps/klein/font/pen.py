"""The pen. A letter is a list of strokes (points on a middle line, each with a direction and a width), flat shapes and
eyes. Outlines are worked out from those, so a slanted letter keeps its stroke widths instead of being sheared."""
import math

def rad(a): return math.cos(math.radians(a)), math.sin(math.radians(a))
def ang(a, b): return math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
def lerp(a, b, t): return a + (b - a) * t

class N:
    """A point on a stroke: where, heading which way (degrees), how wide. k: roundness up to the next point, 0 = straight."""
    def __init__(s, x, y, a, w, k=None): s.x, s.y, s.a, s.w, s.k = x, y, a, w, k

class Glyph:
    def __init__(s, K): s.items, s.K = [], K
    def stroke(s, *nodes, cut=(None, None)): s.items.append(['stroke', [N(*n) for n in nodes], cut]); return s
    def ring(s, x0, y0, x1, y1, v, h, h2=None):
        cx, cy, h2 = (x0 + x1) / 2, (y0 + y1) / 2, h if h2 is None else h2
        s.items.append(['loop', [N(cx, y1 - h / 2, 0, h), N(x1 - v / 2, cy, -90, v), N(cx, y0 + h2 / 2, 180, h2), N(x0 + v / 2, cy, 90, v)]]); return s
    def poly(s, *pts): s.items.append(['poly', [tuple(p) for p in pts]]); return s
    def rect(s, x0, y0, x1, y1): return s.poly((x0, y0), (x1, y0), (x1, y1), (x0, y1))
    def eye(s, x, y, w, h, lean=0, taper=1): s.items.append(['eye', (x, y + w / 2 * taper), (x + lean, y + h - w / 2), w / 2 * taper, w / 2]); return s
    def bar(s, a, b, w, cut=(None, None)):
        t = ang(a, b); return s.stroke((*a, t, w, 0), (*b, t, w), cut=cut)
    def diag(s, xb, yb, xt, yt, wx):
        """A slanting straight stroke with level ends; xb, xt are its left edge, wx its level width."""
        return s.poly((xb, yb), (xb + wx, yb), (xt + wx, yt), (xt, yt))
    # moving what is already drawn
    def _map(s, f, fa, since=0, sw=1):
        for it in s.items[since:]:
            if it[0] in ('stroke', 'loop'):
                for n in it[1]: (n.x, n.y), n.a, n.w = f(n.x, n.y), fa(n.a), n.w * sw
                if it[0] == 'stroke': it[2] = tuple(None if c is None else fa(c) for c in it[2])
            elif it[0] == 'poly': it[1] = [f(*p) for p in it[1]]
            else: it[1], it[2], it[3], it[4] = f(*it[1]), f(*it[2]), it[3] * sw, it[4] * sw
        return s
    def flip(s, w=0, since=0): return s._map(lambda x, y: (w - x, y), lambda a: 180 - a, since)
    def flop(s, h, since=0): return s._map(lambda x, y: (x, h - y), lambda a: -a, since)
    def turn(s, w, h, since=0): return s._map(lambda x, y: (w - x, h - y), lambda a: a + 180, since)
    def move(s, dx, dy=0, since=0): return s._map(lambda x, y: (x + dx, y + dy), lambda a: a, since)
    def scale(s, k, since=0): return s._map(lambda x, y: (x * k, y * k), lambda a: a, since, k)
    def add(s, other, dx=0, dy=0):
        other.move(dx, dy); s.items += other.items; return s

    def outlines(s, slant=0, about=0):
        """[(points, is a hole)], points as (x, y, type); counter-clockwise outside, clockwise for holes."""
        t = math.tan(math.radians(slant)); c = math.cos(math.radians(slant)); out = []
        P = lambda x, y: (x + (y - about) * t, y)
        def D(a): x, y = rad(a); x += y * t; l = math.hypot(x, y); return x / l, y / l
        def sides(n):
            d, y = D(n.a), rad(n.a)[1]; w = n.w * (1 - (1 - c) * y * y) / 2; x0, y0 = P(n.x, n.y)
            return (x0, y0), d, (x0 - d[1] * w, y0 + d[0] * w), (x0 + d[1] * w, y0 - d[0] * w)
        def curve(p, dp, q, dq, k):
            """Two handles on the way from p to q: a share k of the way to where the two tangents meet."""
            cx, cy = q[0] - p[0], q[1] - p[1]; det = dp[0] * dq[1] - dp[1] * dq[0]; L = math.hypot(cx, cy)
            u = v = 0.36 * L
            if abs(det) > 0.05:
                a, b = (cx * dq[1] - cy * dq[0]) / det, (dp[0] * cy - dp[1] * cx) / det
                if a > 0 and b > 0:   # a short turn needs longer handles than a quarter turn to stay round
                    th = math.acos(max(-1, min(1, dp[0] * dq[0] + dp[1] * dq[1]))); k *= (4 / 3) * math.tan(th / 4) / math.tan(th / 2) / .5523
                    u, v = k * a, k * b
            return (p[0] + dp[0] * u, p[1] + dp[1] * u), (q[0] - dq[0] * v, q[1] - dq[1] * v)
        def run(pts, ds, ks):
            r = [(*pts[0], 'l')]
            for i, k in enumerate(ks):
                p, q = pts[i], pts[(i + 1) % len(pts)]; dp, dq = ds[i], ds[(i + 1) % len(ds)]
                if k == 0: r.append((*q, 'l'))
                else:
                    a, b = curve(p, dp, q, dq, k); r += [(*a, 'o'), (*b, 'o'), (*q, 'c')]
            return r
        area = lambda q: sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(q, q[1:] + q[:1]))
        def rev(q):
            r = q[::-1]; o = []   # types belong to the arriving point, so they move along when the way round is reversed
            for i, pt in enumerate(r):
                prev = r[i - 1]
                o.append((pt[0], pt[1], 'o' if pt[2] == 'o' else ('c' if prev[2] == 'o' else 'l')))
            return o
        def put(q, hole=False):
            if (area(q) < 0) != hole: q = rev(q)
            while q[0][2] == 'o': q = q[1:] + q[:1]
            out.append((q, hole))
        for it in s.items:
            if it[0] == 'poly': put([(*P(*p), 'l') for p in it[1]])
            elif it[0] == 'eye':
                a, b, ra, rb = P(*it[1]), P(*it[2]), it[3], it[4]; L = math.hypot(b[0] - a[0], b[1] - a[1]) or 1
                d = ((b[0] - a[0]) / L, (b[1] - a[1]) / L); n = (-d[1], d[0]); k = .56; q = []
                for (cx, cy), r, m in ((b, rb, 1), (a, ra, -1)):
                    e = lambda u, w: (cx + n[0] * u * r + d[0] * w * r * m, cy + n[1] * u * r + d[1] * w * r * m)
                    q += [(*e(-m, 0), 'l'), (*e(-m, k), 'o'), (*e(-m * k, 1), 'o'), (*e(0, 1), 'c'), (*e(m * k, 1), 'o'), (*e(m, k), 'o'), (*e(m, 0), 'c')]
                put(q)
            elif it[0] == 'loop':
                S = [sides(n) for n in it[1]]; ks = [n.k or s.K for n in it[1]]
                two = [run([q[j] for q in S], [q[1] for q in S], ks)[1:] for j in (2, 3)]
                two.sort(key=lambda q: -abs(area(q))); put(two[0]); put(two[1], True)
            else:
                ns, S = it[1], [sides(n) for n in it[1]]; L, R, ds = [q[2] for q in S], [q[3] for q in S], [q[1] for q in S]
                for i, cu in ((0, it[2][0]), (-1, it[2][1])):
                    if cu is None: continue
                    e, d, m = D(cu), ds[i], S[i][0]; det = d[0] * e[1] - d[1] * e[0]
                    for side in (L, R):
                        x, y = m[0] - side[i][0], m[1] - side[i][1]; u = (x * e[1] - y * e[0]) / det
                        side[i] = (side[i][0] + d[0] * u, side[i][1] + d[1] * u)
                ks = [s.K if n.k is None else n.k for n in ns[:-1]]
                a = run(L, ds, ks); b = run(R[::-1], [(-x, -y) for x, y in ds[::-1]], ks[::-1])
                put(a + b)
        return out
