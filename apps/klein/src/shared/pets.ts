// Pets: small animated characters that sit on the composer and act out what
// the chat is doing. The format is Codex's, so a pet made for Codex (or
// downloaded for it) works as it is: a folder holding `pet.json` and a sprite
// sheet. Klein keeps its own in <userData>/pets and also shows the ones in
// Codex's folder (~/.codex/pets).
//
// A sheet is a grid of 192x208 cells, eight to a row. Version 1 has nine rows
// (1536x1872), one per state; version 2 (1536x2288) adds two rows of sixteen
// directions the pet can look in.

/** Where a pet's folder is: Klein's pets folder, or Codex's. */
export type PetSource = "klein" | "codex";

/** Folder under Klein's user data that its pets go in. */
export const PETS_FOLDER = "pets";

/** A pet folder, as Settings and the composer know it. */
export interface PetInfo {
  /** `<source>:<folder>`, e.g. `klein:miku`; what settings remember. */
  id: string;
  source: PetSource;
  /** The folder's name. */
  folder: string;
  name: string;
  description: string;
  /** 1: the nine states. 2: those and sixteen look directions. */
  version: 1 | 2;
  /** Sheet modification time, so a redrawn sheet isn't served from cache. */
  updatedAt: number;
  /** Why the pet can't be shown; the rest is what could be read. */
  error?: string;
}

export const CELL_WIDTH = 192;
export const CELL_HEIGHT = 208;
export const SHEET_COLUMNS = 8;
/** Sheet height per version. */
export const SHEET_ROWS: Record<1 | 2, number> = { 1: 9, 2: 11 };
/** Codex's limit for an uploaded sheet; far more than any needs. */
export const MAX_SHEET_BYTES = 20 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 64 * 1024;

/** What a pet can be doing: one row of the sheet each. */
export type PetState =
  | "idle"
  | "running-right"
  | "running-left"
  | "waving"
  | "jumping"
  | "failed"
  | "waiting"
  | "running"
  | "review";

export interface PetAnimation {
  row: number;
  /** How long each frame shows, in ms; the frame count is its length. */
  durations: readonly number[];
}

const each = (count: number, ms: number, last: number): number[] => [...Array<number>(count - 1).fill(ms), last];

/** Codex's rows and timings (its hatch-pet skill's animation-rows reference). */
export const PET_ANIMATIONS: Record<PetState, PetAnimation> = {
  idle: { row: 0, durations: [280, 110, 110, 140, 140, 320] },
  "running-right": { row: 1, durations: each(8, 120, 220) },
  "running-left": { row: 2, durations: each(8, 120, 220) },
  waving: { row: 3, durations: each(4, 140, 280) },
  jumping: { row: 4, durations: each(5, 140, 280) },
  failed: { row: 5, durations: each(8, 140, 240) },
  waiting: { row: 6, durations: each(6, 150, 260) },
  running: { row: 7, durations: each(6, 120, 220) },
  review: { row: 8, durations: each(6, 150, 280) },
};

/** One loop of a state, in ms. */
export function animationLength(state: PetState): number {
  return PET_ANIMATIONS[state].durations.reduce((sum, ms) => sum + ms, 0);
}

/**
 * The frame showing `elapsed` ms into a state. Looping states wrap; a state
 * played once holds its last frame.
 */
export function frameAt(state: PetState, elapsed: number, loop = true): number {
  const { durations } = PET_ANIMATIONS[state];
  const total = animationLength(state);
  let t = Math.max(0, elapsed);
  if (loop) t %= total;
  else if (t >= total) return durations.length - 1;
  for (let i = 0; i < durations.length; i += 1) {
    t -= durations[i]!;
    if (t < 0) return i;
  }
  return durations.length - 1;
}

/**
 * The look cell for a direction (degrees clockwise from straight up): row 9
 * holds 0–157.5, row 10 180–337.5, a cell every 22.5°.
 */
export function lookCell(degrees: number): { row: number; column: number } {
  const step = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16;
  return { row: 9 + Math.floor(step / 8), column: step % 8 };
}

/** Degrees clockwise from up, from the pet to a point (screen coordinates: y grows down). */
export function lookAngle(dx: number, dy: number): number {
  const degrees = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

// ---- pet.json ------------------------------------------------------------------

export interface PetManifest {
  displayName?: string;
  description: string;
  version: 1 | 2;
  /** The sheet's file name, in the pet's folder. */
  spritesheetPath: string;
}

/**
 * A `pet.json`, read the way Codex reads it: every field optional, the sheet
 * `spritesheet.webp` unless it says otherwise. Fields Codex doesn't know
 * (codex-pets.net adds `kind`, say) are ignored. Throws on anything else.
 */
export function parsePetManifest(text: string): PetManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("pet.json isn't valid JSON");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("pet.json isn't an object");
  const value = raw as Record<string, unknown>;
  const text_ = (key: string): string | undefined => {
    const field = value[key];
    if (field === undefined || field === null) return undefined;
    if (typeof field !== "string") throw new Error(`pet.json: ${key} isn't text`);
    const trimmed = field.trim();
    return trimmed === "" ? undefined : trimmed;
  };
  const version = value["spriteVersionNumber"];
  if (version !== undefined && version !== 1 && version !== 2) throw new Error("pet.json: spriteVersionNumber must be 1 or 2");
  const sheet = text_("spritesheetPath") ?? "spritesheet.webp";
  if (!safeFileName(sheet)) throw new Error("pet.json: spritesheetPath must be a file in the pet's folder");
  const displayName = text_("displayName");
  return {
    ...(displayName !== undefined ? { displayName } : {}),
    description: text_("description") ?? "",
    version: version === 2 ? 2 : 1,
    spritesheetPath: sheet,
  };
}

/** A plain file name: no folders, no way out of the pet's own. */
export function safeFileName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/\\\0]/.test(name) && name.length <= 255;
}

/** A folder name made from a pet's name: lowercase words joined by dashes. */
export function petSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug === "" ? "pet" : slug;
}

// ---- the sheet -------------------------------------------------------------------

export interface SheetInfo {
  width: number;
  height: number;
  mime: "image/png" | "image/webp";
}

/** A PNG's or WebP's size from its header, without decoding it; undefined for anything else. */
export function sheetInfo(bytes: Uint8Array): SheetInfo | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length >= 24 && PNG.every((byte, at) => bytes[at] === byte) && ascii(12, 4) === "IHDR") {
    return { width: view.getUint32(16), height: view.getUint32(20), mime: "image/png" };
  }
  if (bytes.length < 20 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return undefined;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const chunk = ascii(at, 4);
    const size = view.getUint32(at + 4, true);
    const data = at + 8;
    // Only a chunk's first bytes are needed: the header may be all that was read.
    if (data + Math.min(size, 10) > bytes.length) break;
    const uint24 = (offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
    if (chunk === "VP8X" && size >= 10) {
      return { width: uint24(data + 4) + 1, height: uint24(data + 7) + 1, mime: "image/webp" };
    }
    if (chunk === "VP8L" && size >= 5 && bytes[data] === 0x2f) {
      const bits = view.getUint32(data + 1, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, mime: "image/webp" };
    }
    if (chunk === "VP8 " && size >= 10 && bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
      return { width: view.getUint16(data + 6, true) & 0x3fff, height: view.getUint16(data + 8, true) & 0x3fff, mime: "image/webp" };
    }
    at = data + size + (size % 2);
  }
  return undefined;
}

/** Why a sheet doesn't fit its version's grid, or undefined when it does. */
export function sheetProblem(info: SheetInfo | undefined, version: 1 | 2): string | undefined {
  if (info === undefined) return "the sprite sheet isn't a PNG or WebP";
  const width = SHEET_COLUMNS * CELL_WIDTH;
  const height = SHEET_ROWS[version] * CELL_HEIGHT;
  if (info.width === width && info.height === height) return undefined;
  const other = version === 1 ? 2 : 1;
  if (info.width === width && info.height === SHEET_ROWS[other] * CELL_HEIGHT) {
    return `the sheet is a version ${other} sheet, but pet.json says version ${version}`;
  }
  return `the sheet is ${info.width}x${info.height}; version ${version} sheets are ${width}x${height}`;
}

// ---- which pet, doing what ------------------------------------------------------

/** Show the pet all the time, or only while the chat is busy or needs you. */
export type PetVisibility = "always" | "busy";
export type PetSize = "small" | "medium" | "large";

export interface PetSettings {
  /** The pet every chat gets, unless its agent or project has its own; empty for none. */
  id: string;
  visibility: PetVisibility;
  size: PetSize;
  /** Pets in the chat list, beside chats that are working or need you. */
  chatList: boolean;
  /** A pet per agent, over the default one. */
  byProvider: Partial<Record<string, string>>;
}

export const DEFAULT_PET_SETTINGS: PetSettings = {
  id: "",
  visibility: "always",
  size: "medium",
  chatList: false,
  byProvider: {},
};

/** The composer's pet height in CSS pixels, per size; a cell's 192x208 scaled to it. */
export const PET_HEIGHTS: Record<PetSize, number> = { small: 48, medium: 64, large: 88 };

const PET_ID = /^(klein|codex):[^/\\\0]{1,255}$/;

export function isPetId(value: unknown): value is string {
  return typeof value === "string" && PET_ID.test(value);
}

/** Pet settings from disk or from the renderer, with anything unusable replaced. */
export function normalizePetSettings(input: unknown): PetSettings {
  const value = (input ?? {}) as Partial<Record<keyof PetSettings, unknown>>;
  const byProvider: Record<string, string> = {};
  if (value.byProvider !== null && typeof value.byProvider === "object" && !Array.isArray(value.byProvider)) {
    for (const [provider, id] of Object.entries(value.byProvider as Record<string, unknown>)) {
      // "" is a choice too: this agent's chats get no pet.
      if (/^[a-z][a-z0-9-]{0,30}$/.test(provider) && (id === "" || isPetId(id))) byProvider[provider] = id as string;
    }
  }
  return {
    id: value.id === "" || isPetId(value.id) ? (value.id as string) : DEFAULT_PET_SETTINGS.id,
    visibility: value.visibility === "busy" || value.visibility === "always" ? value.visibility : DEFAULT_PET_SETTINGS.visibility,
    size: value.size === "small" || value.size === "medium" || value.size === "large" ? value.size : DEFAULT_PET_SETTINGS.size,
    chatList: typeof value.chatList === "boolean" ? value.chatList : DEFAULT_PET_SETTINGS.chatList,
    byProvider,
  };
}

/**
 * The pet a chat gets: its project's, else its agent's, else the default.
 * An id that names no usable pet falls through to the next.
 */
export function petFor(
  settings: PetSettings,
  pets: readonly PetInfo[],
  chat: { provider?: string | undefined; projectPet?: string | undefined },
): PetInfo | undefined {
  const usable = (id: string | undefined) => pets.find((pet) => pet.id === id && pet.error === undefined);
  for (const id of [chat.projectPet, chat.provider !== undefined ? settings.byProvider[chat.provider] : undefined]) {
    if (id === undefined) continue;
    // Set to none on purpose: no pet, rather than the default.
    if (id === "") return undefined;
    const pet = usable(id);
    if (pet !== undefined) return pet;
  }
  return settings.id === "" ? undefined : usable(settings.id);
}

/** What a chat is doing, as far as its pet cares. */
export interface ChatActivity {
  /** A turn is running. */
  running: boolean;
  /** Blocked on an approval or a question. */
  waiting: boolean;
  /** How its last turn ended, while that's news: unseen, or just now. */
  ended?: "done" | "failed" | "stopped" | undefined;
}

/** The state a chat's pet shows for what the chat is doing. */
export function petStateFor(activity: ChatActivity): PetState {
  if (activity.waiting) return "waiting";
  if (activity.running) return "running";
  if (activity.ended === "failed") return "failed";
  if (activity.ended === "done") return "review";
  return "idle";
}

/** Whether the pet shows at all, at this visibility, for what the chat is doing. */
export function petVisible(visibility: PetVisibility, activity: ChatActivity): boolean {
  return visibility === "always" || activity.running || activity.waiting || activity.ended !== undefined;
}
