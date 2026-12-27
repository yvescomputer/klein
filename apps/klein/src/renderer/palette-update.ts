import { useEffect, useMemo, useState } from "react";
import type { UpdateStatus } from "../shared/ipc.js";
import { updateAction } from "../shared/update-action.js";

/** Read local state on open. Only an explicit check should contact GitHub. */
export function usePaletteUpdate() {
  const [version, setVersion] = useState("");
  const [status, setStatus] = useState<UpdateStatus>();
  useEffect(() => {
    const api = window.klein;
    if (!api?.about || !api.onUpdateStatus) return;
    let live = true;
    const off = api.onUpdateStatus(setStatus);
    void api.about().then((info) => {
      if (!live) return;
      setVersion(info.version);
      // A download may have finished while the snapshot was in flight.
      setStatus(current => current ?? info.update);
    }, () => { /* Search stays usable while the desktop bridge is unavailable. */ });
    return () => {
      live = false;
      off();
    };
  }, []);

  return useMemo(() => {
    if (!status) return null;
    const action = updateAction(version, status);
    if (!action) return null;
    const run = async () => {
      if (action.busy) return;
      if (status.state === "available" && status.url) {
        window.open(status.url);
        return;
      }
      try {
        if (status.state === "ready") {
          await window.klein.installUpdate();
        } else {
          // Status events also cover downloads continuing after this call returns.
          setStatus({ state: "checking" });
          const result = await window.klein.checkForUpdates();
          setStatus(current => current?.state === "checking" ? result : current);
        }
      } catch {
        setStatus({ state: "error", error: "Couldn’t update Klein. Try again." });
      }
    };
    return { ...action, state: status.state, run };
  }, [version, status]);
}
