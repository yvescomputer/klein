// Rejected ipcMain.handle callbacks can be printed verbatim to stderr. Return
// a value instead and reconstruct the user-facing error only in preload.
// Wrapping successes too keeps arbitrary provider/tool results unambiguous.
type Reply<T> = { ok: true; value: T } | { ok: false; message: string };

export async function ipcReply<T>(read: () => T | Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : typeof error === "string" ? error : "Klein couldn't complete the request." };
  }
}

export function ipcValue<T>(reply: Reply<T>): T {
  if (!reply.ok) throw new Error(reply.message);
  return reply.value;
}
