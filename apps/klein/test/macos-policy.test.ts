import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixturePath, policyPath, renderPolicySwift, swiftPath } from "../native/gen-macos-policy.mjs";
import { macAppClass, macBlockText, macHardBlock, macPolicy, type MacAppIdentity } from "@klein-kit/computer";

interface PolicyCase {
  app: MacAppIdentity;
  pid?: number;
  kleinPids?: number[];
  block: string | null;
  class: string | null;
}

const cases = (JSON.parse(readFileSync(new URL("../native/klein-computer-mac/Tests/KleinComputerCoreTests/Fixtures/macos-policy-cases.json", import.meta.url), "utf8")) as { cases: PolicyCase[] }).cases;

describe("macOS policy", () => {
  it("keeps the helper's generated PolicyData.swift in step with macos-policy.json", () => {
    const policy: unknown = JSON.parse(readFileSync(policyPath, "utf8"));
    expect(JSON.parse(readFileSync(fixturePath, "utf8"))).toEqual(policy);
    // Git on Windows may check the Swift file out with CRLF line endings.
    expect(renderPolicySwift(policy)).toBe(readFileSync(swiftPath, "utf8").replace(/\r\n/g, "\n"));
  });

  it("decides every shared case the way Policy.swift does", () => {
    expect(cases.length).toBeGreaterThan(20);
    for (const entry of cases) {
      const options = entry.pid === undefined ? {} : { pid: entry.pid, kleinPids: entry.kleinPids ?? [] };
      expect([JSON.stringify(entry.app), macHardBlock(entry.app, options) ?? null]).toEqual([JSON.stringify(entry.app), entry.block]);
      expect([JSON.stringify(entry.app), macAppClass(entry.app) ?? null]).toEqual([JSON.stringify(entry.app), entry.class]);
    }
  });

  it("warn-gates terminals by bundle id, which the Linux names never match", () => {
    expect(macAppClass({ bundleId: "com.apple.Terminal", name: "Terminal" })).toBe("terminal");
    expect(macHardBlock({ bundleId: "com.apple.Terminal", name: "Terminal" })).toBeUndefined();
  });

  it("names every block reason", () => {
    for (const rule of macPolicy().hardBlocks) expect(macBlockText(rule.reason)).toMatch(/\w/);
  });
});
