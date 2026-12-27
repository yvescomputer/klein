# Recovering Klein desktop data

## Export and restore conversations

Open **Settings → General → Chat history → Export…** and choose a private folder. Klein writes a new file named `Klein-chats-YYYY-MM-DD-xxxxxxxx.json` without replacing an earlier export. Keep this file private. It contains **unencrypted prompts and replies**, including secrets or file names that appeared in those messages. Klein does not upload it. A sync service monitoring the destination may copy it elsewhere.

The export contains each saved conversation with messages, including archived chats. It includes titles, provider names, creation and update times, and the role and text of each message. Attachments, quoted references, expanded commands, tool results, session identifiers, connection details, project folders, settings and analytics identifiers are excluded. Unsaved drafts and unfinished output may be missing. The size limit is 128 MiB per file.

To recover conversations, choose **Settings → General → Chat history → Restore…**, select a trusted Klein export and review the count before confirming. Restored conversations appear under **Archived** in the command palette. Each gets a fresh ID, no project and the **Ask me first** permission mode. Restore leaves existing conversations in place and starts no agents. Restoring twice creates duplicates. These copies preserve the text for reference. A new agent session does not automatically inherit the original provider session or its context.

## Back up the full workspace

First finish any running turns and quit Klein completely. On Linux, allow the background workspace service to stop too. Make a private, encrypted copy of the profile and keep the associated project directories in your usual backups.

| Platform | Default installed profile |
| --- | --- |
| macOS | `~/Library/Application Support/Klein` |
| Windows | `%APPDATA%\Klein` |
| Linux | `$XDG_CONFIG_HOME/Klein` or `~/.config/Klein` |

On Linux also copy `$XDG_DATA_HOME/Klein` or `~/.local/share/Klein` for independent chat folders and other local data. A custom `--user-data-dir` takes precedence. Development builds use `Klein-dev` as their default profile.

Profiles can contain credentials, private messages, attached files and executable configuration. Never attach a profile, archive, workspace or timeline file to a bug report. Agent CLI histories, credentials, keyring entries and remote sessions can live outside these folders. A copied profile alone cannot guarantee access to them.

For a full restore, quit Klein, preserve the current folders under new names and put a trusted snapshot back in the original locations. Use the same account on the original computer where possible. Start a compatible Klein build and verify chat titles, attachments, projects, sharing preferences and server connections. If verification fails, quit and put the preserved folders back.

## When Klein reports a recovery

A profile keeps its history in two SQLite databases, `chats.db` (chats and their messages) and `timelines.db` (tool activity and diffs). Projects, settings, open tabs and servers are in `workspace.json`. While Klein runs, a database's newest changes are in the `-wal` file beside it: copy a profile only once Klein has quit, or copy all three files together.

Klein checks `workspace.json` on startup. If it is missing or malformed, Klein tries the previous save in `workspace.json.bak`. If `chats.db` is missing or damaged, Klein uses `chats.db.bak`, a copy made once a day. Damaged contents are kept under a name ending in `.corrupt-<timestamp>`. A backup may predate recent changes. A newer file format or unreadable path puts workspace saving on hold. Install a compatible version or correct the folder access problem before doing further work.

1. If you see a recovery warning, quit and make a private copy of the entire profile before further launches. Preserve any `.bak`, `.corrupt-*` and temporary files.
2. If you have a known good snapshot, restore it as described above. If only a chat export survives, use **Restore…** once the workspace is writable.
3. If a chat lacks tool activity, `timelines.db` may have been damaged and set aside. It has no backup. The messages themselves are in `chats.db` and stay available.
4. If saving fails during use, keep Klein open while freeing space or fixing folder permissions. Export saved message text to another private folder if possible. Verify that the save warning clears before quitting.

## Go back to a version from before the databases

Versions before the databases kept chats in `workspace.json` and tool activity in `timelines/<chat-id>.json`. They refuse the current `workspace.json` and change nothing. The first launch of a newer version leaves what they need:

1. Quit Klein and copy the whole profile.
2. Move `workspace.json`, `workspace.json.bak` and `workspace.journal` out of the profile.
3. Rename `workspace.json.before-sqlite` to `workspace.json`, and start the older version.

Chats are then as they were when the newer version first started. Saved servers and phone pairing are left out of that file, as it is unencrypted text, and have to be added again. The `timelines` files are removed 30 days after they were read in. When the newer version starts again, it takes the newer of each chat from either side. Chats deleted in the older version come back then, and ones from a project that only the newer version knew are found under no project.

## Copies of deleted chats

Deleting a chat also removes it from `chats.db.bak`, `workspace.json.before-sqlite` and the old `timelines` files. Previous snapshots, quarantined files and user-made exports can retain copies of deleted chat text. Manage those separately according to your retention needs.

## Release verification

Run the store, timeline, chat archive and settings tests from `apps/klein`. The fixtures cover malformed histories, legacy migration, downgrade refusal, cancelled writes, damaged databases, untrusted archive fields, failed restores and settings feedback.

Before shipping each platform build, use a disposable profile to export two sample chats, restore in a fresh profile and verify that both are searchable after relaunch. Confirm the native picker can be cancelled, an interrupted save allows recovery from the previous snapshot, a future-version workspace remains untouched, and no project or agent starts from restoring the file.
