import type { MessageBoxOptions } from "electron";
import { updateAction } from "../shared/update-action.js";
import type { Updates } from "./updates.js";

/** Only an explicit Help check opens a sheet. The background timer stays quiet. */
export function macUpdateItem(
  version: string,
  updates: Pick<Updates, "status" | "check">,
  restart: () => Promise<void>,
  show: (options: MessageBoxOptions) => void,
) {
  const action = updateAction(version, updates.status);
  if (!action) return null;
  if (updates.status.state === "ready") {
    return { label: "Restart to Update to " + updates.status.version, enabled: true, click: restart };
  }
  return {
    label: action.busy ? action.label : "Check for Updates…",
    enabled: !action.busy,
    click: async () => {
      if (action.busy) return;
      const status = await updates.check();
      const result = updateAction(version, status);
      if (!result) return;
      if (status.state === "error") {
        show({ type: "warning", message: "Couldn’t update Klein", detail: result.hint });
      } else if (status.state === "current") {
        show({ type: "info", message: "Klein is up to date", detail: result.installed });
      } else if (status.state === "downloading") {
        show({
          type: "info",
          message: "Downloading update…",
          detail: result.hint + "\nChoose Restart to Update when the download is ready.",
        });
      }
    },
  };
}
