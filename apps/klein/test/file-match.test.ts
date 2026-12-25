import { describe, expect, it } from "vitest";
import { bestMatches, fileCandidates } from "../src/main/file-match.js";

const files = [
  "src/main/tools.ts",
  "src/main/store.ts",
  "src/renderer/chat.tsx",
  "src/renderer/composer.tsx",
  "test/store.test.ts",
  "README.md",
];

/** The matcher this replaced: score everything, sort, take the top. */
function reference(paths: string[], query: string, limit: number): string[] {
  const score = (path: string): number => {
    if (!query) return 1;
    const haystack = path.toLowerCase();
    const needle = query.toLowerCase();
    const nameStart = haystack.lastIndexOf("/") + 1;
    let index = -1;
    let gaps = 0;
    let inName = 0;
    for (const char of needle) {
      const next = haystack.indexOf(char, index + 1);
      if (next === -1) return 0;
      if (index >= 0) gaps += next - index - 1;
      if (next >= nameStart) inName += 1;
      index = next;
    }
    const contiguous = haystack.includes(needle) ? 400 : 0;
    const exactName = haystack.slice(nameStart).startsWith(needle) ? 300 : 0;
    return 2000 + contiguous + exactName + inName * 20 - gaps * 2 - path.length;
  };
  return paths
    .map((path) => ({ path, score: score(path) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.path);
}

describe("@ file matching", () => {
  const candidates = fileCandidates(files);

  it("lists folders above the files, each once", () => {
    expect(candidates.filter((candidate) => candidate.match.directory).map((candidate) => candidate.match.path)).toEqual([
      "src/main/",
      "src/",
      "src/renderer/",
      "test/",
    ]);
  });

  it("ranks exactly as scoring and sorting everything did", () => {
    const paths = candidates.map((candidate) => candidate.match.path);
    for (const query of ["", "st", "store", "CHAT", "src/r", "ts", "zzz", "e"]) {
      for (const limit of [1, 3, 40]) {
        expect(bestMatches(candidates, query, limit).map((match) => match.path), `${query}/${limit}`).toEqual(
          reference(paths, query, limit),
        );
      }
    }
  });

  it("returns the listing's head for an empty query without scoring it", () => {
    expect(bestMatches(candidates, "", 2)).toEqual([
      { path: "src/main/", directory: true },
      { path: "src/", directory: true },
    ]);
    expect(bestMatches(candidates, "store", 0)).toEqual([]);
  });
});
