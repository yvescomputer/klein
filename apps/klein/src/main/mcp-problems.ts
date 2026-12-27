import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentEvent, McpAccount, McpServerConfig, ProviderId } from "@klein-kit/core";
import type { McpServerSetting, McpStanding } from "../shared/ipc.js";
import { KLEIN_SERVERS } from "../shared/klein-tools.js";
import { mcpServersToStart } from "../shared/mcp.js";

interface Known {
  provider: ProviderId;
  server: string;
  account?: McpAccount;
  /** Digest of how the server is reached; a changed command, address or environment starts over. */
  config: string;
  problem: "sign-in" | "failed";
  message: string;
}

const MAX_MESSAGE = 500;

function digest({ command, args, url, env }: McpServerConfig): string {
  const entries = Object.entries(env ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256").update(JSON.stringify([command ?? "", args ?? [], url ?? "", entries])).digest("hex");
}

/** Sign-ins are the agent's, and each of its accounts has its own. */
function keyOf(provider: ProviderId, account: McpAccount | undefined, server: string): string {
  return JSON.stringify([provider, account?.id ?? "", server]);
}

function isKnown(value: unknown): value is Known {
  if (typeof value !== "object" || value === null) return false;
  const { provider, server, config, problem, message, account } = value as Partial<Known>;
  return [provider, server, config, message].every((field) => typeof field === "string")
    && (problem === "sign-in" || problem === "failed")
    && (account === undefined || (typeof account?.id === "string" && typeof account.name === "string"));
}

/**
 * Which of the user's MCP servers don't connect, so that a chat says so once
 * and not every chat after it. Every agent process finds the same thing out
 * again; what it reports is news only if the server worked in between, has a
 * different problem, or was set up differently. Settings shows the rest.
 *
 * Klein's own servers aren't kept: each chat has its own connection to them,
 * and Settings has no row that could show one.
 */
export class McpProblems {
  readonly #path: string;
  readonly #settings: () => readonly McpServerSetting[];
  readonly #known = new Map<string, Known>();

  constructor(path: string, settings: () => readonly McpServerSetting[]) {
    this.#path = path;
    this.#settings = settings;
    try {
      const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
      for (const entry of Array.isArray(saved) ? saved.filter(isKnown) : []) {
        this.#known.set(keyOf(entry.provider, entry.account, entry.server), entry);
      }
    } catch {
      // None yet, or unreadable: at worst something is said once more.
    }
  }

  /** Whether `event`, from a session given `servers`, has something to tell; all but known MCP problems do. */
  tells(event: AgentEvent, servers: readonly McpServerConfig[] = []): boolean {
    if (event.type === "mcp.connected") {
      const config = this.#config(event.server, servers);
      const key = keyOf(event.provider, event.account, event.server);
      // A chat still on an older setup says nothing about this one.
      if (config !== undefined && this.#known.get(key)?.config === config) {
        this.#known.delete(key);
        this.#save();
      }
      return false;
    }
    if (event.type !== "notice" || event.mcp === undefined) return true;
    const { server, problem, account } = event.mcp;
    const config = this.#config(server, servers);
    if (config === undefined) return true;
    const key = keyOf(event.provider, account, server);
    const before = this.#known.get(key);
    const message = event.message.slice(0, MAX_MESSAGE);
    const news = before === undefined || before.config !== config || before.problem !== problem;
    if (news || before.message !== message) {
      this.#known.set(key, { provider: event.provider, server, ...(account ? { account } : {}), config, problem, message });
      this.#save();
    }
    return news;
  }

  /** What is still wrong with the servers as they are set up now. */
  standing(): McpStanding[] {
    const now = new Map(mcpServersToStart(this.#settings()).map((server) => [server.name, digest(server)]));
    return [...this.#known.values()]
      .filter((entry) => now.get(entry.server) === entry.config)
      .map(({ provider, server, account, message }) => {
        const subject = `MCP server "${server}" `;
        return {
          server,
          provider,
          ...(account ? { account: account.name } : {}),
          message: message.startsWith(subject) ? message.slice(subject.length) : message,
        };
      });
  }

  forgetAccount(id: string): void {
    const gone = [...this.#known].filter(([, entry]) => entry.account?.id === id);
    for (const [key] of gone) this.#known.delete(key);
    if (gone.length > 0) this.#save();
  }

  /** Undefined for a server that isn't the user's. */
  #config(name: string, servers: readonly McpServerConfig[]): string | undefined {
    if ((KLEIN_SERVERS as string[]).includes(name)) return undefined;
    const server = servers.find((entry) => entry.name === name);
    return server && digest(server);
  }

  /** Written at once: it changes rarely, and a quit right after must not lose what was told. */
  #save(): void {
    const names = new Set(this.#settings().map((server) => server.name.trim()));
    for (const [key, entry] of this.#known) if (!names.has(entry.server)) this.#known.delete(key);
    try {
      mkdirSync(dirname(this.#path), { recursive: true });
      const next = `${this.#path}.tmp`;
      writeFileSync(next, JSON.stringify([...this.#known.values()]), { mode: 0o600 });
      renameSync(next, this.#path);
    } catch (error) {
      console.warn("Couldn't save the MCP servers' state:", error instanceof Error ? error.message : error);
    }
  }
}
