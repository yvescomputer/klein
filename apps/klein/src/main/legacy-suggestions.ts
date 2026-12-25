import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "../shared/ipc.js";
import type { WorkspaceLink } from "./session-service.js";

/**
 * An older Linux service drops settings it doesn't know. Keep the opt-in
 * beside its workspace until a service with reply:suggest takes over.
 * Only the service writes workspace.json.
 */
export class LegacySuggestions {
  private readonly marker: string;
  enabled: boolean;

  constructor(profile: string) {
    this.marker = join(profile, "pending-composer-suggestions");
    this.enabled = existsSync(this.marker);
  }

  save(value: unknown): void {
    if (typeof value !== "boolean" || value === this.enabled) return;
    if (value) writeFileSync(this.marker, "", { mode: 0o600 });
    else rmSync(this.marker, { force: true });
    this.enabled = value;
  }

  settings(settings: Settings): Settings {
    return { ...settings, composerSuggestions: this.enabled };
  }

  async migrate(link: Pick<WorkspaceLink, "call">): Promise<void> {
    if (!this.enabled) return;
    const saved = await link.call<Settings>("invoke", {
      channel: "settings:patch", args: [{ composerSuggestions: true }],
    });
    if (saved.composerSuggestions) this.save(false);
  }
}
