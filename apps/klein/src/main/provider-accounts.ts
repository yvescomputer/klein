// Signs in to one more account of a provider, each in a folder of its own, so
// the account the user already has is never touched. Sign-in happens on the
// provider's page in the browser: nothing typed in Klein reaches the command,
// and what it prints is neither logged nor saved.
import { execFile, spawn as spawnProcess, type ChildProcess } from "node:child_process";
import type {
  AccountIdentity,
  ProviderAccount,
  ProviderAccountChange,
  ProviderAccountStatus,
  ProviderId,
  ProviderStatus,
  StoredProviderAccount,
} from "@klein-kit/core";
import { AGENT_SETUP } from "../shared/agent-setup.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import { antigravityHasLogin, canSignIn, isUnfinished, OWN_ACCOUNT, type AccountSignIn, type AccountsUpdate } from "../shared/provider-accounts.js";
import { endProcess, signInUrl } from "./agent-setup.js";

const TIME_LIMIT_MS = 10 * 60_000;
const OUTPUT_MAX = 20_000;

/** The engine's account store, and how it asks each program who it is signed in as. */
export interface AccountEngine {
  providerAccounts(provider: ProviderId): Promise<StoredProviderAccount[]>;
  addProviderAccount(input: { provider: ProviderId; enabled: boolean }): Promise<ProviderAccount>;
  updateProviderAccount(id: string, change: ProviderAccountChange, provider: ProviderId): Promise<void>;
  removeProviderAccount(id: string): Promise<void>;
  accountIdentity(provider: ProviderId, id: string): Promise<AccountIdentity>;
  describeProviderAccounts(provider: ProviderId): Promise<ProviderAccountStatus[]>;
  accountEnvironment(account: StoredProviderAccount): Record<string, string>;
}

export interface AccountSignInsOptions {
  engine: AccountEngine;
  platform: NodeJS.Platform;
  home: string;
  detect: (provider: ProviderId) => Promise<ProviderStatus | undefined>;
  emit: (update: AccountsUpdate) => void;
  spawn?: typeof spawnProcess;
  /** What the program says it is, in full. */
  version?: (path: string) => Promise<string>;
}

const programVersion = (path: string) => new Promise<string>((resolve) => {
  execFile(path, ["--version"], { timeout: 8_000, windowsHide: true }, (_error, stdout) => resolve(stdout));
});

/** The arguments that sign a program in. Antigravity's other accounts are signed in by talking to it instead. */
const SIGN_IN_ARGS: Partial<Record<ProviderId, string[]>> = {
  claude: ["auth", "login"],
  codex: ["login"],
  cursor: ["login"],
  antigravity: ["login"],
};

const ONE_ACCOUNT = (provider: ProviderId) => `This version of ${PROVIDER_LABELS[provider]} keeps only one account. Update it, then try again.`;

const sameAccount = (one: AccountIdentity, other: AccountIdentity) =>
  one.email !== undefined && one.email.toLowerCase() === other.email?.toLowerCase()
  // One address can have a plan of its own and one from work.
  && (one.plan === undefined || other.plan === undefined || one.plan === other.plan);

export class AccountSignIns {
  #state: AccountSignIn | null = null;
  #child: ChildProcess | undefined;
  #stopped = false;

  constructor(private readonly options: AccountSignInsOptions) {}

  get state(): AccountSignIn | null {
    return this.#state;
  }

  stop(): void {
    if (this.#state === null) return;
    this.#stopped = true;
    if (this.#child !== undefined) endProcess(this.#child, this.options.platform, () => this.#child !== undefined);
  }

  /** The account once it is usable; undefined when it was stopped. */
  async signIn(provider: ProviderId, id?: string): Promise<ProviderAccountStatus | undefined> {
    if (!canSignIn(provider) || (id !== undefined && typeof id !== "string")) throw new Error("Klein can't sign in to that account.");
    if (this.#state !== null) throw new Error("Finish the sign-in that is already open first.");
    this.#stopped = false;
    this.#set({ provider, ...(id !== undefined ? { id } : {}), status: "starting" });
    let changed = false;
    try {
      const account = await this.#signIn(provider, id);
      changed = account !== undefined;
      return account;
    } catch (error) {
      if (this.#stopped) return undefined;
      throw error;
    } finally {
      this.#state = null;
      this.options.emit({ signIn: null, ...(changed ? { changed } : {}) });
    }
  }

  async #signIn(provider: ProviderId, id: string | undefined): Promise<ProviderAccountStatus | undefined> {
    const { engine } = this.options;
    const agent = PROVIDER_LABELS[provider];
    const status = await this.options.detect(provider);
    if (status?.installed !== true || status.path === undefined) throw new Error(`${agent} isn't installed yet.`);
    await this.#assertSeparate(status, id);
    const { account, added } = await this.#account(provider, id);
    if (this.#stopped) return undefined;
    const fresh = id === undefined;
    const before = fresh ? await engine.accountIdentity(provider, account.id) : {};
    if (added && before.signedIn === true) {
      // Made a moment ago, and someone is signed in: it reads the user's own sign-in, which a new one would replace.
      await engine.removeProviderAccount(account.id);
      throw new Error(ONE_ACCOUNT(provider));
    }
    // One from an earlier try may have been finished since, after Klein stopped waiting for it.
    if (before.signedIn !== true) await this.#run(account, status.path);
    if (this.#stopped) return undefined;
    this.#set({ ...this.#state!, status: "checking" });
    const identity = await engine.accountIdentity(provider, account.id);
    if (identity.signedIn === false) throw new Error("Sign-in didn't finish.");
    if (fresh) {
      for (const other of await engine.providerAccounts(provider)) {
        if (other.id === account.id || isUnfinished(other)) continue;
        if (!sameAccount(identity, await engine.accountIdentity(provider, other.id))) continue;
        await engine.removeProviderAccount(account.id);
        throw new Error(`That is ${other.name}, which Klein already has. Switch accounts on the sign-in page, then try again.`);
      }
      await engine.updateProviderAccount(account.id, { enabled: true }, provider);
    }
    return (await engine.describeProviderAccounts(provider)).find((entry) => entry.id === account.id);
  }

  /** Older programs keep one sign-in for everyone: a second one would sign the user out of the first. */
  async #assertSeparate(status: ProviderStatus, id: string | undefined): Promise<void> {
    const old = status.provider === "cursor" && id !== OWN_ACCOUNT
      ? !/grok|unified/i.test(await (this.options.version ?? programVersion)(status.path!))
      : status.provider === "antigravity" && !antigravityHasLogin(status);
    if (old) throw new Error(ONE_ACCOUNT(status.provider));
  }

  async #account(provider: ProviderId, id: string | undefined): Promise<{ account: StoredProviderAccount; added?: boolean }> {
    const { engine } = this.options;
    const accounts = await engine.providerAccounts(provider);
    const known = accounts.find((account) => (id !== undefined ? account.id === id : isUnfinished(account)));
    if (known !== undefined) return { account: known };
    if (id !== undefined) throw new Error("That account is no longer in Klein.");
    const added = await engine.addProviderAccount({ provider, enabled: false });
    return { account: (await engine.providerAccounts(provider)).find((account) => account.id === added.id)!, added: true };
  }

  #run(account: StoredProviderAccount, path: string): Promise<void> {
    const { provider, id } = account;
    const { platform, home, engine } = this.options;
    const own = id === OWN_ACCOUNT;
    const folder = account.env["KLEIN_GEMINI_DIR"];
    const talks = provider === "antigravity" && !own;
    if (talks && folder === undefined) throw new Error("Klein can't sign in to that account.");
    const args = talks ? ["acp", "--gemini-dir", folder!] : SIGN_IN_ARGS[provider]!;
    const { ELECTRON_RUN_AS_NODE: _node, ...env } = own ? process.env : engine.accountEnvironment(account);
    const script = platform === "win32" && /\.(?:cmd|bat)$/i.test(path);
    return new Promise((resolve, reject) => {
      const child = (this.options.spawn ?? spawnProcess)(script ? `"${path}"` : path, args, {
        cwd: home,
        env: { ...env, NO_COLOR: "1", TERM: "dumb" },
        detached: platform !== "win32",
        windowsHide: true,
        // npm's programs are scripts on Windows. Nothing here comes from outside Klein but the folder it made.
        ...(script ? { shell: true } : {}),
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.#child = child;
      let settled = false;
      const settle = (error?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (talks) endProcess(child, platform, () => this.#child === child);
        if (error === undefined) resolve(); else reject(new Error(error));
      };
      const timer = setTimeout(() => {
        endProcess(child, platform, () => this.#child === child);
        settle("This took too long. Try again.");
      }, TIME_LIMIT_MS);
      child.stdin?.on("error", () => undefined);
      child.once("error", (error) => settle(error.message));
      child.once("close", (code) => {
        if (this.#child === child) this.#child = undefined;
        settle(code === 0 && !talks ? undefined : "Sign-in didn't finish.");
      });
      this.#set({ ...this.#state!, status: "browser" });
      let output = "";
      const read = (chunk: string) => {
        output = (output + chunk).slice(-OUTPUT_MAX);
        const url = signInUrl(output, AGENT_SETUP[provider].signInHosts ?? []);
        if (!settled && url !== undefined && url !== this.#state?.url) this.#set({ ...this.#state!, url });
      };
      child.stderr?.setEncoding("utf8").on("data", read);
      child.stdout?.setEncoding("utf8");
      if (talks) this.#authenticate(child, settle);
      else child.stdout?.on("data", read);
      if (this.#stopped) this.stop();
    });
  }

  /** Antigravity opens its sign-in page when it is asked to over its own protocol, and answers once that is done. */
  #authenticate(child: ChildProcess, settle: (error?: string) => void): void {
    const ask = (id: number, method: string, params: unknown) => child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    let rest = "";
    child.stdout?.on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        let message: { id?: unknown; method?: unknown; error?: unknown };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          continue;
        }
        if (typeof message !== "object" || message === null || message.method !== undefined) continue;
        if (message.error !== undefined && (message.id === 1 || message.id === 2)) return settle("Sign-in didn't finish.");
        if (message.id === 1) ask(2, "authenticate", { methodId: "oauth-personal" });
        if (message.id === 2) return settle();
      }
    });
    ask(1, "initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "klein", title: "Klein", version: "1" },
    });
  }

  #set(state: AccountSignIn): void {
    this.#state = state;
    this.options.emit({ signIn: state });
  }
}
