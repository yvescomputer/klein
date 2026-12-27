// Holds Claude Code to Klein's stricter modes. Its plan mode, which "Just looking"
// runs in, has its own classifier approve shell commands instead of asking, so a
// harmless-looking `touch` runs and Klein never hears of it. With the setting
// below off, those commands ask, and Klein answers.
import { getAdapter, registerAdapter, type AgentSession, type PermissionMode, type ProviderAdapter } from "@klein-kit/core";

type Control = { sendControlRequest(request: Record<string, unknown>): Promise<unknown> };

const strict = (mode: PermissionMode | undefined) => mode === "read-only" || mode === "ask";

/** The adapter, with every session it starts held to the stricter modes, whether it starts in one or is switched later. */
export function holdingClaude(adapter: ProviderAdapter): ProviderAdapter {
  return {
    ...adapter,
    async createSession(options) {
      const session = await adapter.createSession(options);
      const control = () => session.raw() as Control;
      let held = false;
      const hold = async () => {
        if (held) return;
        await control().sendControlRequest({ subtype: "apply_flag_settings", settings: { useAutoModeDuringPlan: false } });
        held = true;
      };
      const setPermissionMode = session.setPermissionMode.bind(session);
      session.setPermissionMode = async (mode) => {
        if (strict(mode)) await hold();
        // Leaving plan mode goes back to the mode before it. By way of "ask", an
        // approved plan never brings back Auto or Full access unasked.
        if (mode === "read-only" && !strict((session as AgentSession & { permissionMode?: PermissionMode }).permissionMode)) {
          await setPermissionMode("ask");
        }
        await setPermissionMode(mode);
      };
      // A text-only helper has no tools to hold back.
      const { textOnly } = (options.providerOptions ?? {}) as { textOnly?: boolean };
      if (!textOnly && strict(options.permissionMode ?? (options.onPermissionRequest ? "ask" : undefined))) {
        try {
          await hold();
        } catch (error) {
          // Never run with less protection than the chat says it has.
          await session.close().catch(() => undefined);
          throw new Error(`Claude Code couldn’t be limited to this chat’s permission. ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return session;
    },
  };
}

let ready: Promise<void> | undefined;

/** Call before starting a Claude session here. Loads the adapter only then, once. */
export function holdClaudeModes(): Promise<void> {
  return (ready ??= getAdapter("claude").then((adapter) => {
    const holding = holdingClaude(adapter);
    registerAdapter("claude", async () => holding);
  }));
}
