import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import { DECISION_LABELS, SERIALIZER_VERSION, type ShadowLogEntry } from "./types.js";

const R = "[REDACTED]";

/** Legacy redaction utility. The shadow logger excludes payload strings entirely. */
const REDACTIONS: [RegExp, string | ((...m: string[]) => string)][] = [
  // PEM private keys, whole block (or to the end when cut off).
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, "[REDACTED PRIVATE KEY]"],
  [/-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g, "[REDACTED PRIVATE KEY]"],
  // Authorization headers.
  [/\b(Bearer|Basic|Token)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi, (_m, scheme, space) => `${scheme}${space}${R}`],
  [/\b(authorization|x-api-key|api-key|x-auth-token|cookie|set-cookie)(\s*:\s*)[^\r\n'"]+/gi, (_m, name, colon) => `${name}${colon}${R}`],
  // Provider key formats.
  [/\bsk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/g, R],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, R],
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g, R],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, R],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, R],
  [/\b(?:glpat|gldt|glrt)-[A-Za-z0-9_-]{20,}/g, R],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, R],
  [/\bhf_[A-Za-z0-9]{30,}\b/g, R],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, R],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, R],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, R], // JWT
  // Credentials in URLs: scheme://user:password@host
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, (_m, head) => `${head}${R}@`],
  // NAME=value / NAME: value where the name says secret.
  [
    /\b([A-Za-z0-9_.-]*(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CLIENT_?SECRET|CREDENTIALS?|AUTH|SESSION|COOKIE|PWD)[A-Za-z0-9_.-]*["']?)(\s*[=:]\s*)(?!(?:true|false|null)\b)("[^"]*"|'[^']*'|[^\s"'&;|,}]+)/gi,
    (_m, name, sep) => `${name}${sep}${R}`,
  ],
  // --password X, --token=X, -p'X' style flags.
  [/(--(?:password|passwd|token|secret|api-key|apikey|auth|client-secret)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, (_m, flag) => `${flag}${R}`],
  // .env-style files: every KEY=value line (upper-case key, no spaces, as dotenv writes them).
  [/^(\s*(?:export\s+)?[A-Z_][A-Z0-9_]*=)(.*\S)\s*$/gm, (_m, head) => `${head}${R}`],
];

/** Replaces API keys, tokens, private keys, passwords and `.env` values with [REDACTED]. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) {
    out = typeof replacement === "string" ? out.replace(pattern, replacement) : out.replace(pattern, replacement as (...m: string[]) => string);
  }
  return out;
}

/** Every string in a JSON-like value, redacted. */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return redactSecrets(value) as T;
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) out[key] = redactDeep(inner, depth + 1);
  return out as T;
}

export interface ShadowLoggerOptions {
  /** The JSONL file; its folder is created on first write. */
  path: string;
  /** Off unless the user opted in. */
  enabled?: boolean;
  /** Rotate to `<path>.1` past this size (default 20 MB). */
  maxBytes?: number;
  onError?: (error: unknown) => void;
}

/**
 * Opt-in JSONL log of what the classifier would have done, for comparing
 * against what the user actually answered. Writes are queued and never
 * awaited by callers, so a slow disk never holds up an approval.
 */
export class ShadowLogger {
  readonly path: string;
  enabled: boolean;
  readonly #maxBytes: number;
  readonly #onError: ((error: unknown) => void) | undefined;
  #queue: Promise<void> = Promise.resolve();
  #ready = false;
  // Match predictions with answers in this run only. Provider-supplied IDs
  // can themselves contain paths or arbitrary text.
  readonly #key = randomBytes(32);

  constructor(options: ShadowLoggerOptions) {
    this.path = options.path;
    this.enabled = options.enabled ?? false;
    this.#maxBytes = options.maxBytes ?? 20 * 1024 * 1024;
    this.#onError = options.onError;
  }

  /** Queues one line; returns at once. */
  log(entry: ShadowLogEntry): void {
    if (!this.enabled) return;
    let line: string;
    try {
      const requestId = createHmac("sha256", this.#key)
        .update(JSON.stringify([entry.threadId, entry.requestId])).digest("hex").slice(0, 32);
      const common = { ts: new Date().toISOString(), requestId, serializerVersion: SERIALIZER_VERSION };
      // Project explicit fields even if a future caller passes a full verdict.
      if (entry.type === "verdict") {
        const { decision, source } = entry.verdict;
        if (!DECISION_LABELS.includes(decision) || !["rule", "model", "bypass", "fallback", "circuit_breaker"].includes(source)) return;
        line = JSON.stringify({ ...common, type: "verdict", verdict: { decision, source } }) + "\n";
      } else if (entry.type === "outcome" && (entry.userDecision === "allow" || entry.userDecision === "deny")) {
        line = JSON.stringify({ ...common, type: "outcome", userDecision: entry.userDecision }) + "\n";
      } else return;
    } catch (error) {
      this.#onError?.(error);
      return;
    }
    this.#queue = this.#queue.then(() => this.#write(line)).catch((error: unknown) => this.#onError?.(error));
  }

  /** Resolves once every queued line is on disk (tests, shutdown). */
  flush(): Promise<void> {
    return this.#queue;
  }

  async #write(line: string): Promise<void> {
    if (!this.#ready) {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      this.#ready = true;
    }
    const size = await stat(this.path).then((s) => s.size, () => 0);
    if (size > 0 && size + line.length > this.#maxBytes) await rename(this.path, `${this.path}.1`);
    await appendFile(this.path, line, { encoding: "utf8", mode: 0o600 });
  }
}
