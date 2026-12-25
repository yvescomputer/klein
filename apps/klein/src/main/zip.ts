// Just enough of the zip format to unpack a downloaded pet (codex-pets.net
// hands them out as `<pet>.codex-pet.zip`): the central directory, stored and
// deflated entries, and limits so a hostile archive can't fill memory.

import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  /** The path inside the archive, with forward slashes. */
  name: string;
  data: Buffer;
}

export interface ZipLimits {
  /** Entries past this are an error. */
  maxEntries: number;
  /** Largest single file, unpacked. */
  maxEntryBytes: number;
  /** All files together, unpacked. */
  maxTotalBytes: number;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

/** Every file in a zip (folders left out). Throws on anything it can't read safely. */
export function readZip(archive: Buffer, limits: ZipLimits): ZipEntry[] {
  // The end record is in the last 22 bytes plus a comment of up to 64 KiB.
  let end = -1;
  for (let at = archive.length - 22; at >= Math.max(0, archive.length - 22 - 0xffff); at -= 1) {
    if (archive.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip file");
  const count = archive.readUInt16LE(end + 10);
  const directorySize = archive.readUInt32LE(end + 12);
  const directoryStart = archive.readUInt32LE(end + 16);
  if (count === 0xffff || directoryStart === 0xffffffff) throw new Error("zip64 archives aren't supported");
  if (count > limits.maxEntries) throw new Error("the zip holds too many files");
  if (directoryStart + directorySize > archive.length) throw new Error("the zip is cut short");

  const entries: ZipEntry[] = [];
  let total = 0;
  let at = directoryStart;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > archive.length || archive.readUInt32LE(at) !== CENTRAL_FILE_HEADER) throw new Error("the zip is damaged");
    const flags = archive.readUInt16LE(at + 8);
    const method = archive.readUInt16LE(at + 10);
    const compressedSize = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const extraLength = archive.readUInt16LE(at + 30);
    const commentLength = archive.readUInt16LE(at + 32);
    const localHeader = archive.readUInt32LE(at + 42);
    const name = archive.toString((flags & 0x800) !== 0 ? "utf8" : "latin1", at + 46, at + 46 + nameLength).replace(/\\/g, "/");
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if ((flags & 0x1) !== 0) throw new Error("encrypted zips aren't supported");
    if (size > limits.maxEntryBytes) throw new Error(`${name} is too big`);
    total += size;
    if (total > limits.maxTotalBytes) throw new Error("the zip unpacks too big");
    if (localHeader + 30 > archive.length || archive.readUInt32LE(localHeader) !== LOCAL_FILE_HEADER) {
      throw new Error("the zip is damaged");
    }
    const dataStart = localHeader + 30 + archive.readUInt16LE(localHeader + 26) + archive.readUInt16LE(localHeader + 28);
    if (dataStart + compressedSize > archive.length) throw new Error("the zip is cut short");
    const packed = archive.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed, { maxOutputLength: Math.max(1, size) });
    else throw new Error(`${name} is packed in a way Klein can't unpack`);
    if (data.length !== size) throw new Error(`${name} didn't unpack to its stated size`);
    entries.push({ name, data });
  }
  return entries;
}
