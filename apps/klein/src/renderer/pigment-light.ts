import { createProgram } from "./pigment-program.js";

/** Light in the air, laid over the finished picture: bloom, rays from a point, and the lamp's own beams. */
const QUAD = `
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;
const HEAD = `
precision highp float;
in vec2 vUv;
uniform sampler2D uFrom;
out vec4 o;
`;
const BLUR = `${HEAD}
uniform vec2 uStep;
uniform float uFloor;
void main() {
  vec3 sum = vec3(0.); float all = 0.;
  for (int i = -6; i <= 6; i++) {
    float w = exp(-float(i * i) / 14.);
    vec3 c = texture(uFrom, vUv + uStep * float(i)).rgb;
    // Judged by white rather than by blue, which the whole tray is.
    sum += c * smoothstep(uFloor, uFloor + .45, max(c.r, c.g) + .0001) * w;
    all += w;
  }
  o = vec4(sum / all, 1.);
}`;
const RAYS = `${HEAD}
uniform vec2 uPoint;
void main() {
  vec2 d = (uPoint - vUv) / 40. * .92, p = vUv + d * fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5);
  vec3 sum = vec3(0.); float w = 1.;
  for (int i = 0; i < 40; i++) { sum += texture(uFrom, p).rgb * w; w *= .955; p += d; }
  o = vec4(sum / 14., 1.);
}`;
const JOIN = `${HEAD}
uniform sampler2D uRayed;
uniform vec4 uAmount; // bloom, rays, beams, flash
uniform vec2 uPoint;
uniform float uTime, uAspect;
void main() {
  vec3 c = texture(uFrom, vUv).rgb * uAmount.x + texture(uRayed, vUv).rgb * uAmount.y;
  vec2 d = (vUv - vec2(-.12, 1.25)) * vec2(uAspect, 1.);
  float a = atan(d.y, d.x) * 9.;
  float beam = .5 + .5 * sin(a * 1.7 + uTime * .11) * sin(a * 3.1 - uTime * .17 + 1.) + .3 * sin(a * 7.3 + uTime * .23);
  c += vec3(.2, .36, 1.) * max(beam, 0.) * exp(-length(d) * .95) * uAmount.z;
  float near = length((vUv - uPoint) * vec2(uAspect, 1.));
  c += (vec3(.75, .86, 1.) * exp(-near * near * 7.) + vec3(.2, .36, 1.) * exp(-near * 1.4)) * uAmount.w;
  // A little noise, or the wide gradients band.
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) - .5) / 255.;
  o = vec4(max(c, 0.), 1.);
}`;

export interface Light {
  resize(): void;
  /** `point` is on screen, 0…1 with y up. */
  draw(amount: { bloom: number; rays: number; beams: number; flash: number }, point: [number, number], time: number): void;
}

export function createLight(gl: WebGL2RenderingContext): Light | null {
  const blur = createProgram(gl, QUAD, BLUR);
  const rays = createProgram(gl, QUAD, RAYS);
  const join = createProgram(gl, QUAD, JOIN);
  if (blur === null || rays === null || join === null) return null;
  const nothing = gl.createVertexArray();
  let width = 0;
  let height = 0;
  let layers: { texture: WebGLTexture; frame: WebGLFramebuffer }[] = [];
  const resize = () => {
    const w = Math.max(1, gl.drawingBufferWidth >> 2);
    const h = Math.max(1, gl.drawingBufferHeight >> 2);
    if (w === width && h === height) return;
    [width, height] = [w, h];
    for (const layer of layers) {
      gl.deleteTexture(layer.texture);
      gl.deleteFramebuffer(layer.frame);
    }
    layers = [0, 1, 2].map(() => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) {
        gl.texParameteri(gl.TEXTURE_2D, key, value);
      }
      const frame = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, frame };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  return {
    resize,
    draw(amount, point, time) {
      resize();
      const [picture, spare, rayed] = layers as [typeof layers[0], typeof layers[0], typeof layers[0]];
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, picture.frame);
      gl.blitFramebuffer(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindVertexArray(nothing);
      gl.viewport(0, 0, width, height);
      gl.activeTexture(gl.TEXTURE0);
      const pass = (from: typeof picture, to: typeof picture) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
        gl.bindTexture(gl.TEXTURE_2D, from.texture);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      gl.useProgram(blur.program);
      gl.uniform1i(blur.at("uFrom"), 0);
      for (const [reach, floor] of [[1, 0.32], [3, -1]] as const) {
        gl.uniform1f(blur.at("uFloor"), floor);
        gl.uniform2f(blur.at("uStep"), reach / width, 0);
        pass(picture, spare);
        gl.uniform1f(blur.at("uFloor"), -1);
        gl.uniform2f(blur.at("uStep"), 0, reach / height);
        pass(spare, picture);
      }
      if (amount.rays > 0.003) {
        gl.useProgram(rays.program);
        gl.uniform1i(rays.at("uFrom"), 0);
        gl.uniform2f(rays.at("uPoint"), ...point);
        pass(picture, rayed);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(join.program);
      gl.bindTexture(gl.TEXTURE_2D, picture.texture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, rayed.texture);
      gl.uniform1i(join.at("uFrom"), 0);
      gl.uniform1i(join.at("uRayed"), 1);
      gl.uniform4f(join.at("uAmount"), amount.bloom, amount.rays > 0.003 ? amount.rays : 0, amount.beams, amount.flash);
      gl.uniform2f(join.at("uPoint"), ...point);
      gl.uniform1f(join.at("uTime"), time);
      gl.uniform1f(join.at("uAspect"), gl.drawingBufferWidth / gl.drawingBufferHeight);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    },
  };
}
