import { chmod, lstat, mkdir, mkdtemp, realpath, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../src/main/git.js";

/** A repeatable source of random numbers (mulberry32). */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const windows = process.platform === "win32";

const NAMES = [
  "a.ts", "b.ts", "index.ts", "dir/index.ts", "dir/d e.ts", "dir/é.md", "other/index.ts", "x.log", "build/o.bin",
  "sub/deep/y.bin", "z.bin", "new/n.txt", "media/one.bin", "media/two.bin", "media/three.bin", "media.bin",
  // A file here where other names want a folder, and the other way round.
  "dir", "media", "dir/index.ts/inner.bin",
  "-dash.bin", "[ab].bin",
  ...(windows ? [] : ['quo"te.bin', "new\nline.bin", "tab\there.txt", "back\\slash.bin", ":(glob)star*.bin"]),
];

/**
 * A throwaway repository that a seeded walk changes one random step at a
 * time: the edits, moves, staging and settings that decide what git reads.
 */
export class RandomRepo {
  private constructor(readonly dir: string, private readonly random: () => number) {}

  static async create(seed: number): Promise<RandomRepo> {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "klein-git-walk-")));
    const repo = new RandomRepo(dir, randomFrom(seed));
    await repo.git("init", "-q", "-b", "main");
    await repo.git("config", "user.email", "test@example.com");
    await repo.git("config", "user.name", "Test");
    await repo.git("config", "core.autocrlf", "false");
    await repo.git("config", "core.ignorecase", "false");
    await repo.git("config", "gc.auto", "0");
    for (const name of NAMES.slice(0, 11)) await repo.#write(name);
    await repo.git("add", "-A");
    await repo.git("commit", "-q", "-m", "start");
    return repo;
  }

  /** Run git; a command the repository's state refuses is just a step that did nothing. */
  async git(...args: string[]): Promise<string> {
    return git(this.dir, args).catch(() => "");
  }

  async remove(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
  }

  #pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.random() * list.length)]!;
  }

  #path(name: string): string {
    return join(this.dir, name);
  }

  #content(name: string): Buffer {
    const size = this.#pick([0, 1, 40, 300, 700, 1400, 3000, 9000]);
    if (!name.endsWith(".bin")) {
      const end = this.random() < 0.2 ? "\r\n" : "\n";
      return Buffer.from(Array.from({ length: Math.ceil(size / 8) }, () => `line ${Math.floor(this.random() * 60)}`).join(end) + end);
    }
    const bytes = Buffer.from(Array.from({ length: size }, () => 1 + Math.floor(this.random() * 60)));
    // Git calls a file binary for a NUL in its first 8,000 bytes: some have one, some only after that, some none.
    if (size > 0 && this.random() < 0.8) bytes[Math.floor(this.random() * size)] = 0;
    return bytes;
  }

  /** Also when a file has taken the place of the folder it would be in. */
  async #delete(name: string): Promise<void> {
    await rm(this.#path(name), { recursive: true, force: true }).catch(() => undefined);
  }

  /** Put a file at `name`, moving whatever file or folder is in its way. */
  async #write(name: string, content = this.#content(name)): Promise<void> {
    for (let parent = dirname(name); parent !== "."; parent = dirname(parent)) {
      const info = await lstat(this.#path(parent)).catch(() => undefined);
      if (info !== undefined && !info.isDirectory()) await rm(this.#path(parent), { force: true });
    }
    await mkdir(dirname(this.#path(name)), { recursive: true });
    await this.#delete(name);
    await writeFile(this.#path(name), content);
    // A time `disguise` can put back exactly.
    const now = new Date();
    await utimes(this.#path(name), now, now);
  }

  async #read(name: string): Promise<Buffer | undefined> {
    const info = await lstat(this.#path(name)).catch(() => undefined);
    return info?.isFile() ? readFile(this.#path(name)).catch(() => undefined) : undefined;
  }

  /** One random change; returns what it was, for the failure message. */
  async step(): Promise<string> {
    const name = this.#pick(NAMES);
    const other = this.#pick(NAMES);
    const steps: Record<string, [weight: number, run: () => Promise<unknown>]> = {
      write: [14, () => this.#write(name)],
      delete: [10, () => this.#delete(name)],
      move: [8, async () => {
        const content = await this.#read(name);
        if (content === undefined || name === other) return;
        await this.#write(other, content);
        await rename(this.#path(other), `${this.#path(other)}.tmp`);
        await rename(`${this.#path(other)}.tmp`, this.#path(other));
        await this.#delete(name);
      }],
      // About half, or about twice, of another file: the edge of what counts as a rename.
      resemble: [10, async () => {
        const content = await this.#read(name);
        if (content === undefined || name === other) return;
        const half = Math.max(0, (content.length >> 1) + Math.floor(this.random() * 5) - 2);
        const next = this.random() < 0.5 ? content.subarray(0, half) : Buffer.concat([content, content.subarray(0, content.length + half - (content.length >> 1))]);
        await this.#write(other, next);
        if (this.random() < 0.7) await this.#delete(name);
      }],
      // Another content of the same size, with the old file's time put back.
      disguise: [4, async () => {
        const content = await this.#read(name);
        if (content === undefined || content.length === 0) return;
        const { atime, mtime } = await lstat(this.#path(name));
        const next = Buffer.from(content);
        next[next.length - 1] = next[next.length - 1] === 65 ? 66 : 65;
        await writeFile(this.#path(name), next);
        await utimes(this.#path(name), atime, mtime);
      }],
      link: [3, async () => {
        if (windows) return;
        await this.#write(name);
        await rm(this.#path(name));
        await symlink(this.#pick(["a.ts", "dir", "nowhere", "z.bin"]), this.#path(name));
      }],
      chmod: [4, async () => {
        if (!windows && (await this.#read(name)) !== undefined) await chmod(this.#path(name), this.#pick([0o755, 0o644, 0o600]));
      }],
      unreadable: [1, async () => {
        if (!windows && (await this.#read(name)) !== undefined) await chmod(this.#path(name), 0);
      }],
      ignore: [4, () => this.#write(".gitignore", Buffer.from(this.#pick(["*.log\n", "build/\n", "*.bin\n*.log\n", "\n", "new/\n", "media/*\n!media/one.bin\n"])))],
      exclude: [2, () => writeFile(this.#path(".git/info/exclude"), this.#pick(["", "*.txt\n", "media\n"]))],
      attributes: [4, () => this.#write(".gitattributes", Buffer.from(this.#pick([
        "* text=auto\n", "*.bin -diff\n", "*.bin diff\n", "*.bin text\n", "*.bin eol=crlf\n", "*.ts binary\n", "*.bin filter=cut\n", "*.txt ident\n", "\n",
      ])))],
      autocrlf: [2, () => this.git("config", "core.autocrlf", this.#pick(["false", "input", "true"]))],
      filter: [1, () => this.git("config", "filter.cut.clean", this.#pick(["head -c 100", "cat"]))],
      renameLimit: [1, () => this.git("config", "diff.renameLimit", this.#pick(["1", "3", "0", "1000"]))],
      sort: [1, async () => {
        await writeFile(this.#path(".git/order"), "*.bin\n");
        await (this.random() < 0.5 ? this.git("config", "diff.orderFile", ".git/order") : this.git("config", "--unset", "diff.orderFile"));
      }],
      add: [5, () => this.git("add", "-f", "--", `:(literal)${name}`)],
      addAll: [3, () => this.git("add", "-A")],
      promise: [2, () => this.git("add", "-N", "--", `:(literal)${name}`)],
      untrack: [6, () => this.git("rm", "-q", "-r", "--cached", "--", `:(literal)${name}`)],
      flag: [2, () => this.git("update-index", this.#pick(["--assume-unchanged", "--no-assume-unchanged", "--skip-worktree", "--no-skip-worktree"]), name)],
      commit: [6, () => this.git("commit", "-q", "-m", "step", ...(this.random() < 0.5 ? ["-a"] : []))],
      unstage: [3, () => this.git("reset", "-q")],
      checkout: [2, () => this.git("checkout", "-q", "-f", "HEAD~1")],
      nested: [2, async () => {
        const inner = this.#pick(["inner", "media/inner"]);
        if (this.random() < 0.4) return this.#delete(inner);
        await this.#write(`${inner}/i.txt`);
        await this.git("init", "-q", inner);
        if (this.random() < 0.7) {
          await git(this.#path(inner), ["add", "-A"]);
          await git(this.#path(inner), ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "inner"]).catch(() => "");
        }
      }],
      merge: [2, async () => {
        if (this.random() < 0.6) return this.git("merge", "--abort");
        await this.git("branch", "-f", "side");
        await this.#write("a.ts");
        await this.git("commit", "-q", "-am", "ours");
        return this.git("merge", "-q", "--no-commit", "--no-ff", "side");
      }],
    };
    let at = this.random() * Object.values(steps).reduce((sum, [weight]) => sum + weight, 0);
    for (const [kind, [weight, run]] of Object.entries(steps)) {
      at -= weight;
      if (at >= 0) continue;
      await run();
      // Git compares contents when a file is as new as its index: let the clock move on, so it does or doesn't every time.
      await new Promise((done) => setTimeout(done, 20));
      return `${kind} ${JSON.stringify(name)} ${JSON.stringify(other)}`;
    }
    return "nothing";
  }
}
