import { useEffect, useState } from "react";
import { TextArea } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import type { AboutInfo } from "../shared/ipc.js";
import { supportPlatform, supportVersion } from "../shared/support.js";

// Build from scratch. The update object may include a URL, a local path or a
// server error. Never serialize it or attach logs, environment or renderer state.
export function supportReport(info: AboutInfo | null, platform?: string): string {
  const state = info?.update?.state;
  return [
    `Klein ${supportVersion(info?.version)}`,
    `Electron ${supportVersion(info?.electron)}`,
    `Platform: ${supportPlatform(platform)}`,
    `Update: ${state && ["idle", "checking", "current", "downloading", "ready", "available", "error", "unsupported"].includes(state) ? state : "unknown"}`,
  ].join("\n");
}

export function SupportDiagnostics({ platform = document.body.dataset.platform }: { platform?: string }) {
  const [report, setReport] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => window.klein.about()).then(
      (info) => { if (active) setReport(supportReport(info, platform)); },
      () => { if (active) setStatus("Couldn't load diagnostics. Reopen Help to try again."); },
    );
    return () => { active = false; };
  }, [platform]);

  return (
    <div className="settings-row stacked">
      <label className="settings-label">
        <small>Review these details before sharing. Klein copies only the text below. Nothing is sent.</small>
        <TextArea aria-label="Diagnostics preview" readOnly rows={4} value={report} />
      </label>
      <div>
        <CopyButton
          appearance="both"
          label="Copy diagnostics"
          disabled={!report}
          text={report}
          onResult={(ok) => setStatus(ok ? "Copied to clipboard." : "Clipboard unavailable. Select the text above to copy it manually.")}
        />
      </div>
      <span className="settings-note" role="status">{status}</span>
    </div>
  );
}
