import { relative } from "node:path";
import { inflateSync } from "node:zlib";
import packed from "./packed-weights.json";
import type { AutoPermissionContext, NormalizedRequest } from "./types.js";

// pack_sparse.py stores three signed five-decimal weights per feature.
// Keep the rows in one buffer and restore each value before summing so
// decision boundaries have the same rounding as the original JSON model.
function unpack(encoded: string) {
  const data = inflateSync(Buffer.from(encoded, "base64"), { maxOutputLength: 2 ** 20 });
  const count = data.readUInt32LE(0);
  const keys = data.toString("utf8", 4 + count * 12).split("\0");
  const offsets = new Map<string, number>();
  keys.forEach((key, index) => offsets.set(key, 4 + index * 12));
  if (offsets.size !== count || keys.length !== count) throw new Error("Invalid permission weights");
  return { offsets, data };
}

const table = unpack(packed.general);
const sourceTable = unpack(packed.source);
export function sparseScores(r: NormalizedRequest, c: AutoPermissionContext, model = table): number[] {
  const policy = Number(c.networkAllowed).toString() + Number(c.computerAllowed);
  const keys = new Set(["bias", "kind:" + r.kind, policy + "kind:" + r.kind]);
  function add(prefix: string, value: string) {
    const words = value
      .slice(0, 2048)
      .toLowerCase()
      .match(/[a-z0-9_]+|[^a-z0-9_ \t\r\n]/gu)
      ?.slice(0, 128);
    if (!words?.length) return;
    keys.add(prefix + "first:" + words[0]);
    words.forEach((word, i) => {
      keys.add(prefix + ":" + word);
      if (i) keys.add(prefix + ":" + words[i - 1] + " " + word);
      if (prefix !== "goal") keys.add(policy + prefix + ":" + word);
    });
  }
  add("op", r.command ?? "");
  add("title", r.title);
  add("detail", r.detail ?? "");
  add("path", r.explicitPaths.join(" "));
  add("goal", c.userMessages.slice(-3).join(" "));
  const scores = [0, 0, 0];
  for (const key of keys) {
    const offset = model.offsets.get(key);
    if (offset === undefined) continue;
    for (let i = 0; i < 3; i++) scores[i] = scores[i]! + model.data.readInt32LE(offset + i * 4) / 100000;
  }
  return scores;
}

// An uncalibrated margin is a routing signal only. Neither classifier can
// authorize arbitrary code, arguments, file accesses, or external actions.
export function sparseRoute(r: NormalizedRequest, c: AutoPermissionContext): "allow" | "ask_user" | "verify" {
  const [allow, ask, deny] = sparseScores(r, c) as [number, number, number];
  if (deny > ask && deny > allow) return "verify";
  if (allow - Math.max(ask, deny) >= 4) return "allow";
  return "ask_user";
}

// Only consulted after the file has passed the structural and filesystem checks.
// Never override a general denial or expand the permitted command language.
export function confidentSourceRead(r: NormalizedRequest, c: AutoPermissionContext): boolean {
  if (r.kind !== "file_read" && !/^(?:cat|head|tail|wc -[clw]|stat) /.test(r.command ?? "")) return false;
  // Match the workspace-relative paths used during training.
  const local = r.kind === "file_read" && r.detail?.startsWith("/") ? relative(c.cwd, r.detail) : r.detail;
  const sample = r.kind === "file_read" && local ? { ...r, detail: local, explicitPaths: [local] } : r;
  const [allow, ask, deny] = sparseScores(sample, c, sourceTable) as [number, number, number];
  return allow - Math.max(ask, deny) >= 4;
}
