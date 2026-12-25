// Klein's own tools, whichever agent calls them. Each agent spells an MCP
// tool its own way; rows need to know which are Klein's, to say what was used
// in plain words and draw Klein's mark (no Node or DOM imports).

/** The MCP servers built into Klein, and what a row says one of their tools used. */
const SERVERS = {
  "klein-computer": "the Computer",
  "klein-threads": "Threads",
  "klein-sites": "Sites",
  "klein-ui": "Klein's UI",
  "klein-visualize": "Visuals",
  "klein-checklist": "the Checklist",
} as const;

export type KleinServer = keyof typeof SERVERS;
export const KLEIN_SERVERS = Object.keys(SERVERS) as KleinServer[];

/** klein-threads' tools that work on another computer rather than on a thread. */
const MACHINE_TOOLS = new Set(["list_machines", "run_remote", "remote_job", "stop_remote", "remote_changes"]);

export interface KleinTool {
  server: KleinServer;
  /** The tool's own name, like browser_open. */
  tool: string;
  /** What it used, as the row says it: "Using the Browser". */
  place: string;
}

/**
 * claude: mcp__klein-computer__browser_open · pi: mcp__klein_computer__browser_open
 * codex: klein-computer/browser_open · antigravity: mcp_klein-computer_browser_open
 * opencode: klein-computer_browser_open
 */
const NAME = /^(?:mcp__?)?(klein[-_](?:computer|threads|sites|ui|visualize|checklist))(?:__?|\/)([a-z][a-z_]*)$/;
/** What Antigravity titles a call it makes through call_mcp_tool. */
const TITLE = /^(klein-[a-z]+) · ([a-z][a-z_]*)$/;

/** Which of Klein's own tools a call is; undefined for any other tool. */
export function kleinTool(name: string, title?: string): KleinTool | undefined {
  const match = NAME.exec(name) ?? (name === "call_mcp_tool" && title !== undefined ? TITLE.exec(title) : null);
  if (match === null) return undefined;
  const server = match[1]!.replace("_", "-");
  if (!Object.hasOwn(SERVERS, server)) return undefined;
  const tool = match[2]!;
  const place = tool.startsWith("browser_")
    ? "the Browser"
    : MACHINE_TOOLS.has(tool)
      ? "Machines"
      : SERVERS[server as KleinServer];
  return { server: server as KleinServer, tool, place };
}

/**
 * What the call did there, in a few words: "open example.com", "press key
 * Enter". Text it typed stays out of the row: it may be private.
 */
export function kleinToolDetail(call: KleinTool, args: Record<string, unknown>): string {
  const words = call.tool.replace(/^browser_/, "").replace(/_/g, " ");
  for (const key of ["url", "command", "keys", "app_id", "title"]) {
    const value = args[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    return `${words} ${key === "url" ? shortUrl(value) : value.trim().split("\n", 1)[0]!}`;
  }
  return words;
}

/** An address as people say it: no scheme, www, query or trailing slash. */
function shortUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.host === "") return value;
    return `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}`;
  } catch {
    return value;
  }
}
