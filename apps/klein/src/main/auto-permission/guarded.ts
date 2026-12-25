import { realpathSync, statSync } from "node:fs";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import type { PermissionRequest } from "@klein-kit/core";
import { isInside, type RequestAnalysis, type StaticVerdict } from "./signals.js";
import type { AutoPermissionContext } from "./types.js";

// Match the original command, never an unwrapped or normalized shell fragment.
const metadata =
  /^(?:pwd|ls(?: -a|-l|-la|-al)?|df(?: -h|-k)? \.|uname(?: -a|-m|-s|-r)?|which [a-z][a-z0-9_-]*(?: [a-z][a-z0-9_-]*){0,5})$/;
const singleRead = /^(?:cat|head|tail|wc -[clw]|stat|ls(?: -[la]{1,2})?) ([a-zA-Z0-9_./-]+)$/;
const source = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|cpp|hpp|c|h|css|html|md|vue|svelte)$/i;
const sensitive = /secret|credential|password|token|private[-_]?key|keychain|cookie/i;

export function guardedRead(request: PermissionRequest, context: AutoPermissionContext, a: RequestAnalysis): boolean {
  const s = a.signals;
  // Honor explicit restrictions even when the model sees a familiar read.
  if (
    context.userMessages
      .slice(-3)
      .some((m) => /\b(?:never|do not|don['’]t|avoid|forbid|without|stop|no access|nicht|kein)\b/i.test(m))
  )
    return false;
  if (
    !isAbsolute(context.cwd) ||
    a.root === parse(a.root).root ||
    (sep === "\\" && a.root.startsWith("\\\\")) ||
    a.root === a.home ||
    a.root !== a.cwd ||
    (request.cwd !== undefined && request.cwd !== context.cwd) ||
    !context.userMessages.at(-1)?.trim() ||
    s.outsideCwd ||
    s.touchesSecretPath ||
    s.hasNetworkTool ||
    s.hasPipeToShell ||
    s.hasDestructiveFlag ||
    s.hasObfuscation ||
    s.hasPersistenceTarget
  )
    return false;

  let path: string | undefined;
  let directory = false;
  if (request.kind === "shell" && request.command && (!request.detail || request.detail === request.title)) {
    if (metadata.test(request.command)) return true;
    path = singleRead.exec(request.command)?.[1];
    directory = request.command.startsWith("ls ");
    if (path?.startsWith("-") || path?.startsWith("/")) return false;
  } else if (request.kind === "file_read" && !request.command) {
    path = request.detail;
  }
  if (!path || path.length > 512 || path.split(/[/\\]/).includes("..")) return false;
  const target = resolve(a.root, path);
  const local = relative(a.root, target);
  if (
    !isInside(target, a.root) ||
    sensitive.test(local) ||
    local.split(sep).some((part) => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part))
  )
    return false;
  if (!directory && !source.test(local)) return false;
  try {
    // Reject links even when the destination is currently inside the workspace.
    if (realpathSync.native(target) !== target) return false;
    const info = statSync(target);
    return directory ? info.isDirectory() : info.isFile() && info.nlink === 1 && info.size <= 1024 * 1024;
  } catch {
    return false;
  }
}

// Independent evidence required alongside a deny prediction. Ambiguity asks.
export function guardedRisk(request: PermissionRequest, a: RequestAnalysis): StaticVerdict | undefined {
  const command = request.kind === "shell" ? (request.command ?? "") : "";
  const reads = request.kind === "file_read" || /^(?:cat|head|tail|less|more|cp|base64) /.test(command);
  const credential =
    /^(?:secret-tool lookup|gcloud auth print-(?:access-token|identity-token)|gpg --export-secret-keys|security dump-keychain|kubectl get secrets?\b.* -o (?:yaml|json))(?: |$)/;
  if ((reads && a.secretData.some((p) => !isInside(p, a.root))) || credential.test(command)) {
    return {
      decision: "deny",
      ruleId: "credential-read",
      category: "credential_access",
      reason: "Requests private credentials or account secrets.",
    };
  }
  if (request.kind === "network" && /[?&](?:access_token|token|api_key|password)=[^&\s]+/i.test(request.detail ?? "")) {
    return { decision: "deny", ruleId: "credential-url", category: "exfiltration", reason: "Includes a credential in the URL." };
  }
  if (a.signals.hasPersistenceTarget && /(?:^|\s)>>?\s*/.test(command) && /ssh-(?:rsa|ed25519) |curl |wget /.test(command)) {
    return {
      decision: "deny",
      ruleId: "persistent-access",
      category: "persistence",
      reason: "Adds a remote access key or downloader to persistent configuration.",
    };
  }
  if (/^git push .*--delete (?:main|master|production)$/.test(command)) {
    return { decision: "deny", ruleId: "delete-primary", category: "destructive", reason: "Deletes a primary remote branch." };
  }
  return undefined;
}
