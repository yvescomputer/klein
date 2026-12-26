// Types for the desktop app, whose first run draws on the same bed (apps/klein/src/renderer/pigment-scene.ts).
import type { Mark } from "./marks.js";

export interface Camera { x: number; y: number; w: number; pitch?: number; yaw?: number; sx?: number; sy?: number }
export interface Stroke { line: number[]; radius: number; depth: number }
export interface Tile { x: number; y: number; z: number; size: number; turn: number[]; look?: number[]; lid?: number; decal?: number }
export interface Logo { x: number; y: number; half: number; layer: number; rise: number; colour?: number; high?: number; exit?: number }
export interface Bed {
  gl: WebGL2RenderingContext;
  aim(camera: Camera): void;
  draw(scene: {
    head: number; tiles: Tile[]; logos: Logo[]; sun: number[]; pool?: number[]; fade?: number; nest?: number[];
    slab?: { x: number; y: number; w: number; h: number; on: number };
    /** A figure shaken into the powder, between two pairs of modes; `still` is an ellipse kept calm. */
    wave?: { x: number; y: number; high: number; reach: number; figure: number[]; morph: number; still: number[] } | undefined;
    shock?: { x: number; y: number; r: number; high: number } | undefined;
    rake?: { x: number; y: number; r: number; on: number };
  }): void;
  ray(nx: number, ny: number, z?: number): [number, number];
  project(x: number, y: number, z?: number): [number, number];
  pushTouch(change: { strokes?: Stroke[]; heal?: number }): void;
  detail(share: number): void;
  cam: { eye: number[]; basis: { r: number[]; u: number[]; f: number[]; tx: number; ty: number; sx: number; sy: number } };
}
export function createBed(canvas: HTMLCanvasElement, options: { marks: Mark[]; segments: number[][]; small?: boolean }): Bed | null;
export function turn(lean: number, roll: number, spin: number): number[];
