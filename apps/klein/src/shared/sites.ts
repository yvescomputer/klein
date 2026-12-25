// Klein Sites: a page or folder an agent publishes, to a host the user picks
// (Cloudflare Pages, GitHub Pages, or this computer over Tailscale), open to
// anyone or behind a password. The agent calls the klein-sites MCP server's
// publish_site; Klein asks the user where and for whom in the chat, deploys
// it (main/sites.ts), and the reply shows a card for it. No Node or DOM
// imports: main, the renderer and the MCP server share this.

/** The agent sees the tool as mcp__klein-sites__publish_site (Codex: klein-sites/publish_site). */
export const SITES_SERVER_NAME = "klein-sites";
export const SITES_PUBLISH_TOOL = "publish_site";
export const SITES_LIST_TOOL = "list_sites";

/** Where the stdio server finds Klein's bridge socket, and the chat's token. */
export const SITES_SOCKET_ENV = "KLEIN_SITES_SOCKET";
export const SITES_TOKEN_ENV = "KLEIN_SITES_TOKEN";

export type SiteHost = "cloudflare" | "github" | "tailnet" | "funnel";
export type SiteAccess = "public" | "password";

export const SITE_HOSTS: readonly SiteHost[] = ["cloudflare", "github", "tailnet", "funnel"];

export const SITE_HOST_LABELS: Record<SiteHost, string> = {
  cloudflare: "Cloudflare Pages",
  github: "GitHub Pages",
  tailnet: "Tailscale",
  funnel: "Tailscale Funnel",
};

/** What Klein keeps about a published site (userData/sites/sites.json); never its password. */
export interface SiteSummary {
  /** Klein's id for it, the `site` an agent passes to update it. */
  id: string;
  title: string;
  host: SiteHost;
  access: SiteAccess;
  url: string;
  publishedAt: number;
  createdAt: number;
  /** The chat that published it last. */
  chatId?: string;
  /** Klein can show its password (it made one up, and the keyring keeps it). */
  passwordKept?: boolean;
  /** Klein can republish it without asking for the password again. */
  keyKept?: boolean;
  /** How many files went up last time. */
  files?: number;
}

/** What the tool result names, for the chat to draw the site's card from. */
export interface ShownSite {
  id: string;
  title: string;
  host: SiteHost;
  access: SiteAccess;
  url: string;
  updated: boolean;
}

const RESULT_MARK = "klein-site:";
const SITE_ID = /^[a-z0-9][a-z0-9-]{2,62}$/;

export function isSiteId(id: string): boolean {
  return SITE_ID.test(id);
}

export function siteResultLine(site: ShownSite): string {
  return `${RESULT_MARK} ${JSON.stringify(site)}`;
}

/** Whether a tool call is publish_site, as Claude Code (mcp__server__tool) or Codex (server/tool) names it. */
export function isSiteTool(name: string): boolean {
  return name === `mcp__${SITES_SERVER_NAME}__${SITES_PUBLISH_TOOL}` || name === `${SITES_SERVER_NAME}/${SITES_PUBLISH_TOOL}`;
}

/** Whether a tool call is any of klein-sites' tools. */
export function isSitesServerTool(name: string): boolean {
  return name.startsWith(`mcp__${SITES_SERVER_NAME}__`) || name.startsWith(`${SITES_SERVER_NAME}/`);
}

/** The site a publish_site call published, from the result Klein gave it; undefined if it published none. */
export function shownSite(output: string): ShownSite | undefined {
  const line = new RegExp(`^${RESULT_MARK} (.+)$`, "m").exec(output)?.[1];
  if (line === undefined) return undefined;
  try {
    const value = JSON.parse(line) as Record<string, unknown>;
    const { id, title, host, access, url, updated } = value;
    if (typeof id !== "string" || !isSiteId(id)) return undefined;
    if (typeof host !== "string" || !SITE_HOSTS.includes(host as SiteHost)) return undefined;
    if (access !== "public" && access !== "password") return undefined;
    if (typeof url !== "string" || new URL(url).protocol !== "https:") return undefined;
    return {
      id,
      title: typeof title === "string" && title.trim() ? title.trim() : "Site",
      host: host as SiteHost,
      access,
      url,
      updated: updated === true,
    };
  } catch {
    return undefined;
  }
}

/** A question card Klein itself puts in a chat (not the agent's), answered over sites:answer. */
export interface SiteQuestion {
  id: string;
  chatId: string;
  title: string;
  /** What is about to go out: where it is, how many files and how big, the first few by name. */
  detail?: string;
  questions: Array<{
    id: string;
    header?: string;
    question: string;
    options: Array<{ label: string; description?: string }>;
    allowOther?: boolean;
    secret?: boolean;
    optional?: boolean;
  }>;
}

export type SitesEvent =
  | { type: "question"; question: SiteQuestion }
  /** The call it was for ended (or timed out) before the user answered. */
  | { type: "question-closed"; id: string }
  | { type: "list"; sites: SiteSummary[] };

/** window.klein.sites. */
export interface SitesApi {
  list(): Promise<SiteSummary[]>;
  /** Answers a Klein question card; null skips it. */
  answer(id: string, answers: Record<string, string[]> | null): Promise<void>;
  /** Takes it down; the note says what Klein couldn't remove (a GitHub repository without the delete_repo scope). */
  unpublish(id: string): Promise<{ note?: string }>;
  /** A new password (or a generated one, with none): every page is encrypted again and republished. Returns the password if Klein made it. */
  changePassword(id: string, password?: string): Promise<{ password?: string }>;
  /** The password Klein generated for it, when the keyring keeps it. */
  password(id: string): Promise<string | undefined>;
  onEvent(listener: (event: SitesEvent) => void): () => void;
}
