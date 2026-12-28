<div align="center">

<img src="marketing/brand/logo.svg" alt="" width="96">

# Klein

**A home for your coding agents.**

[Download](https://github.com/yvescomputer/klein/releases/latest) · [Website](https://klein.yves.computer) · [Your first chat](docs/desktop-guide.md) · [Features](docs/features.md) · [Contributing](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="marketing/site/assets/desktop-dark.webp">
  <img src="marketing/site/assets/desktop.webp" alt="Klein with a finished chat open: the agent's reply, the file it changed and its diff, and the other chats listed by project on the left." width="900">
</picture>

</div>

Klein is a desktop app for the coding agents you already use: **Claude Code, Codex, OpenCode, Cursor, Pi and Antigravity**. They run on your computer with your own accounts, and their chats sit in one list that shows which ones need you.

## What you can do

- **Run several agents at once.** Give each chat its own Git worktree, so they don't get in each other's way.
- **See and undo every change.** Each reply ends with the files it changed. Open the diff, or undo it.
- **Switch agents mid-chat.** Another agent picks up with the recent conversation. Or ask something in a side chat without interrupting the first.
- **Combine agents in a workflow.** One plans, one builds, one reviews and one tests.
- **Work from anywhere.** Run agents on another computer and follow them from there, from your iPhone or in a terminal.
- **Let agents use apps**, if you turn it on. They work in the background, and Klein asks before risky steps.

[Everything Klein can do →](docs/features.md)

## Get started

[Download the latest release](https://github.com/yvescomputer/klein/releases/latest) for macOS or Linux.

- **Mac** — Choose the `arm64.dmg` for Apple silicon or the `x64.dmg` for Intel. Open it and drag Klein to Applications.
- **Linux (x86-64)** — Download the AppImage, make it executable and open it. On Arch Linux, you can also install the `.pacman` package.

Open Klein and [connect an account to start your first chat](docs/desktop-guide.md#install-and-sign-in).

### Build from source

On Windows, macOS or Linux, install [Node.js 24](https://nodejs.org) and [pnpm](https://pnpm.io/installation), then run

```sh
git clone https://github.com/yvescomputer/klein.git
cd klein
pnpm install
pnpm app
```

To install it like any other app, see [Building Klein](docs/building.md#packaging). On Arch Linux, `./build.sh` builds and installs the package.

## Guides

| | |
| --- | --- |
| [Your first chat](docs/desktop-guide.md) | Set up an agent, try a task, shortcuts and troubleshooting |
| [Klein in a terminal](docs/command-line.md) | Open folders with `klein .` and chat with `klein chat` |
| [Klein on other computers](docs/server.md) | Host agents with `klein serve`, or let other apps use them over MCP |
| [Klein for iOS](docs/ios.md) | Pair your iPhone and build the app |
| [Remote work](docs/remote-compute.md) and [remote control](docs/remote-control.md) | Send work to another computer, or use its screen |
| [Klein Computer](docs/computer-use.md) | Let agents use desktop apps and your browser |
| [Building Klein](docs/building.md) | Development, packaging, signing and updates |

## Privacy

Your chats are stored on your computer. What you send goes to the agent you choose and its provider.

Both `pnpm app` and packaged builds send usage data to Yves Computer by default. This includes the system country or region, feature use, token counts and reported costs. Prompts and replies stay out of analytics. You can turn this off during setup or in **Settings → General → Privacy and data**. See [exactly what is sent](docs/1.0/analytics-plan.md).

## Help and contributing

[Report a bug or suggest an improvement](https://github.com/yvescomputer/klein/issues/new/choose). To change the code, start with [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

The code is [MIT](LICENSE). Klein's name, branding, logo, artwork and [typeface](apps/klein/font/LICENSE.md) are not included, so if you distribute your own version, give it a new name and look.
