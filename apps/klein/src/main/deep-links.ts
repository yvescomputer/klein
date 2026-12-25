/**
 * klein:// links, from a browser, a script or another app (an MCP client can link
 * to its coding sessions this way):
 *
 *   klein://chat/<id>                  the chat with this id, or the one holding
 *                                      this hosted session, opened
 *   klein://chat/<id>?server=<server>  a session hosted on that server: opened in
 *                                      the chat that holds it, or in a new chat
 *                                      that attaches to it
 *
 * `server` names a server saved under Manage connections: its id, its label,
 * its address, or just the address's host name (any case). A link never adds a
 * server, and opening a chat sends nothing to its agent.
 */
import type { UserInput } from "@klein-kit/core";
import type { ConnectionInfo, TranscriptMessage } from "../shared/ipc.js";
import type { HostedHistory } from "./connections.js";

export const DEEP_LINK_SCHEME = "klein";

export type DeepLink =
  | { kind: "chat"; id: string; server?: string }
  | { kind: "invalid"; reason: string };

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Reads a klein:// link; anything that isn't one Klein knows is `invalid`, with why. */
export function parseDeepLink(raw: string): DeepLink {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { kind: "invalid", reason: "That isn't a link." };
  }
  if (url.protocol !== `${DEEP_LINK_SCHEME}:`) return { kind: "invalid", reason: `Not a ${DEEP_LINK_SCHEME}:// link.` };
  // klein://chat/… has the action as its host; klein:chat/… has it in its path.
  const parts = [url.host, ...url.pathname.split("/")].map(decoded).filter((part) => part !== "");
  const [action, ...rest] = parts;
  const param = (name: string) => {
    const value = url.searchParams.get(name)?.trim();
    return value !== undefined && value !== "" ? value : undefined;
  };
  switch (action?.toLowerCase()) {
    case "chat": {
      const id = rest[0] ?? param("id");
      if (id === undefined || !/^[\w.:-]{1,200}$/.test(id)) return { kind: "invalid", reason: "The link names no chat." };
      const server = param("server");
      return { kind: "chat", id, ...(server !== undefined ? { server } : {}) };
    }
    case "connect":
      return { kind: "invalid", reason: "Pairing links are for Klein on a phone. Add a server under Manage connections… instead." };
    default:
      return { kind: "invalid", reason: `Klein doesn't know what to do with ${DEEP_LINK_SCHEME}://${action ?? ""}.` };
  }
}

/** The klein:// links on a command line (how Linux and Windows hand them over). */
export function linksInArgv(argv: readonly string[]): string[] {
  return argv.filter((arg) => arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`));
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * The saved server a link's `server` means: by id, label, address, or the
 * address's host name, in that order. A host name only counts when one
 * server has it.
 */
export function findLinkedServer(connections: readonly ConnectionInfo[], wanted: string): ConnectionInfo | undefined {
  const remotes = connections.filter((connection) => connection.kind === "remote");
  const name = wanted.trim().toLowerCase();
  const trimmed = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();
  const byHost = remotes.filter((connection) => connection.url !== undefined && hostOf(connection.url) === name);
  return (
    remotes.find((connection) => connection.id === wanted)
    ?? remotes.find((connection) => connection.label.trim().toLowerCase() === name)
    ?? remotes.find((connection) => connection.url !== undefined && trimmed(connection.url) === trimmed(wanted))
    ?? (byHost.length === 1 ? byHost[0] : undefined)
  );
}

/** The fields of a saved chat a link is matched against. */
export interface LinkableChat {
  id: string;
  connectionId: string;
  hostedSessionId?: string;
}

/**
 * The saved chat a link opens: the one with that id, else the one holding
 * that hosted session (on the named server, when the link names one).
 */
export function findLinkedChat<T extends LinkableChat>(chats: readonly T[], id: string, connectionId?: string): T | undefined {
  const onServer = (chat: T) => connectionId === undefined || chat.connectionId === connectionId;
  return chats.find((chat) => chat.id === id && onServer(chat)) ?? chats.find((chat) => chat.hostedSessionId === id && onServer(chat));
}

/** A prompt as the chat shows it: its text, and the names of the files it carried. */
export function inputText(input: UserInput | undefined): string {
  if (input === undefined) return "";
  if (typeof input === "string") return input.trim();
  const text = input.map((part) => (part.type === "text" ? part.text : "")).join("\n").trim();
  const files = input.flatMap((part) => (part.type === "text" ? [] : [part.path.split(/[\\/]/).pop() ?? part.path]));
  return [text, ...(files.length > 0 ? [`Attached: ${files.join(", ")}`] : [])].filter((line) => line !== "").join("\n\n");
}

/** Desktop history is complete. Older servers may only have a recent window of turns. */
export function historyTranscript(history: HostedHistory, previous: TranscriptMessage[] = []): TranscriptMessage[] {
  if ("messages" in history) return history.messages;
  const messages: TranscriptMessage[] = [];
  for (const turn of history.turns) {
    const prompt = inputText(turn.input);
    if (prompt !== "") messages.push({ role: "user", text: prompt, turnId: turn.turnId });
    for (const steer of turn.steered ?? []) {
      const steered = inputText(steer.input);
      if (steered !== "") messages.push({ role: "user", text: steered, turnId: steer.turnId });
    }
    const reply = turn.reply ?? (turn.error !== undefined ? `The turn failed: ${turn.error}` : "");
    if (reply.trim() !== "") messages.push({ role: "assistant", text: reply, turnId: turn.turnId });
  }
  const running = inputText(history.activeInput);
  if (running !== "") {
    messages.push({ role: "user", text: running, ...(history.activeTurnId !== undefined ? { turnId: history.activeTurnId } : {}) });
  }
  for (const steer of history.activeSteers ?? []) {
    const steered = inputText(steer.input);
    if (steered !== "") messages.push({ role: "user", text: steered, turnId: steer.turnId });
  }
  const first = messages[0];
  if (first?.turnId !== undefined) {
    const start = previous.findIndex(item => item.turnId === first.turnId && item.role === first.role);
    if (start > 0) return [...previous.slice(0, start), ...messages];
  }
  return messages;
}
