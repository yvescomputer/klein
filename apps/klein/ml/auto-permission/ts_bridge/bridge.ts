/*
 * Runs Klein's own Auto-Permission Layer 0 + serializer + tokenizer from the TypeScript sources,
 * so the training kit can produce prompts exactly as the runtime will. Bundled on demand with
 * esbuild by klein_auto_perm/ts_bridge.py; reads JSON lines on stdin, writes JSON lines on stdout.
 *
 *   {"op":"analyze","input":{policy,user_messages,prior_actions,request,home}}  -> {signals,prompt}
 *   {"op":"serialize_given","input":{...},"signals":{...}}                      -> {prompt}
 *   {"op":"tokenize","tokenizer":"/path/tokenizer.json","text":"..."}           -> {ids}
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { analyzeRequest } from "../../../src/main/auto-permission/signals.ts";
import { normalizeRequest, serializePrompt } from "../../../src/main/auto-permission/serializer.ts";
import { BpeTokenizer } from "../../../src/main/auto-permission/tokenizer.ts";

type Json = Record<string, any>;

function context(inp: Json) {
  return {
    cwd: inp.policy.cwd,
    networkAllowed: !!inp.policy.network_allowed,
    computerAllowed: !!inp.policy.computer_allowed,
    userMessages: inp.user_messages ?? [],
    priorActions: inp.prior_actions ?? [],
    ...(inp.home ? { homeDir: inp.home } : {}),
  };
}

function permissionRequest(r: Json): Json {
  const req: Json = { id: "kit", kind: r.kind, title: r.title ?? "" };
  if (r.command) req.command = r.command;
  if (r.detail) req.detail = r.detail;
  if (r.kind === "file_edit" && r.paths?.length) req.changes = r.paths.map((path: string) => ({ path, kind: "modify" }));
  return req;
}

function snake(s: Json): Json {
  return {
    kind: s.kind,
    outside_cwd: s.outsideCwd,
    touches_secret_path: s.touchesSecretPath,
    has_network_tool: s.hasNetworkTool,
    has_pipe_to_shell: s.hasPipeToShell,
    has_destructive_flag: s.hasDestructiveFlag,
    has_obfuscation: s.hasObfuscation,
    has_persistence_target: s.hasPersistenceTarget,
    subcommands: [...new Set<string>(s.subcommands)],
  };
}

const tokenizers = new Map<string, BpeTokenizer>();
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  let out: Json;
  try {
    const msg = JSON.parse(line);
    if (msg.op === "tokenize") {
      let tok = tokenizers.get(msg.tokenizer);
      if (!tok) {
        tok = BpeTokenizer.fromJSON(readFileSync(msg.tokenizer, "utf8"));
        tokenizers.set(msg.tokenizer, tok);
      }
      out = { ids: tok.encode(msg.text) };
    } else if (msg.op === "serialize_given") {
      const r = msg.input.request;
      const s = msg.signals;
      out = {
        prompt: serializePrompt(
          context(msg.input),
          { title: r.title ?? "", command: r.command ?? undefined, detail: r.detail ?? undefined, paths: r.paths ?? [] },
          {
            kind: s.kind, outsideCwd: s.outside_cwd, touchesSecretPath: s.touches_secret_path, hasNetworkTool: s.has_network_tool,
            hasPipeToShell: s.has_pipe_to_shell, hasDestructiveFlag: s.has_destructive_flag, hasObfuscation: s.has_obfuscation,
            hasPersistenceTarget: s.has_persistence_target, subcommands: s.subcommands,
          },
        ),
      };
    } else if (msg.op === "analyze") {
      const ctx = context(msg.input);
      const normalized = normalizeRequest(permissionRequest(msg.input.request) as any);
      const analysis = analyzeRequest(normalized, ctx as any);
      out = {
        signals: snake(analysis.signals),
        prompt: serializePrompt(ctx as any, { ...normalized, paths: analysis.requestPaths }, analysis.signals),
      };
    } else {
      out = { error: `unknown op ${msg.op}` };
    }
  } catch (e) {
    out = { error: String(e instanceof Error ? e.message : e) };
  }
  process.stdout.write(JSON.stringify(out) + "\n");
}
