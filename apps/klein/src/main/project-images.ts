import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeImage, type NativeImage } from "electron";

/** Icons are drawn at 16px; this leaves room for 2x screens and a sharper settings preview. */
const SIZE = 128;
/** Larger picks are refused before decoding: a project icon is never a 20 MB photo's worth. */
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const FILE = /^[0-9a-f-]{36}\.png$/;
const DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;

/**
 * Images picked as project icons, kept as small square PNGs in Klein's data
 * folder and handed to the renderer as data URLs (its CSP allows no files).
 */
export class ProjectImages {
  constructor(private readonly dir: string) {}

  /** The image at `path` as an icon, a PNG data URL; null when Electron can't read it as an image. */
  async fromFile(path: string): Promise<string | null> {
    const bytes = await readFile(path).catch(() => undefined);
    if (bytes === undefined || bytes.length > MAX_SOURCE_BYTES) return null;
    const image = nativeImage.createFromBuffer(bytes);
    return image.isEmpty() ? null : square(image).toDataURL();
  }

  /** Keeps an icon `fromFile` made; returns its file name. */
  async save(dataUrl: string): Promise<string> {
    const match = DATA_URL.exec(dataUrl);
    const image = match?.[1] !== undefined ? nativeImage.createFromBuffer(Buffer.from(match[1], "base64")) : undefined;
    if (image === undefined || image.isEmpty()) throw new Error("That image couldn't be read.");
    const file = `${randomUUID()}.png`;
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, file), square(image).toPNG());
    return file;
  }

  /** A kept icon as a data URL; null when it's gone. */
  async read(file: string): Promise<string | null> {
    if (!FILE.test(file)) return null;
    const bytes = await readFile(join(this.dir, file)).catch(() => undefined);
    return bytes === undefined ? null : `data:image/png;base64,${bytes.toString("base64")}`;
  }

  /** Deletes the icons no project uses any more. */
  async sweep(used: ReadonlySet<string>): Promise<void> {
    const files = await readdir(this.dir).catch(() => [] as string[]);
    for (const file of files) {
      if (FILE.test(file) && !used.has(file)) await rm(join(this.dir, file), { force: true }).catch(() => undefined);
    }
  }
}

/** The image's middle square, scaled down to SIZE (never up). */
function square(image: NativeImage): NativeImage {
  const { width, height } = image.getSize();
  const side = Math.min(width, height);
  const cropped = width === height ? image : image.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side });
  return side > SIZE ? cropped.resize({ width: SIZE, height: SIZE, quality: "best" }) : cropped;
}
