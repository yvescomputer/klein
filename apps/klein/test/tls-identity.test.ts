import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { connect } from "node:tls";
import { describe, expect, it } from "vitest";
import {
  certFingerprint,
  certificateUsable,
  createTlsIdentity,
  isFingerprint,
  normalizeFingerprint,
} from "../src/main/tls-identity.js";

describe("mobile TLS identity", () => {
  it("normalizes fingerprints to 64 lowercase hex digits", () => {
    expect(normalizeFingerprint("AB:cd 12")).toBe("abcd12");
    expect(isFingerprint(`${"AB:".repeat(31)}AB`)).toBe(true);
    expect(isFingerprint("abc")).toBe(false);
  });

  it("generates a usable certificate whose fingerprint is what a TLS peer sees", async () => {
    const identity = await createTlsIdentity();
    expect(certificateUsable(identity.cert)).toBe(true);
    const expected = certFingerprint(identity.cert);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);

    const server = createServer({ cert: identity.cert, key: identity.key });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const presented = await new Promise<string>((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => {
          resolve(socket.getPeerCertificate().fingerprint256);
          socket.destroy();
        });
        socket.once("error", reject);
      });
      expect(normalizeFingerprint(presented)).toBe(expected);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20_000);

  it("rejects garbage as a certificate", () => {
    expect(certificateUsable("not a cert")).toBe(false);
  });
});
