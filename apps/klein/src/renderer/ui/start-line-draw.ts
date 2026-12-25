// The line of light behind a new chat: where it is at a moment, and the shader
// that draws it. `start-line.tsx` puts it on the page.

/** 0 to 1. */
export type Rgb = readonly [number, number, number];

/** One crossing. Lengths are in window heights from the middle; angles in radians. */
interface Pass {
  /** The way the light runs along the curve: 1 is left to right. */
  way: 1 | -1;
  angle: readonly [number, number];
  /** How far the curve sits from the middle, across its own direction. */
  offset: readonly [number, number];
  /** How deep the curve bows. */
  bend: readonly [number, number];
}

const PASSES: readonly Pass[] = [
  { way: 1, angle: [0.38, 0.12], offset: [-0.4, 0.04], bend: [0.5, 0.3] },
  { way: -1, angle: [-0.24, -0.5], offset: [0.36, 0.02], bend: [-0.3, -0.52] },
  { way: 1, angle: [-0.36, -0.08], offset: [0.4, 0.1], bend: [-0.46, -0.28] },
  { way: -1, angle: [0.2, 0.5], offset: [-0.34, 0.06], bend: [0.3, 0.5] },
];

/** Seconds a crossing takes, and the dark between two. */
export const PASS_S = 12;
export const REST_S = 1.5;

export interface Pose {
  angle: number;
  offset: number;
  bend: number;
  /** A slow swell on top of the bow, so the curve is never a plain arc. */
  swell: number;
  way: number;
  /** Where the front of the light is along the curve, in half-lengths: -1 and 1 are past the window's edges. */
  head: number;
  /** How long the light trails: stretched while it is quick, gathered while it lingers. */
  tail: number;
  level: number;
}

const mix = (a: number, b: number, by: number) => a + (b - a) * by;
const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** In quickly, slow through the middle, away again: -1 to 1 over 0 to 1. */
export function travel(u: number): number {
  const v = 2 * u - 1;
  return 0.3 * v + 0.7 * v ** 3;
}

/** Where everything is `seconds` after the page opened. */
export function poseAt(seconds: number): Pose {
  const cycle = PASS_S + REST_S;
  const count = Math.floor(seconds / cycle);
  const pass = PASSES[count % PASSES.length]!;
  const u = Math.min(1, (seconds - count * cycle) / PASS_S);
  const along = travel(u);
  const drift = smooth(u);
  const speed = 0.3 + 2.1 * (2 * u - 1) ** 2;
  return {
    angle: mix(...pass.angle, drift),
    offset: mix(...pass.offset, drift),
    bend: mix(...pass.bend, drift),
    swell: seconds * 0.23,
    way: pass.way,
    head: along,
    tail: 0.55 + 0.32 * speed,
    level: smooth(u / 0.05) * smooth((1 - u) / 0.12),
  };
}

const VERTEX = `attribute vec2 at; void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `
precision highp float;
uniform vec2 size;
uniform vec4 curve; // angle, offset, bend, swell
uniform vec4 light; // way, head, tail, level
uniform vec3 ink, tint;
uniform vec2 strength; // line, glow

float grain(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * size) / size.y;
  float s = sin(curve.x), c = cos(curve.x);
  p = vec2(c * p.x + s * p.y, c * p.y - s * p.x);

  // How far this point is from the curve, and on which side of it.
  float wave = 2.1 * p.x + curve.w, wave2 = 3.7 * p.x - 1.6 * curve.w;
  float y = curve.y + curve.z * p.x * p.x + 0.085 * sin(wave) + 0.022 * sin(wave2);
  float slope = 2.0 * curve.z * p.x + 0.1785 * cos(wave) + 0.0814 * cos(wave2);
  float d = (p.y - y) / sqrt(1.0 + slope * slope);

  // Along the way the light runs: a soft front, a long tail.
  float reach = 0.5 * size.x / size.y + 0.2;
  float x = light.x * p.x - light.y * reach - max(light.y, 0.0) * light.z;
  float front = 1.0 - smoothstep(-0.12, 0.3, x);
  float behind = min(x, 0.0) / light.z;
  float body = front * exp(-behind * behind);

  // In focus just behind the front, further out of it the further away.
  float off = x + 0.18;
  float blur = 0.0012 + 0.05 * off * off / (0.14 + abs(off));
  float line = exp(-d * d / (blur * blur)) * pow(0.0012 / blur, 0.5);

  // Light spills to the inside of the bow, and barely over the other edge.
  float inside = d * (curve.z >= 0.0 ? 1.0 : -1.0);
  float wide = inside > 0.0 ? 0.16 : 0.012 + blur;
  float glow = exp(-abs(d) / wide);

  float a = light.w * body;
  float core = a * strength.x * line;
  float haze = a * strength.y * glow;
  float alpha = core + haze * (1.0 - core);
  vec3 color = mix(tint, ink, clamp(core / max(alpha, 1e-4), 0.0, 1.0));
  // A step of noise, so eight bits of black to grey don't show as rings.
  float noise = (grain(gl_FragCoord.xy) + grain(gl_FragCoord.xy + 71.7) - 1.0) / 255.0;
  noise *= smoothstep(0.0, 0.012, alpha);
  float shown = clamp(alpha + noise, 0.0, 1.0);
  gl_FragColor = vec4(clamp(color * alpha + noise, 0.0, shown), shown);
}`;

export interface LineLook { ink: Rgb; tint: Rgb; line: number; glow: number }

export interface Line {
  draw(pose: Pose, look: LineLook): void;
  dispose(): void;
}

/** Undefined where there is no WebGL; the page is complete without the line. */
export function createLine(canvas: HTMLCanvasElement): Line | undefined {
  const gl = canvas.getContext("webgl", { antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (gl === null) return undefined;
  const program = gl.createProgram()!;
  for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "at");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const size = at("size"), curve = at("curve"), light = at("light"), ink = at("ink"), tint = at("tint"), strength = at("strength");
  return {
    draw(pose, look) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, canvas.width, canvas.height);
      gl.uniform4f(curve, pose.angle, pose.offset, pose.bend, pose.swell);
      gl.uniform4f(light, pose.way, pose.head, pose.tail, pose.level);
      gl.uniform3f(ink, ...look.ink);
      gl.uniform3f(tint, ...look.tint);
      gl.uniform2f(strength, look.line, look.glow);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
