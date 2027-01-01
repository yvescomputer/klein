import { useEffect, useRef } from "react";
import { LOCAL_CONNECTION_ID, type ConnectionStatus } from "../shared/ipc.js";

/**
 * Loads what another computer offers when it comes into view, and again each
 * time it connects. Not on its way down: loading connects, so asking about
 * every change of an unreachable one would dial it without pause.
 */
export function useRemoteScope(scope: string, status: ConnectionStatus | undefined, load: (connectionId: string) => Promise<void>): void {
  const shown = useRef<string>(LOCAL_CONNECTION_ID);
  useEffect(() => {
    const entered = shown.current !== scope;
    shown.current = scope;
    if (scope !== LOCAL_CONNECTION_ID && (entered || status === "connected")) void load(scope);
  }, [load, scope, status]);
}
