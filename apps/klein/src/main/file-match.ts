import type { FileMatch } from "../shared/ipc.js";

/** A path the @ picker can offer, with its lowercase form and character bitmask worked out once per listing. */
export interface FileCandidate {
  match: FileMatch;
  lower: string;
  /** Where the file name starts, so hits in it count for more. */
  nameStart: number;
  /** 30-bit ASCII presence bitmask for O(1) rejection of non-matching paths. */
  mask: number;
}

function charBit(code: number): number {
  if (code >= 97 && code <= 122) return 1 << (code - 97); // a-z
  if (code >= 48 && code <= 57) return 1 << 26;           // 0-9
  if (code === 47) return 1 << 27;                        // /
  if (code === 46) return 1 << 28;                        // .
  if (code === 45 || code === 95) return 1 << 29;         // - or _
  return 0;
}

function stringMask(lower: string): number {
  let mask = 0;
  for (let i = 0; i < lower.length; i += 1) {
    mask |= charBit(lower.charCodeAt(i));
  }
  return mask;
}

/** Every file and every folder above one, folders first, ready to match against. */
export function fileCandidates(files: readonly string[]): FileCandidate[] {
  const directories = new Set<string>();
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!;
    let parent = file.lastIndexOf("/");
    while (parent > 0) {
      const directory = file.slice(0, parent);
      if (directories.has(directory)) break;
      directories.add(directory);
      parent = directory.lastIndexOf("/");
    }
  }
  const out = new Array<FileCandidate>(directories.size + files.length);
  let cursor = 0;
  for (const dir of directories) {
    const path = `${dir}/`;
    const lower = path.toLowerCase();
    out[cursor++] = {
      match: { path, directory: true },
      lower,
      nameStart: lower.lastIndexOf("/") + 1,
      mask: stringMask(lower),
    };
  }
  for (let i = 0; i < files.length; i += 1) {
    const path = files[i]!;
    const lower = path.toLowerCase();
    out[cursor++] = {
      match: { path, directory: false },
      lower,
      nameStart: lower.lastIndexOf("/") + 1,
      mask: stringMask(lower),
    };
  }
  return out;
}

/** Subsequence match of a lowercase `needle`, favouring hits in the file name and tighter runs. 0 = no match. */
function score(needle: string, needleLen: number, candidate: FileCandidate): number {
  const haystack = candidate.lower;
  const nameStart = candidate.nameStart;
  let index = -1;
  let gaps = 0;
  let inName = 0;
  for (let i = 0; i < needleLen; i += 1) {
    const next = haystack.indexOf(needle[i]!, index + 1);
    if (next === -1) return 0;
    if (index >= 0) gaps += next - index - 1;
    if (next >= nameStart) inName += 1;
    index = next;
  }
  const exactName = haystack.startsWith(needle, nameStart) ? 300 : 0;
  const contiguous = gaps === 0 || exactName > 0 || haystack.includes(needle) ? 400 : 0;
  return 2000 + contiguous + exactName + inName * 20 - gaps * 2 - haystack.length;
}

/**
 * The `limit` best matches for `query`, best first, ties in listing order.
 * One pass keeps only the current best few, rather than scoring, sorting
 * and allocating for tens of thousands of paths on every keystroke.
 */
export function bestMatches(candidates: readonly FileCandidate[], query: string, limit: number): FileMatch[] {
  if (limit <= 0) return [];
  if (!query) {
    const count = Math.min(limit, candidates.length);
    const out = new Array<FileMatch>(count);
    for (let i = 0; i < count; i += 1) out[i] = candidates[i]!.match;
    return out;
  }
  const needle = query.toLowerCase();
  const needleLen = needle.length;
  const needleMask = stringMask(needle);
  const top: { match: FileMatch; score: number }[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    if ((candidate.mask & needleMask) !== needleMask) continue;
    if (candidate.lower.length < needleLen) continue;
    const value = score(needle, needleLen, candidate);
    if (value <= 0) continue;
    if (top.length === limit && value <= top[top.length - 1]!.score) continue;
    let at = top.length;
    while (at > 0 && top[at - 1]!.score < value) at -= 1;
    top.splice(at, 0, { match: candidate.match, score: value });
    if (top.length > limit) top.pop();
  }
  return top.map((entry) => entry.match);
}
