import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_MACHINE_SETTINGS, type MachineJob, type MachineSettings, type MachineSnapshot, type WorkspaceLink } from "../shared/machines.js";

/** How a project's copies on other computers were made when that was separate from its worktree setup. */
export interface EarlierCopies {
  extras: string[];
  setup?: string;
}

/** Limits, schedules, sharing, wake addresses, picked computers and copy settings from older versions are left out. */
export function checkedSettings(input: MachineSettings): MachineSettings {
  return {
    hostCompute: input.hostCompute === true,
    secrets: Object.fromEntries(Object.entries(input.secrets ?? {}).map(([project, answers]) =>
      [project, Object.fromEntries(Object.entries(answers ?? {}).filter(([, send]) => typeof send === "boolean"))])),
  };
}

function earlierCopies(settings: unknown): Record<string, EarlierCopies> {
  const projects = (settings as { projects?: Record<string, { extras?: unknown; setup?: unknown }> } | undefined)?.projects ?? {};
  return Object.fromEntries(Object.entries(projects).flatMap(([id, entry]) => {
    const extras = Array.isArray(entry?.extras) ? entry.extras.filter((name): name is string => typeof name === "string" && name.trim() !== "") : [];
    const setup = typeof entry?.setup === "string" ? entry.setup.trim() : "";
    return extras.length || setup ? [[id, { extras, ...(setup && { setup }) }]] : [];
  }));
}

interface State {
  settings: MachineSettings;
  jobs: MachineJob[];
  workspaces: WorkspaceLink[];
  pending: MachineSnapshot["pending"];
}

export class MachineState {
  #writes = Promise.resolve();
  #path: string;
  readonly data: State = { settings: structuredClone(DEFAULT_MACHINE_SETTINGS), jobs: [], workspaces: [], pending: [] };
  error?: string;
  /** Read once, for the projects' own setup. The next save leaves them out. */
  readonly earlier: Record<string, EarlierCopies> = {};
  constructor(private readonly dir: string) {
    this.#path = join(dir, "machines.json");
    try {
      const value = JSON.parse(readFileSync(this.#path, "utf8")) as State;
      if (!Array.isArray(value.workspaces) || !Array.isArray(value.jobs) || !Array.isArray(value.pending)) throw new Error("Invalid machine records.");
      const { settings, jobs, workspaces, pending } = value;
      this.data = { settings: checkedSettings(settings), jobs, workspaces, pending };
      this.earlier = earlierCopies(settings);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.error = "Cannot load " + this.#path + ". Check the file before changing machine settings.";
    }
  }

  async configure(patch: Partial<MachineSettings>) {
    if (this.error) throw new Error(this.error);
    return this.#persist(checkedSettings({ ...this.data.settings, ...patch }));
  }

  save() { return this.#persist(); }

  #persist(settings?: MachineSettings) {
    if (this.error) return Promise.reject(new Error(this.error));
    const write = this.#writes.then(async () => {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const tmp = this.#path + "." + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify(settings ? { ...this.data, settings } : this.data), { mode: 0o600, flag: "wx" });
        await rename(tmp, this.#path);
        if (settings) this.data.settings = settings;
      } finally { await rm(tmp, { force: true }).catch(() => {}); }
    });
    this.#writes = write.catch(() => {});
    return write;
  }

  async flush() { await this.#writes; }
}
