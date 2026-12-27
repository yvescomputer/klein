import type { UpdateStatus } from "./ipc.js";
import { releaseChannel } from "./releases.js";

/** The palette and macOS Help menu operate on the same local installation. */
export function updateAction(version: string, status: UpdateStatus) {
  const channel = releaseChannel(version);
  if (!channel || status.state === "unsupported") return null;
  const installed = (channel === "next" ? "Nightly" : "Stable") + " " + version;
  const target = status.version ? installed + " → " + status.version : installed;
  switch (status.state) {
    case "checking":
      return { installed, label: "Checking for updates…", hint: installed, busy: true };
    case "downloading":
      return { installed, label: "Downloading update…", hint: target, busy: true };
    case "ready":
      return { installed, label: "Restart to update", hint: target, busy: false };
    case "available":
      return { installed, label: "View update", hint: target, busy: false };
    case "error":
      return { installed, label: "Retry update", hint: status.error ?? "Update failed", busy: false };
    case "current":
      return { installed, label: "Check for updates", hint: installed + " · Up to date", busy: false };
    default:
      return { installed, label: "Check for updates", hint: installed, busy: false };
  }
}
