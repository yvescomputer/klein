import { COMPOSE_F, LIGHT_F, LOGOS, PATH_F, PATH_V, QUAD, TILES, TOUCH_F, VIEW_F } from "./shaders.js";
import { SIZE, press } from "./logos.js";

const REACH = 0.44;
const KLEIN = [0.0016, 0.0145, 0.43]; // linear light

function noise(n = 512) {
  // R soft undulation, G crumbs, B fine slopes, A white. Tiles seamlessly.
  let seed = 1960;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const out = new Uint8Array(n * n * 4);
  const soft = new Float32Array(n * n);
  let total = 0;
  for (const [cells, amp] of [[4, 1], [8, 0.55], [16, 0.3], [32, 0.17], [64, 0.09]]) {
    const g = Float32Array.from({ length: cells * cells }, rnd);
    const s = cells / n;
    total += amp;
    for (let y = 0; y < n; y++) {
      const gy = y * s, y0 = gy | 0, fy = gy - y0, wy = fy * fy * (3 - 2 * fy), r0 = y0 * cells, r1 = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < n; x++) {
        const gx = x * s, x0 = gx | 0, fx = gx - x0, wx = fx * fx * (3 - 2 * fx), x1 = (x0 + 1) % cells;
        const a = g[r0 + x0] + (g[r0 + x1] - g[r0 + x0]) * wx, b = g[r1 + x0] + (g[r1 + x1] - g[r1 + x0]) * wx;
        soft[y * n + x] += amp * (a + (b - a) * wy);
      }
    }
  }
  const crumbs = new Float32Array(n * n);
  for (let i = 0; i < 5200; i++) {
    const cx = rnd() * n, cy = rnd() * n, r = 1.3 + 6.5 * rnd() ** 5, squash = 0.75 + rnd() * 0.5;
    const e = Math.ceil(r * 1.4);
    for (let y = -e; y <= e; y++) for (let x = -e; x <= e; x++) {
      const px = Math.floor(cx + x), py = Math.floor(cy + y);
      const q = (((px + 0.5 - cx) * squash) ** 2 + ((py + 0.5 - cy) / squash) ** 2) / (r * r);
      if (q >= 1) continue;
      const j = ((py + n) % n) * n + ((px + n) % n);
      crumbs[j] = Math.max(crumbs[j], (Math.sqrt(1 - q) * Math.min(1, 0.25 + r / 6)));
    }
  }
  const white = Float32Array.from({ length: n * n }, rnd);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x, r = y * n, d = ((y + 1) % n) * n, u = ((y + n - 1) % n) * n, xr = (x + 1) % n, xl = (x + n - 1) % n;
    out[i * 4] = Math.max(0, Math.min(255, ((soft[i] / total - 0.5) * 1.7 + 0.5) * 255));
    out[i * 4 + 1] = crumbs[i] * 255;
    out[i * 4 + 2] = ((white[i] * 4 + (white[r + xr] + white[r + xl] + white[d + x] + white[u + x]) * 2 + white[d + xr] + white[d + xl] + white[u + xr] + white[u + xl]) / 16) * 255;
    out[i * 4 + 3] = white[i] * 255;
  }
  return out;
}

export function createBed(canvas, { marks, segments, small = false }) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false, powerPreference: "high-performance", failIfMajorPerformanceCaveat: true });
  if (!gl) return null;
  if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return null;

  const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const program = (vs, fs) => {
    const p = gl.createProgram(), v = shader(gl.VERTEX_SHADER, vs), f = shader(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
    return { p, v, f, at: {} };
  };
  const programs = {
    path: program(PATH_V, PATH_F), touch: program(QUAD, TOUCH_F), compose: program(QUAD, COMPOSE_F),
    light: program(QUAD, LIGHT_F), view: program(QUAD, VIEW_F),
  };
  for (const [name, g] of Object.entries(programs)) {
    if (!gl.getProgramParameter(g.p, gl.LINK_STATUS)) {
      if (!gl.isContextLost()) console.error(name, gl.getProgramInfoLog(g.p), gl.getShaderInfoLog(g.v), gl.getShaderInfoLog(g.f));
      return null;
    }
  }
  let now;
  const use = (g) => { now = g; gl.useProgram(g.p); };
  const loc = (n) => (n in now.at ? now.at[n] : (now.at[n] = gl.getUniformLocation(now.p, n)));
  const set = (n, ...v) => gl[`uniform${v.length}f`](loc(n), ...v);
  const sampler = (n, unit, tex, target = gl.TEXTURE_2D) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); gl.uniform1i(loc(n), unit); };

  const texture = (w, h, internal, { wrap = gl.CLAMP_TO_EDGE, filter = gl.LINEAR } = {}) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, wrap], [gl.TEXTURE_WRAP_T, wrap]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const target = (textures, w, h, depth) => {
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    let r;
    if (depth) {
      r = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, r);
    }
    return { f, w, h, tex: textures, depth: r };
  };
  const into = (t) => { gl.bindFramebuffer(gl.FRAMEBUFFER, t?.f ?? null); gl.viewport(0, 0, t?.w ?? canvas.width, t?.h ?? canvas.height); };
  const quad = () => gl.drawArrays(gl.TRIANGLES, 0, 3);

  // Ground textures follow the camera; the touch layer stays put in the world and wraps.
  let GW, GH, ground, lit, path;
  const drop = (t) => { t.tex.forEach((x) => gl.deleteTexture(x)); gl.deleteFramebuffer(t.f); if (t.depth) gl.deleteRenderbuffer(t.depth); };
  /** Share of full detail to spend on the ground. */
  function detail(k) {
    const [w, h] = small ? [1024, 1152] : [1728, 1344], W = Math.round(w * k), H = Math.round(h * k);
    if (W === GW) return;
    if (ground) [ground, lit, path].forEach(drop);
    [GW, GH] = [W, H];
    ground = target([texture(W, H, gl.R16F), texture(W, H, gl.RGBA8)], W, H);
    lit = target([texture(W, H, gl.RGBA8)], W, H);
    path = target([texture(W, H, gl.RG16F)], W, H, true);
  }
  detail(1);
  const TN = small ? 768 : 1280, SPAN = small ? 12 : 16;
  const layer = () => target([texture(TN, TN, gl.RGBA16F, { wrap: gl.REPEAT })], TN, TN);
  let touch = layer(), spare = layer();
  for (const t of [touch, spare]) { into(t); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
  const snaps = [];

  const grit = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, grit);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise());
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);

  const stack = (internal) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, internal, SIZE, SIZE, marks.length);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    return t;
  };
  const shapes = stack(gl.R16F), tints = stack(gl.SRGB8_ALPHA8);
  marks.forEach((m, i) => {
    const { sdf, tint } = press(m);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, shapes);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, SIZE, SIZE, 1, gl.RED, gl.HALF_FLOAT, sdf);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tints);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, SIZE, SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, tint);
  });

  const empty = gl.createVertexArray();
  const ribbon = gl.createVertexArray();
  gl.bindVertexArray(ribbon);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(segments.flat()), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1);
  gl.vertexAttribDivisor(0, 1); gl.vertexAttribDivisor(1, 1);

  const cam = { eye: [0, 0, 1], lens: new Float32Array(9), px: 1, win: [0, 0, 1, 1] };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  function aim({ x, y, w, pitch = 0, yaw = 0, sx = 0, sy = 0 }) {
    const aspect = canvas.width / canvas.height;
    const ty = aspect > 1 ? 0.27 : 0.32, tx = ty * aspect;
    const dist = w / (2 * tx);
    const f = [Math.sin(yaw) * Math.sin(pitch), Math.cos(yaw) * Math.sin(pitch), -Math.cos(pitch)];
    const r = [Math.cos(yaw), -Math.sin(yaw), 0];
    const u = cross(r, f);
    cam.eye = [x - f[0] * dist, y - f[1] * dist, -f[2] * dist];
    const l = cam.lens;
    for (let i = 0; i < 3; i++) {
      l[i] = r[i] * tx; l[3 + i] = u[i] * ty;
      l[6 + i] = f[i] - r[i] * tx * sx - u[i] * ty * sy;
    }
    cam.px = (2 * ty) / canvas.height;
    cam.basis = { r, u, f, tx, ty, sx, sy };
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const [nx, ny] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) for (const z of [-0.35, 0.35]) {
      const [gx, gy] = ray(nx, ny, z);
      x0 = Math.min(x0, gx); x1 = Math.max(x1, gx); y0 = Math.min(y0, gy); y1 = Math.max(y1, gy);
    }
    const cell = Math.max((x1 - x0 + 0.5) / GW, (y1 - y0 + 0.5) / GH);
    const snap = (v) => Math.round(v / cell) * cell;
    cam.win = [snap((x0 + x1) / 2 - (cell * GW) / 2), snap((y0 + y1) / 2 - (cell * GH) / 2), cell * GW, cell * GH];
    cam.centre = [(x0 + x1) / 2, (y0 + y1) / 2];
  }
  /** Where a screen point (−1…1, y up) meets the plane at height z. */
  function ray(nx, ny, z = 0) {
    const l = cam.lens, d = [0, 1, 2].map((i) => l[i] * nx + l[3 + i] * ny + l[6 + i]);
    const t = (z - cam.eye[2]) / Math.min(d[2], -0.08);
    return [cam.eye[0] + d[0] * t, cam.eye[1] + d[1] * t];
  }
  /** World to screen, −1…1 with y up. */
  function project(x, y, z = 0) {
    const { r, u, f, tx, ty, sx, sy } = cam.basis;
    const v = [x - cam.eye[0], y - cam.eye[1], z - cam.eye[2]];
    const dot = (a) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
    const depth = dot(f);
    return [dot(r) / depth / tx + sx, dot(u) / depth / ty + sy];
  }

  let last = null;
  function pushTouch({ strokes = [], heal = 1, undo = null }) {
    gl.bindVertexArray(empty);
    const steps = strokes.length ? strokes : [null];
    for (const s of steps) {
      use(programs.touch);
      into(spare);
      sampler("uPrev", 0, touch.tex[0]);
      sampler("uSnap", 1, (undo ? snaps[undo.to] : touch).tex[0]);
      set("uSpan", SPAN); set("uTexel", SPAN / TN); set("uHeal", heal);
      set("uCentre", ...cam.centre); set("uLast", ...(last ?? cam.centre));
      set("uStroke", ...(s ? s.line : [0, 0, 0, 0]));
      set("uBrush", s?.radius ?? 1, s?.depth ?? 0, s ? 1 : 0);
      set("uUndo", undo?.x ?? 0, undo?.y ?? 0, undo?.r ?? 0, undo ? 1 : 0);
      quad();
      [touch, spare] = [spare, touch];
      last = [...cam.centre];
    }
  }
  /** Keep the ground as it is now under a number, like a checkpoint. */
  function snapshot(i) {
    snaps[i] ??= layer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, touch.f);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, snaps[i].f);
    gl.blitFramebuffer(0, 0, TN, TN, 0, 0, TN, TN, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  function draw({ head, tiles, logos, slab, rake, nest = [0, 0, 0], wave, shock, sun, pool = [-0.45, 0.45, 1], fade = 1 }) {
    const [wx, wy, ww, wh] = cam.win;
    // 1. thread
    into(path);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(REACH, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    let from = -1, to = -1;
    for (let i = 0; i < segments.length && segments[i][4] < head; i++) {
      const [x, y] = segments[i];
      if (x > wx - 0.6 && x < wx + ww + 0.6 && y > wy - 0.6 && y < wy + wh + 0.6) { if (from < 0) from = i; to = i; }
    }
    if (from >= 0) {
      use(programs.path);
      gl.bindVertexArray(ribbon);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, from * 24);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, from * 24 + 16);
      set("uWin", ...cam.win); set("uReach", REACH); set("uHead", head);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, to - from + 1);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(empty);

    // 2. ground
    use(programs.compose);
    into(ground);
    sampler("uPath", 0, path.tex[0]); sampler("uTouch", 1, touch.tex[0]); sampler("uNoise", 2, grit);
    sampler("uShape", 3, shapes, gl.TEXTURE_2D_ARRAY); sampler("uTint", 4, tints, gl.TEXTURE_2D_ARRAY);
    set("uWin", ...cam.win); set("uSpan", SPAN); set("uReach", REACH); set("uBase", ...KLEIN);
    const seen = logos.filter((l) => l.rise > 0.001 && l.x + l.half + 7 > wx && l.x - l.half - 7 < wx + ww && l.y + l.half + 7 > wy && l.y - l.half - 7 < wy + wh)
      .sort((a, b) => Math.abs(a.y - cam.centre[1]) - Math.abs(b.y - cam.centre[1])).slice(0, LOGOS);
    const A = new Float32Array(LOGOS * 4), B = new Float32Array(LOGOS * 4);
    seen.forEach((l, i) => { A.set([l.x, l.y, l.half, l.rise], i * 4); B.set([l.layer, l.exit != null ? head - l.exit : -1, l.colour ?? 1, l.high ?? 0.15], i * 4); });
    gl.uniform4fv(loc("uLogo[0]"), A); gl.uniform4fv(loc("uLogoB[0]"), B); gl.uniform1i(loc("uLogos"), seen.length);
    const T = new Float32Array(TILES * 4), M = new Float32Array(TILES * 9), F = new Float32Array(TILES * 4);
    tiles.forEach((t, i) => { T.set([t.x, t.y, t.z, t.size], i * 4); M.set(t.turn, i * 9); F.set([t.look?.[0] ?? 0, t.look?.[1] ?? 0, t.lid ?? 1, t.decal ?? -1], i * 4); });
    gl.uniform4fv(loc("uTile[0]"), T); gl.uniform1i(loc("uTiles"), tiles.length);
    set("uSlab", ...(slab ? [slab.x, slab.y, slab.w, slab.h] : [0, 0, 1, 1])); set("uSlabOn", slab?.on ?? 0);
    set("uNest", ...nest);
    set("uWave", ...(wave ? [wave.x, wave.y, wave.high, wave.reach] : [0, 0, 0, 1]));
    set("uFigure", ...(wave?.figure ?? [1, 2, 1, 2])); set("uStill", wave?.morph ?? 0, ...(wave?.still ?? [1, 1, 0]));
    set("uShock", ...(shock ? [shock.x, shock.y, shock.r, shock.high] : [0, 0, 0, 0]));
    set("uRake", ...(rake ? [rake.x, rake.y, rake.r, rake.on] : [0, 0, 1, 0]));
    quad();

    // 3. light
    use(programs.light);
    into(lit);
    sampler("uHeight", 0, ground.tex[0]);
    set("uWin", ...cam.win); set("uSun", ...sun);
    quad();

    // 4. view
    use(programs.view);
    into(null);
    sampler("uHeight", 0, ground.tex[0]); sampler("uColour", 1, ground.tex[1]); sampler("uLight", 2, lit.tex[0]); sampler("uNoise", 3, grit);
    sampler("uShape", 4, shapes, gl.TEXTURE_2D_ARRAY);
    set("uWin", ...cam.win); set("uSun", ...sun); set("uEye", ...cam.eye); set("uPixel", cam.px); set("uFade", fade); set("uPool", ...pool);
    gl.uniformMatrix3fv(loc("uLens"), false, cam.lens);
    gl.uniform4fv(loc("uTile[0]"), T); gl.uniformMatrix3fv(loc("uTurn[0]"), false, M); gl.uniform4fv(loc("uFace[0]"), F);
    gl.uniform1i(loc("uTiles"), tiles.length);
    quad();
  }

  return { gl, aim, draw, ray, project, pushTouch, snapshot, detail, cam };
}

/** Column-major turn: lean toward the viewer, then roll and heading. */
export function turn(lean, roll, spin) {
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(lean), Math.sin(lean), Math.cos(roll), Math.sin(roll), Math.cos(spin), Math.sin(spin)];
  // Rz * Ry * Rx
  return [cz * cy, sz * cy, -sy, cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx, cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx];
}
