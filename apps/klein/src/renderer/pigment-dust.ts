import type { Bed } from "../../../../marketing/site/pigment/bed.js";

/** Pigment in the air: thrown up where Klein lands and where it ploughs. */
const MOST = 1400;
const STRIDE = 5; // x y z size alpha

const VERTEX = `#version 300 es
layout(location = 0) in vec3 aAt;
layout(location = 1) in vec2 aLook;
uniform vec3 uEye, uRight, uUp, uAhead;
uniform vec4 uLens; // tan half fov x y, shift x y
uniform float uHeight;
out float vAlpha;
void main() {
  vec3 v = aAt - uEye;
  float depth = dot(v, uAhead);
  gl_Position = depth < .05 ? vec4(2., 2., 2., 1.) : vec4(dot(v, uRight) / depth / uLens.x + uLens.z, dot(v, uUp) / depth / uLens.y + uLens.w, 0., 1.);
  gl_PointSize = clamp(aLook.x * uHeight / (uLens.y * max(depth, .05)), 1., 64.);
  vAlpha = aLook.y;
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
in float vAlpha;
out vec4 o;
void main() {
  float d = length(gl_PointCoord * 2. - 1.);
  float a = vAlpha * smoothstep(1., .15, d);
  o = vec4(vec3(.22, .4, 1.) * a, a);
}`;

export interface Dust {
  /** Throws `count` grains up from a point; `force` is how fast they leave it. */
  puff(x: number, y: number, count: number, force: number): void;
  /** Moves and draws the grains over the last frame. False once the air is clear. */
  draw(dt: number, light: number): boolean;
}

export function createDust(bed: Bed): Dust | null {
  const { gl } = bed;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (shader === null) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  const at = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = { eye: at("uEye"), right: at("uRight"), up: at("uUp"), ahead: at("uAhead"), lens: at("uLens"), height: at("uHeight") };
  const vertices = gl.createVertexArray();
  const buffer = gl.createBuffer();
  const data = new Float32Array(MOST * STRIDE);
  gl.bindVertexArray(vertices);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE * 4, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE * 4, 12);
  gl.bindVertexArray(null);

  let grains: { x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; age: number; life: number }[] = [];
  return {
    puff(x, y, count, force) {
      for (let i = 0; i < count && grains.length < MOST; i++) {
        const angle = Math.random() * Math.PI * 2;
        const out = (0.25 + Math.random()) * force;
        // Most of it is grit that falls straight back; a little hangs in the light.
        const fine = Math.random() < 0.3;
        grains.push({
          x: x + Math.cos(angle) * 0.2, y: y + Math.sin(angle) * 0.2, z: 0.02,
          vx: Math.cos(angle) * out, vy: Math.sin(angle) * out, vz: (0.4 + Math.random() * 1.3) * force,
          size: fine ? 0.04 + Math.random() * 0.09 : 0.005 + Math.random() * 0.012,
          age: 0, life: fine ? 1.2 + Math.random() * 1.6 : 0.5 + Math.random() * 0.7,
        });
      }
    },
    draw(dt, light) {
      if (grains.length === 0) return false;
      grains = grains.filter((grain) => (grain.age += dt) < grain.life);
      grains.forEach((grain, i) => {
        const fine = grain.size > 0.03;
        const drag = Math.exp(-dt * (fine ? 3.4 : 1));
        grain.vx *= drag;
        grain.vy *= drag;
        grain.vz = grain.vz * drag - dt * (fine ? 0.12 : 4.2);
        grain.x += grain.vx * dt;
        grain.y += grain.vy * dt;
        grain.z = Math.max(0, grain.z + grain.vz * dt);
        const left = 1 - grain.age / grain.life;
        data.set([grain.x, grain.y, grain.z, grain.size * (fine ? 2 - left : 1), left * light * (fine ? 0.2 : 1)], i * STRIDE);
      });
      const { eye, basis } = bed.cam;
      gl.useProgram(program);
      gl.bindVertexArray(vertices);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, grains.length * STRIDE);
      gl.uniform3fv(uniforms.eye, eye);
      gl.uniform3fv(uniforms.right, basis.r);
      gl.uniform3fv(uniforms.up, basis.u);
      gl.uniform3fv(uniforms.ahead, basis.f);
      gl.uniform4f(uniforms.lens, basis.tx, basis.ty, basis.sx, basis.sy);
      gl.uniform1f(uniforms.height, gl.drawingBufferHeight);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.POINTS, 0, grains.length);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      return grains.length > 0;
    },
  };
}
