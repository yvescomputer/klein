import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MachineBudget } from "@klein-kit/server";
import { DEFAULT_MACHINE_SETTINGS, pickedMachine, type MachineJob, type MachineSettings, type MachineSnapshot, type ProjectRouting, type WorkspaceLink } from "../shared/machines.js";
import type { ConnectionInfo } from "../shared/ipc.js";
import type { History } from "./machine-routing.js";

function bounded(n: number, max: number, min = 0) {
  if (!Number.isInteger(n) || n > max || n < min) throw new Error(`Use a whole number between ${min} and ${max}.`);
  return n;
}
function strings(values: string[], count = 64) {
  if (!Array.isArray(values) || values.length > count || values.some((v) => typeof v !== "string" || v.length > 256)) throw new Error("Invalid list.");
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}
function target(value: string) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new Error("Choose a valid machine.");
  return value;
}
function budget(b: MachineBudget): MachineBudget {
  return {
    ...(b.maxTasks !== undefined && { maxTasks: bounded(b.maxTasks, 100, 1) }),
    ...(b.reserveMemoryGB !== undefined && { reserveMemoryGB: bounded(b.reserveMemoryGB, 65536) }),
    ...(b.maxCpuPercent !== undefined && { maxCpuPercent: bounded(b.maxCpuPercent, 100, 1) }),
    ...(b.minBatteryPercent !== undefined && { minBatteryPercent: bounded(b.minBatteryPercent, 100) }),
    ...(b.hours && { hours: [bounded(b.hours[0], 23), bounded(b.hours[1], 23)] }),
    ...(b.onlyIdle === true && { onlyIdle: true }), ...(b.paused === true && { paused: true }),
    ...(b.pauseApps && { pauseApps: strings(b.pauseApps) }),
  };
}
function project(config: ProjectRouting): ProjectRouting {
  const extras = strings(config.extras, 32);
  if (extras.some((name) => /[\x00-\x1f:\\]/.test(name) || name.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git"))) {
    throw new Error("Shared files must be individual paths inside the project.");
  }
  if (config.setup !== undefined && (typeof config.setup !== "string" || config.setup.length > 8192)) throw new Error("Invalid setup command.");
  const picked = pickedMachine(config.target);
  return { ...(picked && { target: target(picked) }), shareWith: strings(config.shareWith), extras,
    ...(config.setup?.trim() && { setup: config.setup.trim() }) };
}
export function checkedSettings(input: MachineSettings): MachineSettings {
  const picked = pickedMachine(input.target);
  return {
    ...(picked && { target: target(picked) }), hostCompute: input.hostCompute === true, budget: budget(input.budget),
    specialties: strings(input.specialties),
    notifyPressure: input.notifyPressure === true,
    projects: Object.fromEntries(Object.entries(input.projects).map(([id, entry]) => [target(id), project(entry)])),
    chats: Object.fromEntries(Object.entries(input.chats).filter(([, entry]) => pickedMachine(entry)).map(([id, entry]) => [target(id), target(entry)])),
    wake: Object.fromEntries(Object.entries(input.wake).map(([id, entry]) => {
      if (typeof entry.mac !== "string" || !/^(?:[\da-f]{2}[:-]?){5}[\da-f]{2}$/i.test(entry.mac)) throw new Error("Enter a valid Ethernet MAC address.");
      return [target(id), { mac: entry.mac, automatic: entry.automatic === true }];
    })),
  };
}

interface State {
  settings: MachineSettings;
  history: History;
  trusted: Record<string, string>;
  jobs: MachineJob[];
  workspaces: WorkspaceLink[];
  pending: MachineSnapshot["pending"];
}

export class MachineState {
  #writes = Promise.resolve();
  #path: string;
  readonly data: State = { settings: structuredClone(DEFAULT_MACHINE_SETTINGS), history: {}, trusted: {}, jobs: [], workspaces: [], pending: [] };
  error?: string;
  constructor(private readonly dir: string) {
    this.#path = join(dir, "machines.json");
    try {
      const value = JSON.parse(readFileSync(this.#path, "utf8")) as State;
      if (!Array.isArray(value.workspaces) || !Array.isArray(value.jobs) || !Array.isArray(value.pending)) throw new Error("Invalid machine records.");
      this.data = { ...this.data, ...value, settings: checkedSettings(value.settings) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.error = "Cannot load " + this.#path + ". Check the file before changing machine settings.";
    }
  }

  /** A replaced server at the same id cannot inherit project transfer consent. */
  reconcile(connections: ConnectionInfo[]) {
    let changed = false;
    for (const [id, identity] of Object.entries(this.data.trusted)) {
      const conn = connections.find((entry) => entry.id === id);
      if (conn && (conn.fingerprint || conn.url) === identity) continue;
      for (const cfg of Object.values(this.data.settings.projects)) cfg.shareWith = cfg.shareWith.filter((key) => key !== id);
      delete this.data.trusted[id];
      changed = true;
    }
    return changed;
  }

  async configure(patch: Partial<MachineSettings>, connections: ConnectionInfo[]) {
    if (this.error) throw new Error(this.error);
    if (this.reconcile(connections) && patch.projects) {
      await this.save();
      throw new Error("The paired computers changed. Check project sharing and try again.");
    }
    const settings = checkedSettings({ ...this.data.settings, ...patch });
    const trusted: Record<string, string> = {};
    for (const project of Object.values(settings.projects)) {
      for (const id of project.shareWith) {
        const conn = connections.find((entry) => entry.id === id);
        if (!conn || conn.kind !== "remote" || !conn.url) throw new Error("Select a connected machine to share this project.");
        trusted[id] = conn.fingerprint || conn.url;
      }
    }
    // Do not authorize compute or file sharing until consent is durably recorded.
    return this.#persist({ trusted, settings });
  }

  save() { return this.#persist(); }

  #persist(change?: Pick<State, "trusted" | "settings">) {
    if (this.error) return Promise.reject(new Error(this.error));
    const write = this.#writes.then(async () => {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const tmp = this.#path + "." + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify(change ? { ...this.data, ...change } : this.data), { mode: 0o600, flag: "wx" });
        await rename(tmp, this.#path);
        if (change) Object.assign(this.data, change);
      } finally { await rm(tmp, { force: true }).catch(() => {}); }
    });
    this.#writes = write.catch(() => {});
    return write;
  }

  async flush() { await this.#writes; }
}
