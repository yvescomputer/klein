// Generates the macOS helper's copy of the hard-block policy from the one in
// @klein-kit/computer, the source of truth, and the copy its Swift tests read:
//
//   node apps/klein/native/gen-macos-policy.mjs
//
// Run it after updating @klein-kit/computer. test/macos-policy.test.ts fails
// when either copy is out of date.

import { copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const helper = join(dirname(fileURLToPath(import.meta.url)), "klein-computer-mac");
const sdk = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "@klein-kit", "computer");
export const policyPath = join(sdk, "assets", "macos-policy.json");
export const swiftPath = join(helper, "Sources", "KleinComputerCore", "PolicyData.swift");
export const fixturePath = join(helper, "Tests", "KleinComputerCoreTests", "Fixtures", "macos-policy.json");

const swiftString = (value) => JSON.stringify(value);
const swiftList = (values, indent) =>
  values.length === 0 ? "[]" : `[\n${values.map((value) => `${indent}    ${swiftString(value)},`).join("\n")}\n${indent}]`;

/** The Swift source for a parsed policy. */
export function renderPolicySwift(policy) {
  const blocks = policy.hardBlocks
    .map(
      (block) => `        BlockRule(
            reason: ${swiftString(block.reason)},
            bundleIds: ${swiftList(block.bundleIds, "            ")},
            bundlePrefixes: ${swiftList(block.bundlePrefixes, "            ")},
            processNames: ${swiftList(block.processNames, "            ")}
        ),`,
    )
    .join("\n");
  const classes = Object.entries(policy.classes)
    .map(
      ([name, rule]) => `        ClassRule(
            appClass: ${swiftString(name)},
            bundleIds: ${swiftList(rule.bundleIds, "            ")},
            bundlePrefixes: ${swiftList(rule.bundlePrefixes, "            ")}
        ),`,
    )
    .join("\n");
  return `// Generated from @klein-kit/computer's assets/macos-policy.json by
// apps/klein/native/gen-macos-policy.mjs. Do not edit by hand.

enum PolicyData {
    static let hardBlocks: [BlockRule] = [
${blocks}
    ]

    static let classes: [ClassRule] = [
${classes}
    ]
}
`;
}

export async function generate() {
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  const source = renderPolicySwift(policy);
  await writeFile(swiftPath, source);
  await copyFile(policyPath, fixturePath);
  return swiftPath;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.log(await generate());
}
