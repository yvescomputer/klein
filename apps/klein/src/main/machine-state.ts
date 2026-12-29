import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_MACHINE_SETTINGS, type MachineJob, type MachineSettings, type MachineSnapshot, type ProjectCopies, type WorkspaceLink } from "../shared/machines.js";

function checkedCopies(config: ProjectCopies): ProjectCopies {
  const { extras: files, setup } = config;
  if (!Array.isArray(files) || files.length > 32 || files.some((v) => typeof v !== "string" || v.length > 256)) throw new Error("Invalid list.");
  const extras = [...new Set(files.map((v) => v.trim()).filter(Boolean))];
  if (extras.some((name) => /[\x00-\x1f:\\]/.test(name) || name.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git"))) {
    throw new Error("Shared files must be individual paths inside the project.");
  }
  if (setup !== undefined && (typeof setup !== "string" || setup.length > 8192)) throw new Error("Invalid setup command.");
  return { extras, ...(setup?.trim() && { setup: setup.trim() }) };
}
/** Limits, schedules, sharing, wake addresses and picked computers from older versions are left out. */
export function checkedSettings(input: MachineSettings): MachineSettings {
  return {
    hostCompute: input.hostCompute === true,
    projects: Object.fromEntries(Object.entries(input.projects ?? {}).flatMap(([id, entry]) => {
      const copies = checkedCopies({ ...entry, extras: entry.extras ?? [] });
      return copies.extras.length || copies.setup ? [[id, copies]] : [];
    })),
  };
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
  constructor(private readonly dir: string) {
    this.#path = join(dir, "machines.json");
    try {
      const value = JSON.parse(readFileSync(this.#path, "utf8")) as State;
      if (!Array.isArray(value.workspaces) || !Array.isArray(value.jobs) || !Array.isArray(value.pending)) throw new Error("Invalid machine records.");
      const { settings, jobs, workspaces, pending } = value;
      this.data = { settings: checkedSettings(settings), jobs, workspaces, pending };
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
