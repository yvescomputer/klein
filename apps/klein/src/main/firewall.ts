import { readFile } from "node:fs/promises";

/** The address a phone reaches the mobile server on, with its prefix (192.168.1.20/24). */
export interface FirewallTarget {
  address: string;
  cidr: string;
  /** The interface it sits on (wlan0); rules for another one don't let it in. */
  interface?: string;
}

/**
 * The command that lets the local network reach `port`, when ufw (on by
 * default on Omarchy and Ubuntu) would silently drop a phone's connection to
 * it; undefined when it wouldn't, or when that can't be told. Reads ufw's
 * own files, which need no root: nothing is run.
 */
export async function ufwHint(port: number, target: FirewallTarget): Promise<string | undefined> {
  if (process.platform !== "linux") return undefined;
  const read = (path: string) => readFile(path, "utf8").catch(() => undefined);
  const [conf, defaults, rules] = await Promise.all([
    read("/etc/ufw/ufw.conf"),
    read("/etc/default/ufw"),
    read("/etc/ufw/user.rules"),
  ]);
  if (conf === undefined || defaults === undefined || rules === undefined) return undefined;
  return ufwDrops({ conf, defaults, rules }, port, target) ? ufwAllowCommand(port, target.cidr) : undefined;
}

/**
 * Whether ufw, as configured in these files, drops incoming TCP from the
 * target's subnet to address:port. Errs towards "no": a rule it can't place
 * counts as letting the port in, so a hint never shows for a port that is open.
 */
export function ufwDrops(
  files: { conf: string; defaults: string; rules: string },
  port: number,
  target: FirewallTarget,
): boolean {
  if (!/^\s*ENABLED\s*=\s*"?yes"?\s*$/im.test(files.conf)) return false;
  const policy = /^\s*DEFAULT_INPUT_POLICY\s*=\s*"?(\w+)"?\s*$/m.exec(files.defaults)?.[1]?.toUpperCase();
  if (policy !== "DROP" && policy !== "REJECT") return false;
  for (const line of files.rules.split("\n")) {
    if (!/^-A ufw-user-input\b/.test(line) || !/-j (ACCEPT|ufw-user-limit-accept)\b/.test(line)) continue;
    const proto = /\s-p (\S+)/.exec(line)?.[1];
    if (proto !== undefined && proto !== "tcp" && proto !== "all") continue;
    const destination = /\s-d (\S+)/.exec(line)?.[1];
    if (destination !== undefined && !inCidr(target.address, destination)) continue;
    // `ufw allow in on tailscale0`, as Tailscale's guide has it, says nothing about the Wi-Fi.
    const inbound = /\s-i (\S+)/.exec(line)?.[1];
    if (inbound !== undefined && target.interface !== undefined && !interfaceMatches(inbound, target.interface)) continue;
    // A rule for one address (`ufw allow from 192.168.1.5`) doesn't let every phone in.
    const source = /\s-s (\S+)/.exec(line)?.[1];
    if (source !== undefined && coversSubnet(source, target.cidr) === false) continue;
    const ports = /\s--dports? (\S+)/.exec(line)?.[1];
    if (ports === undefined || portListed(ports, port)) return false;
  }
  return true;
}

/** `sudo ufw allow` for just the local subnet, which is all a phone on the same Wi-Fi needs. */
export function ufwAllowCommand(port: number, cidr: string): string {
  const subnet = networkOf(cidr);
  return subnet === undefined
    ? `sudo ufw allow ${port}/tcp comment 'Klein mobile'`
    : `sudo ufw allow from ${subnet} to any port ${port} proto tcp comment 'Klein mobile'`;
}

/** "80", "80,443" or "12000:13000" (iptables multiport syntax). */
function portListed(list: string, port: number): boolean {
  return list.split(",").some((entry) => {
    const [low, high = low] = entry.split(":").map(Number);
    return low !== undefined && high !== undefined && port >= low && port <= high;
  });
}

/** iptables' -i: an exact name, or a prefix ending in "+" (wl+). */
function interfaceMatches(pattern: string, name: string): boolean {
  return pattern.endsWith("+") ? name.startsWith(pattern.slice(0, -1)) : pattern === name;
}

/** Whether source CIDR `rule` takes in all of `cidr`'s subnet; undefined when either can't be read. */
function coversSubnet(rule: string, cidr: string): boolean | undefined {
  const [base = "", bits = "32"] = rule.split("/");
  const [address = "", own = "32"] = cidr.split("/");
  const prefix = Number(bits);
  const subnet = Number(own);
  if (ipv4(base) === undefined || ipv4(address) === undefined || !(prefix >= 0 && prefix <= 32)) return undefined;
  if (!(subnet >= 0 && subnet <= 32)) return undefined;
  return prefix <= subnet && inCidr(address, rule);
}

function ipv4(address: string): number | undefined {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined;
  return parts.reduce((value, part) => value * 256 + part, 0);
}

function inCidr(address: string, cidr: string): boolean {
  const [base = "", bits = "32"] = cidr.split("/");
  const value = ipv4(address);
  const start = ipv4(base);
  const prefix = Number(bits);
  if (value === undefined || start === undefined || !(prefix >= 0 && prefix <= 32)) return false;
  const size = 2 ** (32 - prefix);
  return Math.floor(value / size) === Math.floor(start / size);
}

/** 192.168.1.20/24 → 192.168.1.0/24; undefined for a single host or anything unparsable. */
function networkOf(cidr: string): string | undefined {
  const [address = "", bits = ""] = cidr.split("/");
  const value = ipv4(address);
  const prefix = Number(bits);
  if (value === undefined || !Number.isInteger(prefix) || prefix < 8 || prefix > 30) return undefined;
  const size = 2 ** (32 - prefix);
  const start = Math.floor(value / size) * size;
  const octets = [24, 16, 8, 0].map((shift) => Math.floor(start / 2 ** shift) % 256);
  return `${octets.join(".")}/${prefix}`;
}
