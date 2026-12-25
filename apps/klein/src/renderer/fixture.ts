import type { GitStatus } from "../shared/ipc.js";
import { nextId, type TimelineItem } from "./timeline.js";

/** Static timeline used by `DEMO_FIXTURE=1` to preview every item kind without a backend. */
export function fixtureItems(): TimelineItem[] {
  return [
    // An earlier turn that left files behind, for the details panel's file list.
    { kind: "user", id: nextId(), text: "Add a backoff helper we can reuse.", at: Date.now() - 300_000, turnId: "fixture-turn-0" },
    // Background work that outlived its turn: it shows in the composer's dock.
    {
      kind: "subagent",
      id: nextId(),
      subId: "bg-research",
      name: "general-purpose",
      task: "Research which directory sites list developer tools and how each one takes a new listing",
      native: true,
      background: true,
      status: "running",
      startedAt: Date.now() - 225_000,
      items: [
        {
          kind: "tool",
          id: nextId(),
          toolId: "bg-research-t1",
          name: "WebFetch",
          toolKind: "web",
          title: "https://alternativeto.net/about/submit",
          input: { url: "https://alternativeto.net/about/submit" },
          output: "",
          status: "running",
        },
      ],
    },
    {
      kind: "subagent",
      id: nextId(),
      subId: "bg-audit",
      task: "pnpm --filter web build --watch",
      native: true,
      background: true,
      agentKind: "shell",
      status: "running",
      startedAt: Date.now() - 290_000,
      items: [],
    },
    { kind: "assistant", id: nextId(), text: "Added `backoff()` in `src/lib/backoff.ts` and used it from the fetch helper.", streaming: false },
    {
      kind: "changes",
      id: nextId(),
      turnId: "fixture-turn-0",
      source: "git",
      restorable: true,
      files: [
        { path: "src/lib/backoff.ts", status: "added", additions: 24, deletions: 0, patch: "" },
        { path: "src/lib/fetch.ts", status: "modified", additions: 9, deletions: 3, patch: "" },
        { path: "src/lib/fetch.test.ts", status: "modified", additions: 31, deletions: 2, patch: "" },
      ],
    },
    {
      kind: "user",
      id: nextId(),
      text: "Add retry logic to the fetch helper and run the tests.",
      at: Date.now() - 24_000,
      attachments: [
        {
          id: "fixture-attachment",
          name: "retry-waterfall.png",
          path: "/Users/demo/Desktop/retry-waterfall.png",
          previewUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360' viewBox='0 0 640 360'%3E%3Crect width='640' height='360' fill='%23161920'/%3E%3Cpath d='M70 250L180 190L285 215L390 120L545 80' fill='none' stroke='%236ca8ff' stroke-width='8' stroke-linecap='round'/%3E%3Ccircle cx='180' cy='190' r='12' fill='%23f1b765'/%3E%3Ccircle cx='390' cy='120' r='12' fill='%23f1b765'/%3E%3Ctext x='70' y='310' fill='%23dce3ec' font-family='sans-serif' font-size='24'%3ERetry latency waterfall%3C/text%3E%3C/svg%3E",
          kind: "image",
          mimeType: "image/png",
          size: 184_320,
        },
      ],
    },
    {
      kind: "reasoning",
      id: nextId(),
      text: "The helper lives in src/lib/fetch.ts. I should wrap the request in an exponential backoff loop and make the retry count configurable.",
      streaming: false,
    },
    {
      kind: "plan",
      id: nextId(),
      steps: [
        { text: "Read the current fetch helper", status: "completed" },
        { text: "Add exponential backoff with jitter", status: "in_progress" },
        { text: "Run the test suite", status: "pending" },
      ],
    },
    {
      kind: "tool",
      id: nextId(),
      toolId: "t1",
      name: "Read",
      toolKind: "file_read",
      title: "src/lib/fetch.ts",
      input: { path: "src/lib/fetch.ts" },
      output: "",
      status: "success",
    },
    {
      kind: "tool",
      id: nextId(),
      toolId: "t2",
      name: "Edit",
      toolKind: "file_edit",
      title: "src/lib/fetch.ts",
      input: {
        file_path: "src/lib/fetch.ts",
        old_string: "export async function fetchJson(url: string, init?: RequestInit) {\n  return request(url, init);\n}",
        new_string:
          "export async function fetchJson(url: string, init?: RequestInit, retries = 3) {\n  return withBackoff(() => request(url, init), retries);\n}",
      },
      output: "",
      status: "success",
    },
    {
      kind: "tool",
      id: nextId(),
      toolId: "t2b",
      name: "Bash",
      toolKind: "shell",
      title: "pnpm tsc --noEmit",
      input: { command: "pnpm tsc --noEmit" },
      output:
        "src/lib/fetch.ts(14,11): error TS2304: Cannot find name 'withBackoff'.\nsrc/lib/fetch.ts(14,40): error TS7006: Parameter 'retries' implicitly has an 'any' type.\n\nFound 2 errors in the same file, starting at: src/lib/fetch.ts:14",
      status: "error",
    },
    {
      kind: "subagent",
      id: nextId(),
      subId: "s1",
      name: "Explore",
      task: "Find every call site of fetchJson across the repo",
      native: true,
      status: "success",
      startedAt: 0,
      endedAt: 12400,
      items: [
        {
          kind: "tool",
          id: nextId(),
          toolId: "s1-t1",
          name: "Grep",
          toolKind: "search",
          title: "fetchJson",
          input: { pattern: "fetchJson" },
          output: "src/lib/fetch.ts\nsrc/api/users.ts\nsrc/api/posts.ts",
          status: "success",
        },
        {
          kind: "tool",
          id: nextId(),
          toolId: "s1-t2",
          name: "Read",
          toolKind: "file_read",
          title: "src/api/users.ts",
          input: { path: "src/api/users.ts" },
          output: "",
          status: "success",
        },
      ],
      summary:
        "Found **7 call sites** across 3 files: `src/lib/fetch.ts` (the definition), `src/api/users.ts` (4 calls), and `src/api/posts.ts` (2 calls). All of them pass through the shared helper, so the retry change covers every request.",
    },
    {
      kind: "subagent",
      id: nextId(),
      subId: "b1",
      task: "Run the whole app test suite",
      native: true,
      background: true,
      agentKind: "shell",
      status: "running",
      startedAt: Date.now() - 48_000,
      items: [],
    },
    {
      kind: "subagent",
      id: nextId(),
      subId: "s2",
      name: "general-purpose",
      task: "Audit test coverage for the retry paths",
      native: true,
      status: "running",
      startedAt: Date.now() - 95_000,
      items: [
        {
          kind: "tool",
          id: nextId(),
          toolId: "s2-t1",
          name: "Glob",
          toolKind: "search",
          title: "**/*.test.ts",
          input: { pattern: "**/*.test.ts" },
          output: "",
          status: "success",
        },
        {
          kind: "tool",
          id: nextId(),
          toolId: "s2-t2",
          name: "Read",
          toolKind: "file_read",
          title: "src/lib/fetch.test.ts",
          input: { path: "src/lib/fetch.test.ts" },
          output: "",
          status: "running",
        },
      ],
    },
    {
      kind: "permission",
      id: nextId(),
      request: {
        id: "p0",
        kind: "shell",
        title: "Run command",
        command: "git stash list",
      },
      resolved: "allow",
    },
    {
      kind: "permission",
      id: nextId(),
      request: {
        id: "p1",
        kind: "shell",
        title: "Run command",
        command: "pnpm vitest run --reporter dot",
      },
    },
    {
      kind: "tool",
      id: nextId(),
      toolId: "t3",
      name: "Bash",
      toolKind: "shell",
      title: "pnpm vitest run",
      input: { command: "pnpm vitest run" },
      output: " ✓ fetch.test.ts (8 tests) 412ms\n\n Test Files  1 passed (1)\n      Tests  8 passed (8)",
      status: "running",
    },
    {
      kind: "assistant",
      id: nextId(),
      text: "Retries are in. The helper now backs off exponentially with jitter:\n\n```ts\nfor (let attempt = 0; attempt <= retries; attempt++) {\n  try {\n    return await fetchJson(url, init);\n  } catch (error) {\n    if (attempt === retries) throw error;\n    await sleep(2 ** attempt * 250 + Math.random() * 100);\n  }\n}\n```\n\nKey changes:\n\n- `retries` defaults to **3**, configurable per call\n- Aborts are *never* retried\n- All 8 tests pass",
      streaming: true,
    },
  ];
}

export function fixtureFailedItems(): TimelineItem[] {
  return [
    {
      kind: "user",
      id: nextId(),
      text: "Why does the Windows shim crash when the path has spaces?",
      at: Date.now() - 180_000,
      turnEndedAt: Date.now() - 151_000,
      turnId: "fixture-turn-1",
    },
    {
      kind: "assistant",
      id: nextId(),
      text: FIXTURE_REPLY,
      streaming: false,
    },
    {
      kind: "changes",
      id: nextId(),
      turnId: "fixture-turn-1",
      source: "git",
      restorable: true,
      files: [
        {
          path: "src/shim/spawn.ts",
          status: "modified",
          additions: 2,
          deletions: 1,
          patch:
            "@@ -12,7 +12,8 @@ export function spawnShim(script: string, args: string[]) {\n \tconst argv = [quote(process.execPath)];\n-\targv.push(script);\n+\t// cmd.exe splits an unquoted path at its first space.\n+\targv.push(quote(script));\n \treturn spawn(\"cmd.exe\", [\"/d\", \"/s\", \"/c\", argv.join(\" \")]);\n }",
        },
        {
          path: "test/shim.test.ts",
          status: "added",
          additions: 3,
          deletions: 0,
          patch:
            "@@ -0,0 +1,3 @@\n+it(\"quotes a script path with spaces\", () => {\n+\texpect(shimArgs(\"C:/Program Files/x.js\")).toContain('\"C:/Program Files/x.js\"');\n+});",
        },
      ],
    },
    {
      kind: "notice",
      id: nextId(),
      level: "info",
      message: "Files restored to before this message.",
    },
    {
      kind: "user",
      id: nextId(),
      text: `Quote the script path too and add a regression test. It still fails here:\n\n${FIXTURE_TRACE}`,
      at: Date.now() - 45_000,
      turnEndedAt: Date.now() - 32_000,
      turnOutcome: "failed",
    },
    {
      kind: "notice",
      id: nextId(),
      level: "warning",
      message:
        "Reconnected to workshop. Output from before the drop may be missing.\nLast event: sha256-9f2c4e1b7a0d3c5e8f6a2b4d1c7e9f0a3b5c8d2e4f6a1b3c5d7e9f0a2b4c6d8e",
    },
    {
      kind: "notice",
      id: nextId(),
      level: "error",
      message: "stream disconnected before the turn completed",
      retryable: true,
    },
  ];
}

const FIXTURE_TRACE = [
  "Error: spawn C:\\Program ENOENT",
  "    at ChildProcess._handle.onexit (node:internal/child_process:286:19)",
  "    at onErrorNT (node:internal/child_process:484:16)",
  "    at process.processTicksAndRejections (node:internal/process/task_queues:90:21)",
  ...Array.from({ length: 22 }, (_, index) => `    at runShim (C:\\Program Files\\klein\\shim.js:${40 + index}:${7 + (index % 5)})`),
  "Node.js v22.11.0",
].join("\n");

/** Every markdown shape agents send: headings, tables, quotes, task lists, long lists, file links and raw HTML. */
const FIXTURE_REPLY = `## Why it crashes

The shim quotes \`argv[0]\` but not the interpolated script path, so \`cmd.exe\` splits it at the first space. The spawn lives in [spawn.ts:14](/Users/demo/Dev/klein/src/shim/spawn.ts#L14), and the quoting helper in [quote.ts](src/shim/quote.ts).

| Path | cmd.exe sees | Result |
| --- | --- | --- |
| \`C:/tools/x.js\` | one argument | runs |
| \`C:/Program Files/x.js\` | \`C:/Program\` and \`Files/x.js\` | ENOENT<br>on every launch |
| \`D:/worktrees/accessibility/x.js\` | one argument | runs |

> Unquoted paths only break once a folder name has a space in it.
>
> Program Files is the common case, but OneDrive folders hit it too.

- [x] Reproduce with a path that has a space
- [x] Quote the script path
- [ ] Add a regression test

### What changed

Raw HTML in a reply stays text: <style>.thread-inner{display:none}</style> and <button class="send">Send</button>.

1. \`quote()\` escapes embedded quotes
2. \`spawnShim()\` quotes every argument
3. \`argv[0]\` is already absolute
4. Spaces in \`args\` were fine
5. Only the script path broke
6. \`cmd /s /c\` strips one quote pair
7. So the outer quotes must stay
8. \`shell: true\` would hide it
9. But it changes signal handling
10. \`windowsVerbatimArguments\` stays off
11. The test covers both shapes

The quoting, tabs and all:

\`\`\`
export function quote(arg) {
\tif (!/[\\s"]/.test(arg)) {
\t\treturn arg;
\t}
\treturn \`"\${arg.replaceAll('"', '\\\\"')}"\`;
}
\`\`\`

Press <kbd>Ctrl</kbd>+<kbd>C</kbd> to stop a hung shim. The Windows notes are in [windows.md](file:///C:/klein/docs/windows.md), and the helper's guard is at [quote.ts:2](src/shim/quote.ts:2).

<details>
<summary>Full log</summary>

The shim exited with **ENOENT** after \`C:/Program\`.

</details>

![waterfall](https://example.com/waterfall.png)`;
/** A chat blocked on the agent's questions, after a fetch it was allowed. */
export function fixtureQuestionItems(): TimelineItem[] {
  return [
    {
      kind: "user",
      id: nextId(),
      text: "Plan the settings sync before you write anything.",
      at: Date.now() - 20_000,
    },
    {
      kind: "permission",
      id: nextId(),
      request: {
        id: "q0",
        kind: "network",
        title: "WebFetch requires permission",
        detail: "https://docs.example.com/sync/conflicts",
      },
      resolved: "allow",
      scope: "session",
    },
    {
      kind: "permission",
      id: nextId(),
      request: {
        id: "q1",
        kind: "question",
        title: "Claude has some questions",
        requiresUserInteraction: true,
        questions: [
          {
            id: "Where should settings sync to?",
            header: "Storage",
            question: "Where should settings sync to?",
            options: [
              { label: "iCloud", description: "No account needed on Apple devices" },
              { label: "The Klein server", description: "Works on every platform" },
            ],
            allowOther: true,
          },
          {
            id: "Which settings should sync?",
            header: "Scope",
            question: "Which settings should sync?",
            options: [{ label: "Theme" }, { label: "Projects" }, { label: "MCP servers" }],
            multiSelect: true,
            allowOther: true,
          },
        ],
      },
    },
  ];
}

/** The fixture chat's branch: a feature branch two commits ahead, with work not yet committed. */
export function fixtureGitStatus(): GitStatus {
  return {
    isRepo: true,
    branch: "feat/fetch-retries",
    upstream: "origin/feat/fetch-retries",
    ahead: 2,
    behind: 0,
    hasRemote: true,
    canCreatePr: true,
    files: [
      { path: "src/lib/fetch.ts", code: " M", staged: false, unstaged: true, untracked: false },
      { path: "src/lib/backoff.ts", code: "??", staged: false, unstaged: false, untracked: true },
      { path: "src/lib/fetch.test.ts", code: " M", staged: false, unstaged: true, untracked: false },
    ],
  };
}
