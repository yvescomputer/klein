/**
 * Browser-safe Crockford Base32 Klein Tailscale Pair Code formatter & validator
 * for the renderer process (mirrors @klein-kit/protocol/pair-code bit-for-bit).
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DECODE_MAP: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < ALPHABET.length; i++) map[ALPHABET[i]!] = i;
  map["O"] = 0;
  map["I"] = 1;
  map["L"] = 1;
  return map;
})();

const DEFAULT_PORT = 12199;
const PAIR_SECRET_MAX_DEFAULT = (1 << 23) - 1;
const PAIR_SECRET_MAX_CUSTOM = (1 << 21) - 1;

function crc4(value: bigint, bitCount: number): number {
  let rem = 0;
  for (let i = bitCount - 1; i >= 0; i--) {
    const bit = Number((value >> BigInt(i)) & 1n);
    rem = ((rem << 1) | bit) & 0x1f;
    if ((rem & 0x10) !== 0) rem ^= 0x13;
  }
  for (let i = 0; i < 4; i++) {
    rem = (rem << 1) & 0x1f;
    if ((rem & 0x10) !== 0) rem ^= 0x13;
  }
  return rem & 0x0f;
}

function crc5(value: bigint, bitCount: number): number {
  let rem = 0;
  for (let i = bitCount - 1; i >= 0; i--) {
    const bit = Number((value >> BigInt(i)) & 1n);
    rem = ((rem << 1) | bit) & 0x3f;
    if ((rem & 0x20) !== 0) rem ^= 0x25;
  }
  for (let i = 0; i < 5; i++) {
    rem = (rem << 1) & 0x3f;
    if ((rem & 0x20) !== 0) rem ^= 0x25;
  }
  return rem & 0x1f;
}

function encodeBase32(value: bigint, chars: number): string {
  let out = "";
  for (let i = chars - 1; i >= 0; i--) {
    out += ALPHABET[Number((value >> BigInt(i * 5)) & 31n)]!;
  }
  return out;
}

export function formatPairCode(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (clean.length <= 5) return clean;
  if (clean.length <= 10) return `${clean.slice(0, 5)}-${clean.slice(5)}`;
  return `${clean.slice(0, 5)}-${clean.slice(5, 9)}-${clean.slice(9, 13)}`;
}

export function decodePairCode(input: string): { ip: string; port: number; secret: number; formatted: string } | undefined {
  const trimmed = input.trim().replace(/^klein[-:\s]+/i, "");
  const clean = trimmed.toUpperCase().replace(/[\s-]+/g, "");
  if (clean.length !== 10 && clean.length !== 13) return undefined;
  let full = 0n;
  for (let i = 0; i < clean.length; i++) {
    const digit = DECODE_MAP[clean[i]!];
    if (digit === undefined) return undefined;
    full = (full << 5n) | BigInt(digit);
  }
  if (clean.length === 10) {
    const payload = full >> 4n;
    const check = Number(full & 0x0fn);
    if (Number((payload >> 45n) & 1n) !== 0 || crc4(payload, 46) !== check) return undefined;
    const ipOffset = Number((payload >> 23n) & 0x3fffffn);
    const canonical = encodeBase32(full, 10);
    return {
      ip: `100.${((ipOffset >> 16) & 0x3f) + 64}.${(ipOffset >> 8) & 0xff}.${ipOffset & 0xff}`,
      port: DEFAULT_PORT,
      secret: Number(payload & BigInt(PAIR_SECRET_MAX_DEFAULT)),
      formatted: `${canonical.slice(0, 5)}-${canonical.slice(5)}`,
    };
  }
  const payload = full >> 5n;
  const check = Number(full & 0x1fn);
  if (Number((payload >> 59n) & 1n) !== 1 || crc5(payload, 60) !== check) return undefined;
  const ipOffset = Number((payload >> 37n) & 0x3fffffn);
  const port = Number((payload >> 21n) & 0xffffn);
  if (port < 1) return undefined;
  const canonical = encodeBase32(full, 13);
  return {
    ip: `100.${((ipOffset >> 16) & 0x3f) + 64}.${(ipOffset >> 8) & 0xff}.${ipOffset & 0xff}`,
    port,
    secret: Number(payload & BigInt(PAIR_SECRET_MAX_CUSTOM)),
    formatted: `${canonical.slice(0, 5)}-${canonical.slice(5, 9)}-${canonical.slice(9)}`,
  };
}
