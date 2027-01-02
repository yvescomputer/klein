// The pigment tray, as four passes:
//   path     distance to the ploughed thread, per texel of the visible ground
//   compose  height and colour of the ground: dunes, logos, thread, fingerprints
//   light    normals, cast shadows and occlusion on that ground
//   view     the camera: parallax into the ground, grains, and the glossy tiles
// plus `touch`, the world-anchored layer the cursor pushes around, and what is in the air: dust, grains, light.
//
// From the website's shaders.js and the window's pigment-{dust,grains,light}.ts. All of it is upside down here: with
// every picture turned over as it is drawn, `v` and the rows of a picture grow upwards as they do in WebGL, and the
// numbers stay the same. What reads the last picture turns it back.

diagnostic(off, derivative_uniformity);

struct Screen {
  @builtin(position) at: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn quad(@builtin(vertex_index) i: u32) -> Screen {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Screen(vec4f(p.x * 2. - 1., 1. - p.y * 2., 0., 1.), p);
}

@group(1) @binding(0) var clamped: sampler;
@group(1) @binding(1) var tiled: sampler;
@group(1) @binding(2) var t0: texture_2d<f32>;
@group(1) @binding(3) var t1: texture_2d<f32>;
@group(1) @binding(4) var t2: texture_2d<f32>;
@group(1) @binding(5) var t3: texture_2d<f32>;
@group(1) @binding(6) var shapes: texture_2d_array<f32>;
@group(1) @binding(7) var tints: texture_2d_array<f32>;

fn sq(v: f32) -> f32 { return v * v; }

// ---- path ----

struct Path {
  win: vec4f,
  head: f32, reach: f32,
}
@group(0) @binding(0) var<uniform> path: Path;
struct Ribbon {
  @builtin(position) at: vec4f,
  @location(0) @interpolate(flat) seg: vec4f,
  @location(1) @interpolate(flat) run: vec2f,
  @location(2) pos: vec2f,
}
@vertex fn path_v(@builtin(vertex_index) i: u32, @location(0) seg: vec4f, @location(1) run: vec2f) -> Ribbon {
  let a = seg.xy; let b = seg.zw;
  var d = b - a;
  d /= max(length(d), 1e-5);
  let n = vec2f(-d.y, d.x);
  let c = vec2f(f32(i & 1u), f32((i >> 1u) & 1u));
  let p = mix(a - d * path.reach, b + d * path.reach, c.x) + n * path.reach * (c.y * 2. - 1.);
  let at = (p - path.win.xy) / path.win.zw * 2. - 1.;
  return Ribbon(vec4f(at.x, -at.y, 0., 1.), seg, run, p);
}
struct Near {
  @location(0) o: vec4f,
  @builtin(frag_depth) depth: f32,
}
@fragment fn path_f(v: Ribbon) -> Near {
  let ab = v.seg.zw - v.seg.xy;
  let cut = clamp((path.head - v.run.x) / max(v.run.y - v.run.x, 1e-5), 0., 1.);
  let t = clamp(dot(v.pos - v.seg.xy, ab) / max(dot(ab, ab), 1e-8), 0., cut);
  let d = distance(v.pos, v.seg.xy + ab * t);
  if d >= path.reach { discard; }
  return Near(vec4f(d, path.head - mix(v.run.x, v.run.y, t), 0., 1.), d / path.reach);
}

// ---- touch ----

struct Touch {
  centre: vec2f, last: vec2f,
  stroke: vec4f,           // from.xy to.xy
  brush: vec3f, span: f32, // radius, depth, on
  texel: f32, heal: f32,
}
@group(0) @binding(0) var<uniform> touch: Touch;
fn home(cell: vec2f, c: vec2f) -> vec2f { return cell + touch.span * floor((c - cell) / touch.span + .5); }
@fragment fn touch_f(v: Screen) -> @location(0) vec4f {
  let cell = v.uv * touch.span;
  let p = home(cell, touch.centre);
  let i = vec2i(v.at.xy); let n = vec2i(textureDimensions(t0));
  let fresh = distance(p, home(cell, touch.last)) > .5; // this texel now stands for new ground
  var u = vec4f(0.);
  if !fresh { u = textureLoad(t0, i, 0); }
  // Pigment steeper than its angle of repose slides downhill.
  var slide = 0.;
  for (var k = 0; k < 4 && !fresh; k++) {
    let s = select(select(select(vec2i(0, -1), vec2i(0, 1), k == 2), vec2i(-1, 0), k == 1), vec2i(1, 0), k == 0);
    let beside = vec2f(s) * touch.texel;
    // Across the wrap seam the neighbouring texel is somewhere else entirely.
    let there = cell + beside;
    if distance(home(there - touch.span * floor(there / touch.span), touch.last), p + beside) > .5 { continue; }
    let dh = textureLoad(t0, (i + s + n) % n, 0).x - u.x;
    slide += sign(dh) * max(abs(dh) - touch.texel * 1.15, 0.);
  }
  u.x += slide * .2;
  u *= touch.heal;
  if touch.brush.z > 0. {
    let ab = touch.stroke.zw - touch.stroke.xy;
    let t = clamp(dot(p - touch.stroke.xy, ab) / max(dot(ab, ab), 1e-8), 0., 1.);
    let off = p - touch.stroke.xy - ab * t;
    let d = length(off) / touch.brush.x;
    let ahead = dot(off, ab) / (touch.brush.x * max(length(ab), 1e-5));
    if d < 2.6 {
      let dig = -touch.brush.y * (1. - smoothstep(.5, 1.1, d));
      // The ridge piles up beside the finger, never across the trench behind it.
      let ridge = touch.brush.y * .6 * exp(-sq((d - 1.4) / .34)) - smoothstep(.0, .9, abs(ahead)) * .6 - step(1.9, d) * .6;
      u.x = mix(max(u.x, ridge), min(u.x, dig), 1. - smoothstep(.95, 1.2, d));
      let drag = u.yz + ab * (1. - smoothstep(.2, 1.7, d)) * .85;
      u = vec4f(u.x, drag, max(u.w, 1. - smoothstep(1., 2.4, d)));
    }
  }
  return clamp(u, vec4f(-.6, -3., -3., 0.), vec4f(.6, 3., 3., 1.));
}

// ---- compose ----

const LOGOS = 6;

struct Ground {
  win: vec4f,
  logo: array<vec4f, LOGOS>,   // x y half rise
  logo_b: array<vec4f, LOGOS>, // layer, colour, height
  tile: vec4f,                 // x y z size
  rake: vec4f,                 // x y radius on
  wave: vec4f,                 // x y, height, reach of a figure shaken into the powder
  modes: vec4f,                // the two pairs of modes it is between
  still: vec4f,                // how far between them; an ellipse left calm: half sizes, how calm
  shock: vec4f,                // x y radius height of a ring running outward
  base: vec3f, span: f32,
  reach: f32, logos: i32, tiles: i32,
}
@group(0) @binding(0) var<uniform> ground: Ground;
struct Made {
  @location(0) height: vec4f,
  @location(1) colour: vec4f,
}

fn box(p: vec2f, b: vec2f, r: f32) -> f32 { let q = abs(p) - b + r; return length(max(q, vec2f(0.))) + min(max(q.x, q.y), 0.) - r; }
// Chladni's figures: powder on a singing plate gathers where the plate is still.
fn figure(at: vec2f, m: vec2f) -> f32 { let r = at * 3.14159; return cos(m.x * r.x) * cos(m.y * r.y) - cos(m.y * r.x) * cos(m.x * r.y); }

// t0 path, t1 touch, t2 noise
@fragment fn compose_f(v: Screen) -> Made {
  let p = ground.win.xy + v.uv * ground.win.zw;
  let u = textureSample(t1, tiled, p / ground.span);
  let q = p - u.yz;
  let n0 = textureSample(t2, tiled, p * .043 + .31); let n1 = textureSample(t2, tiled, p * .19);
  let n2 = textureSample(t2, tiled, p * .83); let n3 = textureSample(t2, tiled, p * 2.7);
  let dune = (n0.r - .5) * .34 + (n1.r - .5) * .075;
  let clump = max(n2.g, n3.g * .55);
  var h = dune + (n2.r - .5) * .007;
  var loose = u.w * smoothstep(-.05, .02, u.x);
  var col = ground.base;

  if ground.wave.z > 0. {
    let r = (q - ground.wave.xy) / ground.wave.w;
    let f = mix(figure(r, ground.modes.xy), figure(r, ground.modes.zw), ground.still.x);
    let ridge = exp(-f * f * 9.);
    let on = ground.wave.z * (1. - smoothstep(.45, 1., length(r))) * mix(1., smoothstep(.95, 1.5, length((p - ground.wave.xy) / ground.still.yz)), ground.still.w);
    h = mix(h, dune * .4, min(on * 3., 1.)) + (ridge - .3) * on;
    loose = max(loose, ridge * min(on * 4., .8));
  }
  if ground.shock.w > 0. {
    let d = distance(p, ground.shock.xy) - ground.shock.z + (n1.r - .5) * .16;
    h += ground.shock.w * (exp(-d * d * 14.) - .55 * exp(-(d + .42) * (d + .42) * 9.));
    loose = max(loose, exp(-d * d * 8.) * min(ground.shock.w * 6., 1.));
  }

  if ground.rake.w > 0. {
    let r = length(q - ground.rake.xy) + (n0.g - .5) * .06;
    let on = ground.rake.w * (1. - smoothstep(ground.rake.z - 1.6, ground.rake.z, r)) * smoothstep(1.42, 1.62, r);
    let tooth = abs(fract(r * 3.1) - .5) * 2.;
    h = mix(h, dune * .25 + (tooth * tooth * (3. - 2. * tooth) - .5) * .085, on * (1. - smoothstep(.02, .8, u.w)));
  }

  var trench = 0.; var lip = 0.;
  let run = textureSampleLevel(t0, clamped, v.uv, 0.).rg;
  if run.x < ground.reach {
    let e = run.x + (n2.r - .5) * .045 + (n1.r - .5) * .02;
    trench = 1. - smoothstep(.07, .172, e);
    lip = exp(-sq((e - .212) / .06)) * (1. - smoothstep(ground.reach * .72, ground.reach, run.x));
  }

  var piled = 0.;
  for (var i = 0; i < ground.logos; i++) {
    let L = ground.logo[i]; let B = ground.logo_b[i];
    let l = (q - L.xy) / L.z;
    if max(abs(l.x), abs(l.y)) < 1. {
      let at = vec2f(l.x * .5 + .5, .5 - l.y * .5); let layer = i32(B.x);
      let sd = textureSampleLevel(shapes, clamped, at, layer, 0.).r * L.z;
      let e = sd + (n2.r - .5) * .03;
      let up = smoothstep(-.045, .05, e);
      h += L.w * B.z * (up + smoothstep(.0, .34, sd) * .22);
      piled = max(piled, up * L.w);
      let grains = step(1. - .55 * exp(min(sd, 0.) / .07), n3.a);
      let m = max(smoothstep(-.05, -.025, e), grains * step(sd, 0.)) * smoothstep(n3.a - .12, n3.a + .02, B.y * 1.14 - .12);
      col = mix(col, textureSampleLevel(tints, clamped, at, layer, 0.).rgb * .6 + .004, m);
    }
  }

  let deep = dune - .125 + sin(run.x * 150. + n1.r * 6.) * .0045 + (n3.r - .5) * .012;
  h = mix(h, deep, trench);
  h += lip * (.062 + .05 * (n1.r - .5) + .03 * n1.g) * (1. - trench) * mix(1., .45, piled);
  loose = max(loose, lip * .9);

  if ground.tiles > 0 {
    let t = ground.tile;
    let down = (1. - smoothstep(.05, .22, t.z)) * smoothstep(-.14, .0, t.z);
    let s = box(p - t.xy, vec2f(t.w), t.w * .42) + (n2.r - .5) * .04;
    h = mix(h, min(h, dune - .06), (1. - smoothstep(-.05, .03, s)) * down);
    h += exp(-sq((s - .055) / .06)) * (.045 + .06 * n2.g) * down;
  }

  h += u.x;
  h += clump * clump * mix(.004, .042, loose);
  return Made(vec4f(h, 0., 0., 1.), vec4f(sqrt(col), loose));
}

// ---- light ----

struct Lamp {
  win: vec4f,
  sun: vec3f,
}
@group(0) @binding(0) var<uniform> lamp: Lamp;
fn high(uv: vec2f) -> f32 { return textureSampleLevel(t0, clamped, uv, 0.).r; }
@fragment fn light_f(v: Screen) -> @location(0) vec4f {
  let px = 1. / vec2f(textureDimensions(t0)); let cell = lamp.win.zw * px;
  let h = high(v.uv);
  let dx = high(v.uv + vec2f(px.x, 0.)) - high(v.uv - vec2f(px.x, 0.));
  let dy = high(v.uv + vec2f(0., px.y)) - high(v.uv - vec2f(0., px.y));
  let n = normalize(vec3f(-dx / (2. * cell.x), -dy / (2. * cell.y), 1.));
  let dir = normalize(lamp.sun.xy);
  let climb = lamp.sun.z / length(lamp.sun.xy);
  var shade = 0.; var t = cell.x * 1.5;
  for (var i = 0; i < 22; i++) {
    let over = high(v.uv + dir * t / lamp.win.zw) - (h + climb * t + .002);
    shade = max(shade, over / (t * .16 + .006));
    t *= 1.21;
    t += cell.x;
  }
  var ao = 0.;
  for (var i = 0; i < 10; i++) {
    let a = f32(i) * 2.39996; let r = .025 + .032 * f32(i);
    ao += clamp((high(v.uv + vec2f(cos(a), sin(a)) * r / lamp.win.zw) - h) / r, 0., 1.);
  }
  return vec4f(n.xy * .5 + .5, 1. - clamp(shade, 0., 1.), exp(-ao * .34));
}

// ---- view ----

struct View {
  win: vec4f,
  lens: array<vec4f, 3>,       // screen -> world direction
  turn: array<vec4f, 3>,
  tile: vec4f,                 // x y z size
  face: vec4f,                 // look.xy, eyelid
  sun: vec3f, pixel: f32,      // size of a pixel one unit away
  eye: vec3f, fade: f32,
  pool: vec3f, tiles: i32,     // where the lamp falls on screen, and how strong
}
@group(0) @binding(0) var<uniform> view: View;

// t0 height, t1 colour, t2 light, t3 noise
fn relief(p: vec2f) -> f32 { return textureSampleLevel(t0, clamped, (p - view.win.xy) / view.win.zw, 0.).r; }
fn grit(p: vec2f) -> vec4f { return textureSampleLevel(t3, tiled, p, 0.); }
fn slab(p: vec3f, s: f32) -> f32 {
  let e = s * .2;
  let w = vec2f(box(p.xy, vec2f(s - e), s * .36), abs(p.z) - (s * .66 - e));
  return min(max(w.x, w.y), 0.) + length(max(w, vec2f(0.))) - e;
}
fn studio(r: vec3f) -> vec3f {
  let below = vec3f(.004, .02, .22);
  let sky = mix(vec3f(.02, .05, .4), vec3f(.05, .13, .7), clamp(r.z, 0., 1.));
  let c = mix(below, sky, smoothstep(-.12, .2, r.z));
  let k = r.xy / max(r.z, .05);
  let key = (1. - smoothstep(.36, .42, abs(k.x + .62))) * (1. - smoothstep(.54, .62, abs(k.y - .72))) * step(.05, r.z);
  let strip = (1. - smoothstep(.06, .12, abs(k.x - 1.55))) * (1. - smoothstep(1.2, 1.5, abs(k.y))) * step(.05, r.z);
  return c + key * vec3f(3.4, 3.8, 5.2) + strip * vec3f(1.6, 2., 3.4);
}
fn film(light: vec3f) -> vec3f {
  let c = max(light, vec3f(0.));
  let s = c * (1. + c * .16) / (1. + c * .62);
  return pow(clamp(s, vec3f(0.), vec3f(1.)), vec3f(1. / 2.2));
}
@fragment fn view_f(v: Screen) -> @location(0) vec4f {
  let ndc = v.uv * 2. - 1.;
  let rd = normalize(mat3x3f(view.lens[0].xyz, view.lens[1].xyz, view.lens[2].xyz) * vec3f(ndc, 1.));
  let turn = mat3x3f(view.turn[0].xyz, view.turn[1].xyz, view.turn[2].xyz);
  let top = .42; let low = -.42;
  let g0 = view.eye.xy + rd.xy * ((0. - view.eye.z) / rd.z);
  let gx = dpdx(g0); let gy = dpdy(g0);
  let start = (top - view.eye.z) / rd.z; let to = (low - view.eye.z) / rd.z;
  // Walk down into the relief until the ground is above the ray.
  var a = start; var b = to; var last = start;
  for (var i = 1; i <= 18; i++) {
    let t = mix(start, to, f32(i) / 18.);
    let p = view.eye + rd * t;
    if relief(p.xy) > p.z { a = last; b = t; break; }
    last = t;
  }
  for (var i = 0; i < 6; i++) {
    let t = (a + b) * .5;
    let p = view.eye + rd * t;
    if relief(p.xy) > p.z { b = t; } else { a = t; }
  }
  let p = view.eye + rd * ((a + b) * .5);
  let w = (p.xy - view.win.xy) / view.win.zw;
  let lit = textureSampleLevel(t2, clamped, w, 0.);
  let tone = textureSampleLevel(t1, clamped, w, 0.);
  let albedo = tone.rgb * tone.rgb;
  let loose = tone.a;

  // Grains stay about a pixel wide at any zoom: two octaves, cross-faded.
  let foot = max(length(gx), length(gy)); let oct = -log2(foot * 512. * 1.15);
  let k0 = exp2(floor(oct)); let mixo = fract(oct);
  let gA = grit(p.xy * k0); let gB = grit(p.xy * k0 * 2. + .37); let gC = grit(p.xy * k0 * .5 + .11);
  let st = 1. / 512.;
  let sA = vec2f(grit(p.xy * k0 + vec2f(st, 0.)).b - gA.b, grit(p.xy * k0 + vec2f(0., st)).b - gA.b);
  let sC = vec2f(grit(p.xy * k0 * .5 + .11 + vec2f(st, 0.)).b - gC.b, grit(p.xy * k0 * .5 + .11 + vec2f(0., st)).b - gC.b);
  var n = vec3f(lit.xy * 2. - 1., 0.);
  n.z = sqrt(max(1. - dot(n.xy, n.xy), .02));
  let bump = sA * .9 + sC * 1.2 * mix(.6, 1.5, loose);
  n = normalize(vec3f(n.xy - bump * .62, n.z));
  let speck = mix(gA.a, gB.a, mixo);

  var shade = lit.z; var ao = lit.w;
  let sun = normalize(view.sun);
  let c0 = view.tile.xyz; let s = view.tile.w;
  if view.tiles > 0 {
    let d = c0 - p;
    let along = dot(d, sun);
    if along > -s && length(d - sun * along) < s * 2.4 {
      var t = .01; var open = 1.;
      for (var j = 0; j < 14; j++) {
        let r = slab((p + sun * t - c0) * turn, s);
        open = min(open, .5 + .5 * r / (.055 + .1 * t));
        if open < 0. { break; }
        t += clamp(r, .02, .2);
      }
      shade = min(shade, smoothstep(0., 1., clamp(open, 0., 1.)));
    }
    let near = slab((p - c0) * turn, s);
    ao *= mix(.32, 1., smoothstep(-.02, s * 1.1, near));
  }

  let ndl = dot(n, sun);
  let key = max(ndl, 0.) * .85 + max(ndl + .25, 0.) * .15;
  let rim = pow(1. - max(dot(n, -rd), 0.), 3.);
  let fill = mix(vec3f(.30, .36, .62), vec3f(.5, .6, 1.), n.z) * ao;
  let gritty = .8 + .4 * mix(gA.b, speck, .45);
  let pool = mix(.1, 1.42, 1. - smoothstep(-.2, 1.62, length((ndc - view.pool.xy) * vec2f(.62, .8)))) * view.pool.z;
  var c = albedo * gritty * (vec3f(3.7, 3.5, 3.3) * key * shade * pool + fill * .34);
  c += albedo * rim * (.5 * shade * pool + .12) * vec3f(.7, .85, 1.3);
  c += (albedo * .8 + vec3f(.004, .012, .05)) * step(.9955, speck) * key * shade * 2.2;

  // Klein: resin, a clear coat, two eyes.
  let oc = view.eye - c0;
  let bb = dot(oc, rd); let disc = bb * bb - dot(oc, oc) + s * s * 3.4;
  if view.tiles > 0 && disc >= 0. {
    let lo = oc * turn; let ld = rd * turn;
    var t = max(-bb - sqrt(disc), 0.); let stop = -bb + sqrt(disc); var best = 1e3; var tb = t;
    for (var j = 0; j < 40; j++) {
      let d = slab(lo + ld * t, s);
      let rel = d / (view.pixel * t);
      if rel < best { best = rel; tb = t; }
      if d < .0004 || t > stop { break; }
      t += d;
    }
    var cover = 1. - smoothstep(.15, 1., best);
    if cover > 0. {
      let l = lo + ld * tb; let wp = view.eye + rd * tb;
      let bury = smoothstep(-.004, .004, wp.z - relief(wp.xy) - (gC.g - .3) * .02);
      let e = vec2f(.0012, 0.);
      let ln = normalize(vec3f(slab(l + e.xyy, s) - slab(l - e.xyy, s), slab(l + e.yxy, s) - slab(l - e.yxy, s), slab(l + e.yyx, s) - slab(l - e.yyx, s)));
      let wn = turn * ln;
      let f = l.xy / s;
      let glow = length(f - vec2f(-.4, .64)) / 2.4;
      let body = select(mix(vec3f(.003, .035, .72), vec3f(.0, .01, .24), glow * 2. - 1.), mix(vec3f(.04, .15, 1.), vec3f(.003, .035, .72), glow * 2.), glow < .5);
      let face = smoothstep(.6, .9, ln.z);
      let aa = view.pixel * tb / s;
      let ey = f - view.face.xy;
      let lid = max(view.face.z, .12);
      let d = box(vec2f(abs(ey.x) - .275, ey.y), vec2f(.14, .24 * lid), min(.14, .24 * lid));
      let eyes = clamp(.5 - d / aa, 0., 1.) * face;
      cover *= max(bury, eyes);
      let r = reflect(rd, wn);
      let fres = .04 + .96 * pow(1. - max(dot(wn, -rd), 0.), 5.);
      let kd = max(dot(wn, sun), 0.);
      let half3 = normalize(sun - rd);
      var resin = body * (kd * 2.15 + .4);
      resin = mix(resin, vec3f(1.9, 1.93, 2.0) * (.8 + kd * .5), eyes);
      resin += studio(r) * fres * 1.25 + pow(max(dot(wn, half3), 0.), 260.) * 2.2;
      resin *= mix(mix(.45, 1., smoothstep(-.04, s * .7, wp.z - relief(wp.xy))), 1., eyes);
      c = mix(c, resin, cover);
    }
  }

  c = film(c);
  let edge = length(ndc * vec2f(.72, .8));
  c *= 1. - .32 * smoothstep(.55, 1.35, edge);
  c += (textureLoad(t3, vec2i(v.at.xy) & vec2i(511), 0).a - .5) / 255.;
  return vec4f(c * view.fade, 1.);
}

// ---- what is in the air ----

struct Air {
  eye: vec3f, height: f32,
  right: vec3f, time: f32,
  up: vec3f, form: f32,
  ahead: vec3f, burst: f32,
  lens: vec4f,             // tan half fov x y, shift x y
  centre: vec3f, light: f32,
  sun: vec3f, width: f32,
}
@group(0) @binding(0) var<uniform> air: Air;
struct Speck {
  @builtin(position) at: vec4f,
  @location(0) tone: vec4f,
  @location(1) in: vec2f,
}
// A square around a point of the world, `size` pixels wide: what WebGL has as a point.
fn speck(v: vec3f, depth: f32, size: f32, corner: u32, tone: vec4f) -> Speck {
  let c = vec2f(f32(corner & 1u), f32(corner >> 1u)) * 2. - 1.;
  let at = vec2f(dot(v, air.right) / depth / air.lens.x + air.lens.z, dot(v, air.up) / depth / air.lens.y + air.lens.w);
  let to = at + c * size / vec2f(air.width, air.height);
  return Speck(vec4f(to.x, -to.y, 0., 1.), tone, c);
}
const NOWHERE = Speck(vec4f(2., 2., 2., 1.), vec4f(0.), vec2f(0.));

@vertex fn dust_v(@builtin(vertex_index) i: u32, @location(0) at: vec3f, @location(1) look: vec2f) -> Speck {
  let v = at - air.eye;
  let depth = dot(v, air.ahead);
  if depth < .05 { return NOWHERE; }
  return speck(v, depth, clamp(look.x * air.height / (air.lens.y * max(depth, .05)), 1., 64.), i, vec4f(0., 0., 0., look.y));
}
@fragment fn dust_f(v: Speck) -> @location(0) vec4f {
  let a = v.tone.a * (1. - smoothstep(.15, 1., length(v.in)));
  return vec4f(vec3f(.22, .4, 1.) * a, a);
}

// Pigment that leaves the tray: grains lift off the figure in the powder, turn through a breathing sphere and a knot,
// and close up into a cube, which bursts when Klein appears in its place. Every grain's place follows from its number
// and the time, so there is nothing to simulate and nothing to stutter.
const TAU = 6.2831853;
fn seeds(n: u32) -> vec4f {
  var v = n * vec4u(1597334673u, 3812015801u, 2798796415u, 1979697957u) + vec4u(1u, 7u, 13u, 29u);
  v ^= v >> vec4u(15u); v *= 2246822519u; v ^= v >> vec4u(13u); v *= 3266489917u; v ^= v >> vec4u(16u);
  return vec4f(v) / 4294967295.;
}
fn spin(a: f32, b: f32) -> mat3x3f {
  let c = cos(a); let s = sin(a); let d = cos(b); let e = sin(b);
  return mat3x3f(c, s, 0., -s, c, 0., 0., 0., 1.) * mat3x3f(1., 0., 0., 0., d, e, 0., -e, d);
}
fn knot(u: f32) -> vec3f { return vec3f((2. + cos(3. * u)) * cos(2. * u), (2. + cos(3. * u)) * sin(2. * u), 1.25 * sin(3. * u)) * .4; }
@vertex fn grains_v(@builtin(vertex_index) corner: u32, @builtin(instance_index) id: u32) -> Speck {
  let a = seeds(id); let b = seeds(id + 500000u);
  let phi = a.x * TAU; let c = a.y * 2. - 1.; let s = sqrt(1. - c * c);
  let dir = vec3f(cos(phi) * s, sin(phi) * s, c);

  let away = sqrt(a.z) * 3.1;
  let floor_at = vec3f(cos(phi) * away, sin(phi) * away, .06 - air.centre.z);
  // Bands of the sphere run against each other, like a figure on a round plate.
  let swell = sin(phi * 5. + air.time * 1.1) * sin(acos(c) * 6. - air.time * 1.7);
  let ball = dir * (.98 + .24 * swell * abs(swell));
  let u = a.x * TAU;
  let on = knot(u); let along = normalize(knot(u + .01) - on); let side = normalize(cross(along, vec3f(.13, .2, 1.)));
  let strand = floor(a.y * 6.) / 6. * TAU + u * 7. + air.time * .8;
  let rope = on + (side * cos(strand) + cross(along, side) * sin(strand)) * (.2 + .035 * (a.z - .5));
  let cubed = dir / pow(dot(pow(abs(dir), vec3f(8.)), vec3f(1.)), .125) * .52;

  let f = clamp(air.form - a.w * .45, 0., 3.);
  // Each shape is held for a while before the next.
  var k = clamp((f - min(floor(f), 2.) - .1) / .66, 0., 1.); k = k * k * k * (k * (k * 6. - 15.) + 10.);
  let turn = spin(air.time * .55, .35 * sin(air.time * .4));
  var shape = turn * ball; var normal = turn * dir;
  var p: vec3f;
  if f < 1. {
    // They wind up out of the powder rather than straight across.
    let w = (1. - k) * k * 5.;
    p = mix(floor_at, shape, k);
    p = vec3f(mat2x2f(cos(w), sin(w), -sin(w), cos(w)) * p.xy, p.z);
  } else {
    var next = turn * rope; var nn = turn * normalize(rope - on);
    if f >= 2. { shape = next; normal = nn; next = cubed; nn = dir; }
    p = mix(shape, next, k); normal = normalize(mix(normal, nn, k) + 1e-4);
  }
  // In between two forms they stray along slow currents.
  p += sin(p.yzx * 3.1 + air.time * vec3f(.9, 1.2, .8) + b.xyz * 1.5) * .16 * sin(k * 3.14159);

  var alpha = smoothstep(0., .12, f) * mix(.55, 1., b.x);
  if air.burst >= 0. {
    let fly = normalize(p + (b.xyz - .5) * .9) * (.8 + 5.5 * b.w * b.w);
    p += fly * (1. - exp(-2.4 * air.burst)) / 1.5;
    p.z -= air.burst * air.burst * (.25 + b.y * .8);
    alpha *= exp(-air.burst * (1. + b.z * 1.6)) * step(-air.centre.z, p.z);
  }
  let v = p + air.centre - air.eye;
  let depth = dot(v, air.ahead);
  if depth < .1 || alpha < .004 { return NOWHERE; }
  let size = clamp((.006 + .011 * b.y * b.y) * air.height / (air.lens.y * depth), 1.2, 16.);
  let lit = max(dot(normal, normalize(air.sun)), 0.); let rim = pow(1. - abs(dot(normal, normalize(v))), 3.);
  var tone = mix(vec3f(.02, .06, .5), vec3f(.16, .34, 1.), lit) + vec3f(.55, .7, 1.) * (pow(lit, 6.) * .7 + rim * .35);
  tone += vec3f(1., .95, .9) * step(.985, b.x) * .7 + vec3f(.7, .85, 1.) * max(air.form - 2.9, 0.) * select(.35, 1., air.burst < 0.);
  return speck(v, depth, size, corner, vec4f(tone * air.light, alpha));
}
@fragment fn grains_f(v: Speck) -> @location(0) vec4f {
  let a = v.tone.a * (1. - smoothstep(.4, 1., length(v.in)));
  return vec4f(v.tone.rgb * a, a * .8);
}

// ---- light in the air, laid over the finished picture ----

struct Glow {
  amount: vec4f, // bloom, rays, beams, flash
  point: vec2f,
  by: vec2f,
  least: f32, time: f32, aspect: f32,
}
@group(0) @binding(0) var<uniform> glow: Glow;
fn hash(at: vec2f) -> f32 { return fract(sin(dot(at, vec2f(12.99, 78.23))) * 43758.5); }

@fragment fn copy_f(v: Screen) -> @location(0) vec4f { return textureSampleLevel(t0, clamped, v.uv, 0.); }
@fragment fn blur_f(v: Screen) -> @location(0) vec4f {
  var sum = vec3f(0.); var all = 0.;
  for (var i = -6; i <= 6; i++) {
    let w = exp(-f32(i * i) / 14.);
    let c = textureSampleLevel(t0, clamped, v.uv + glow.by * f32(i), 0.).rgb;
    // Judged by white rather than by blue, which the whole tray is.
    sum += c * smoothstep(glow.least, glow.least + .45, max(c.r, c.g) + .0001) * w;
    all += w;
  }
  return vec4f(sum / all, 1.);
}
@fragment fn rays_f(v: Screen) -> @location(0) vec4f {
  let d = (glow.point - v.uv) / 40. * .92; var p = v.uv + d * hash(v.at.xy);
  var sum = vec3f(0.); var w = 1.;
  for (var i = 0; i < 40; i++) { sum += textureSampleLevel(t0, clamped, p, 0.).rgb * w; w *= .955; p += d; }
  return vec4f(sum / 14., 1.);
}
@fragment fn join_f(v: Screen) -> @location(0) vec4f {
  var c = textureSampleLevel(t0, clamped, v.uv, 0.).rgb * glow.amount.x + textureSampleLevel(t1, clamped, v.uv, 0.).rgb * glow.amount.y;
  let d = (v.uv - vec2f(-.12, 1.25)) * vec2f(glow.aspect, 1.);
  let a = atan2(d.y, d.x) * 9.;
  let beam = .5 + .5 * sin(a * 1.7 + glow.time * .11) * sin(a * 3.1 - glow.time * .17 + 1.) + .3 * sin(a * 7.3 + glow.time * .23);
  c += vec3f(.2, .36, 1.) * max(beam, 0.) * exp(-length(d) * .95) * glow.amount.z;
  let near = length((v.uv - glow.point) * vec2f(glow.aspect, 1.));
  c += (vec3f(.75, .86, 1.) * exp(-near * near * 7.) + vec3f(.2, .36, 1.) * exp(-near * 1.4)) * glow.amount.w;
  // A little noise, or the wide gradients band.
  c += (hash(v.at.xy) - .5) / 255.;
  return vec4f(max(c, vec3f(0.)), 1.);
}
