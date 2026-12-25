import { X509Certificate } from "node:crypto";
import { generate } from "selfsigned";

export interface TlsIdentity {
  cert: string;
  key: string;
}

/** Lowercase hex without separators; accepts `AB:CD…` or `abcd…`. */
export function normalizeFingerprint(value: string): string {
  return value.replace(/[:\s]/g, "").toLowerCase();
}

/** A SHA-256 certificate fingerprint, in any common spelling. */
export function isFingerprint(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(normalizeFingerprint(value));
}

/** Self-signed P-256 identity. Phones pin its fingerprint, so no CA or SAN matters. */
export async function createTlsIdentity(): Promise<TlsIdentity> {
  const notBeforeDate = new Date();
  const notAfterDate = new Date(notBeforeDate);
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 10);
  const pems = await generate([{ name: "commonName", value: "Klein mobile server" }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    notBeforeDate,
    notAfterDate,
  });
  return { cert: pems.cert, key: pems.private };
}

/** SHA-256 of the certificate's DER encoding, lowercase hex without separators. */
export function certFingerprint(certPem: string): string {
  return normalizeFingerprint(new X509Certificate(certPem).fingerprint256);
}

/** Still valid for at least another day. */
export function certificateUsable(certPem: string): boolean {
  try {
    return new Date(new X509Certificate(certPem).validTo).getTime() > Date.now() + 86_400_000;
  } catch {
    return false;
  }
}
