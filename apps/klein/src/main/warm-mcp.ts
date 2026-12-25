import { createHash, randomUUID } from "node:crypto";
import type { McpServerConfig, PermissionMode, ProviderId, ReasoningEffort } from "@klein-kit/core";

export interface BuiltInMcpHandle {
  readonly token: string;
  readonly config: McpServerConfig;
}

export interface BuiltInMcpSet {
  readonly computerServer?: BuiltInMcpHandle;
  readonly threadServer?: BuiltInMcpHandle;
  readonly vizServer?: BuiltInMcpHandle;
  readonly sitesServer?: BuiltInMcpHandle;
  readonly uiServer?: BuiltInMcpHandle;
  readonly checklistServer?: BuiltInMcpHandle;
}

export interface WarmMcpSlot {
  readonly chatId: string;
  readonly provider: ProviderId;
  readonly cwd: string;
  readonly permissionMode: PermissionMode;
  readonly initialModel?: string;
  readonly initialEffort?: ReasoningEffort;
  readonly additionalDirectories: readonly string[];
  readonly userMcpFingerprint: string;
  readonly builtIns: BuiltInMcpSet;
  readonly mcpServers: readonly McpServerConfig[];
  readonly ready: boolean;
}

export interface WarmMcpKeyInput {
  readonly provider: ProviderId;
  readonly cwd: string;
  readonly permissionMode: PermissionMode;
  readonly additionalDirectories: readonly string[];
  readonly userMcpServers: readonly McpServerConfig[];
}

export interface WarmMcpClaimInput extends WarmMcpKeyInput {
  readonly model?: string;
  readonly reasoningEffort?: ReasoningEffort;
}

export interface WarmMcpPoolCallbacks {
  attachBuiltIns(
    chatId: string,
    provider: ProviderId,
    cwd: string,
    permissionMode: PermissionMode,
  ): Promise<BuiltInMcpSet>;
  agentStarted(builtIns: BuiltInMcpSet, pid: number): void;
  revokeBuiltIns(builtIns: BuiltInMcpSet): void;
  warmCore(options: {
    provider: ProviderId;
    cwd: string;
    permissionMode: PermissionMode;
    model?: string;
    reasoningEffort?: ReasoningEffort;
    additionalDirectories?: readonly string[];
    mcpServers?: readonly McpServerConfig[];
    onSpawn?: (pid: number) => void;
  }): Promise<boolean>;
}

/** Providers whose core standby/server pools hash `mcpServers` + `additionalDirectories`. */
export function providerNeedsPreboundWarmMcp(provider: ProviderId): boolean {
  return provider === "claude" || provider === "pi" || provider === "antigravity" || provider === "opencode";
}

export function fingerprintUserMcpServers(servers: readonly McpServerConfig[]): string {
  if (servers.length === 0) return "";
  return createHash("sha256").update(JSON.stringify(servers)).digest("hex").slice(0, 16);
}

export function combineMcpServers(
  userServers: readonly McpServerConfig[],
  builtIns: BuiltInMcpSet,
): McpServerConfig[] {
  return [
    ...userServers,
    ...(builtIns.computerServer ? [builtIns.computerServer.config] : []),
    ...(builtIns.threadServer ? [builtIns.threadServer.config] : []),
    ...(builtIns.vizServer ? [builtIns.vizServer.config] : []),
    ...(builtIns.sitesServer ? [builtIns.sitesServer.config] : []),
    ...(builtIns.uiServer ? [builtIns.uiServer.config] : []),
    ...(builtIns.checklistServer ? [builtIns.checklistServer.config] : []),
  ];
}

function slotBaseKey(input: {
  provider: ProviderId;
  cwd: string;
  permissionMode: PermissionMode;
  additionalDirectories: readonly string[];
  userMcpFingerprint: string;
}): string {
  return JSON.stringify([
    input.provider,
    input.cwd,
    input.permissionMode,
    input.additionalDirectories,
    input.userMcpFingerprint,
  ]);
}

interface StoredSlot {
  slot: WarmMcpSlot;
  baseKey: string;
  timer: ReturnType<typeof setTimeout>;
  createdAt: number;
}

/**
 * Keeps up to `maxSlots` pre-attached built-in HTTP MCP token sets aligned with
 * `@klein-kit/core`'s warm standby pool so Desktop & Mobile `session.warm` calls
 * produce a 100% warm-pool hit on `startIn()` instead of spawning unclaimable
 * standby processes.
 */
export class WarmMcpPool {
  readonly #callbacks: WarmMcpPoolCallbacks;
  readonly #maxSlots: number;
  readonly #ttlMs: number;
  readonly #slots = new Map<string, StoredSlot>();
  readonly #inFlight = new Map<string, Promise<boolean>>();
  #disposed = false;

  constructor(
    callbacks: WarmMcpPoolCallbacks,
    options: { maxSlots?: number; ttlMs?: number } = {},
  ) {
    this.#callbacks = callbacks;
    this.#maxSlots = options.maxSlots ?? 2;
    this.#ttlMs = options.ttlMs ?? 120_000;
  }

  get size(): number {
    return this.#slots.size;
  }

  async warm(
    input: WarmMcpKeyInput & { model?: string; reasoningEffort?: ReasoningEffort },
  ): Promise<boolean> {
    if (this.#disposed) return false;
    const userMcpFingerprint = fingerprintUserMcpServers(input.userMcpServers);
    const baseKey = slotBaseKey({
      provider: input.provider,
      cwd: input.cwd,
      permissionMode: input.permissionMode,
      additionalDirectories: input.additionalDirectories,
      userMcpFingerprint,
    });
    const dedupeKey = `${baseKey}\0${input.model ?? ""}\0${input.reasoningEffort ?? ""}`;

    // Already warm for this exact configuration?
    for (const stored of this.#slots.values()) {
      if (
        stored.baseKey === baseKey &&
        stored.slot.initialModel === input.model &&
        stored.slot.initialEffort === input.reasoningEffort
      ) {
        return true;
      }
    }
    const existingFlight = this.#inFlight.get(dedupeKey);
    if (existingFlight !== undefined) return existingFlight;

    const promise = this.#warmSlot(input, userMcpFingerprint, baseKey).finally(() => {
      if (this.#inFlight.get(dedupeKey) === promise) this.#inFlight.delete(dedupeKey);
    });
    this.#inFlight.set(dedupeKey, promise);
    return promise;
  }

  async #warmSlot(
    input: WarmMcpKeyInput & { model?: string; reasoningEffort?: ReasoningEffort },
    userMcpFingerprint: string,
    baseKey: string,
  ): Promise<boolean> {
    const chatId = randomUUID();
    const builtIns = await this.#callbacks.attachBuiltIns(
      chatId,
      input.provider,
      input.cwd,
      input.permissionMode,
    );
    if (this.#disposed) {
      this.#callbacks.revokeBuiltIns(builtIns);
      return false;
    }

    const mcpServers = combineMcpServers(input.userMcpServers, builtIns);
    let warmed = false;
    try {
      warmed = await this.#callbacks.warmCore({
        provider: input.provider,
        cwd: input.cwd,
        permissionMode: input.permissionMode,
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.additionalDirectories.length > 0 ? { additionalDirectories: input.additionalDirectories } : {}),
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        onSpawn: (pid) => this.#callbacks.agentStarted(builtIns, pid),
      });
    } catch {
      warmed = false;
    }

    if (!warmed || this.#disposed) {
      this.#callbacks.revokeBuiltIns(builtIns);
      return false;
    }

    // Evict oldest slot if at capacity before storing the new one.
    while (this.#slots.size >= this.#maxSlots) {
      let oldestId: string | undefined;
      let oldestAt = Infinity;
      for (const [id, entry] of this.#slots) {
        if (entry.createdAt < oldestAt) {
          oldestAt = entry.createdAt;
          oldestId = id;
        }
      }
      if (oldestId === undefined) break;
      this.#evict(oldestId);
    }

    const timer = setTimeout(() => this.#evict(chatId), this.#ttlMs);
    timer.unref?.();
    this.#slots.set(chatId, {
      baseKey,
      createdAt: Date.now(),
      timer,
      slot: {
        chatId,
        provider: input.provider,
        cwd: input.cwd,
        permissionMode: input.permissionMode,
        ...(input.model !== undefined ? { initialModel: input.model } : {}),
        ...(input.reasoningEffort !== undefined ? { initialEffort: input.reasoningEffort } : {}),
        additionalDirectories: [...input.additionalDirectories],
        userMcpFingerprint,
        builtIns,
        mcpServers,
        ready: true,
      },
    });
    return true;
  }

  /**
   * Claim a matching pre-bound warm MCP slot for a newly started local chat so
   * `createAgent()` receives the exact same `mcpServers` + `additionalDirectories`
   * and hits `@klein-kit/core`'s warm standby pool.
   */
  claim(input: WarmMcpClaimInput): WarmMcpSlot | undefined {
    if (this.#disposed || this.#slots.size === 0) return undefined;
    const userMcpFingerprint = fingerprintUserMcpServers(input.userMcpServers);
    const baseKey = slotBaseKey({
      provider: input.provider,
      cwd: input.cwd,
      permissionMode: input.permissionMode,
      additionalDirectories: input.additionalDirectories,
      userMcpFingerprint,
    });

    // Prefer exact model match first; otherwise any compatible slot whose initialModel
    // won't be rejected by core's standby pool (cannot reset explicit model -> undefined).
    let fallbackId: string | undefined;
    for (const [id, stored] of this.#slots) {
      if (stored.baseKey !== baseKey) continue;
      if (stored.slot.initialModel !== undefined && input.model === undefined) continue;
      if (stored.slot.initialModel === input.model) {
        clearTimeout(stored.timer);
        this.#slots.delete(id);
        return stored.slot;
      }
      fallbackId ??= id;
    }

    if (fallbackId !== undefined) {
      const stored = this.#slots.get(fallbackId)!;
      clearTimeout(stored.timer);
      this.#slots.delete(fallbackId);
      return stored.slot;
    }
    return undefined;
  }

  #evict(chatId: string): void {
    const stored = this.#slots.get(chatId);
    if (!stored) return;
    clearTimeout(stored.timer);
    this.#slots.delete(chatId);
    this.#callbacks.revokeBuiltIns(stored.slot.builtIns);
  }

  dispose(): void {
    this.#disposed = true;
    for (const stored of this.#slots.values()) {
      clearTimeout(stored.timer);
      this.#callbacks.revokeBuiltIns(stored.slot.builtIns);
    }
    this.#slots.clear();
    this.#inFlight.clear();
  }
}
