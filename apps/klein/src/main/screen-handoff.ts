// hand_off_screen: an agent asks the person to do one step on a computer's
// real screen and waits. The tool does nothing itself, so read-only chats may
// use it too, and so may chats whose agents don't use the computer. The agent
// gets words back: no picture, no input path, no ticket.
import type { ToolDefinition } from "@klein-kit/computer";

export const SCREEN_INSTRUCTIONS =
  "Blocked on any machine by a password, 2FA code, system dialog or lock screen: hand_off_screen instead of giving up. Never ask for the password in chat. Check the result afterwards.";

export const SCREEN_TOOL: ToolDefinition<"hand_off_screen"> = {
  name: "hand_off_screen",
  title: "Hand the screen to the user",
  description:
    "Open this computer's (or paired `machine`'s) real screen to the user, who does the step from their phone or Klein. Blocks until they hand back.",
  inputSchema: {
    type: "object",
    properties: { reason: { type: "string", maxLength: 500 }, machine: { type: "string" } },
    required: ["reason"],
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

/** How long a handoff waits; the tool call itself may take 30 minutes. */
export const HANDOFF_MS = 25 * 60_000;
