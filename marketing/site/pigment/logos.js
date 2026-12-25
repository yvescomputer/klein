// Turns logo artwork into relief: a signed distance field gives the pigment
// its slope, the artwork its colour.

const SIZE = 256;
const GLYPH = 0.76; // share of the slot the artwork fills
const FAR = 1e20;

function edt1d(f, d, v, z, n) {
  v[0] = 0; z[0] = -FAR; z[1] = FAR;
  for (let q = 1, k = 0; q < n; q++) {
    let s;
    do {
      const r = v[k];
      s = (f[q] - f[r] + q * q - r * r) / (q - r) / 2;
    } while (s <= z[k] && --k > -1);
    k++;
    v[k] = q; z[k] = s; z[k + 1] = FAR;
  }
  for (let q = 0, k = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    d[q] = f[r] + (q - r) * (q - r);
  }
}

function edt(grid, n) {
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1), v = new Uint16Array(n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) f[y] = grid[y * n + x];
    edt1d(f, d, v, z, n);
    for (let y = 0; y < n; y++) grid[y * n + x] = d[y];
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) f[x] = grid[y * n + x];
    edt1d(f, d, v, z, n);
    for (let x = 0; x < n; x++) grid[y * n + x] = d[x];
  }
}

const half = new Float32Array(1), bits = new Uint32Array(half.buffer);
function toHalf(v) {
  half[0] = v;
  const b = bits[0], e = ((b >> 23) & 255) - 112;
  return ((b >> 16) & 0x8000) | (e <= 0 ? 0 : (e << 10) | ((b >> 13) & 1023));
}

/** Distance to the edge as a share of half the slot; positive inside. */
export function distances(alpha) {
  const out = new Float64Array(SIZE * SIZE), inn = new Float64Array(SIZE * SIZE);
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i] / 255;
    const o = Math.max(0, 0.5 - a), n = Math.max(0, a - 0.5);
    out[i] = a >= 1 ? 0 : a <= 0 ? FAR : o * o;
    inn[i] = a >= 1 ? FAR : a <= 0 ? 0 : n * n;
  }
  edt(out, SIZE); edt(inn, SIZE);
  const sdf = new Uint16Array(SIZE * SIZE);
  for (let i = 0; i < sdf.length; i++) sdf[i] = toHalf((Math.sqrt(inn[i]) - Math.sqrt(out[i])) / (SIZE / 2));
  return sdf;
}

/**
 * `mark` is { d, rule, fill, paint }: an SVG path on a 24 grid plus either one
 * colour or a function that paints the slot.
 */
export function press(mark) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  const k = (SIZE * GLYPH) / 24, o = (SIZE * (1 - GLYPH)) / 2;
  c.setTransform(k, 0, 0, k, o, o);
  c.fill(new Path2D(mark.d), mark.rule ?? "nonzero");
  const rgba = c.getImageData(0, 0, SIZE, SIZE).data;
  const alpha = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
  c.fillStyle = mark.fill;
  c.fillRect(-24, -24, 72, 72);
  mark.paint?.(c);
  return { sdf: distances(alpha), tint: new Uint8Array(c.getImageData(0, 0, SIZE, SIZE).data.buffer) };
}
export { SIZE };
