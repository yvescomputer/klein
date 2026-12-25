/**
 * An image's size in pixels from the start of its file; undefined when that
 * doesn't say. A JPEG with Exif data may be shown turned, so its size isn't
 * given either: a wrong one is worse than none.
 */
export function imageSize(head: Buffer): { width: number; height: number } | undefined {
  try {
    const size = read(head);
    return size && size.width > 0 && size.height > 0 ? size : undefined;
  } catch {
    return undefined; // Cut short.
  }
}

function read(head: Buffer): { width: number; height: number } | undefined {
  if (head.readUInt32BE(0) === 0x89504e47) return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  if (head.toString("latin1", 0, 4) === "GIF8") return { width: head.readUInt16LE(6), height: head.readUInt16LE(8) };
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") {
    switch (head.toString("latin1", 12, 16)) {
      case "VP8 ": return { width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff };
      case "VP8L": {
        const bits = head.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      case "VP8X": return { width: head.readUIntLE(24, 3) + 1, height: head.readUIntLE(27, 3) + 1 };
      default: return undefined;
    }
  }
  if (head.readUInt16BE(0) !== 0xffd8) return undefined;
  for (let at = 2; ; ) {
    if (head[at] !== 0xff) return undefined;
    const marker = head.readUInt8(at + 1);
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xe1 && head.toString("latin1", at + 4, at + 8) === "Exif") return undefined;
    // A frame header, whichever way the picture is coded.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: head.readUInt16BE(at + 7), height: head.readUInt16BE(at + 5) };
    }
    at += 2 + head.readUInt16BE(at + 2);
  }
}
