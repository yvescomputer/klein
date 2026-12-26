import type { Bed } from "../../../../marketing/site/pigment/bed.js";
import { createProgram } from "./pigment-program.js";

/**
 * Pigment that leaves the tray: grains lift off the figure in the powder, turn
 * through a breathing sphere and a knot, and close up into a cube, which bursts
 * when Klein appears in its place. Every grain's place follows from its number
 * and the time, so there is nothing to simulate and nothing to stutter.
 */
const COUNT = 90_000;

const VERTEX = `
uniform vec3 uEye, uRight, uUp, uAhead, uCentre, uSun;
uniform vec4 uLens; // tan half fov x y, shift x y
uniform float uHeight, uTime, uForm, uBurst, uLight;
out vec4 vTone;
const float TAU = 6.2831853;
vec4 seeds(uint n) {
  uvec4 v = n * uvec4(1597334673u, 3812015801u, 2798796415u, 1979697957u) + uvec4(1u, 7u, 13u, 29u);
  v ^= v >> 15; v *= 2246822519u; v ^= v >> 13; v *= 3266489917u; v ^= v >> 16;
  return vec4(v) / 4294967295.;
}
mat3 spin(float a, float b) {
  float c = cos(a), s = sin(a), d = cos(b), e = sin(b);
  return mat3(c, s, 0., -s, c, 0., 0., 0., 1.) * mat3(1., 0., 0., 0., d, e, 0., -e, d);
}
vec3 knot(float u) { return vec3((2. + cos(3. * u)) * cos(2. * u), (2. + cos(3. * u)) * sin(2. * u), 1.25 * sin(3. * u)) * .4; }
void main() {
  vec4 a = seeds(uint(gl_VertexID)), b = seeds(uint(gl_VertexID) + 500000u);
  float phi = a.x * TAU, c = a.y * 2. - 1., s = sqrt(1. - c * c);
  vec3 dir = vec3(cos(phi) * s, sin(phi) * s, c);

  float away = sqrt(a.z) * 3.1;
  vec3 ground = vec3(cos(phi) * away, sin(phi) * away, .06 - uCentre.z);
  // Bands of the sphere run against each other, like a figure on a round plate.
  float swell = sin(phi * 5. + uTime * 1.1) * sin(acos(c) * 6. - uTime * 1.7);
  vec3 ball = dir * (.98 + .24 * swell * abs(swell));
  float u = a.x * TAU;
  vec3 on = knot(u), along = normalize(knot(u + .01) - on), side = normalize(cross(along, vec3(.13, .2, 1.)));
  float strand = floor(a.y * 6.) / 6. * TAU + u * 7. + uTime * .8;
  vec3 rope = on + (side * cos(strand) + cross(along, side) * sin(strand)) * (.2 + .035 * (a.z - .5));
  vec3 cubed = dir / pow(dot(pow(abs(dir), vec3(8.)), vec3(1.)), .125) * .52;

  float f = clamp(uForm - a.w * .45, 0., 3.);
  // Each shape is held for a while before the next.
  float k = clamp((f - min(floor(f), 2.) - .1) / .66, 0., 1.); k = k * k * k * (k * (k * 6. - 15.) + 10.);
  mat3 turn = spin(uTime * .55, .35 * sin(uTime * .4));
  vec3 shape = turn * ball, normal = turn * dir;
  vec3 p;
  if (f < 1.) {
    // They wind up out of the powder rather than straight across.
    float w = (1. - k) * k * 5.;
    p = mix(ground, shape, k);
    p.xy = mat2(cos(w), sin(w), -sin(w), cos(w)) * p.xy;
  } else {
    vec3 next = turn * rope, nn = turn * normalize(rope - on);
    if (f >= 2.) { shape = next; normal = nn; next = cubed; nn = dir; }
    p = mix(shape, next, k); normal = normalize(mix(normal, nn, k) + 1e-4);
  }
  // In between two forms they stray along slow currents.
  p += sin(p.yzx * 3.1 + uTime * vec3(.9, 1.2, .8) + b.xyz * 1.5) * .16 * sin(k * 3.14159);

  float alpha = smoothstep(0., .12, f) * mix(.55, 1., b.x);
  if (uBurst >= 0.) {
    vec3 fly = normalize(p + (b.xyz - .5) * .9) * (.8 + 5.5 * b.w * b.w);
    p += fly * (1. - exp(-2.4 * uBurst)) / 1.5;
    p.z -= uBurst * uBurst * (.25 + b.y * .8);
    alpha *= exp(-uBurst * (1. + b.z * 1.6)) * step(-uCentre.z, p.z);
  }
  vec3 v = p + uCentre - uEye;
  float depth = dot(v, uAhead);
  gl_Position = depth < .1 || alpha < .004 ? vec4(2., 2., 2., 1.) : vec4(dot(v, uRight) / depth / uLens.x + uLens.z, dot(v, uUp) / depth / uLens.y + uLens.w, 0., 1.);
  gl_PointSize = clamp((.006 + .011 * b.y * b.y) * uHeight / (uLens.y * depth), 1.2, 16.);
  float lit = max(dot(normal, normalize(uSun)), 0.), rim = pow(1. - abs(dot(normal, normalize(v))), 3.);
  vec3 tone = mix(vec3(.02, .06, .5), vec3(.16, .34, 1.), lit) + vec3(.55, .7, 1.) * (pow(lit, 6.) * .7 + rim * .35);
  tone += vec3(1., .95, .9) * step(.985, b.x) * .7 + vec3(.7, .85, 1.) * max(uForm - 2.9, 0.) * (uBurst < 0. ? 1. : .35);
  vTone = vec4(tone * uLight, alpha);
}`;
const FRAGMENT = `
precision mediump float;
in vec4 vTone;
out vec4 o;
void main() {
  float a = vTone.a * smoothstep(1., .4, length(gl_PointCoord * 2. - 1.));
  o = vec4(vTone.rgb * a, a * .8);
}`;

export interface Grains {
  /** `form`: 0 on the ground, 1 sphere, 2 knot, 3 cube. `burst`: seconds since it burst, or below 0. */
  draw(state: { centre: number[]; time: number; form: number; burst: number; light: number; sun: number[] }): void;
}

export function createGrains(bed: Bed): Grains | null {
  const { gl } = bed;
  const built = createProgram(gl, VERTEX, FRAGMENT);
  if (built === null) return null;
  const { program, at } = built;
  const nothing = gl.createVertexArray();
  return {
    draw({ centre, time, form, burst, light, sun }) {
      const { eye, basis } = bed.cam;
      gl.useProgram(program);
      gl.bindVertexArray(nothing);
      gl.uniform3fv(at("uEye"), eye);
      gl.uniform3fv(at("uRight"), basis.r);
      gl.uniform3fv(at("uUp"), basis.u);
      gl.uniform3fv(at("uAhead"), basis.f);
      gl.uniform3fv(at("uCentre"), centre);
      gl.uniform3fv(at("uSun"), sun);
      gl.uniform4f(at("uLens"), basis.tx, basis.ty, basis.sx, basis.sy);
      gl.uniform1f(at("uHeight"), gl.drawingBufferHeight);
      gl.uniform1f(at("uTime"), time);
      gl.uniform1f(at("uForm"), form);
      gl.uniform1f(at("uBurst"), burst);
      gl.uniform1f(at("uLight"), light);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.POINTS, 0, COUNT);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    },
  };
}
