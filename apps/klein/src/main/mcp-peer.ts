import { endianness } from "node:os";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { startedBy } from "@klein-kit/computer";

const IS_LITTLE_ENDIAN = endianness() === "LE";
const IPV4_LOOPBACK_HEX = IS_LITTLE_ENDIAN ? "0100007F" : "7F000001";
const IPV6_MAPPED_LOOPBACK_HEX = IS_LITTLE_ENDIAN
  ? "0000000000000000FFFF00000100007F"
  : "00000000000000000000FFFF7F000001";
const IPV6_LOOPBACK_HEX = IS_LITTLE_ENDIAN
  ? "00000000000000000000000001000000"
  : "00000000000000000000000000000001";

function hexPort(port: number): string {
  return port.toString(16).toUpperCase().padStart(4, "0");
}

function parseProcNetLine(
  content: string,
  expectedLocal: string,
  expectedRemote: string,
): { uid: number; inode: string } | undefined {
  let start = content.indexOf("\n") + 1;
  if (start <= 0) return undefined;
  while (start < content.length) {
    let end = content.indexOf("\n", start);
    if (end < 0) end = content.length;
    const line = content.slice(start, end);
    start = end + 1;
    if (!line.includes(expectedLocal)) continue;
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split(/\s+/);
    // Format: sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode ...
    if (cols.length < 10) continue;
    if (cols[1] === expectedLocal && cols[2] === expectedRemote && cols[3] === "01") {
      const uid = Number(cols[7]);
      const inode = cols[9]!;
      if (Number.isInteger(uid) && inode !== "" && inode !== "0") {
        return { uid, inode };
      }
    }
  }
  return undefined;
}

function readProcFileSync(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Find the Linux socket `(uid, inode)` for the client end of a loopback TCP connection. */
export async function findLinuxLoopbackSocket(
  localPort: number,
  remotePort: number,
  remoteAddress: string,
  procRoot = "/proc",
): Promise<{ uid: number; inode: string } | undefined> {
  const clientPort = hexPort(remotePort);
  const serverPort = hexPort(localPort);

  if (remoteAddress === "127.0.0.1") {
    const tcp = readProcFileSync(`${procRoot}/net/tcp`);
    if (tcp !== undefined) {
      const hit = parseProcNetLine(
        tcp,
        `${IPV4_LOOPBACK_HEX}:${clientPort}`,
        `${IPV4_LOOPBACK_HEX}:${serverPort}`,
      );
      if (hit) return hit;
    }
  }

  // Handle IPv4-mapped IPv6 (`::ffff:127.0.0.1`) or native IPv6 loopback (`::1`).
  if (remoteAddress === "::ffff:127.0.0.1" || remoteAddress === "::1" || remoteAddress === "127.0.0.1") {
    const tcp6 = readProcFileSync(`${procRoot}/net/tcp6`);
    if (tcp6 !== undefined) {
      const addrHex = remoteAddress === "::1" ? IPV6_LOOPBACK_HEX : IPV6_MAPPED_LOOPBACK_HEX;
      const hit = parseProcNetLine(tcp6, `${addrHex}:${clientPort}`, `${addrHex}:${serverPort}`);
      if (hit) return hit;
    }
  }

  return undefined;
}

function processHoldsSocketInode(pid: number, target: string, procRoot: string): boolean {
  let fds: string[];
  try {
    fds = readdirSync(`${procRoot}/${pid}/fd`);
  } catch {
    return false;
  }
  // Scan from highest fd down: freshly opened HTTP client sockets sit near the top,
  // and synchronous procfs readlinks avoid serial libuv threadpool hops.
  for (let i = fds.length - 1; i >= 0; i -= 1) {
    try {
      if (readlinkSync(`${procRoot}/${pid}/fd/${fds[i]}`) === target) return true;
    } catch {
      // fd closed concurrently or unreadable
    }
  }
  return false;
}

async function directChildren(pid: number, procRoot: string): Promise<number[] | undefined> {
  let tids: string[];
  try {
    tids = await readdir(`${procRoot}/${pid}/task`);
  } catch {
    return undefined;
  }
  let sawChildrenFile = false;
  const kids = new Set<number>();
  for (const tid of tids) {
    try {
      const text = await readFile(`${procRoot}/${pid}/task/${tid}/children`, "utf8");
      sawChildrenFile = true;
      for (const token of text.trim().split(/\s+/)) {
        if (!token) continue;
        const n = Number(token);
        if (Number.isInteger(n) && n > 0) kids.add(n);
      }
    } catch {
      // Thread exited or CONFIG_PROC_CHILDREN unavailable
    }
  }
  return sawChildrenFile ? [...kids] : undefined;
}

async function childrenFromProcStat(procRoot: string): Promise<Map<number, number[]>> {
  const byParent = new Map<number, number[]>();
  let entries: string[];
  try {
    entries = await readdir(procRoot);
  } catch {
    return byParent;
  }
  await Promise.all(
    entries.map(async (entry) => {
      if (!/^\d+$/.test(entry)) return;
      const pid = Number(entry);
      try {
        const stat = await readFile(`${procRoot}/${entry}/stat`, "utf8");
        const closeParen = stat.lastIndexOf(")");
        if (closeParen < 0) return;
        // Fields after ") ": state ppid ...
        const rest = stat.slice(closeParen + 2).split(" ");
        const ppid = Number(rest[1]);
        if (!Number.isInteger(ppid) || ppid <= 0) return;
        let list = byParent.get(ppid);
        if (!list) {
          list = [];
          byParent.set(ppid, list);
        }
        list.push(pid);
      } catch {
        // Process exited or inaccessible
      }
    }),
  );
  return byParent;
}

async function ancestorOrDescendantHoldsInode(ancestor: number, inode: string, procRoot: string): Promise<boolean> {
  const target = `socket:[${inode}]`;
  // Fast path: 99% of agent HTTP MCP calls come directly from the spawned agent process.
  if (processHoldsSocketInode(ancestor, target, procRoot)) return true;

  // Walk descendants via /proc/<pid>/task/*/children (zero subprocess spawns).
  const visited = new Set<number>([ancestor]);
  const queue: number[] = [];
  let fallbackMap: Map<number, number[]> | undefined;

  const enqueueChildren = async (pid: number): Promise<void> => {
    let kids = await directChildren(pid, procRoot);
    if (kids === undefined) {
      fallbackMap ??= await childrenFromProcStat(procRoot);
      kids = fallbackMap.get(pid) ?? [];
    }
    for (const child of kids) {
      if (!visited.has(child)) {
        visited.add(child);
        queue.push(child);
      }
    }
  };

  await enqueueChildren(ancestor);
  while (queue.length > 0) {
    const pid = queue.shift()!;
    if (processHoldsSocketInode(pid, target, procRoot)) return true;
    await enqueueChildren(pid);
  }
  return false;
}

/**
 * Pure-`/proc` Linux loopback peer check matching macOS `startedBy`: verifies
 * the client socket belongs to the same OS UID AND is held by the spawned
 * agent CLI process or one of its descendants. Fails closed on any error or
 * unknown `agentPid`.
 */
export function linuxStartedBy<T>(
  agent: number | ((binding: T) => number | undefined),
  procRoot = "/proc",
): (socket: Socket, binding: T) => Promise<boolean> {
  return async (socket, binding) => {
    const ancestor = typeof agent === "number" ? agent : agent(binding);
    if (ancestor === undefined || !Number.isInteger(ancestor) || ancestor <= 0) return false;
    const remoteAddress = socket.remoteAddress;
    if (
      (remoteAddress !== "127.0.0.1" && remoteAddress !== "::ffff:127.0.0.1" && remoteAddress !== "::1") ||
      socket.localPort === undefined ||
      socket.remotePort === undefined
    ) {
      return false;
    }
    try {
      const sock = await findLinuxLoopbackSocket(socket.localPort, socket.remotePort, remoteAddress, procRoot);
      if (!sock) return false;
      const myUid = process.getuid?.();
      if (myUid !== undefined && sock.uid !== myUid) return false;
      return await ancestorOrDescendantHoldsInode(ancestor, sock.inode, procRoot);
    } catch {
      return false;
    }
  };
}

/**
 * Platform-appropriate `McpHttpServer` peer check:
 * - macOS: `startedBy` (`lsof` + `ps`)
 * - Linux: pure-`/proc` `linuxStartedBy` (UID + descendant PID socket inode)
 * - Windows / others: `undefined` (loopback + 256-bit token + Host/Origin checks)
 */
export function mcpHttpPeer<T>(
  platform: NodeJS.Platform,
  agent: (binding: T) => number | undefined,
): ((socket: Socket, binding: T) => Promise<boolean>) | undefined {
  if (platform === "darwin") return startedBy(agent);
  if (platform === "linux") return linuxStartedBy(agent);
  return undefined;
}
