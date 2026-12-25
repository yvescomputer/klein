"""Every letter, drawn for Klein. p(a, b, c) gives a measure for Thin, Regular and Black; W(text, mono) picks the font."""
import math
from pen import Glyph, ang, lerp

ALL = {}
def glyph(name, l='I', r='I', uni=None):
    def deco(f): ALL[name] = (f, l, r, uni); return f
    return deco

class Face:
    def __init__(s, t, mono=False, italic=False):
        s.t, s.mono, s.italic = t, mono, italic; p = s.p
        s.X, s.C, s.A, s.D = p(522, 528, 546), 700, p(722, 724, 734), p(-196, -200, -212)
        s.o, s.K = p(8, 10, 13), p(.575, .592, .612)
        s.v, s.h = s.W((26, 82, 186), (26, 80, 164)), s.W((24, 72, 144), (24, 70, 130))
        s.V, s.H = s.W((28, 90, 204), (27, 84, 172)), s.W((25, 78, 158), (25, 74, 138))
        s.j = p(19, 42, 74)      # how thin a curve gets where it grows out of a stem
        s.ew, s.eh, s.gap = p(38, 86, 160), p(70, 98, 164), p(108, 98, 50)  # an eye over a letter
        s.dw, s.dh = s.W((50, 106, 186), (62, 122, 184)), s.W((70, 130, 204), (86, 146, 204))  # an eye on the line: full stop
        s.italic_a = False
    def p(s, a, b, c): return lerp(a, b, s.t) if s.t <= 1 else lerp(b, c, s.t - 1)
    def W(s, text, mono=None): return s.p(*(mono if s.mono and mono else text))
    def g(s): return Glyph(s.K)
    def heavier(s, by): return Face(min(2, s.t + by * (1 if s.t < 1.5 else 0)), s.mono, s.italic)

# ---- parts ----
def arch(f, g, x0, x1, v=None, top=None, foot=0, h=None):
    """Out of the stem that starts at x0, over, and down on the right side as far as x1."""
    v, h, X = v or f.v, h or f.h, (top or f.X) + f.o; j = min(f.j, v * .75)
    g.stroke((x0 + v - j / 2, X * .60, 90, j), (lerp((x0 + x1) / 2, lerp(x0 + v - j, x1, .52), f.p(1, .7, .1)), X - h / 2, 0, h), (x1 - v / 2, X * .60, -90, v, 0), (x1 - v / 2, foot, -90, v))
def bowl(f, g, x0, x1, v=None, X=None):
    v, X = v or f.v, X or f.X; j, o, h, r = min(f.j, v * .75), f.o, f.h, v * 1.04; xm = lerp((x0 + v + x1 - r) / 2, lerp(x0 + v - j, x1, .5), f.p(1, .7, .2))
    g.stroke((x0 + v - j / 2, X * .635, 90, j), (xm, X + o - h / 2, 0, h), (x1 - r / 2, X / 2, -90, r), (xm, -o + h / 2, 180, h), (x0 + v - j / 2, X * .365, 90, j))
def tail(f, g, x, top, v, reach, bend=None):
    """A stem that turns into a short flat foot, cut upright. x is the stem's left edge."""
    h = f.h * f.p(1, .98, .96); c = x + v / 2; turn = min(x + v + (bend or f.p(48, 48, 34)), x + reach - 8)
    g.stroke((c, top, -90, v, 0), (c, f.p(118, 146, 186), -90, v), (turn, h / 2, 0, h, 0), (x + reach, h / 2, 0, h), cut=(0, 90))
def six(f, w, C):
    g, V, H, o = f.g(), f.V * .98, f.H, f.o; T = C * f.p(.625, .632, .645)
    g.ring(0, -o, w, T, V, H * f.p(1, .97, .90))
    g.stroke((w - V * .50 - f.p(16, 16, 12), C * f.p(.755, .742, .745), 101, V * .95), (w * .525, C + o - H / 2, 180, H), (V / 2, C * f.p(.46, .47, .47), -90, V, 0), (V / 2, C * .30, -90, V), cut=(0, None)); return g
def ess(f, w, X, v, h, mid):
    g, o, e = f.g(), f.o, v * .97; t = f.p(26, 78, 150) if v < f.V else f.p(27, 86, 172); t = min(t, v); u = v * .95
    g.stroke((w - u * .5 - f.p(12, 14, 10), X * f.p(.715, .700, .690), 99, u), (w * .5, X + o - h / 2, 180, h), (e / 2 + f.p(10, 12, 10), X * .738, -90, e),
             (w * .5, X * mid, f.p(-15, -13, -11), t), (w - e / 2, X * .268, -90, e), (w * .49, -o + h / 2, 180, h), (u * .5, X * f.p(.288, .302, .312), 99, u), cut=(0, 0)); return g
def chev(f, g, x0, x1, X, wx, flat, y0=0, cx=None):
    """v: two straight strokes that meet in one flat foot."""
    c = (x0 + x1) / 2 if cx is None else cx; a = c - flat / 2 - x0; n = (c - x0 - wx) / a
    g.poly((x0, X), (c - flat / 2, y0), (c + flat / 2, y0), (x1, X), (x1 - wx, X), (c, X - (X - y0) * n), (x0 + wx, X)); return g
# ---- lowercase ----
@glyph('n')
def n(f, g): w = f.W((398, 412, 492), (404, 424, 470)); g.rect(0, 0, f.v, f.X); arch(f, g, 0, w)
@glyph('h')
def h(f, g): w = f.W((398, 412, 492), (404, 424, 470)); g.rect(0, 0, f.v, f.A); arch(f, g, 0, w)
@glyph('m')
def m(f, g):
    w, v = f.W((644, 664, 786), (468, 492, 530)), f.W((26, 80, 172), (25, 66, 108)); c = w / 2 + v / 2; h = min(f.h, f.W((24, 72, 144), (24, 66, 112)))
    g.rect(0, 0, v, f.X); arch(f, g, 0, c, v, h=h); arch(f, g, c - v, w, v, h=h)
@glyph('u')
def u(f, g): n(f, g); g.turn(f.W((398, 412, 492), (404, 424, 470)), f.X)
@glyph('r', 'I', 'R')
def r(f, g):
    x1 = f.W((214, 248, 334), (334, 356, 414)); h, X = f.h * f.p(1, 1.04, 1.1), f.X + f.o * .6; j = f.j; v = f.v
    g.rect(0, 0, v, f.X); g.stroke((v - j / 2, X * .56, 90, j), (x1 - f.p(26, 20, 12), X - h / 2, 0, h, 0), (x1, X - h / 2, 0, h), cut=(None, 90))
@glyph('dotlessi')
def dotlessi(f, g):
    v = f.v; g.rect(0, 0, v, f.X)
    if f.mono: a, b = f.p(180, 176, 176), f.p(230, 236, 252); h = f.h; g.rect(-a, f.X - h, v / 2, f.X); g.rect(v / 2 - b, 0, v / 2 + b, h)
def over(f, g, x, dy=0): g.eye(x, f.X + f.gap + dy, f.ew, f.eh)
@glyph('i')
def i(f, g): dotlessi(f, g); over(f, g, f.v / 2)
@glyph('dotlessj', 'J')
def dotlessj(f, g):
    v, h = f.v, f.h; c = f.W((-72, -80, -72), (-190, -188, -150)); y = f.D + h / 2
    g.stroke((v / 2, f.X, -90, v, 0), (v / 2, f.D + f.p(120, 146, 190), -90, v), (f.W((-40, -42, -28), (-100, -92, -64)), y, 180, h, 0), (c, y, 180, h), cut=(0, 90))
    if f.mono: g.rect(-f.p(170, 176, 180), f.X - h, v / 2, f.X)
@glyph('j', 'J')
def j(f, g): dotlessj(f, g); over(f, g, f.v / 2)
@glyph('l', 'I', 'L')
def l(f, g):
    if f.mono: tail(f, g, 0, f.A, f.v, f.p(220, 244, 296), f.p(110, 100, 70)); g.rect(-f.p(180, 180, 168), f.A - f.h, f.v / 2, f.A)
    else: tail(f, g, 0, f.A, f.v, f.p(112, 168, 266))
@glyph('t', 'T', 'L')
def t(f, g):
    x, v = f.W((96, 88, 70), (134, 138, 120)), f.v; e = x + f.W((156, 210, 316), (268, 296, 348)); tail(f, g, x, f.p(664, 672, 690), v, e - x, f.W((48, 48, 34), (110, 100, 70)))
    g.rect(0, f.X - f.h, e - f.p(2, 2, 2), f.X)
@glyph('f', 'T', 'F')
def f_(f, g):
    x, v, h = f.W((104, 100, 80), (140, 140, 120)), f.v, f.h; e = x + f.W((168, 212, 300), (280, 306, 360)); T = f.A + 4
    g.stroke((x + v / 2, 0, 90, v, 0), (x + v / 2, T - f.p(140, 158, 200), 90, v), (lerp(x, e, .82), T - h / 2, 0, h, 0), (e, T - h / 2, 0, h), cut=(0, 90))
    g.rect(0, f.X - h, e - f.p(4, 6, 4), f.X)
@glyph('o', 'O', 'O')
def o(f, g): w = f.W((490, 512, 594), (440, 464, 510)); g.ring(0, -f.o, w, f.X + f.o, f.v * 1.04, f.h)
@glyph('b', 'I', 'O')
def b(f, g): w = f.W((460, 484, 566), (424, 448, 492)); g.rect(0, 0, f.v, f.A); bowl(f, g, 0, w)
@glyph('d', 'O', 'I')
def d(f, g): b(f, g); g.flip()
@glyph('p', 'I', 'O')
def p_(f, g): w = f.W((460, 484, 566), (424, 448, 492)); g.rect(0, f.D, f.v, f.X); bowl(f, g, 0, w)
@glyph('q', 'O', 'I')
def q(f, g): p_(f, g); g.flip()
@glyph('g', 'O', 'I')
def g_(f, g):
    w = f.W((460, 482, 562), (424, 448, 492)); v, h, D = f.v, f.h * f.p(1, .97, .78), f.D - f.p(10, 14, 26); bowl(f, g, 0, w); g.flip(w); x = w - v / 2; u = v * f.p(.95, .90, .80)
    g.stroke((x, f.X, -90, v, 0), (x, f.p(-4, 14, 50), -90, v), (w * .495, D + h / 2, 180, h), (u * .5 + f.p(16, 18, 14), D + f.p(104, 122, 146), 97, u), cut=(0, 0))
@glyph('c', 'O', 'C')
def c(f, g):
    w = f.W((450, 472, 550), (434, 456, 500)); v, h, X, o_ = f.v * 1.04, f.h, f.X, f.o; x = w * .515; u = v * .94; y_ = f.p(.690, .672, .655)
    g.stroke((w - u * .5 - 2, X * y_, 100, u), (x, X + o_ - h / 2, 180, h), (v / 2, X / 2, -90, v), (x, -o_ + h / 2, 0, h), (w - u * .5 - 2, X * (1 - y_), 80, u), cut=(0, 0))
@glyph('e', 'O', 'C')
def e(f, g):
    w = f.W((476, 498, 578), (446, 468, 510)); v, h, X, o_ = f.v * 1.03, f.h, f.X, f.o; hb = f.p(24, 66, 106); y = X * f.p(.51, .507, .505); u = v * .92
    g.stroke((w - v / 2, y - hb / 2, 90, v), (w / 2, X + o_ - h / 2, 180, h), (v / 2, X / 2, -90, v), (w * .505, -o_ + h / 2, 0, h), (w - u * .5 - f.p(10, 10, 6), X * f.p(.300, .298, .248), 77, u), cut=(0, 0))
    g.rect(v / 2, y - hb / 2, w - v / 2, y + hb / 2)
@glyph('s', 'S', 'S')
def s(f, g): g.add(ess(f, f.W((392, 424, 526), (396, 424, 484)), f.X, f.v * .97, f.h * f.p(1, .98, .88), .503))
@glyph('a', 'A', 'L')
def a(f, g):
    v, h, X, o_ = f.v, f.h, f.X, f.o
    w = f.W((404, 432, 516), (396, 418, 464)); x = w - v / 2; hb = f.p(24, 66, 110); yb = X * f.p(.585, .588, .59); u = v * .93; e_ = w + f.W((42, 40, 34), (56, 52, 40)); hf = h * .92
    g.stroke((u * .5 + f.p(20, 20, 10), X * f.p(.715, .700, .695), 81, u), (w * .495, X + o_ - h / 2, 0, h), (x, X * .64, -90, v, 0), (x, f.p(88, 104, 136), -90, v), (w + f.p(28, 26, 14), hf / 2, 0, hf, 0), (e_, hf / 2, 0, hf), cut=(0, 90))
    j_ = min(f.j, v * .7)
    g.stroke((x, yb - hb / 2, 180, hb, 0), (w * .52, yb - hb / 2, 180, hb), (v / 2, X * f.p(.280, .280, .282), -90, v), (w * .43, -o_ + h * .47, 0, h * .94), (w - v + j_ / 2, X * .37, 90, j_))
def wx(w, dx, dy): return w * math.hypot(dx, dy) / abs(dy)
@glyph('v', 'D', 'D')
def v_(f, g):
    w = f.W((446, 480, 592), (444, 474, 542)); chev(f, g, 0, w, f.X, wx(f.v * .97, w * .4, f.X), f.p(30, 94, 204))
@glyph('w', 'D', 'D')
def w_(f, g):
    W, X = f.W((680, 734, 900), (512, 540, 588)), f.X; t = wx(f.W((25, 76, 160), (24, 62, 104)), W * .2, X); fl = f.W((29, 86, 172), (28, 68, 112)); c = W * .5; y = f.W((X,) * 3, (X * .82,) * 3)
    lo = W * f.p(.262, .268, .275)
    for k in (0, 1):
        q = Glyph(f.K); a_, b_ = lo - fl / 2, lo + fl / 2; hi = c - fl / 2
        # left half: down from (0, X) to the foot, up to the middle
        q.poly((0, X), (a_, 0), (a_ + t, 0), (t, X)); q.poly((b_ - t, 0), (b_, 0), (c + t / 2, y), (c - t / 2, y))
        if k: q.flip(W)
        g.items += q.items
@glyph('x', 'D', 'D')
def x_(f, g):
    w = f.W((420, 454, 584), (432, 464, 536)); X = f.X; t = wx(f.v * .96, w * .75, X); s_ = f.p(6, 10, 14)
    g.diag(0, 0, w - t - s_, X, t); g.diag(w - t, 0, s_, X, t)
@glyph('y', 'D', 'D')
def y(f, g):
    w = f.W((446, 480, 592), (444, 474, 542)); X, D = f.X, f.D; vd = f.v * .97; t = wx(vd, w * .4, X); fl = f.p(30, 94, 204); c = w / 2; xb = c + fl / 2; h = f.h * f.p(1, 1, .92)
    m_, ml = (w - xb) / X, (c - fl / 2) / X; yj = (ml * X - xb + t) / (m_ + ml); xj = ml * (X - yj); g.poly((0, X), (t, X), (xj + t, yj), (xj, yj))
    at = lambda y_: xb - t / 2 + m_ * y_; y1 = f.p(-70, -52, -10); yh = D + h / 2; xh = at(yh); an = ang((at(X), X), (at(0), 0))
    g.stroke((at(X), X, an, vd, 0), (at(y1), y1, an, vd), (xh - f.p(44, 58, 84), yh, 180, h, 0), (xh - f.p(92, 112, 146), yh, 180, h), cut=(0, 90))
@glyph('z', 'Z', 'Z')
def z(f, g):
    w, X, h = f.W((370, 398, 496), (404, 428, 484)), f.X, f.h * .98; g.rect(f.p(6, 6, 6), X - h, w - 2, X); g.rect(0, 0, w, h); t = wx(f.v * .97, w * .75, X - h)
    g.poly((0, h), (0, h * .5), (t * .9, h * .5), (w - 2, X - h), (w - 2, X - h * .5), (w - t * .9, X - h * .5))
def kay(f, g, X, w, w2, T, y0, v, vd):
    """One shape right of the stem: the arm runs down into the stem, the leg stands off the arm."""
    g.rect(0, 0, v, T); t1 = t2 = vd * 1.3
    for _ in range(12): t1 = wx(vd, w - t1 - v, X - y0)
    m1 = (w - t1 - v) / (X - y0); low = y0 - t1 / m1                                      # x per y along the arm; where its right edge would meet the stem
    if f.t > 1.5: xq, yq, low = v + 8, X * .36, X * .33                                   # Black: the arm is too wide for that, so the leg starts at the stem
    else: xq = v + f.p(70, 66, 0) * X / 600; yq = y0 + (xq - v - t1) / m1
    for _ in range(12): t2 = wx(vd * 1.02, w2 - t2 - xq, yq)
    m2 = (w2 - t2 - xq) / yq; yn = (w2 - w + m1 * X) / (m1 + m2); xn = w2 - m2 * yn       # the notch between arm and leg
    g.poly((v - 1, low), (xq, yq), (w2 - t2, 0), (w2, 0), (xn, yn), (w, X), (w - t1, X), (v - 1, y0))
@glyph('k', 'I', 'K')
def k(f, g): kay(f, g, f.X, f.W((386, 424, 548), (400, 434, 510)), f.W((404, 446, 576), (420, 456, 534)), f.A, f.X * f.p(.37, .40, .52), f.v, f.v * f.p(.97, .97, .90))

# ---- capitals ----
@glyph('I')
def I(f, g):
    if f.mono: a_ = f.p(210, 216, 226); g.rect(-f.V / 2, 0, f.V / 2, f.C); [g.rect(-a_, y_, a_, y_ + f.H) for y_ in (0, f.C - f.H)]
    else: g.rect(0, 0, f.V, f.C)
@glyph('H')
def H_(f, g): w, C = f.W((520, 538, 606), (430, 452, 500)), f.C; g.rect(0, 0, f.V, C); g.rect(w - f.V, 0, w, C); g.rect(f.V / 2, C * .515 - f.H / 2, w - f.V / 2, C * .515 + f.H / 2)
@glyph('E', 'I', 'E')
def E(f, g):
    w, C = f.W((400, 432, 500), (404, 428, 474)), f.C; g.rect(0, 0, f.V, C); g.rect(f.V / 2, 0, w, f.H); g.rect(f.V / 2, C - f.H, w - 6, C); hm = f.H * .96; g.rect(f.V / 2, C * .52 - hm / 2, w - f.p(34, 34, 28), C * .52 + hm / 2)
@glyph('F', 'I', 'P')
def F_(f, g):
    w, C = f.W((388, 420, 484), (404, 428, 474)), f.C; g.rect(0, 0, f.V, C); g.rect(f.V / 2, C - f.H, w, C); hm = f.H * .96; g.rect(f.V / 2, C * .475 - hm / 2, w - f.p(38, 38, 28), C * .475 + hm / 2)
@glyph('L', 'I', 'P')
def L_(f, g): w = f.W((364, 396, 466), (396, 420, 468)); g.rect(0, 0, f.V, f.C); g.rect(f.V / 2, 0, w, f.H)
@glyph('T', 'T', 'T')
def T_(f, g): w = f.W((508, 542, 616), (468, 492, 532)); g.rect(0, f.C - f.H, w, f.C); g.rect(w / 2 - f.V / 2, 0, w / 2 + f.V / 2, f.C - f.H / 2)
@glyph('O', 'O', 'O')
def O_(f, g): w = f.W((656, 682, 758), (462, 486, 530)); g.ring(0, -f.o, w, f.C + f.o, f.V * 1.02, f.H)
@glyph('Q', 'O', 'O')
def Q(f, g):
    O_(f, g); w = f.W((656, 682, 758), (462, 486, 530)); T = f.p(186, 184, 172); t = wx(f.V * .95, w * .33, T); g.diag(w * f.p(.985, .985, 1.0) - t, 0, w * .555, T, t)
@glyph('C', 'O', 'C')
def C_(f, g):
    w = f.W((622, 646, 720), (466, 490, 532)); V, H, C, o_ = f.V * 1.02, f.H, f.C, f.o; x = w * .52; u = V * .95; y_ = f.p(.690, .676, .655)
    g.stroke((w - u * .5 - 3, C * y_, 101, u), (x, C + o_ - H / 2, 180, H), (V / 2, C / 2, -90, V), (x, -o_ + H / 2, 0, H), (w - u * .5 - 3, C * (1 - y_), 79, u), cut=(0, 0))
@glyph('G', 'O', 'I')
def G(f, g):
    w = f.W((636, 662, 738), (466, 490, 534)); V, H, C, o_ = f.V * 1.02, f.H, f.C, f.o; x = w * .51; y = C * f.p(.49, .50, .51); u = V * .95
    g.stroke((w - u * .5 - f.p(12, 12, 8), C * f.p(.705, .690, .685), 102, u), (x, C + o_ - H / 2, 180, H), (V / 2, C / 2, -90, V), (x, -o_ + H / 2, 0, H), (w - V / 2, C * .345, 90, V, 0), (w - V / 2, y, 90, V), cut=(0, 0))
    g.rect(w * f.p(.54, .53, .53), y - H, w - V / 2, y)
def lobe(f, g, x1, y0, y1, v, h, x=0, h0=None):
    """A bowl with level top and bottom, as on D, P, B and R."""
    h0 = h0 or h; r = (y1 - y0) / 2; c = max(f.V, x1 - max(r * 1.04, (x1 - x) * .52)); g.stroke((x + f.V / 2, y1 - h / 2, 0, h, 0), (c, y1 - h / 2, 0, h), (x1 - v / 2, (y0 + y1) / 2, -90, v), (c, y0 + h0 / 2, 180, h0, 0), (x + f.V / 2, y0 + h0 / 2, 180, h0))
@glyph('D', 'I', 'O')
def D_(f, g): w = f.W((576, 600, 680), (438, 462, 512)); g.rect(0, 0, f.V, f.C); lobe(f, g, w, 0, f.C, f.V * 1.02, f.H)
@glyph('P', 'I', 'P')
def P_(f, g): w = f.W((456, 486, 574), (424, 448, 504)); g.rect(0, 0, f.V, f.C); lobe(f, g, w, f.C * f.p(.445, .425, .385), f.C, f.V, f.H)
@glyph('R', 'I', 'K')
def R(f, g):
    w = f.W((456, 486, 576), (424, 448, 504)); C = f.C; y = C * f.p(.455, .44, .405); g.rect(0, 0, f.V, C); lobe(f, g, w, y, C, f.V, f.H); e = f.W((478, 520, 634), (446, 478, 540)); x = w * f.p(.52, .50, .44); t = wx(f.V * .97, e - x - f.V, y); g.diag(e - t, 0, x - t * .1, y + f.H * .6, t)
@glyph('B', 'I', 'S')
def B(f, g):
    w = f.W((484, 518, 614), (430, 456, 512)); C = f.C; hm = f.H * f.p(1, .96, .84); m_ = C * .522; g.rect(0, 0, f.V, C)
    lobe(f, g, w * f.p(.93, .94, .955), m_ - hm / 2, C, f.V * .97, f.H * f.p(1, 1, .92), h0=hm); r_ = Glyph(f.K); lobe(f, g, w, 0, m_ + hm / 2, f.V, hm, h0=f.H * f.p(1, 1, .92))
@glyph('J', 'S', 'I')
def J(f, g):
    w = f.W((374, 408, 500), (396, 420, 480)); V, H = f.V, f.H; g.stroke((w - V / 2, f.C, -90, V, 0), (w - V / 2, f.C * .30, -90, V), (w * .485, -f.o + H / 2, 180, H), (V * .475, f.C * f.p(.285, .295, .305), 96, V * .95), cut=(0, 0))
    if f.mono: g.rect(w * .3, f.C - H, w - V / 2, f.C)
@glyph('U')
def U(f, g): w = f.W((520, 542, 616), (432, 456, 508)); V, H = f.V, f.H; y_ = f.C * .37; g.stroke((V / 2, f.C, -90, V, 0), (V / 2, y_, -90, V), (w / 2, -f.o + H / 2, 0, H), (w - V / 2, y_, 90, V, 0), (w - V / 2, f.C, 90, V))
@glyph('S', 'S', 'S')
def S(f, g): g.add(ess(f, f.W((482, 520, 622), (428, 458, 520)), f.C, f.V * .98, f.H * f.p(1, 1, .94), .507))
@glyph('V', 'D', 'D')
def V_(f, g): w = f.W((560, 600, 716), (476, 508, 560)); chev(f, g, 0, w, f.C, wx(f.V * .98, w * .42, f.C), f.p(32, 102, 222))
@glyph('W', 'D', 'D')
def W_(f, g):
    W, X = f.W((858, 916, 1080), (528, 552, 590)), f.C; t = wx(f.W((27, 86, 180), (25, 64, 104)), W * .2, X); fl = f.W((31, 98, 200), (29, 70, 114)); c_ = W / 2; y_ = f.W((X,) * 3, (X * .72,) * 3); lo = W * f.p(.256, .262, .270)
    for k_ in (0, 1):
        q_ = Glyph(f.K); q_.poly((0, X), (lo - fl / 2, 0), (lo - fl / 2 + t, 0), (t, X)); q_.poly((lo + fl / 2 - t, 0), (lo + fl / 2, 0), (c_ + t / 2, y_), (c_ - t / 2, y_))
        if k_: q_.flip(W)
        g.items += q_.items
@glyph('A', 'D', 'D')
def A_(f, g):
    w, C = f.W((570, 612, 728), (484, 512, 562)), f.C; t = wx(f.V * .98, w * .42, C); fl = f.p(32, 104, 224); chev(f, g, 0, w, C, t, fl); g.flop(C); y_ = f.p(196, 190, 160); ins = (w / 2 - fl / 2) / C * y_ + t * .5; g.rect(ins, y_ - f.H * .1 - 10, w - ins, y_ + f.H * .9 - 10)
@glyph('X', 'D', 'D')
def X_(f, g): w = f.W((544, 588, 712), (474, 504, 560)); C = f.C; t = wx(f.V * .97, w * .78, C); s_ = f.p(12, 16, 18); g.diag(0, 0, w - t - s_, C, t); g.diag(w - t, 0, s_, C, t)
@glyph('Y', 'D', 'D')
def Y(f, g):
    w, C = f.W((534, 576, 696), (472, 504, 560)), f.C; y_ = C * f.p(.41, .40, .385); chev(f, g, 0, w, C, wx(f.V * .97, w * .42, C - y_), f.V, y0=y_); g.rect(w / 2 - f.V / 2, 0, w / 2 + f.V / 2, y_ + 2)
@glyph('Z', 'Z', 'Z')
def Z(f, g):
    w, C, H = f.W((484, 520, 616), (436, 464, 520)), f.C, f.H; g.rect(8, C - H, w - 4, C); g.rect(0, 0, w, H); t = wx(f.V * .97, w * .75, C - H); g.poly((0, H), (0, H * .5), (t * .9, H * .5), (w - 4, C - H), (w - 4, C - H * .5), (w - t * .9, C - H * .5))
@glyph('N')
def N_(f, g):
    w, C = f.W((532, 556, 634), (432, 456, 506)), f.C; V = f.W((28, 88, 192), (27, 78, 146)); t = wx(V * .98, w * .7, C); g.rect(0, 0, V, C); g.rect(w - V, 0, w, C); g.diag(w - t, 0, 0, C, t)
@glyph('M')
def M(f, g):
    w, C = f.W((620, 652, 782), (456, 482, 530)), f.C; V = f.W((27, 86, 184), (26, 70, 122)); t = wx(V * .98, w * .35, C); g.rect(0, 0, V, C); g.rect(w - V, 0, w, C); fl = f.W((30, 92, 194), (28, 74, 128)); y_ = f.W((0, 0, 0), (C * .30, C * .28, C * .24)); chev(f, g, 0, w, C, t, fl, y0=y_)
@glyph('K', 'I', 'K')
def K(f, g): kay(f, g, f.C, f.W((522, 570, 700), (438, 470, 544)), f.W((544, 596, 730), (458, 492, 564)), f.C, f.C * f.p(.335, .36, .49), f.V, f.V * f.p(.97, .97, .90))

# ---- figures ----
def fw(f): return f.W((482, 512, 596), (426, 450, 500))
@glyph('zero', 'O', 'O')
def zero(f, g):
    w = fw(f) + f.W((14, 14, 14), (0, 0, 0)); g.ring(0, -f.o, w, f.C + f.o, f.V, f.H)
    if f.mono: g.eye(w / 2, f.C / 2 - f.p(62, 78, 96), f.p(40, 84, 104), f.p(124, 156, 192))
def one_(f, g, x):
    V, C = f.V * .97, f.C; g.rect(x, 0, x + V, C); d_ = f.p(150, 156, 170); e_ = f.p(112, 116, 118); hh = f.p(30, 92, 176); g.poly((x + 1, C), (x - d_, C - e_), (x - d_, C - e_ - hh), (x + 1, C - hh))
@glyph('one', 'T', 'I')
def one(f, g):
    one_(f, g, 0)
    if f.mono: a_ = f.p(206, 212, 224); c_ = f.V * .485; g.rect(c_ - a_, 0, c_ + a_, f.H)
@glyph('two', 'Z', 'Z')
def two(f, g):
    w = fw(f) - 10; V, H, C = f.V * .98, f.H, f.C; e_ = (V * .72, H * .45); d_ = (w * f.p(.64, .625, .60), C * f.p(.36, .37, .385)); t_ = ang(d_, e_)
    g.stroke((V * .475 + 6, C * f.p(.705, .692, .685), 80, V * .95), (w * .49, C + f.o - H / 2, 0, H), (w - V / 2 - f.p(12, 10, 6), C * .705, -90, V), (*d_, t_, V * .97, 0), (*e_, t_, V * .97), cut=(0, 0)); g.rect(0, 0, w, H)
@glyph('three', 'S', 'S')
def three(f, g):
    w = fw(f); V, H, C = f.V * .97, f.H * f.p(1, 1, .93), f.C; hm = f.H * f.p(1, .95, .80); y_ = C * .523; a_ = w * f.p(.33, .32, .28)
    g.stroke((V * .47 + f.p(16, 16, 10), C * f.p(.742, .732, .728), 80, V * .94), (w * .485, C + f.o - H / 2, 0, H), (w - V / 2 - f.p(26, 24, 20), C * .748, -90, V), (w * .50, y_, 180, hm, 0), (a_, y_, 180, hm), cut=(0, 90))
    g.stroke((a_, y_, 0, hm, 0), (w * .50, y_, 0, hm), (w - V / 2, C * .265, -90, V), (w * .485, -f.o + H / 2, 180, H), (V * .47, C * f.p(.255, .268, .282), 99, V * .94), cut=(90, 0))
@glyph('four', 'D', 'D')
def four(f, g):
    w = fw(f) + f.p(22, 24, 30); V, H, C = f.V * .97, f.H, f.C; x = w - f.p(100, 98, 88); y_ = f.p(172, 160, 130); g.rect(x - V, 0, x, C); g.rect(0, y_, w, y_ + H); t_ = wx(f.V * .92, x * .7, C - y_); g.poly((0, y_ + H * .4), (0, y_ + H), (x - V * 1.02, C), (x - V * .4, C), (x - V * .4, C - f.p(24, 60, 120)), (t_ * .95, y_ + H * .4))
@glyph('five', 'S', 'S')
def five(f, g):
    w = fw(f) - 2; V, H, C = f.V * .97, f.H * f.p(1, 1, .95), f.C; g.rect(w * .12, C - H, w * f.p(.92, .93, .95), C); T = C * .655
    g.poly((w * .12, C), (w * .12 + V * .98, C), (w * f.p(.065, .065, .055) + V * .97, C * .44), (w * f.p(.065, .065, .055), C * .44)); j_ = f.p(20, 58, 96)
    g.stroke((w * .075 + j_ / 2, C * .44, 62, j_), (w * .50, T - H / 2, 0, H), (w - V / 2, C * .318, -90, V), (w * .485, -f.o + H / 2, 180, H), (V * .47, C * f.p(.255, .268, .282), 99, V * .94), cut=(0, 0))
@glyph('six', 'O', 'O')
def six_(f, g): g.add(six(f, fw(f) + 4, f.C))
@glyph('nine', 'O', 'O')
def nine(f, g): w = fw(f) + 4; g.add(six(f, w, f.C).turn(w, f.C))
@glyph('seven', 'Z', 'D')
def seven(f, g): w = fw(f) - 14; H, C = f.H, f.C; g.rect(0, C - H, w, C); t_ = wx(f.V * .98, w * .6, C); x = w * f.p(.24, .22, .16); g.poly((x, 0), (x + t_, 0), (w, C - H), (w, C - H * .5), (w - t_ * .96, C - H * .5), (w - t_ * .96, C - H))
@glyph('eight', 'O', 'O')
def eight(f, g):
    w = fw(f) + 6; V, C, H = f.V * .97, f.C, f.H * f.p(1, 1, .90); hm = f.H * f.p(1, .94, .78); y_ = C * .528; i_ = f.p(26, 24, 20); g.ring(i_, y_ - hm / 2, w - i_, C + f.o, V * .97, H, hm); g.ring(0, -f.o, w, y_ + hm / 2, V, hm, H)

# ---- small capitals of the special letters ----
def also(name, src, l, r, extra=None):
    f0 = ALL[src][0]
    @glyph(name, l, r)
    def _(f, g): f0(f, g); extra and extra(f, g)
also('Eth', 'D', 'T', 'O', lambda f, g: g.rect(-f.p(62, 62, 50), f.C * .52 - f.H * .46, f.W((250, 262, 330), (210, 220, 262)), f.C * .52 + f.H * .46))
also('Hbar', 'H', 'T', 'T', lambda f, g: g.rect(-f.p(58, 58, 44), f.C * .76 - f.H * .44, f.W((520, 538, 606), (430, 452, 500)) + f.p(58, 58, 44), f.C * .76 + f.H * .44))
also('Tbar', 'T', 'T', 'T', lambda f, g: g.rect(f.W((508, 542, 616), (468, 492, 532)) * .5 - f.p(140, 150, 190), f.C * .44 - f.H * .44, f.W((508, 542, 616), (468, 492, 532)) * .5 + f.p(140, 150, 190), f.C * .44 + f.H * .44))
also('Gstroke', 'G', 'O', 'T', lambda f, g: g.rect(f.W((636, 662, 738), (462, 486, 532)) * .62, f.C * .235 - f.H * .40, f.W((636, 662, 738), (462, 486, 532)) + f.p(50, 48, 36), f.C * .235 + f.H * .40))
also('gstroke', 'g', 'O', 'T', lambda f, g: g.rect(f.W((460, 482, 562), (424, 448, 492)) * .58, -f.p(58, 62, 58) - f.h * .42, f.W((460, 482, 562), (424, 448, 492)) + f.p(46, 44, 30), -f.p(58, 62, 58) + f.h * .42))
also('hbar', 'h', 'T', 'I', lambda f, g: g.rect(-f.p(56, 54, 40), f.A * .845 - f.h * .42, f.p(200, 214, 280), f.A * .845 + f.h * .42))
also('dcroat', 'd', 'O', 'T', lambda f, g: g.rect(-f.p(200, 214, 286), f.A * .845 - f.h * .42, f.p(56, 54, 40), f.A * .845 + f.h * .42))
also('tbar', 't', 'T', 'L', lambda f, g: g.rect(0, f.X * .50 - f.h * .44, f.W((262, 300, 390), (380, 410, 440)), f.X * .50 + f.h * .44))
@glyph('Thorn', 'I', 'O')
def Thorn(f, g): w = f.W((456, 486, 574), (424, 448, 504)); g.rect(0, 0, f.V, f.C); lobe(f, g, w, f.C * f.p(.235, .22, .18), f.C * f.p(.78, .79, .80), f.V, f.H * f.p(1, 1, .95))
@glyph('thorn', 'I', 'O')
def thorn(f, g): w = f.W((460, 484, 566), (424, 448, 492)); g.rect(0, f.D, f.v, f.A); bowl(f, g, 0, w)
@glyph('Oslash', 'O', 'O')
def Oslash(f, g): O_(f, g); w = f.W((656, 682, 758), (462, 486, 530)); t_ = f.W((26, 74, 130), (26, 66, 104)); g.diag(w * .07 - t_ / 2, -f.p(26, 26, 30), w * .93 - t_ / 2 - 10, f.C + f.p(26, 26, 30), t_ * 1.15)
@glyph('oslash', 'O', 'O')
def oslash(f, g): o(f, g); w = f.W((490, 512, 594), (440, 464, 510)); t_ = f.W((24, 64, 112), (24, 58, 90)); g.diag(w * .07 - t_ / 2, -f.p(26, 28, 32), w * .93 - t_ / 2 - 8, f.X + f.p(26, 28, 32), t_ * 1.2)
def slash(f, g, x, y, r, h): g.bar((x - r, y - r * .62), (x + r, y + r * .62), h, cut=(90, 90))
also('Lslash', 'L', 'T', 'P', lambda f, g: slash(f, g, f.V * .62, f.C * .46, f.p(110, 122, 150), f.H * .86))
@glyph('lslash', 'T', 'L')
def lslash(f, g): l(f, g); slash(f, g, f.v / 2, f.A * .50, f.p(92, 104, 142), f.h * .86)
@glyph('AE', 'D', 'E')
def AE(f, g):
    W = f.W((818, 868, 1020), (530, 552, 590)); C, V, H = f.C, f.W((28, 88, 190), (26, 70, 112)), f.W((25, 76, 146), (24, 66, 104)); x = W * f.p(.52, .52, .53); t = wx(V, x * .78, C)
    g.rect(x, 0, x + V, C); g.rect(x, 0, W, H); g.rect(x - f.p(30, 60, 70), C - H, W - 6, C); g.rect(x, C * .52 - H * .48, W - 32, C * .52 + H * .48); xt = x - f.p(16, 40, 50)
    g.diag(0, 0, xt, C, t); y_ = f.p(186, 180, 154); g.rect(xt * y_ / C + t * .5, y_, x + 2, y_ + H * .95)
@glyph('OE', 'O', 'E')
def OE(f, g):
    W = f.W((890, 930, 1060), (530, 552, 590)); C, V, H = f.C, f.W((28, 90, 194), (26, 70, 112)), f.W((25, 76, 148), (24, 66, 104)); x = W * f.p(.56, .56, .55); r_ = C / 2; c_ = min(x * .62, r_ * 1.02)
    g.stroke((x + V / 2, C - H / 2, 180, H, 0), (c_, C - H / 2, 180, H), (V / 2, C / 2, -90, V), (c_, H / 2, 0, H, 0), (x + V / 2, H / 2, 0, H)); g.rect(x, 0, x + V, C); g.rect(x, 0, W, H); g.rect(x, C - H, W - 6, C); g.rect(x, C * .52 - H * .48, W - 32, C * .52 + H * .48)
def e_half(f, g, x0, x1, v, h, hb):
    X, o_ = f.X, f.o; y_ = X * .505; c_ = (x0 + x1) / 2
    g.stroke((x1 - v / 2, y_ - hb / 2, 90, v), (c_, X + o_ - h / 2, 180, h), (x0 + v / 2, X / 2, -90, v), (c_ + (x1 - x0) * .02, -o_ + h / 2, 0, h), (x1 - v * .5, X * .262, 60, v * .88), cut=(0, 0)); g.rect(x0 + v / 2, y_ - hb / 2, x1 - v / 2, y_ + hb / 2)
@glyph('ae', 'A', 'C')
def ae(f, g):
    W = f.W((708, 744, 866), (510, 536, 576)); v = f.W((26, 80, 168), (25, 62, 96)); h = f.W((24, 70, 130), (24, 62, 96)); X, o_ = f.X, f.o; xe = W * f.p(.455, .455, .45); hb = min(f.p(24, 64, 100), h); yb = X * .575
    e_half(f, g, xe, W, v, h, hb); x = xe + v / 2; w = xe + v
    g.stroke((v * .52 + f.p(12, 10, 2), X * .74, 66, v * .88), (w * .49, X + o_ - h / 2, 0, h), (x, X * .62, -90, v, 0), (x, X * .4, -90, v), cut=(0, None))
    g.stroke((x, yb - hb / 2, 180, hb, 0), (w * .50, yb - hb / 2, 180, hb), (v / 2, X * .275, -90, v), (w * .44, -o_ + h * .47, 0, h * .94), (x, X * .36, 90, v * .8))
@glyph('oe', 'O', 'C')
def oe(f, g):
    W = f.W((790, 822, 938), (512, 538, 578)); v = f.W((27, 84, 180), (25, 62, 96)); h = f.W((24, 72, 140), (24, 62, 96)); xe = W * .5 - v / 2; e_half(f, g, xe, W, v, h, min(f.p(24, 66, 104), h)); g.ring(0, -f.o, xe + v, f.X + f.o, v, h)
@glyph('schwa', 'C', 'O')
def schwa(f, g): e(f, g); g.turn(f.W((476, 498, 578), (440, 460, 506)), f.X)
@glyph('Schwa', 'C', 'O')
def Schwa(f, g):
    w = f.W((600, 624, 704), (462, 486, 530)); V, H, C, o_ = f.V * 1.02, f.H, f.C, f.o; y_ = C * .5
    g.stroke((w - V / 2, y_ - H / 2, 90, V), (w / 2, C + o_ - H / 2, 180, H), (V / 2, C / 2, -90, V), (w * .51, -o_ + H / 2, 0, H), (w - V * .5, C * .26, 62, V * .9), cut=(0, 0)); g.rect(V / 2, y_ - H / 2, w - V / 2, y_ + H / 2); g.turn(w, C)
@glyph('eth', 'O', 'O')
def eth(f, g):
    w = f.W((490, 512, 594), (440, 464, 510)); T = f.X * .92; v = f.v * 1.03; g.ring(0, -f.o, w, T, v, f.h); g.stroke((w * .24, f.A - f.h * .35, -18, f.h * .9), (w - v / 2, T * .52, -90, v)); g.bar((w * .22, f.A * .74), (w * .84, f.A * .955), f.h * .72, cut=(90, 90))
@glyph('eng', 'I', 'I')
def eng(f, g):
    w = f.W((398, 412, 492), (404, 424, 470)); v, h = f.v, f.h; g.rect(0, 0, v, f.X); arch(f, g, 0, w, foot=0); y_ = f.D + h / 2; g.stroke((w - v / 2, 4, -90, v, 0), (w - v / 2, f.D + f.p(120, 140, 190), -90, v), (w * .70, y_, 180, h), (w * .52, y_ + 12, 160, h * .97), cut=(None, 90))
@glyph('Eng', 'I', 'I')
def Eng(f, g):
    N_(f, g); w = f.W((532, 556, 634), (432, 456, 506)); V = f.W((28, 88, 192), (27, 78, 146)); h = f.H; y_ = f.D + h / 2; g.stroke((w - V / 2, 4, -90, V, 0), (w - V / 2, f.D + f.p(120, 146, 196), -90, V), (w * .74, y_, 180, h), (w * .56, y_ + 12, 160, h * .97), cut=(None, 90))
@glyph('germandbls', 'I', 'S')
def germandbls(f, g):
    w = f.W((420, 448, 540), (412, 436, 484)); v, h, A = f.v, f.h * f.p(1, 1, .9), f.A + 4; m_ = f.X * f.p(.80, .79, .78)
    g.stroke((v / 2, 0, 90, v, 0), (v / 2, A * .70, 90, v), (w * .47, A - h / 2, 0, h), (w * .91 - v / 2, A * .775, -90, v), (w * .56, m_, 180, h * .92, 0), (w * .42, m_, 180, h * .92), cut=(0, 90))
    g.stroke((w * .42, m_, 0, h * .92, 0), (w * .54, m_, 0, h * .92), (w - v / 2, m_ * .5 , -90, v), (w * .56, -f.o + h / 2, 180, h), (w * f.p(.34, .36, .42), h * f.p(.75, .62, .52) + f.p(4, 2, 0), 168, h * .95), cut=(90, 90))
@glyph('uni1E9E', 'I', 'S')
def capss(f, g):
    w = f.W((520, 552, 648), (430, 456, 512)); V, H, C = f.V, f.H * f.p(1, 1, .94), f.C; m_ = C * .60
    g.stroke((V / 2, 0, 90, V, 0), (V / 2, C * .62, 90, V), (w * .42, C - H / 2, 0, H, 0), (w * .90 - V * .2, C - H / 2, 0, H)); g.bar((w * .90 - V * .45, C), (w * .55, m_ - H * .3), H * .95, cut=(0, None))
    g.stroke((w * .46, m_ - H * .4, 0, H * .92, 0), (w * .54, m_ - H * .4, 0, H * .92), (w - V / 2, C * .275, -90, V), (w * .55, -f.o + H / 2, 180, H), (w * f.p(.32, .34, .40), H * .56 + f.p(6, 2, 0), 166, H * .95), cut=(90, 90))
@glyph('florin', 'D', 'D')
def florin(f, g):
    v, h = f.v, f.h; T = f.A + 4; x = f.p(180, 200, 250); s_ = f.p(80, 84, 84); D = f.D + h / 2; t_ = 80
    g.stroke((0, D, 0, h), (x - s_, 40, t_, v, 0), (x, T - f.p(150, 170, 210), t_, v), (x + f.p(110, 124, 150), T - h / 2, 0, h, 0), (x + f.p(150, 170, 220), T - h / 2, 0, h), cut=(90, 90)); g.rect(x - f.p(130, 146, 180), f.X - h, x + f.p(130, 146, 190), f.X)
@glyph('mu', 'I', 'I')
def mu(f, g): u(f, g); g.rect(0, f.D, f.v, f.X * .5)
@glyph('uniA78C', 'Q', 'Q')
def saltillo(f, g): qs(f, g, 0)
@glyph('uniA78B', 'Q', 'Q')
def Saltillo(f, g): qs(f, g, 0)

# ---- points and marks on the line ----
def dot(f, g, x=0, y=0): g.eye(x, y - f.p(2, 3, 4), f.dw, f.dh)
def com(f, g, x=0, y=0):
    """The full stop with a straight tail."""
    dot(f, g, x, y); r_ = x + f.dw / 2; a_, b_, d_ = f.p(16, 32, 58), f.p(22, 50, 88), y - f.p(92, 106, 118)
    g.poly((r_, y + f.dh * .45), (r_ - a_, d_), (r_ - a_ - b_, d_), (r_ - f.dw * .52, y + f.dh * .22))
@glyph('period', 'P', 'P')
def period(f, g): dot(f, g)
@glyph('comma', 'P', 'P')
def comma(f, g): com(f, g)
@glyph('colon', 'P', 'P')
def colon(f, g): dot(f, g); dot(f, g, 0, f.X - f.dh + 4)
@glyph('semicolon', 'P', 'P')
def semicolon(f, g): com(f, g); dot(f, g, 0, f.X - f.dh + 4)
@glyph('ellipsis', 'P', 'P')
def ellipsis(f, g): [dot(f, g, x) for x in ([a_ * f.p(196, 192, 194) for a_ in (-1, 0, 1)] if f.mono else [a_ * f.p(230, 256, 296) for a_ in (0, 1, 2)])]
@glyph('periodcentered', 'P', 'P')
def periodcentered(f, g): dot(f, g, 0, 350 - f.dh / 2)
@glyph('bullet', 'P', 'P')
def bullet(f, g): r_ = f.p(170, 200, 250); g.eye(0, 262, r_, r_ + f.p(28, 30, 30))
def bang(f, g): V = f.V * 1.02; T = f.C; g.poly((-V * .36, f.dh + f.p(80, 64, 46)), (V * .36, f.dh + f.p(80, 64, 46)), (V / 2, T), (-V / 2, T)); dot(f, g)
@glyph('exclam', 'P', 'P')
def exclam(f, g): bang(f, g)
@glyph('exclamdown', 'P', 'P')
def exclamdown(f, g): bang(f, g); g.turn(0, f.X)
def ask(f, g):
    w = f.W((390, 420, 512), (390, 416, 470)); V, H, C = f.V * .97, f.H, f.C; m_ = w * .50
    g.stroke((V * .475, C * f.p(.73, .72, .71), 80, V * .95), (w * .49, C + f.o - H / 2, 0, H), (w - V / 2, C * .735, -90, V), (lerp(m_, w, .32), C * .47, -138, V * .97), (m_, f.dh + f.p(110, 96, 62), -90, V * f.p(.94, .94, .84), 0), (m_, f.dh + f.p(80, 64, 46), -90, V * f.p(.94, .94, .84)), cut=(0, 0)); dot(f, g, m_)
@glyph('question', 'S', 'S')
def question(f, g): ask(f, g)
@glyph('questiondown', 'S', 'S')
def questiondown(f, g): ask(f, g); g.turn(f.W((390, 420, 512), (390, 416, 470)), f.X)
def qd(f): return f.p(130, 172, 280)       # from one quote to the next
def qs(f, g, x):
    a_, b_ = f.W((34, 92, 176), (38, 92, 150)) / 2, f.W((22, 60, 118), (24, 60, 100)) / 2; T = f.A; g.poly((x - b_, T - f.p(220, 226, 262)), (x + b_, T - f.p(220, 226, 262)), (x + a_, T), (x - a_, T))
@glyph('quotesingle', 'Q', 'Q')
def quotesingle(f, g): qs(f, g, 0)
@glyph('quotedbl', 'Q', 'Q')
def quotedbl(f, g): [qs(f, g, x) for x in (0, qd(f) * f.W((1, 1, .92), (1, 1, .8)))]
def q9(f, g, x, y=0): com(f, g, x, f.A - f.dh + y)
def q6(f, g, x):
    i_ = len(g.items); com(f, g, 0, 0); g.turn(0, 0, i_); g.move(x, f.A - f.p(92, 106, 118), i_)
@glyph('quoteright', 'Q', 'Q')
def quoteright(f, g): q9(f, g, 0)
@glyph('quotedblright', 'Q', 'Q')
def quotedblright(f, g): [q9(f, g, x) for x in (0, qd(f))]
@glyph('quoteleft', 'Q', 'Q')
def quoteleft(f, g): q6(f, g, 0)
@glyph('quotedblleft', 'Q', 'Q')
def quotedblleft(f, g): [q6(f, g, x) for x in (0, qd(f))]
@glyph('quotesinglbase', 'P', 'P')
def quotesinglbase(f, g): com(f, g)
@glyph('quotedblbase', 'P', 'P')
def quotedblbase(f, g): [com(f, g, x) for x in (0, qd(f))]
@glyph('uni02BC', 'Q', 'Q')
def modapos(f, g): q9(f, g, 0)
@glyph('uni02B9', 'Q', 'Q')
def modprime(f, g): prime_(f, g, 0)
def prime_(f, g, x): V = f.W((26, 72, 130), (26, 66, 104)); g.poly((x, f.A - 230), (x + V * .8, f.A - 230), (x + 74 + V, f.A), (x + 60, f.A))
@glyph('minute', 'Q', 'Q')
def minute(f, g): prime_(f, g, 0)
@glyph('second', 'Q', 'Q')
def second(f, g): [prime_(f, g, x) for x in (0, f.p(112, 146, 208))]
@glyph('uni02C8', 'Q', 'Q')
def vertmod(f, g): V = f.v * .9; g.rect(0, f.A - 250, V, f.A)
def hy(f): return f.W((25, 76, 146), (25, 72, 126))
CY = lambda f: f.p(268, 268, 274)       # height of the middle of dashes and signs
@glyph('hyphen', 'H', 'H')
def hyphen(f, g): w = f.W((250, 272, 320), (330, 350, 380)); g.rect(0, CY(f) - hy(f) / 2, w, CY(f) + hy(f) / 2)
@glyph('endash', 'H', 'H')
def endash(f, g): w = f.W((470, 480, 520), (460, 460, 480)); g.rect(0, CY(f) - hy(f) / 2, w, CY(f) + hy(f) / 2)
@glyph('emdash', 'H', 'H')
def emdash(f, g): w = f.W((860, 860, 880), (560, 560, 572)); g.rect(0, CY(f) - hy(f) / 2, w, CY(f) + hy(f) / 2)
@glyph('underscore', 0, 0)
def underscore(f, g): g.rect(0, -110 - f.H * .5, f.W((480, 500, 540), (600, 600, 600)), -110 + f.H * .5)
SL = lambda f: f.W((26, 78, 150), (26, 74, 122))
@glyph('slash', 'V', 'V')
def slash_(f, g): w = f.W((310, 330, 400), (400, 410, 440)); g.diag(0, -96, w - SL(f) * 1.1, f.A + 24, SL(f) * 1.1)
@glyph('backslash', 'V', 'V')
def backslash(f, g): slash_(f, g); g.flip()
@glyph('bar')
def bar_(f, g): g.rect(0, -170, SL(f) * .96, 860)
@glyph('brokenbar')
def brokenbar(f, g): g.rect(0, -170, SL(f) * .96, 270); g.rect(0, 420, SL(f) * .96, 860)
PT, PB = 800, -140
@glyph('parenleft', 'O', 'V')
def parenleft(f, g): w = f.W((158, 184, 250), (200, 220, 260)); V = f.v * .98; m_ = (PT + PB) / 2; g.stroke((w - V * .4, PT, f.p(236, 238, 242), V * .84), (V / 2, m_, -90, V), (w - V * .4, PB, f.p(-56, -58, -62), V * .84), cut=(0, 0))
@glyph('parenright', 'V', 'O')
def parenright(f, g): parenleft(f, g); g.flip()
@glyph('bracketleft', 'I', 'V')
def bracketleft(f, g): w = f.W((130, 176, 262), (190, 214, 256)); h = f.h * .96; g.rect(0, PB, f.v * .96, PT); g.rect(0, PB, w, PB + h); g.rect(0, PT - h, w, PT)
@glyph('bracketright', 'V', 'I')
def bracketright(f, g): bracketleft(f, g); g.flip()
@glyph('braceleft', 'V', 'V')
def braceleft(f, g):
    w = f.W((212, 244, 330), (260, 284, 320)); v, h = f.v * .95, f.h * .96; x = w * .52; m_ = (PT + PB) / 2; r_ = f.p(110, 120, 150)
    for k_ in (0, 1):
        i_ = len(g.items); g.stroke((w, PT - h / 2, 180, h, 0), (w * .86, PT - h / 2, 180, h), (x, PT - r_ - h * .3, -90, v, 0), (x, m_ + r_, -90, v), (w * .10, m_, 180, h, 0), (0, m_, 180, h), cut=(90, 90))
        if k_: g.flop(PT + PB, i_)
@glyph('braceright', 'V', 'V')
def braceright(f, g): braceleft(f, g); g.flip()
def gu(f, g, x):
    w, y_, r_ = f.p(150, 164, 214), CY(f) + 4, f.p(150, 162, 196); t = f.W((30, 92, 186), (30, 84, 130)); g.poly((x, y_), (x + w - 0, y_ + r_), (x + w + t, y_ + r_), (x + t * 1.02, y_), (x + w + t, y_ - r_), (x + w, y_ - r_))
@glyph('guilsinglleft', 'V', 'V')
def guilsinglleft(f, g): gu(f, g, 0)
@glyph('guilsinglright', 'V', 'V')
def guilsinglright(f, g): gu(f, g, 0); g.flip()
@glyph('guillemotleft', 'V', 'V')
def guillemotleft(f, g): [gu(f, g, x) for x in (0, f.p(136, 186, 266) if not f.mono else f.p(136, 170, 196))]
@glyph('guillemotright', 'V', 'V')
def guillemotright(f, g): guillemotleft(f, g); g.flip()
@glyph('asterisk', 'V', 'V')
def asterisk(f, g):
    r_, c_ = f.p(170, 178, 196), f.A - 186; t = f.W((25, 68, 118), (25, 64, 96))
    for a_ in (90, 30, -30): dx, dy = math.cos(math.radians(a_)) * r_, math.sin(math.radians(a_)) * r_; g.bar((-dx, c_ - dy), (dx, c_ + dy), t)
@glyph('dagger', 'V', 'V')
def dagger(f, g): w = f.W((330, 356, 420), (350, 370, 410)); V = f.v * .96; g.rect(w / 2 - V / 2, -120, w / 2 + V / 2, f.C); g.rect(0, 488 - f.h / 2, w, 488 + f.h / 2)
@glyph('section', 'S', 'S')
def section(f, g):
    w = f.W((350, 384, 480), (370, 396, 450)); q_ = Glyph(f.K); h = f.h * f.p(1, .92, .72); v = f.v * f.p(1, .92, .80); X = 520; ess_ = ess(f, w, X, v, h, .5); g.items += ess_.move(0, 220).items; g.items += ess(f, w, X, v, h, .5).move(0, -40).items
@glyph('paragraph', 'O', 'I')
def paragraph(f, g):
    V = f.W((26, 72, 116), (26, 60, 80)); C = f.C; r_ = C * .27; x = r_ * 1.5; w = x + V * 2 + f.p(110, 96, 72); g.rect(x, -110, x + V, C); g.poly((x + 2, C), (x + 2, C - 2 * r_), (r_, C - 2 * r_), (r_, C)); g.eye(0, C - 2 * r_, 2 * r_, 2 * r_ + .5); g.rect(x, C - f.h * .8, w - V / 2, C); g.rect(w - V, -110, w, C)

# ---- signs ----
SW = lambda f: f.W((440, 458, 510), (440, 456, 490))
def sg(f): return f.W((25, 74, 138), (25, 70, 118))
@glyph('plus', 'M', 'M')
def plus(f, g): w, t, y_ = SW(f), sg(f), CY(f) + 24; g.rect(0, y_ - t / 2, w, y_ + t / 2); g.rect(w / 2 - t * .51, y_ - w / 2, w / 2 + t * .51, y_ + w / 2)
@glyph('minus', 'M', 'M')
def minus(f, g): w, t, y_ = SW(f), sg(f), CY(f) + 24; g.rect(0, y_ - t / 2, w, y_ + t / 2)
@glyph('equal', 'M', 'M')
def equal(f, g): w, t, y_, d_ = SW(f), sg(f) * f.p(1, 1, .92), CY(f) + 24, f.p(84, 92, 112); [g.rect(0, y_ + k_ * d_ - t / 2, w, y_ + k_ * d_ + t / 2) for k_ in (1, -1)]
@glyph('plusminus', 'M', 'M')
def plusminus(f, g): w, t = SW(f), sg(f) * f.p(1, 1, .9); y_ = 350; r_ = w * .46; g.rect(0, y_ - t / 2, w, y_ + t / 2); g.rect(w / 2 - t / 2, y_ - r_, w / 2 + t / 2, y_ + r_); g.rect(0, 0, w, t)
@glyph('multiply', 'M', 'M')
def multiply(f, g): r_, t, y_ = SW(f) * .39, sg(f), CY(f) + 24; [g.bar((-r_, y_ - k_ * r_), (r_, y_ + k_ * r_), t) for k_ in (1, -1)]
@glyph('divide', 'M', 'M')
def divide(f, g): w, t, y_ = SW(f), sg(f), CY(f) + 24; g.rect(0, y_ - t / 2, w, y_ + t / 2); a_ = f.p(44, 88, 140); [g.eye(w / 2, y_ + k_ * f.p(150, 156, 172) - a_ * .56, a_, a_ * 1.12) for k_ in (1, -1)]
@glyph('less', 'M', 'M')
def less(f, g):
    w, t, y_ = SW(f), sg(f) * 1.12, CY(f) + 24; r_ = f.p(214, 220, 250); g.poly((0, y_ - t * .5), (0, y_ + t * .5), (w, y_ + r_ + t * .28), (w, y_ + r_ - t * .80), (t * 1.5, y_), (w, y_ - r_ + t * .80), (w, y_ - r_ - t * .28))
@glyph('greater', 'M', 'M')
def greater(f, g): less(f, g); g.flip()
@glyph('logicalnot', 'M', 'M')
def logicalnot(f, g): w, t, y_ = SW(f), sg(f), CY(f) + 60; g.rect(0, y_ - t / 2, w, y_ + t / 2); g.rect(w - t * 1.02, y_ - f.p(190, 200, 220), w, y_ + t / 2)
def wave(f, g, x, y_, w, r_, h):
    g.stroke((x + h * .3, y_ - r_ * .75, 72, h), (x + w * .27, y_ + r_ * .62, 0, h), (x + w * .5, y_, -34, h * 1.02), (x + w * .73, y_ - r_ * .62, 0, h), (x + w - h * .3, y_ + r_ * .75, 72, h))
@glyph('asciitilde', 'M', 'M')
def asciitilde(f, g): wave(f, g, 0, CY(f) + 24, SW(f) * 1.02, f.p(84, 90, 104), sg(f) * .97)
@glyph('asciicircum', 'M', 'M')
def asciicircum(f, g): w = f.W((380, 410, 480), (390, 412, 460)); t = sg(f); T = f.C; g.poly((0, T - 330), (w / 2 - t * .55, T), (w / 2 + t * .55, T), (w, T - 330), (w - t * 1.14, T - 330), (w / 2, T - t * 1.5), (t * 1.14, T - 330))
@glyph('numbersign', 'Z', 'Z')
def numbersign(f, g):
    w = f.W((520, 556, 660), (472, 498, 546)); C = f.C; t = f.W((25, 72, 128), (25, 62, 94)); h = f.W((24, 66, 110), (24, 60, 88)); k_ = f.p(80, 78, 66)
    for x in (w * .20, w * .66 - t * .3): g.diag(x - t * .1, 0, x + k_, C, t)
    g.rect(22, C * .66 - h / 2, w, C * .66 + h / 2); g.rect(0, C * .34 - h / 2, w - 22, C * .34 + h / 2)
@glyph('dollar', 'S', 'S')
def dollar(f, g): S(f, g); w = f.W((482, 520, 622), (428, 458, 520)); t = f.W((25, 68, 116), (25, 62, 90)); g.rect(w / 2 - t / 2, f.C - f.H * .5, w / 2 + t / 2, f.C + 90); g.rect(w / 2 - t / 2, -90, w / 2 + t / 2, f.H * .5)
@glyph('percent', 'O', 'O')
def percent(f, g):
    W = f.W((740, 780, 930), (540, 556, 588)); r_ = f.W((276, 300, 384), (212, 230, 262)); v, h = f.W((25, 72, 132), (24, 54, 78)), f.W((24, 64, 106), (24, 50, 70)); T = f.C * f.W((.44, .455, .49), (.40, .42, .44))
    g.ring(0, f.C + f.o - T, r_, f.C + f.o, v, h); g.ring(W - r_, -f.o, W, T - f.o, v, h); t = f.W((25, 66, 112), (24, 52, 72)) * 1.15; g.diag(W * .5 - f.W((190, 196, 226), (190, 194, 204)) - t / 2, 0, W * .5 + f.W((190, 196, 226), (190, 194, 204)) - t / 2, f.C, t)
@glyph('ampersand', 'O', 'V')
def ampersand(f, g):
    w = f.W((560, 604, 738), (468, 496, 552)); V, H, C, o_ = f.W((27, 84, 172), (26, 74, 124)), f.W((25, 74, 136), (25, 68, 108)), f.C, f.o; b_ = w * .88; e_ = (w - V * .55, 0); q_ = (w * f.p(.285, .30, .325), C * f.p(.555, .56, .565)); t_ = ang(e_, q_)
    g.stroke((*e_, t_, V, 0), (*q_, t_, V), (w * f.p(.14, .145, .155) + V / 2, C * .775, 90, V), (w * .40, C + o_ - H / 2, 0, H), (w * f.p(.655, .665, .69) - V / 2, C * .785, -90, V), (w * .40, C * .515, 206, H * .98), (V / 2, C * .235, -90, V), (w * .385, -o_ + H / 2, 0, H), (w * .93 - V / 2, C * .46, 82, V * .94), cut=(0, 0))
@glyph('at', 'O', 'O')
def at(f, g):
    W = f.W((820, 870, 1000), (536, 552, 580)); t, h = f.W((25, 66, 108), (24, 50, 70)), f.W((24, 60, 96), (24, 48, 66)); T, B_ = f.C + 14, f.D + 44; m_ = (T + B_) / 2; a0, a1 = W * f.p(.285, .28, .27), W * f.p(.70, .705, .72); r0, r1 = m_ - f.p(186, 190, 206), m_ + f.p(186, 190, 206)
    g.ring(a0, r0, a1, r1, t, h)
    g.stroke((a1 - t / 2, r1 - 8, -90, t, 0), (a1 - t / 2, m_ - f.p(70, 60, 40), -90, t), (lerp(a1 - t / 2, W, .54), r0 + h / 2, 0, h), (W - t / 2, m_ + 20, 90, t), (W * .51, T - h / 2, 180, h), (t / 2, m_, -90, t), (W * .51, B_ + h / 2, 0, h), (W * .78, B_ + h / 2 + f.p(44, 42, 34), 24, h * .97), cut=(0, None))
@glyph('degree', 'Q', 'Q')
def degree(f, g): r_ = f.p(230, 254, 310); g.ring(0, f.C + f.o - r_, r_, f.C + f.o, f.p(25, 66, 104), f.p(24, 62, 94))
def circled(f, g, draw):
    W = f.W((730, 750, 800), (560, 566, 580)); t = f.W((24, 54, 84), (24, 46, 60)); y_ = f.C / 2; g.ring(0, y_ - W / 2, W, y_ + W / 2, t, t); i_ = len(g.items); q_ = Glyph(f.K); f2 = f.heavier(.05); f2.mono = False; draw(f2, q_); k_ = W / 750 * .50; q_.scale(k_)
    xs = [p[0] for c_, _ in q_.outlines() for p in c_]; q_.move(W / 2 - (min(xs) + max(xs)) / 2, y_ - 350 * k_); g.items += q_.items
@glyph('copyright', 'O', 'O')
def copyright_(f, g): circled(f, g, C_)
@glyph('registered', 'O', 'O')
def registered(f, g): circled(f, g, R)
@glyph('trademark', 'T', 'Q')
def trademark(f, g):
    f2 = f.heavier(.25); f2.mono = False; k_ = f.W((.46, .47, .47), (.36, .37, .38)); q_ = Glyph(f.K); T_(f2, q_); q_.scale(k_).move(0, f.C * (1 - k_)); g.items += q_.items; m2 = Glyph(f.K); M(f2, m2); m2.scale(k_).move(f2.p(508, 542, 616) * k_ + f.p(46, 40, 26), f.C * (1 - k_)); g.items += m2.items
@glyph('currency', 'M', 'M')
def currency(f, g):
    w = f.W((400, 420, 480), (390, 406, 440)); y_ = 350; t = sg(f) * .92; g.ring(0, y_ - w / 2, w, y_ + w / 2, t * 1.05, t); [g.bar((w / 2 + a_ * w * .33, y_ + b_ * w * .33), (w / 2 + a_ * w * .60, y_ + b_ * w * .60), t * .95) for a_ in (1, -1) for b_ in (1, -1)]
@glyph('cent', 'O', 'C')
def cent(f, g): c(f, g); w = f.W((450, 472, 550), (424, 442, 490)); t = f.W((25, 68, 116), (25, 62, 90)); g.rect(w * .54 - t / 2, f.X - f.h * .5, w * .54 + t / 2, f.X + 96); g.rect(w * .54 - t / 2, -96, w * .54 + t / 2, f.h * .5)
@glyph('sterling', 'S', 'S')
def sterling(f, g):
    w = f.W((450, 484, 578), (424, 450, 506)); V, H, C = f.V * .96, f.H, f.C; x = w * .22
    g.stroke((w - V * .47, C * .735, 108, V * .92), (w * .57, C + f.o - H / 2, 180, H), (x + V / 2, C * .72, -90, V, 0), (x + V / 2, C * .26, -90, V), (V * .2, H * .5, 222, V * .8), cut=(0, None)); g.rect(0, 0, w, H); g.rect(0, C * .44 - H * .46, w * .76, C * .44 + H * .46)
@glyph('yen', 'D', 'D')
def yen(f, g): Y(f, g); w = f.W((534, 576, 696), (472, 504, 560)); h = f.H * f.p(1, .88, .66); [g.rect(w * .14, y_ - h / 2, w * .86, y_ + h / 2) for y_ in (f.p(140, 136, 118), f.p(262, 264, 268))]
@glyph('Euro', 'T', 'C')
def Euro(f, g): C_(f, g); g.scale(1); w = f.W((622, 646, 720), (460, 482, 528)); h = f.H * f.p(1, .88, .66); g.move(f.p(50, 48, 30)); [g.rect(0, 350 + k_ * f.p(58, 66, 80) - h / 2, w * .66, 350 + k_ * f.p(58, 66, 80) + h / 2) for k_ in (1, -1)]
@glyph('peso', 'T', 'P')
def peso(f, g): P_(f, g); w = f.W((456, 486, 574), (424, 448, 504)); h = f.H * f.p(1, .72, .46); [g.rect(-f.p(56, 54, 40), y_ - h / 2, w + f.p(56, 54, 40), y_ + h / 2) for y_ in (f.C * .79, f.C * f.p(.655, .64, .615))]
@glyph('ruble', 'T', 'P')
def ruble(f, g): P_(f, g); w = f.W((456, 486, 574), (424, 448, 504)); h = f.H; y_ = f.C * f.p(.445, .425, .385); g.rect(-f.p(70, 68, 52), y_, f.V, y_ + h); g.rect(-f.p(70, 68, 52), f.C * .20 - h * .42, w * .72, f.C * .20 + h * .42)
@glyph('rupee', 'S', 'S')
def rupee(f, g):
    w = f.W((440, 474, 566), (420, 446, 500)); H, C, V = f.H * f.p(1, .95, .78), f.C, f.V * .96; g.rect(0, C - H, w, C); g.rect(0, C * .735 - H / 2, w, C * .735 + H / 2); y1 = C * f.p(.465, .455, .43)
    g.stroke((0, C - H / 2, 0, H, 0), (w * .34, C - H / 2, 0, H), (w * .80 - V / 2, C * .73, -90, V), (w * .34, y1 + H / 2, 180, H, 0), (0, y1 + H / 2, 180, H)); t = wx(V, w * .6, y1); g.diag(w * .92 - t, 0, w * f.p(.14, .12, .06), y1 + H * .5, t)
@glyph('hryvnia', 'S', 'S')
def hryvnia(f, g): g.add(ess(f, f.W((482, 520, 622), (428, 458, 520)), f.C, f.V * .98, f.H, .5).flip(f.W((482, 520, 622), (428, 458, 520)))); w = f.W((482, 520, 622), (428, 458, 520)); h = f.H * f.p(1, .84, .60); [g.rect(-f.p(30, 28, 20), 350 + k_ * f.p(62, 68, 80) - h / 2, w + f.p(30, 28, 20), 350 + k_ * f.p(62, 68, 80) + h / 2) for k_ in (1, -1)]
@glyph('sheqel', 'I', 'I')
def sheqel(f, g):
    w = f.W((640, 680, 800), (490, 510, 546)); V, H, C = f.W((27, 82, 122), (25, 64, 80)), f.W((25, 74, 116), (24, 60, 86)), f.C; r_ = w * .70
    g.rect(0, 0, V, C); g.stroke((V / 2, C - H / 2, 0, H, 0), (r_ * .5, C - H / 2, 0, H), (r_ - V / 2, C * .66, -90, V, 0), (r_ - V / 2, C * .26, -90, V)); i_ = len(g.items); g.rect(0, 0, V, C); g.stroke((V / 2, C - H / 2, 0, H, 0), (r_ * .5, C - H / 2, 0, H), (r_ - V / 2, C * .66, -90, V, 0), (r_ - V / 2, C * .26, -90, V)); g.turn(w, C, i_)
def shaft(f, g, k_):
    w = f.W((400, 430, 510), (420, 440, 490)); t = sg(f) * 1.0; T = f.C; r_ = w / 2; g.rect(r_ - t / 2, 0, r_ + t / 2, T - t * .6); g.poly((0, T - r_ - t * .1), (r_ - t * .55, T), (r_ + t * .55, T), (w, T - r_ - t * .1), (w - t * .74, T - r_ - t * .82), (r_, T - t * 1.44), (t * .74, T - r_ - t * .82))
    if k_: g.flop(T)
@glyph('arrowup', 'M', 'M')
def arrowup(f, g): shaft(f, g, 0)
@glyph('arrowdown', 'M', 'M')
def arrowdown(f, g): shaft(f, g, 1)

# ---- small figures and letters: the same drawings of a heavier weight, made small ----
def small(name, src, y0, k_=.58, l='s', r='s'):
    @glyph(name, l, r)
    def _(f, g):
        f2 = f.heavier(.38); q_ = Glyph(f.K); ALL[src][0](f2, q_); q_.scale(k_).move(0, y0(f, k_)); g.items += q_.items
NUM = 'zero one two three four five six seven eight nine'.split()
for n_ in NUM: small(n_ + '.numr', n_, lambda f, k_: f.C * (1 - k_)); small(n_ + '.dnom', n_, lambda f, k_: 0)
for n_ in ('one', 'two', 'three'): small(n_ + 'superior', n_, lambda f, k_: f.C * (1 - k_) + 30)
for n_, s_ in (('ordfeminine', 'a'), ('ordmasculine', 'o')): small(n_, s_, lambda f, k_: f.C - f.X * k_, .62)
@glyph('fraction', -64, -64)
def fraction(f, g): t = f.W((25, 66, 112), (24, 56, 82)) * 1.15; g.diag(0, 0, 360 - t, f.C, t)
def frac(name, a_, b_):
    @glyph(name, 's', 's')
    def _(f, g):
        x = 0; gap_ = f.W((8, -4, -28), (-56, -72, -86)); k2 = f.W((1, 1, 1), (.86, .84, .78))
        def put(n_):
            nonlocal x
            q_ = Glyph(f.K); f2 = f if not f.mono else Face(f.t); f2.italic = f.italic; ALL[n_][0](f2, q_)
            if f.mono: q_.scale(k2); q_.move(0, f.C * (1 - k2) if n_.endswith('numr') else 0)
            xs = [p[0] for c_, _ in q_.outlines() for p in c_]; q_.move(x - min(xs)); g.items += q_.items; x += max(xs) - min(xs) + gap_
        put(a_ + '.numr'); x -= f.W((14, 10, 4), (26, 22, 16)); put('fraction'); x -= f.W((14, 10, 4), (26, 22, 16)); put(b_ + '.dnom')
for n_, a_, b_ in (('onequarter', 'one', 'four'), ('onehalf', 'one', 'two'), ('threequarters', 'three', 'four')): frac(n_, a_, b_)
@glyph('one.tf', 'T', 'T')
def one_tf(f, g): one_(f, g, 0); a_ = f.p(180, 186, 214); c_ = f.V * .485; g.rect(c_ - a_, 0, c_ + a_, f.H)

# ---- accents, drawn around x = 0 over a lowercase letter ----
MARKS = {}
def mark(name):
    def deco(f): MARKS[name] = f; return f
    return deco
MB = lambda f: f.X + f.p(104, 100, 76)      # where accents start
@mark('dotaccentcomb')
def dotaccentcomb(f, g): over(f, g, 0)
@mark('dieresiscomb')
def dieresiscomb(f, g): d_ = f.W((78, 88, 112), (80, 88, 100)); k_ = f.p(1, .94, .82); [g.eye(x, f.X + f.gap, f.ew * k_, f.eh * f.p(1, .97, .92)) for x in (-d_, d_)]
def acute(f, g, x=0, w=1): y_ = MB(f); t = f.W((28, 84, 158), (28, 76, 122)) * w; g.poly((x - f.p(48, 58, 88) , y_), (x - f.p(48, 58, 88) + t * .86, y_), (x + f.p(56, 52, 50) + t * .5, y_ + f.p(140, 138, 150)), (x + f.p(56, 52, 50) - t * .5, y_ + f.p(140, 138, 150)))
@mark('acutecomb')
def acutecomb(f, g): acute(f, g)
@mark('gravecomb')
def gravecomb(f, g): acute(f, g); g.flip()
@mark('hungarumlautcomb')
def hungarumlautcomb(f, g): [acute(f, g, x, .9) for x in (-f.p(56, 74, 98), f.p(56, 74, 98))]
@mark('circumflexcomb')
def circumflexcomb(f, g): w, t, y_, h_ = f.p(112, 126, 170), f.W((28, 84, 146), (28, 74, 112)), MB(f), f.p(128, 130, 144); g.poly((-w, y_), (-t * .52, y_ + h_), (t * .52, y_ + h_), (w, y_), (w - t * .96, y_), (0, y_ + h_ * f.p(.76, .60, .46)), (-w + t * .96, y_))
@mark('caroncomb')
def caroncomb(f, g): circumflexcomb(f, g); g.flop(MB(f) * 2 + f.p(128, 130, 144))
@mark('macroncomb')
def macroncomb(f, g): w, y_ = f.p(112, 124, 156), MB(f) + 18; g.rect(-w, y_, w, y_ + f.W((24, 66, 114), (24, 62, 92)))
@mark('tildecomb')
def tildecomb(f, g): w = f.p(250, 276, 344); wave(f, g, -w / 2, MB(f) + f.p(58, 62, 68), w, f.p(44, 46, 46), f.W((24, 64, 112), (24, 58, 88)))
@mark('brevecomb')
def brevecomb(f, g): w, y_, h = f.p(106, 116, 150), MB(f), f.W((24, 66, 114), (24, 60, 92)); g.stroke((-w + h * .3, y_ + f.p(118, 124, 140), -84, h * 1.05), (0, y_ + h / 2 - 4, 0, h), (w - h * .3, y_ + f.p(118, 124, 140), 84, h * 1.05), cut=(0, 0))
@mark('ringcomb')
def ringcomb(f, g): r_, y_ = f.p(88, 100, 122), MB(f) - f.p(20, 22, 20); g.ring(-r_, y_, r_, y_ + 2 * r_, f.p(24, 56, 82), f.p(24, 52, 72))
@mark('hookcomb')
def hookcomb(f, g): y_, h = MB(f) - 6, f.W((24, 60, 100), (24, 56, 82)); T = y_ + f.p(178, 186, 210); g.stroke((-f.p(62, 62, 80), T - f.p(20, 30, 46), 30, h), (-f.p(4, 4, 6), T - h / 2, 0, h), (f.p(60, 66, 90) - h / 2, T - f.p(62, 68, 84), -90, h), (0, y_ + f.p(44, 46, 40), -120, h, 0), (-f.p(10, 10, 8), y_ + f.p(18, 20, 10), -120, h), cut=(90, 0))
@mark('dotbelowcomb')
def dotbelowcomb(f, g): k_ = f.p(1, .97, .90); g.eye(0, -f.p(98, 98, 84) - f.eh * k_, f.ew * k_, f.eh * k_)
@mark('commaaccentcomb')
def commaaccentcomb(f, g): w = f.p(44, 84, 138); g.eye(-f.p(18, 20, 22), -f.p(222, 226, 232), w, f.p(140, 152, 172), lean=f.p(30, 32, 34), taper=.62)
@mark('commaturnedcomb')
def commaturnedcomb(f, g): commaaccentcomb(f, g); g.turn(0, MB(f) - f.p(78, 74, 60))
@mark('caronalt')
def caronalt(f, g): w = f.p(40, 78, 126); T = f.A; g.eye(-f.p(20, 22, 24), T - f.p(196, 204, 220), w, f.p(196, 204, 220), lean=f.p(30, 34, 38), taper=.62)
@mark('cedillacomb')
def cedillacomb(f, g): h = f.W((24, 58, 88), (24, 54, 74)); D = -f.p(212, 216, 222); g.stroke((f.p(2, 2, 4), 6, -100, h, 0), (-f.p(4, 6, 6), -f.p(56, 52, 50), -100, h)); g.stroke((-f.p(10, 14, 18), -f.p(68, 72, 74), 8, h), (f.p(72, 78, 98) - h / 2, -f.p(138, 140, 142), -90, h), (0, D + h / 2, 180, h), (-f.p(74, 80, 100), D + h / 2 + f.p(16, 14, 8), 164, h * .95), cut=(None, 90))
@mark('ogonekcomb')
def ogonekcomb(f, g): h = f.W((24, 60, 92), (24, 56, 76)); D = -f.p(208, 212, 216); g.stroke((0, 8, 214, h * .9), (-f.p(84, 88, 104) + h / 2, -f.p(116, 112, 104), -90, h), (-f.p(6, 6, 4), D + h / 2, 0, h), (f.p(52, 56, 74), D + h / 2 + f.p(14, 12, 8), 18, h * .95), cut=(None, 90))
@mark('horncomb')
def horncomb(f, g): h = f.W((25, 66, 112), (25, 60, 86)); X = f.X; g.stroke((-f.p(60, 60, 60), X - f.p(20, 40, 80), 10, h * .9), (f.p(58, 66, 92) - h / 2 + 20, X + f.p(66, 76, 84), 84, h), (f.p(58, 66, 92) - h / 2 + 22, X + f.p(120, 128, 140), 90, h), cut=(None, 0))
