#!/usr/bin/env bash
# Uses the current app build with a test-only provider in a private home.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo=$(realpath ../..)
export PATH="$PATH:${XDG_CACHE_HOME:-$HOME/.cache}/klein-ui/usr/bin"
scratch=$(mktemp -d /tmp/klein-restart.XXXXXXXX)
captures=
cleanup() {
  if [[ -n $captures ]]; then cp "$scratch"/shots/*.png "$captures/" 2>/dev/null || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
if [[ ${UI_CAPTURE:-0} == 1 ]]; then
  captures=$(mktemp -d /tmp/klein-captures.XXXXXXXX)
  echo "Screenshots in $captures"
fi
mkdir "$scratch/profile"
cp -r dist test/ui/restart.cjs "$scratch/"
case ${1:-restart} in
  restart) ;;
  projectless)
    cp test/ui/projectless.cjs "$scratch/"
    if [[ -n ${KLEIN_TEST_OLD_HOST:-} ]]; then
      cp "$KLEIN_TEST_OLD_HOST" "$scratch/dist/old-host.js"
    fi
    ;;
  attention)
    cp test/ui/attention.cjs "$scratch/"
    ;;
  handoff|retry)
    cp "test/ui/$1.cjs" test/ui/saved.cjs "$scratch/"
    node_modules/.bin/esbuild src/main/workspace-journal.ts --format=cjs --platform=node --log-level=warning --outfile="$scratch/journal.cjs"
    ;;
  *) echo "Usage: bash test/ui/restart.sh [restart|attention|handoff|projectless|retry]" >&2; exit 1 ;;
esac
ln -s "$PWD/node_modules" "$scratch/"
echo '{"name":"klein-test","type":"module","main":"restart.cjs"}' > "$scratch/package.json"
node_modules/.bin/esbuild ../../packages/server/test/fake-provider.ts --platform=node --format=esm --outfile="$scratch/fake.mjs"
cat > "$scratch/profile/workspace.json" <<'JSON'
{"version":2,"projects":[{"id":"test","name":"Test","path":"/work","createdAt":1,"updatedAt":1}],
"settings":{"onboarded":true,"telemetryEnabled":false,"checkpoints":false,"generatedTitles":false,"notifications":false,"autoPermission":{"enabled":false}},
"chats":[{"id":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local","provider":"pi","mode":"ask","title":"Example","createdAt":1,"updatedAt":1,"transcript":[{"role":"user","text":"Hello"},{"role":"assistant","text":"Welcome back"}]}],
"layout":{"activeTabId":"tab","tabs":[{"id":"tab","chatId":"40af1cb3-5a0c-4d9a-84fb-465d65f21181","projectId":"test","connectionId":"local"}]}}
JSON
if [[ ${1:-} == projectless ]]; then
  echo '{"version":2,"projects":[],"chats":[],"layout":{"tabs":[]},"settings":{"onboarded":true,"telemetryEnabled":false,"worktreeByDefault":true,"generatedTitles":false,"notifications":false}}' > "$scratch/profile/workspace.json"
fi
if [[ ${1:-} == attention ]]; then
  UI_THEME=${UI_THEME:-dark} node --input-type=module - "$scratch/profile" <<'JS'
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const profile = process.argv[2];
const data = JSON.parse(readFileSync(`${profile}/workspace.json`, "utf8"));
const second = { ...data.chats[0], id: "40af1cb3-5a0c-4d9a-84fb-465d65f21182", title: "Tidy the billing tests" };
data.chats[0].title = "Fix the login redirect";
data.chats[0].transcript[0].text = "Fix the login redirect";
data.chats.push(second);
data.layout.tabs.push({ id: "two", chatId: second.id, projectId: "test", connectionId: "local" });
data.settings.theme = process.env.UI_THEME;
writeFileSync(`${profile}/workspace.json`, JSON.stringify(data));
const file = (path) => ({ path, status: "modified", additions: 3, deletions: 1, patch: "" });
mkdirSync(`${profile}/timelines`);
writeFileSync(`${profile}/timelines/${data.chats[0].id}.json`, JSON.stringify({ version: 2, userOffset: 0, items: [
  { kind: "user", id: "u", text: "Fix the login redirect", at: 1000, turnEndedAt: 181000, turnId: "t" },
  { kind: "tool", id: "x", toolId: "x", name: "bash", toolKind: "shell", input: { command: "pnpm test" }, output: "ok", status: "success" },
  { kind: "plan", id: "p", steps: [{ text: "Fix it", status: "completed" }, { text: "Update the docs", status: "pending" }] },
  { kind: "assistant", id: "a", text: "Welcome back", streaming: false },
  { kind: "changes", id: "c", turnId: "t", files: [file("src/login.ts"), file("test/login.test.ts")], source: "git", restorable: false },
] }));
JS
fi
timeout 55 bwrap --unshare-all --die-with-parent --clearenv \
  --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64 \
  --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /var/lib/xkb --dir /home/test \
  --ro-bind "$repo" "$repo" --bind "$scratch" /work --chdir /work \
  --ro-bind "$(command -v Xvfb)" /tools/Xvfb --ro-bind "$(command -v xvfb-run)" /tools/xvfb-run \
  --setenv PATH /tools:/usr/bin --setenv HOME /home/test --setenv LANG C.UTF-8 \
  xvfb-run -a -s '-extension GLX -screen 0 1920x1200x24' bash -c '
    node_modules/electron/dist/electron --no-sandbox --disable-gpu --log-level=3 --user-data-dir=/work/profile . &
    until test -f result; do sleep 0.2; done
    cat result; echo; grep -qx ok result
  '
