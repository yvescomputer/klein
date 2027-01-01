import type { AgentSession } from "@klein-kit/core";
import type { TranscriptMessage } from "../shared/ipc.js";

/** What a mirror of a session on another computer knows beyond any other session. */
type Mirror = Pick<AgentSession, "id"> & {
  replay?: "cursor" | "snapshot";
  activeTurnId?: string;
  settledTurnIds?: readonly string[];
};

/**
 * Whether a chat picked up again on another computer may lack output from while
 * Klein was closed. Without a replay from where the chat ended, only the turns
 * say: a computer that restarted can't replay, though nothing ran there since.
 */
export function missedOutput(session: Mirror, transcript: readonly TranscriptMessage[], cursor: number | undefined): boolean {
  if (cursor !== undefined && session.replay !== "snapshot") return false;
  if (session.activeTurnId !== undefined) return true;
  const last = session.settledTurnIds?.at(-1);
  return last === undefined || !transcript.some((message) => message.role === "assistant" && message.turnId === last);
}
