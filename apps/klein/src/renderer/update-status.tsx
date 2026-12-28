import { useEffect, useState } from "react";
import type { UpdateStatus } from "../shared/ipc.js";
import { Button } from "./controls.js";
import { CircleAlert, Download } from "./icons/index.js";

/** Where the app's own updates stand; null until the main process answers. */
export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const off = window.klein.onUpdateStatus(setStatus);
    // A reloaded window missed the events so far.
    void window.klein.about().then((info) => {
      if (alive) setStatus((current) => current ?? info.update);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);
  return status;
}

/** "Downloading 1.2.0, 43%", the same words in Settings and the toolbar's tooltip. */
export function downloadText({ version = "an update", percent }: UpdateStatus): string {
  // The whole file is here, and the installer is still checking it.
  if (percent === 100) return `Preparing ${version}…`;
  return percent === undefined ? `Downloading ${version}…` : `Downloading ${version}, ${percent}%`;
}

/**
 * An update on its way, or one that needs a hand. Failures Klein is about to
 * retry stay in Settings: being offline for a minute is not news.
 */
export function UpdateNews({ onShow }: { onShow: () => void }) {
  const status = useUpdateStatus();
  if (status?.state === "downloading") {
    return (
      <Button size="sm" variant="ghost" className="bar-update" data-quiet="" aria-label={downloadText(status)} onClick={onShow} title={downloadText(status)}>
        <Download aria-hidden="true" size={14} />
        <span>{status.percent === 100 ? "Preparing update…" : `Updating${status.percent === undefined ? "…" : ` ${status.percent}%`}`}</span>
      </Button>
    );
  }
  if (status?.state === "error" && status.retryAt === undefined) {
    return (
      <Button size="sm" variant="ghost" className="bar-update" data-quiet="" aria-label="Couldn’t update" onClick={onShow} title={status.error}>
        <CircleAlert aria-hidden="true" size={14} />
        <span>Couldn’t update</span>
      </Button>
    );
  }
  return null;
}
