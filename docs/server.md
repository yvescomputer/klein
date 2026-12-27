# Klein on other computers

## Hosting sessions with `klein serve`

`klein serve` hosts agent sessions on a machine for the iOS app or another
Klein desktop. It comes with the Arch package's `klein` command, and with
`@klein-kit/server` on its own for machines without the app (its `klein` only
serves; `klein <folder>` there says so):

```sh
pnpm --filter @klein-kit/server build
node packages/server/dist/cli.js serve
```

By default it binds the Tailscale IPv4 address with a self-signed certificate
that clients pin, and lets clients work in any folder:
they browse the machine, and folders that have been used are offered as
suggestions. `--project <path>` (repeatable) restricts sessions to those
folders instead. It prints a pairing QR code. The token and certificate persist
in `~/.config/klein-serve/` so paired devices stay paired; `--rotate-token`
unpairs them. The token, QR code and pairing link are printed only to a
terminal (or with `--show-token`), so a service's log never holds them;
`klein token` prints the token. `--idle-timeout <min>` (default 30, 0 never)
closes an agent nobody has used for that long, and `--retain <min>` keeps a
closed session's history (default 5).

Use `--modes auto` to limit clients to Auto or `--modes auto,full-access` to allow both.
Run `klein serve --help` for network, TLS and attachment options.

### Offloading work

Open **Settings → Machines** on desktop to check computer health and route
agents, commands and workflows to approved computers. Start a trusted worker with
`klein serve --compute` or turn on background compute in the desktop app.
This grants shell access to paired devices with **Full access**.
Open **Terminal** for an interactive shell on the selected computer or
**More → Background jobs** for a command with retained output. See
[Running work on other computers](remote-compute.md) for limits,
project sharing, patch review and recovery. **Screen** shows a computer's
display and lets you use it; see [Remote control](remote-control.md).

## Klein MCP

`klein serve` can also answer MCP clients at `/mcp` on its own port
(Streamable HTTP, stateless JSON replies). It is off until turned on, and
clients authenticate with API keys, never the pairing token:

- **Settings → Tools and MCP** in the desktop app: pick a server, switch MCP on,
  create and revoke keys. A new key is shown once, with a ready-made
  `claude mcp add` command and JSON config.
- Or on the server: `klein mcp on`, `klein mcp create-key "laptop"
  [--max-mode auto]`, `klein mcp keys`, `klein mcp revoke-key <id>`,
  `klein mcp public-url <url|none>`. Changes reach a running server at once.

Keys live hashed in `~/.config/klein-serve/mcp.json`. Each key has a highest
permission mode, **Auto** or **Full access**. Sessions
it starts can't exceed it, and sessions started elsewhere in a wider mode can
be read but not driven. The server's `--project` and `--modes` limits apply
too.

Tools: `list_agents`, `list_models` (each model's reasoning efforts, default
effort and image support), `list_projects`, `list_directory`, `list_sessions`,
`start_session`, `send_message`, `resume_session`, `get_session`,
`get_transcript`, `get_diff`, `respond` (approvals and agent questions),
`interrupt`, `cancel_queued`, `steer`, `close_session`. Turns wait up to
`wait_seconds` (default 45, at most 280, under the common 300 s client
timeout) for the agent; longer work is picked up with `get_session`. Sessions
started over MCP are ordinary hosted sessions, so they show up in Klein too.

- **Models and effort.** `model` and `reasoning_effort` are checked against
  `list_models`, and a mistake names the valid values. `send_message` switches
  them for that message and the ones after it (`"default"` resets the effort);
  a message queued behind a running turn takes the switch with it.
- **Stop.** `interrupt` starts the next queued message. When the user presses
  Stop in Klein on the desktop, what is queued waits for their next message
  instead: one sent over MCP doesn't set it going, `steer` does.
- **Attachments.** `start_session`, `send_message` and `resume_session` take
  `attachments`: `{path}` (inside the session's folder, the `--project`
  folders or an `--attach-dir`), `{url}` (https, from a host allowed by
  `--attach-allow-host`; default `*.amazonaws.com`,
  `none` turns URLs off) or `{name, data_base64}`. Images go in as images,
  other files as files; `--max-upload-mb` caps each (default 25).
- **Sessions that come back.** The server remembers each session's agent
  conversation in `~/.config/klein-serve/sessions.json`. When an agent was
  closed (idle, or a server restart), the next `send_message` resumes it under
  the same session id; `resume_session` continues any conversation by its
  `native_session_id`.
- **Diffs.** `get_diff` shows the changes in the session's git repository since
  the session started (the server notes the working tree then, without touching
  it) or since the last commit, new untracked files included.

If clients should reach the server at another address (a reverse proxy, say),
record it as the public URL so the app hands out the right one.
