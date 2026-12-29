# Contributing to Klein

Use [the desktop guide](docs/desktop-guide.md) to reproduce the user journey before changing it. For a bug report or feature request, use the issue forms or [contact support](docs/desktop-guide.md#get-help-or-give-feedback). Keep suspected security and privacy incidents private.

## Set up a checkout

Use Node 24 and the pnpm version pinned in the root `package.json`. From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm app
```

The development app uses a separate Klein-dev profile. It can still use real provider accounts, tools and files on your computer. For automated checks, use the [isolated UI harness](apps/klein/test/ui/README.md) with synthetic data.

| Change | Start here |
| --- | --- |
| Desktop UI or settings | [Renderer](apps/klein/src/renderer), [desktop tests](apps/klein/test) |
| Window or desktop service | [Main process](apps/klein/src/main), [preload](apps/klein/src/preload.ts), [IPC contracts](apps/klein/src/shared/ipc.ts) |
| Agent behavior | [Providers](https://github.com/yvescomputer/klein-kit/tree/main/packages/core/src/providers), [orchestration](https://github.com/yvescomputer/klein-kit/tree/main/packages/orchestrate) |
| Remote sessions | [Protocol](https://github.com/yvescomputer/klein-kit/tree/main/packages/protocol), [client](https://github.com/yvescomputer/klein-kit/tree/main/packages/client), [server](https://github.com/yvescomputer/klein-kit/tree/main/packages/server) |
| Desktop control | [Computer](https://github.com/yvescomputer/klein-kit/tree/main/packages/computer), [user guide](docs/computer-use.md) |
| Mobile | [iOS app](apps/klein-ios), [build instructions](docs/ios.md#build-it) |

## Develop and verify

Start a topic branch from `nightly` and target the pull request there. Stable fixes start on `main` and also go into `nightly`. Keep changes focused so a reviewer can reproduce the original behavior and verify the fix.

- Add a test for the affected behavior. Cover cancellation and recovery when a change touches persistence, agent actions or connections.
- For a UI change, check light and dark themes, a narrow window, keyboard navigation, visible focus and names read by assistive technology. Use fictional data for screenshots.
- Keep prompts, replies, paths, credentials and tool arguments out of logging and analytics. Test opt-out behavior when changing telemetry or flag checks.
- Update the appropriate guide when controls, requirements or user-visible behavior change.

For a quick desktop test, run `pnpm --filter klein exec vitest run test/settings-search.test.tsx` with the relevant test path. SDK changes go to [klein-kit](docs/building.md#changing-the-sdk). To match the [CI workflow](.github/workflows/ci.yml), run the following from the root.

```sh
pnpm lint
pnpm test:release
pnpm typecheck
pnpm test
pnpm --filter klein run build:app
pnpm audit --audit-level high
```

The desktop suite caps concurrent workers at six on hosts with more than 12 available CPUs. When several worktrees share a machine, run focused tests first and use `pnpm --filter klein exec vitest run --maxWorkers=2` for a smaller full run. Use `--maxWorkers` to override the cap on a dedicated runner.

Run `pnpm --filter klein test:ui` on Linux for desktop changes. See [platform checks](docs/building.md#ci) for Swift, macOS and iOS.

## Open a pull request

Describe the user-visible result, list tests and platforms checked, and call out untested paths. Explain how to recover from a migration or revert a behavior change when applicable. Use a descriptive title for the generated changelog. Follow the [release process](docs/1.0/release-process.md) and [launch checklist](docs/1.0/launch-checklist.md) when preparing a build. See [support triage](docs/1.0/support.md) for follow-up after rollout.
