// The pigment tray, as four passes:
//   path     distance to the ploughed thread, per texel of the visible ground
//   compose  height and colour of the ground: dunes, logos, thread, fingerprints
//   light    normals, cast shadows and occlusion on that ground
//   view     the camera: parallax into the ground, grains, and the glossy tiles
// plus `touch`, the world-anchored layer the visitor's cursor pushes around.

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2DArray;
`;

export const QUAD = `${HEAD}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

export const PATH_V = `${HEAD}
layout(location = 0) in vec4 aSeg;  // a.xy b.xy
layout(location = 1) in vec2 aRun;  // tape position at a and b
uniform vec4 uWin;
uniform float uReach;
flat out vec4 vSeg;
flat out vec2 vRun;
out vec2 vPos;
void main() {
  vec2 a = aSeg.xy, b = aSeg.zw, d = b - a;
  float l = max(length(d), 1e-5);
  d /= l;
  vec2 n = vec2(-d.y, d.x);
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 p = mix(a - d * uReach, b + d * uReach, c.x) + n * uReach * (c.y * 2. - 1.);
  vSeg = aSeg; vRun = aRun; vPos = p;
  gl_Position = vec4((p - uWin.xy) / uWin.zw * 2. - 1., 0., 1.);
}`;

export const PATH_F = `${HEAD}
flat in vec4 vSeg;
flat in vec2 vRun;
in vec2 vPos;
uniform float uHead, uReach;
layout(location = 0) out vec4 o;
void main() {
  vec2 ab = vSeg.zw - vSeg.xy;
  float cut = clamp((uHead - vRun.x) / max(vRun.y - vRun.x, 1e-5), 0., 1.);
  float t = clamp(dot(vPos - vSeg.xy, ab) / max(dot(ab, ab), 1e-8), 0., cut);
  float d = distance(vPos, vSeg.xy + ab * t);
  if (d >= uReach) discard;
  o = vec4(d, uHead - mix(vRun.x, vRun.y, t), 0., 1.);
  gl_FragDepth = d / uReach;
}`;

export const TOUCH_F = `${HEAD}
in vec2 vUv;
uniform sampler2D uPrev, uSnap;
uniform float uSpan, uTexel, uHeal;
uniform vec2 uCentre, uLast;
uniform vec4 uStroke;    // from.xy to.xy
uniform vec3 uBrush;     // radius, depth, on
uniform vec4 uUndo;      // origin.xy, radius, on
out vec4 o;
vec2 home(vec2 cell, vec2 c) { return cell + uSpan * floor((c - cell) / uSpan + .5); }
void main() {
  vec2 cell = vUv * uSpan;
  vec2 p = home(cell, uCentre);
  ivec2 i = ivec2(gl_FragCoord.xy), n = textureSize(uPrev, 0);
  bool fresh = distance(p, home(cell, uLast)) > .5; // this texel now stands for new ground
  vec4 u = fresh ? vec4(0.) : texelFetch(uPrev, i, 0);
  // Pigment steeper than its angle of repose slides downhill.
  float slide = 0.;
  for (int k = 0; k < 4 && !fresh; k++) {
    ivec2 s = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1);
    vec2 beside = vec2(s) * uTexel;
    // Across the wrap seam the neighbouring texel is somewhere else entirely.
    if (distance(home(mod(cell + beside, uSpan), uLast), p + beside) > .5) continue;
    float dh = texelFetch(uPrev, (i + s + n) % n, 0).x - u.x;
    slide += sign(dh) * max(abs(dh) - uTexel * 1.15, 0.);
  }
  u.x += slide * .2;
  u *= uHeal;
  if (uBrush.z > 0.) {
    vec2 ab = uStroke.zw - uStroke.xy;
    float t = clamp(dot(p - uStroke.xy, ab) / max(dot(ab, ab), 1e-8), 0., 1.);
    vec2 off = p - uStroke.xy - ab * t;
    float d = length(off) / uBrush.x;
    float ahead = dot(off, ab) / (uBrush.x * max(length(ab), 1e-5));
    if (d < 2.6) {
      float dig = -uBrush.y * (1. - smoothstep(.5, 1.1, d));
      // The ridge piles up beside the finger, never across the trench behind it.
      float ridge = uBrush.y * .6 * exp(-pow((d - 1.4) / .34, 2.)) - smoothstep(.0, .9, abs(ahead)) * .6 - step(1.9, d) * .6;
      u.x = mix(max(u.x, ridge), min(u.x, dig), 1. - smoothstep(.95, 1.2, d));
      u.yz += ab * (1. - smoothstep(.2, 1.7, d)) * .85;
      u.w = max(u.w, 1. - smoothstep(1., 2.4, d));
    }
  }
  if (uUndo.w > 0.) {
    float edge = uUndo.z - distance(p, uUndo.xy);
    vec4 was = texelFetch(uSnap, i, 0);
    u = mix(u, was, smoothstep(0., .35, edge));
  }
  o = clamp(u, vec4(-.6, -3., -3., 0.), vec4(.6, 3., 3., 1.));
}`;

export const LOGOS = 10;
export const TILES = 3;

export const COMPOSE_F = `${HEAD}
in vec2 vUv;
uniform vec4 uWin;
uniform sampler2D uPath, uTouch, uNoise;
uniform sampler2DArray uShape, uTint;
uniform float uSpan, uReach;
uniform vec4 uLogo[${LOGOS}];     // x y half rise
uniform vec4 uLogoB[${LOGOS}];    // layer, tape since the thread left it, colour, height
uniform int uLogos;
uniform vec4 uTile[${TILES}];     // x y z size
uniform int uTiles;
uniform vec4 uSlab;               // x y halfW halfH
uniform float uSlabOn;
uniform vec4 uRake;               // x y radius on
uniform vec3 uNest;               // x y, how far Klein has dug itself in
uniform vec3 uBase;
uniform vec4 uWave;               // x y, height, reach of a figure shaken into the powder
uniform vec4 uFigure;             // the two pairs of modes it is between
uniform vec4 uStill;              // how far between them; an ellipse left calm: half sizes, how calm
uniform vec4 uShock;              // x y radius height of a ring running outward
layout(location = 0) out vec4 oHeight;
layout(location = 1) out vec4 oColour;

float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
// Chladni's figures: powder on a singing plate gathers where the plate is still.
float figure(vec2 r, vec2 m) { r *= 3.14159; return cos(m.x * r.x) * cos(m.y * r.y) - cos(m.y * r.x) * cos(m.x * r.y); }

void main() {
  vec2 p = uWin.xy + vUv * uWin.zw;
  vec4 u = texture(uTouch, p / uSpan);
  vec2 q = p - u.yz;
  vec4 n0 = texture(uNoise, p * .043 + .31), n1 = texture(uNoise, p * .19), n2 = texture(uNoise, p * .83), n3 = texture(uNoise, p * 2.7);
  float dune = (n0.r - .5) * .34 + (n1.r - .5) * .075;
  float clump = max(n2.g, n3.g * .55);
  float h = dune + (n2.r - .5) * .007;
  float loose = u.w * smoothstep(-.05, .02, u.x);
  vec3 col = uBase;

  if (uWave.z > 0.) {
    vec2 r = (q - uWave.xy) / uWave.w;
    float f = mix(figure(r, uFigure.xy), figure(r, uFigure.zw), uStill.x);
    float ridge = exp(-f * f * 9.);
    float on = uWave.z * smoothstep(1., .45, length(r)) * mix(1., smoothstep(.95, 1.5, length((p - uWave.xy) / uStill.yz)), uStill.w);
    h = mix(h, dune * .4, min(on * 3., 1.)) + (ridge - .3) * on;
    loose = max(loose, ridge * min(on * 4., .8));
  }
  if (uShock.w > 0.) {
    float d = distance(p, uShock.xy) - uShock.z + (n1.r - .5) * .16;
    h += uShock.w * (exp(-d * d * 14.) - .55 * exp(-(d + .42) * (d + .42) * 9.));
    loose = max(loose, exp(-d * d * 8.) * min(uShock.w * 6., 1.));
  }

  if (uRake.w > 0.) {
    float r = length((q - uRake.xy) * vec2(1., 1.)) + (n0.g - .5) * .06;
    float on = uRake.w * smoothstep(uRake.z, uRake.z - 1.6, r) * smoothstep(1.42, 1.62, r);
    float tooth = abs(fract(r * 3.1) - .5) * 2.;
    h = mix(h, dune * .25 + (tooth * tooth * (3. - 2. * tooth) - .5) * .085, on * (1. - smoothstep(.02, .8, u.w)));
  }

  float trench = 0., lip = 0.;
  vec2 run = texture(uPath, vUv).rg;
  if (run.x < uReach) {
    float e = run.x + (n2.r - .5) * .045 + (n1.r - .5) * .02;
    trench = 1. - smoothstep(.07, .172, e);
    lip = exp(-pow((e - .212) / .06, 2.)) * smoothstep(uReach, uReach * .72, run.x);
  }

  float nest = uNest.z * (1. - smoothstep(.35, 1.5, distance(p, uNest.xy)));
  trench *= 1. - nest; lip *= 1. - nest;
  float piled = 0.;
  for (int i = 0; i < uLogos; i++) {
    vec4 L = uLogo[i], B = uLogoB[i];
    vec2 l = (q - L.xy) / L.z;
    if (max(abs(l.x), abs(l.y)) < 1.) {
      vec3 at = vec3(l.x * .5 + .5, .5 - l.y * .5, B.x);
      float sd = texture(uShape, at).r * L.z;
      float e = sd + (n2.r - .5) * .03;
      float up = smoothstep(-.045, .05, e);
      h += L.w * B.w * (up + smoothstep(.0, .34, sd) * .22);
      piled = max(piled, up * L.w);
      float grains = step(1. - .55 * exp(min(sd, 0.) / .07), n3.a);
      float m = max(smoothstep(-.05, -.025, e), grains * step(sd, 0.)) * smoothstep(n3.a - .12, n3.a + .02, B.z * 1.14 - .12);
      col = mix(col, texture(uTint, at).rgb * .6 + .004, m);
    }
    // The thread drags a little of every logo along with it.
    if (B.y > 0. && trench + lip > 0.) {
      float since = B.y - run.y;
      if (since > 0. && since < 8.) {
        float streak = texture(uNoise, vec2(since * .05 + B.x * .37, run.x * 1.6 + B.x * .11)).r;
        float k = exp(-since * .5) * smoothstep(0., .5, since) * smoothstep(.28, .62, streak + exp(-since * 1.1) * .4);
        col = mix(col, texture(uTint, vec3(.5, .5, B.x)).rgb * .6, k * B.z * clamp(trench + lip, 0., 1.));
      }
    }
  }

  float floorH = dune - .125 + sin(run.x * 150. + n1.r * 6.) * .0045 + (n3.r - .5) * .012;
  h = mix(h, floorH, trench);
  h += lip * (.062 + .05 * (n1.r - .5) + .03 * n1.g) * (1. - trench) * mix(1., .45, piled);
  loose = max(loose, lip * .9);

  if (uSlabOn > 0.) {
    float s = box(p - uSlab.xy, uSlab.zw, .1) + (n2.r - .5) * .05;
    h = mix(h, dune * .1 - .05, (1. - smoothstep(-.03, .02, s)) * uSlabOn);
    h += exp(-pow((s - .1) / .085, 2.)) * (.06 + .07 * n1.g + .05 * n2.g) * uSlabOn;
    loose = max(loose, exp(-pow((s - .1) / .16, 2.)) * uSlabOn);
  }

  for (int i = 0; i < uTiles; i++) {
    vec4 t = uTile[i];
    float down = smoothstep(.22, .05, t.z) * smoothstep(-.14, .0, t.z);
    float s = box(p - t.xy, vec2(t.w), t.w * .42) + (n2.r - .5) * .04;
    h = mix(h, min(h, dune - .06), (1. - smoothstep(-.05, .03, s)) * down);
    h += exp(-pow((s - .055) / .06, 2.)) * (.045 + .06 * n2.g) * down;
  }

  h += uNest.z * .11 * exp(-pow(distance(p, uNest.xy) / .4, 2.));
  loose = max(loose, uNest.z * .3 * exp(-pow(distance(p, uNest.xy) / .5, 2.)));
  h += u.x;
  h += clump * clump * mix(.004, .042, loose);
  oHeight = vec4(h, 0., 0., 1.);
  oColour = vec4(sqrt(col), loose);
}`;

export const LIGHT_F = `${HEAD}
in vec2 vUv;
uniform sampler2D uHeight;
uniform vec4 uWin;
uniform vec3 uSun;
out vec4 o;
float H(vec2 uv) { return texture(uHeight, uv).r; }
void main() {
  vec2 px = 1. / vec2(textureSize(uHeight, 0)), cell = uWin.zw * px;
  float h = H(vUv);
  float dx = H(vUv + vec2(px.x, 0.)) - H(vUv - vec2(px.x, 0.));
  float dy = H(vUv + vec2(0., px.y)) - H(vUv - vec2(0., px.y));
  vec3 n = normalize(vec3(-dx / (2. * cell.x), -dy / (2. * cell.y), 1.));
  vec2 dir = normalize(uSun.xy);
  float climb = uSun.z / length(uSun.xy), shade = 0., t = cell.x * 1.5;
  for (int i = 0; i < 22; i++) {
    float over = H(vUv + dir * t / uWin.zw) - (h + climb * t + .002);
    shade = max(shade, over / (t * .16 + .006));
    t *= 1.21;
    t += cell.x;
  }
  float ao = 0.;
  for (int i = 0; i < 10; i++) {
    float a = float(i) * 2.39996, r = .025 + .032 * float(i);
    ao += clamp((H(vUv + vec2(cos(a), sin(a)) * r / uWin.zw) - h) / r, 0., 1.);
  }
  o = vec4(n.xy * .5 + .5, 1. - clamp(shade, 0., 1.), exp(-ao * .34));
}`;

export const VIEW_F = `${HEAD}
in vec2 vUv;
uniform sampler2D uHeight, uColour, uLight, uNoise;
uniform sampler2DArray uShape;
uniform vec4 uWin;
uniform vec3 uSun, uEye;
uniform mat3 uLens;           // ndc -> world direction
uniform float uPixel;         // size of a pixel one unit away
uniform vec4 uTile[${TILES}];
uniform mat3 uTurn[${TILES}];
uniform vec4 uFace[${TILES}]; // look.xy, eyelid, decal layer (-1: eyes)
uniform int uTiles;
uniform float uFade;
uniform vec3 uPool;  // where the lamp falls on screen, and how strong
out vec4 o;

vec2 W(vec2 p) { return (p - uWin.xy) / uWin.zw; }
float H(vec2 p) { return textureLod(uHeight, W(p), 0.).r; }
float flat2(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float tile(vec3 p, float s) {
  float e = s * .2;
  vec2 w = vec2(flat2(p.xy, vec2(s - e), s * .36), abs(p.z) - (s * .66 - e));
  return min(max(w.x, w.y), 0.) + length(max(w, 0.)) - e;
}
vec3 studio(vec3 r) {
  vec3 ground = vec3(.004, .02, .22);
  vec3 sky = mix(vec3(.02, .05, .4), vec3(.05, .13, .7), clamp(r.z, 0., 1.));
  vec3 c = mix(ground, sky, smoothstep(-.12, .2, r.z));
  vec2 k = r.xy / max(r.z, .05);
  float key = smoothstep(.42, .36, abs(k.x + .62)) * smoothstep(.62, .54, abs(k.y - .72)) * step(.05, r.z);
  float strip = smoothstep(.12, .06, abs(k.x - 1.55)) * smoothstep(1.5, 1.2, abs(k.y)) * step(.05, r.z);
  return c + key * vec3(3.4, 3.8, 5.2) + strip * vec3(1.6, 2., 3.4);
}
vec3 film(vec3 c) {
  c = max(c, 0.);
  vec3 s = c * (1. + c * .16) / (1. + c * .62);
  return pow(clamp(s, 0., 1.), vec3(1. / 2.2));
}
void main() {
  vec2 ndc = vUv * 2. - 1.;
  vec3 rd = normalize(uLens * vec3(ndc, 1.));
  float top = .42, low = -.42;
  vec2 g0 = uEye.xy + rd.xy * ((0. - uEye.z) / rd.z);
  vec2 gx = dFdx(g0), gy = dFdy(g0);
  float t0 = (top - uEye.z) / rd.z, t1 = (low - uEye.z) / rd.z;
  // Walk down into the relief until the ground is above the ray.
  float a = t0, b = t1, last = t0;
  const int N = 18;
  for (int i = 1; i <= N; i++) {
    float t = mix(t0, t1, float(i) / float(N));
    vec3 p = uEye + rd * t;
    if (H(p.xy) > p.z) { a = last; b = t; break; }
    last = t;
  }
  for (int i = 0; i < 6; i++) {
    float t = (a + b) * .5;
    vec3 p = uEye + rd * t;
    if (H(p.xy) > p.z) b = t; else a = t;
  }
  float tg = (a + b) * .5;
  vec3 p = uEye + rd * tg;
  vec2 w = W(p.xy);
  vec4 lit = textureLod(uLight, w, 0.);
  vec4 tone = textureLod(uColour, w, 0.);
  vec3 albedo = tone.rgb * tone.rgb;
  float loose = tone.a;

  // Grains stay about a pixel wide at any zoom: two octaves, cross-faded.
  float foot = max(length(gx), length(gy)), oct = -log2(foot * 512. * 1.15);
  float k0 = exp2(floor(oct)), mixo = fract(oct);
  vec4 gA = textureLod(uNoise, p.xy * k0, 0.), gB = textureLod(uNoise, p.xy * k0 * 2. + .37, 0.), gC = textureLod(uNoise, p.xy * k0 * .5 + .11, 0.);
  float st = 1. / 512.;
  vec2 sA = vec2(textureLod(uNoise, p.xy * k0 + vec2(st, 0.), 0.).b - gA.b, textureLod(uNoise, p.xy * k0 + vec2(0., st), 0.).b - gA.b);
  vec2 sC = vec2(textureLod(uNoise, p.xy * k0 * .5 + .11 + vec2(st, 0.), 0.).b - gC.b, textureLod(uNoise, p.xy * k0 * .5 + .11 + vec2(0., st), 0.).b - gC.b);
  vec3 n = vec3(lit.xy * 2. - 1., 0.);
  n.z = sqrt(max(1. - dot(n.xy, n.xy), .02));
  vec2 bump = sA * .9 + sC * 1.2 * mix(.6, 1.5, loose) + vec2(0.);
  n = normalize(vec3(n.xy - bump * .62, n.z));
  float speck = mix(gA.a, gB.a, mixo);

  float shade = lit.z, ao = lit.w;
  vec3 sun = normalize(uSun);
  for (int i = 0; i < uTiles; i++) {
    vec3 c = uTile[i].xyz; float s = uTile[i].w;
    vec3 d = c - p;
    float along = dot(d, sun);
    if (along > -s && length(d - sun * along) < s * 2.4) {
      float t = .01, open = 1.;
      for (int j = 0; j < 14; j++) {
        float r = tile((p + sun * t - c) * uTurn[i], s);
        open = min(open, .5 + .5 * r / (.055 + .1 * t));
        if (open < 0.) break;
        t += clamp(r, .02, .2);
      }
      shade = min(shade, smoothstep(0., 1., clamp(open, 0., 1.)));
    }
    float near = tile((p - c) * uTurn[i], s);
    ao *= mix(.32, 1., smoothstep(-.02, s * 1.1, near));
  }

  float ndl = dot(n, sun);
  float key = max(ndl, 0.) * .85 + max(ndl + .25, 0.) * .15;
  float rim = pow(1. - max(dot(n, -rd), 0.), 3.);
  vec3 fill = mix(vec3(.30, .36, .62), vec3(.5, .6, 1.), n.z) * ao;
  float gritty = .8 + .4 * mix(gA.b, speck, .45);
  float pool = mix(.1, 1.42, smoothstep(1.62, -.2, length((ndc - uPool.xy) * vec2(.62, .8)))) * uPool.z;
  vec3 c = albedo * gritty * (vec3(3.7, 3.5, 3.3) * key * shade * pool + fill * .34);
  c += albedo * rim * (.5 * shade * pool + .12) * vec3(.7, .85, 1.3);
  c += (albedo * .8 + vec3(.004, .012, .05)) * step(.9955, speck) * key * shade * 2.2;

  // Klein: resin, a clear coat, two eyes.
  for (int i = 0; i < uTiles; i++) {
    vec3 ctr = uTile[i].xyz; float s = uTile[i].w;
    vec3 oc = uEye - ctr;
    float bb = dot(oc, rd), disc = bb * bb - dot(oc, oc) + s * s * 3.4;
    if (disc < 0.) continue;
    vec3 lo = oc * uTurn[i], ld = rd * uTurn[i];
    float t = max(-bb - sqrt(disc), 0.), stop = -bb + sqrt(disc), best = 1e3, tb = t;
    for (int j = 0; j < 40; j++) {
      float d = tile(lo + ld * t, s);
      float rel = d / (uPixel * t);
      if (rel < best) { best = rel; tb = t; }
      if (d < .0004 || t > stop) break;
      t += d;
    }
    float cover = smoothstep(1., .15, best);
    if (cover <= 0.) continue;
    vec3 l = lo + ld * tb, wp = uEye + rd * tb;
    float bury = smoothstep(-.004, .004, wp.z - H(wp.xy) - (gC.g - .3) * .02);
    vec2 e = vec2(.0012, 0.);
    vec3 ln = normalize(vec3(tile(l + e.xyy, s) - tile(l - e.xyy, s), tile(l + e.yxy, s) - tile(l - e.yxy, s), tile(l + e.yyx, s) - tile(l - e.yyx, s)));
    vec3 wn = uTurn[i] * ln;
    vec2 f = l.xy / s;
    float glow = length(f - vec2(-.4, .64)) / 2.4;
    vec3 body = glow < .5 ? mix(vec3(.04, .15, 1.), vec3(.003, .035, .72), glow * 2.) : mix(vec3(.003, .035, .72), vec3(.0, .01, .24), glow * 2. - 1.);
    float face = smoothstep(.6, .9, ln.z), eyes = 0.;
    vec4 F = uFace[i];
    float aa = uPixel * tb / s;
    if (F.w < 0.) {
      vec2 ey = f - F.xy;
      float lid = max(F.z, .12);
      float d = flat2(vec2(abs(ey.x) - .275, ey.y), vec2(.14, .24 * lid), min(.14, .24 * lid));
      eyes = clamp(.5 - d / aa, 0., 1.) * face;
    } else {
      float sd = texture(uShape, vec3(f.x * .62 + .5, .5 - f.y * .62, F.w)).r;
      eyes = clamp(.5 + sd * 1.6 / aa, 0., 1.) * face * step(max(abs(f.x), abs(f.y)), .8);
    }
    cover *= max(bury, eyes);
    if (cover <= 0.) continue;
    vec3 r = reflect(rd, wn);
    float fres = .04 + .96 * pow(1. - max(dot(wn, -rd), 0.), 5.);
    float kd = max(dot(wn, sun), 0.);
    vec3 half3 = normalize(sun - rd);
    vec3 resin = body * (kd * 2.15 + .4);
    resin = mix(resin, vec3(1.9, 1.93, 2.0) * (.8 + kd * .5), eyes);
    resin += studio(r) * fres * 1.25 + pow(max(dot(wn, half3), 0.), 260.) * 2.2;
    resin *= mix(mix(.45, 1., smoothstep(-.04, s * .7, wp.z - H(wp.xy))), 1., eyes);
    c = mix(c, resin, cover);
  }

  c = film(c);
  float v = length(ndc * vec2(.72, .8));
  c *= 1. - .32 * smoothstep(.55, 1.35, v);
  c += (texelFetch(uNoise, ivec2(gl_FragCoord.xy) & 511, 0).a - .5) / 255.;
  o = vec4(c * uFade, 1.);
}`;
