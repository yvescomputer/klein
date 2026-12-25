import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { parseAnsi } from "../src/renderer/ansi.js";
import { parsePatch, patchHasPositions, patchNote } from "../src/renderer/diff.js";
import { markdownBlocks, type BlockCache } from "../src/renderer/markdown.js";

function buildSection(i: number): string {
  return `## Section ${i}: Architecture & Implementation

Here is a detailed explanation of component **${i}** with \`inline_code_${i}\`, a [file link](src/renderer/component-${i}.ts#L${i * 10}), and inline math $f_${i}(x) = \\frac{x^2 + ${i}}{2x + 1}$.

\`\`\`typescript
export function processBatch${i}(items: readonly string[], limit: number): Map<string, number> {
  const counts = new Map<string, number>();
  for (let idx = 0; idx < items.length && idx < limit; idx += 1) {
    const key = items[idx]!.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
\`\`\`

| Metric | Before | After | Delta |
| --- | --- | --- | --- |
| Throughput ${i} | ${i * 10} ops/s | ${i * 200} ops/s | +1900% |
| Latency ${i} | ${100 + i} ms | ${5 + i} ms | -95% |

- First point about step ${i} with *emphasis* and **bold text**
- Second point referencing [docs](https://example.com/section-${i})
- Third point with formula \\(O(N \\log N)\\) complexity

$$
S_${i} = \\sum_{k=1}^{N} \\frac{k^2 + ${i}}{k + 1}
$$

`;
}

describe("streaming markdown incremental correctness", () => {
  it("matches a fresh full parse across every block type when streamed in chunks", () => {
    const doc = Array.from({ length: 12 }, (_, i) => buildSection(i + 1)).join("\n");
    const cache: BlockCache = { html: new Map() };
    const steps = 120;
    const chunkSize = Math.ceil(doc.length / steps);
    for (let s = 1; s <= steps; s += 1) {
      markdownBlocks(doc.slice(0, Math.min(doc.length, s * chunkSize)), true, cache);
    }
    const settledFromStream = markdownBlocks(doc, false, cache);
    const settledFresh = markdownBlocks(doc, false, { html: new Map() });
    expect(settledFromStream).toEqual(settledFresh);
  });

  it("handles loose lists merging across blank lines while streaming", () => {
    const cache: BlockCache = { html: new Map() };
    markdownBlocks("Intro.\n\n- first item\n\n-", true, cache);
    const merged = markdownBlocks("Intro.\n\n- first item\n\n- second item\n\nAfter.", true, cache);
    const fresh = markdownBlocks("Intro.\n\n- first item\n\n- second item\n\nAfter.", true, { html: new Map() });
    expect(merged).toEqual(fresh);
  });

  it("handles <details> containers spanning multiple streamed blocks", () => {
    const cache: BlockCache = { html: new Map() };
    const chunks = [
      "Intro.\n\n<details>\n<summary>Log</summary>\n\n",
      "Intro.\n\n<details>\n<summary>Log</summary>\n\nFirst **item**\n\nSecond item\n\n",
      "Intro.\n\n<details>\n<summary>Log</summary>\n\nFirst **item**\n\nSecond item\n\n</details>\n\nAfter.",
    ];
    for (const chunk of chunks) markdownBlocks(chunk, true, cache);
    const final = chunks[chunks.length - 1]!;
    expect(markdownBlocks(final, false, cache)).toEqual(markdownBlocks(final, false, { html: new Map() }));
  });

  it("handles multiline comments and template literals inside incrementally highlighted code blocks", () => {
    const lines = [
      "Intro paragraph before code.",
      "",
      "```typescript",
      ...Array.from({ length: 15 }, (_, i) => `const value${i} = ${i} * 2;`),
      "/*",
      " * Multiline comment line 1",
      " * Multiline comment line 2",
      " */",
      "const template = `line one",
      "line two ${value0}",
      "line three`;",
      ...Array.from({ length: 15 }, (_, i) => `export const result${i} = value${i} + 1;`),
      "```",
      "",
      "Closing paragraph.",
    ];
    const cache: BlockCache = { html: new Map() };
    for (let i = 1; i <= lines.length; i += 1) {
      markdownBlocks(lines.slice(0, i).join("\n"), true, cache);
    }
    const full = lines.join("\n");
    const streamed = markdownBlocks(full, false, cache);
    const fresh = markdownBlocks(full, false, { html: new Map() });
    expect(streamed).toEqual(fresh);
  });

  it("re-guesses unlabelled code fences on streaming -> settled while keeping other blocks cached", () => {
    const doc =
      "Intro paragraph.\n\n```ts\nconst a: number = 1;\n```\n\n```\nfunction foo(x) { return x + 1; }\nconst bar = () => 42;\n```\n\nOutro.";
    const cache: BlockCache = { html: new Map() };
    const duringStream = markdownBlocks(doc, true, cache);
    expect(duringStream[2]).toContain('<span class="code-lang">text</span>');

    const afterSettle = markdownBlocks(doc, false, cache);
    expect(afterSettle[2]).toContain('<span class="code-lang">javascript</span>');
    expect(afterSettle[2]).toContain("hljs-keyword");
    expect(afterSettle).toEqual(markdownBlocks(doc, false, { html: new Map() }));
  });
});

describe("renderer markdown, diff & ansi performance", () => {
  it("streams a 57KB markdown reply (600 frames) and settles in O(N) time", () => {
    const bigDoc = Array.from({ length: 60 }, (_, i) => buildSection(i + 1)).join("\n");
    // Warmup
    markdownBlocks(buildSection(0), true, { html: new Map() });
    markdownBlocks(buildSection(0), false, { html: new Map() });

    const steps = 600;
    const chunkSize = Math.ceil(bigDoc.length / steps);
    const cache: BlockCache = { html: new Map() };
    const t0 = performance.now();
    for (let s = 1; s <= steps; s += 1) {
      markdownBlocks(bigDoc.slice(0, Math.min(bigDoc.length, s * chunkSize)), true, cache);
    }
    const streamMs = performance.now() - t0;

    const t1 = performance.now();
    const settled = markdownBlocks(bigDoc, false, cache);
    const settleMs = performance.now() - t1;

    // Repeated settled read (e.g. remounting a virtualized message)
    const t2 = performance.now();
    const remount = markdownBlocks(bigDoc, false);
    const remountFirstMs = performance.now() - t2;
    const t3 = performance.now();
    const remountCached = markdownBlocks(bigDoc, false);
    const remountCachedMs = performance.now() - t3;

    expect(settled.length).toBeGreaterThan(200);
    expect(remountCached).toEqual(remount);
    // Baseline before optimization: ~877ms streaming, ~24ms settle (allow headroom for parallel CI load).
    expect(streamMs).toBeLessThan(1500);
    expect(settleMs).toBeLessThan(50);
    expect(remountCachedMs).toBeLessThan(20);
    console.info(
      `[bench] 57KB markdown: stream(600 frames)=${streamMs.toFixed(1)}ms (${(streamMs / steps).toFixed(3)}ms/frame), ` +
        `settle=${settleMs.toFixed(2)}ms, remount(cold)=${remountFirstMs.toFixed(1)}ms, remount(LRU)=${remountCachedMs.toFixed(3)}ms`,
    );
  });

  it("streams a 250-line TypeScript code block incrementally without O(L^2) re-highlighting", () => {
    const codeLines = Array.from(
      { length: 250 },
      (_, i) => `export const computeMetric${i} = (input: Record<string, number>): number => (input["a_${i}"] ?? 0) * 2 + ${i};`,
    );
    const cache: BlockCache = { html: new Map() };
    const t0 = performance.now();
    for (let l = 1; l <= codeLines.length; l += 1) {
      const slice = "Here is the implementation:\n\n```typescript\n" + codeLines.slice(0, l).join("\n");
      markdownBlocks(slice, true, cache);
    }
    const codeStreamMs = performance.now() - t0;

    const fullDoc = "Here is the implementation:\n\n```typescript\n" + codeLines.join("\n") + "\n```\n";
    const settled = markdownBlocks(fullDoc, false, cache);
    expect(settled).toEqual(markdownBlocks(fullDoc, false, { html: new Map() }));
    // Baseline before optimization: ~1258ms (~5.03ms/frame).
    expect(codeStreamMs).toBeLessThan(200);
    console.info(`[bench] 250-line TS code stream (250 frames): ${codeStreamMs.toFixed(1)}ms (${(codeStreamMs / 250).toFixed(3)}ms/frame)`);
  });

  it("parses large unified patches and detects hunk positions fast", () => {
    const hunks = Array.from({ length: 200 }, (_, h) => {
      const lines = [`@@ -${h * 100 + 1},50 +${h * 100 + 1},50 @@ function block${h}()`];
      for (let l = 0; l < 30; l += 1) lines.push(` const contextLine_${h}_${l} = computeValue(${l});`);
      for (let l = 0; l < 35; l += 1) lines.push(`-const oldLine_${h}_${l} = legacyCall(${l});`);
      for (let l = 0; l < 35; l += 1) lines.push(`+const newLine_${h}_${l} = fastCall(${l});`);
      return lines.join("\n");
    }).join("\n");
    const bigPatch = `diff --git a/src/big.ts b/src/big.ts\n--- a/src/big.ts\n+++ b/src/big.ts\n${hunks}\n`;

    const lines = parsePatch(bigPatch);
    expect(lines.length).toBe(200 * 101);
    expect(patchHasPositions(bigPatch)).toBe(true);
    expect(patchNote(bigPatch)).toBeUndefined();

    const t0 = performance.now();
    for (let r = 0; r < 10; r += 1) parsePatch(bigPatch);
    const parseMs = (performance.now() - t0) / 10;

    const t1 = performance.now();
    for (let r = 0; r < 100; r += 1) patchHasPositions(bigPatch);
    const posMs = (performance.now() - t1) / 100;

    expect(parseMs).toBeLessThan(25);
    expect(posMs).toBeLessThan(1);
    console.info(`[bench] 20k-line diff: parsePatch=${parseMs.toFixed(2)}ms, patchHasPositions=${posMs.toFixed(4)}ms`);
  });

  it("parses large plain and ANSI-colored terminal logs fast", () => {
    const plainLog = Array.from({ length: 20_000 }, (_, i) => `[INFO] 2026-12-09 Building module-${i}.ts (14ms) OK`).join("\n");
    const coloredLog = Array.from(
      { length: 20_000 },
      (_, i) => `\x1b[32m[PASS]\x1b[0m \x1b[1mtest/suite-${i}.test.ts\x1b[0m \x1b[2m(12ms)\x1b[0m`,
    ).join("\n");

    const plainOut = parseAnsi(plainLog);
    expect(plainOut.segments).toHaveLength(1);
    const coloredOut = parseAnsi(coloredLog);
    expect(coloredOut.segments.length).toBe(20_000 * 6 - 1);

    const t0 = performance.now();
    for (let r = 0; r < 10; r += 1) parseAnsi(plainLog);
    const plainMs = (performance.now() - t0) / 10;

    const t1 = performance.now();
    for (let r = 0; r < 10; r += 1) parseAnsi(coloredLog);
    const coloredMs = (performance.now() - t1) / 10;

    expect(plainMs).toBeLessThan(50);
    expect(coloredMs).toBeLessThan(150);
    console.info(`[bench] 20k-line ANSI: plain=${plainMs.toFixed(2)}ms, colored=${coloredMs.toFixed(2)}ms`);
  });
});
