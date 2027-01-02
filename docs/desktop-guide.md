# Your first chat in Klein

Klein brings your coding agents into a single desktop window. You need one supported agent and its own login or API access to send a message. The agent can use your provider’s subscription or API credits.

## Install and sign in

1. [Download Klein for macOS or Linux](https://github.com/yvescomputer/klein/releases/latest). On macOS, open the disk image and drag Klein to Applications. On Linux, make the AppImage executable and open it, or install the Arch package with your package manager. On Windows, [build from source](building.md).
2. Open Klein and choose **Begin**, or press Enter during the opening. Choose **Sound on** to mute the animation. Review the usage sharing checkbox. It starts checked. Clear it to opt out of product analytics and remote feature flag checks. You can change this in **Settings → General → Privacy and data** later. Pick a theme if you like.
3. If Klein finds an account that is already signed in, choose **Chat with ChatGPT** (or the account it names) and start typing. Otherwise choose **Get started**.
4. Under **Account**, find the account you have and choose **Set up** or **Sign in**. Follow the steps below, then choose **Chat with …**. If several accounts are signed in, the round button beside each picks the one your first chat uses.

| Your account | Klein uses | Install | Sign in |
| --- | --- | --- | --- |
| ChatGPT | Codex | In Klein | In Klein, on OpenAI’s page |
| Claude | Claude Code | In Klein | In Klein, on Anthropic’s page |
| Cursor | Cursor | In Klein | In Klein, on Cursor’s page |
| Google | Antigravity | In Klein | In a terminal |
| OpenCode | OpenCode | In Klein, needs Node.js | In a terminal |
| Pi | Pi | In Klein, needs Node.js | In a terminal |

**Installing.** Klein shows the exact command and where it downloads from. Nothing runs until you choose **Install**. The command is the provider’s own installer, runs as you, and may add a folder to your shell’s PATH. **Show output** has what it prints. **Stop** ends it.

**Signing in.** This is a separate choice. Klein runs the sign-in command it shows, and the provider’s page opens in your browser. If it doesn’t, choose **Open sign-in page**. Enter your password only on that page: Klein never asks for it. When you finish, Klein checks the account by itself.

**Using a terminal.** Open **Use a terminal instead** to copy the same commands. Some agents always sign in this way because they ask questions. Klein looks again when you come back to its window, or when you choose **Check again**.

Klein can’t always confirm a sign-in in advance. An account marked **sign-in not confirmed** may still work, and your first message will tell.

**Extras** has things you can do now or never: open a folder, import past chats from Claude Code or Codex, pick a code editor, or add the `klein` command to PATH. Chats work without any of them. To see setup again, press **Ctrl+K** (**⌘K** on macOS) and choose **Show welcome**. Your open chat and anything typed in it stay as they are.

In **Settings → Models**, choose a default model and reasoning effort for new chats. **Automatic** follows the last available provider you used. Expand a provider to show or hide individual models. Hiding your default switches it to **Automatic**. Existing chats keep their model.

To change a chat’s model, select its name in the message box. The list opens with the models you pinned, the ones you used lately, and one from each of your other agents. Press an agent’s logo at the bottom to see all of its models, and press it again to go back. You can also just type: **astra high** finds the model and sets its reasoning effort. To keep a model at the top, choose the pin at the end of its row.

The toolbar shows the project and chat names when there’s room. If they disappear, widen the window or close a side pane to bring them back.

## Use more than one account

If you have two plans with a provider, such as your own Claude and one from work, add both. When one is used up, the same chat goes on with the other.

1. Open **Settings → Accounts** and choose **Add account** next to Claude, ChatGPT, Google or Cursor (which also signs in to Grok). During setup, choose **Add another** next to an account that is signed in.
2. Sign in on the provider’s page that opens in your browser. If it opens already signed in to the account you have, switch accounts there first.
3. Give it a label like **Personal** or **Work**, or press Esc to go by its address. Change a label at any time under **⋯**.

**Switching accounts**, at the top of that page, decides what happens when an account is used up. Setup asks too, once you have added a second account.

- **Automatic**: Klein goes on with the next account that isn’t used up. A line in the chat says so, for example **Using Work. Personal is used up until 15:00**.
- **Manual**: the chat stops. Choose **Continue with Work** in its message and the agent goes on from where it stopped, without starting over. Your other chats with that provider use Work from then on too, and queued messages wait until you continue.

To change accounts yourself, open the model picker in the message box and press the account’s name at the bottom right. Your choice applies to that chat, from your next message. To use one for all chats, choose **⋯ → Use this account** in the settings.

Each added account keeps its sign-in in a folder of its own, and your chats, instructions and skills work under all of them.

If a limit stops a chat before you have a second account, choose **Add another account** in its message. Once you have signed in, the button becomes **Continue with** that account.

Under **⋯** you can also turn an account off, sign in again or remove it. Removing one from Klein doesn’t delete chats. For an API key or a profile you already have, open **Use an API key or another profile**. Accounts apply to chats on this computer. A paired computer uses its own. Check your provider’s terms on using several accounts.

## Choose a folder and a computer

A new chat works without a folder. Type a message and send it, and Klein makes a folder for that chat.

To work on a project, choose **Add folder** above the message box. Pinned projects come first, then the ones you used last. Type to filter the list, or choose **Open folder…** for one that isn't in it. The folder's name then stands above the message box. Select it to change folders, or the **×** beside it to go on without one. What you typed stays. With the keyboard, press **Ctrl+T** or **⌘T** on a new chat's page to step through your projects and a chat without a folder.

Klein shows a computer above the message box only once you have connected another one. Select **This computer** to choose the other one. Its name then shows there in bold, so you can see where the chat will run before you send. A chat on another computer needs a folder there. To connect your first one, open the folder list and choose **Use another computer…**, or go to **Settings → Machines**.

In the message box, type `@` to mention a file, a model or a computer, and `/` for commands.

## Try a task you can verify

Choose the agent and model below the message box, and what the agent may do at the right, beside **Send**. In a narrow window only the icon shows; point at it for the name.

| Permission | What the agent may do |
| --- | --- |
| **Just looking** | Reads and answers. It can’t edit files or make changes with commands. |
| **Ask first** | Asks before every edit, and before commands that could change something. |
| **Auto** | Edits files on its own and asks before risky commands. New chats start here. |
| **Full access** | Edits and runs commands without asking. |

You can change it at any time, also while the agent works. Set the one new chats start with in **Settings → Chats → Permission for new chats**. Some chats offer fewer choices:

- **Cursor** can’t stop to ask, so it only has **Auto**, which skips the commands it would ask about, and **Full access**. If your default is stricter, a Cursor chat runs as limited as Cursor can and shows **Restricted**.
- **Another computer** can limit the choices. If it only allows more access than you picked, the message box says **Choose access** and nothing starts until you do. **Just looking** isn’t offered for Claude there.

These limits cover the agent’s own file tools and commands. Rules you saved in the agent itself still apply, and a tool server you connected may make changes elsewhere, so remove the ones you don’t want used. With Claude, **Just looking** may end in a plan. If you approve it, the chat goes on in **Ask first**.

Pick **Just looking** and try this in a sample project with a README.

> Read the README. Which command runs the tests? Quote the line that tells you. Leave the files unchanged and do not run commands.

Compare the answer with the README. To give the agent a specific file, type `@` and select it. In a chat on a paired computer, `@` finds the files there. You can also drop files and folders on the message box: a file is attached, and a folder is mentioned where the cursor is. A folder outside the project is given by its full path, and the agent may have to ask before it reads there. Review what you attach. Your chosen agent and its provider receive the material needed for the task.

For a first edit, switch to **Ask first** in a clean Git project. Ask for one small documentation change. Klein shows the edit before it is made. Check the actual command or file changes in any approval request. Choose **Deny** if the action looks wrong. Open **Review changes** to inspect the diff. Keep backups of important work, including files outside Git.

Above the message box, **Running** shows background tasks and **Queued** shows messages waiting to be sent. Both start collapsed, except messages you send while the agent is still starting. Select either heading to show or hide its list. Hiding a list leaves the tasks and messages in place.

To change a queued message, open **Queued** and click the pencil on its row. Press **Enter** to save it at the same place, or **Esc** to leave it as it was. Its files, mentions and quotes stay with it, and what you are typing in the message box is untouched. If its turn comes while you edit, it waits for you, and so do the messages behind it. On a server with an older Klein, the pencil moves the message into the message box instead.

## Understand a task’s result

While the agent works, one line under your message says what it is doing, such as **Running tests** or **Editing total.ts**, how many files it has edited so far and how long it has been at it. The agent’s latest words stay below that line. Select the line to see every step, and select a step to see its command, output or diff. Klein remembers whether you left the steps open. They open by themselves while a request waits for your answer.

When the task ends, the line under the reply shows what it left behind.

| You see | It means |
| --- | --- |
| **3 files changed** | Select it to list the files and open each diff. In a project with checkpoints this is a comparison of the files before and after. Otherwise it is what the agent reported, and the list says so. |
| **14 tests passed** | The last test command finished without an error and Klein saw no edit after it. A file changed by a later shell command can go unseen. The number comes from the test tool’s own summary. Without one, Klein says **Tests passed**. |
| **2 of 14 tests failed** | The last test command failed. |
| **14 tests passed before the last edits** | Files were edited after that run, or by another agent while it ran. The result may no longer hold. Ask the agent to run the tests again. |
| **Tests ran, result unclear** | The command hid whether the tests passed, for example by sending its output through another program, or it ran in the background. |
| **No test run seen** | Code changed and Klein saw no test command it knows. A project’s own test script can go unrecognized. |

Select the words about the tests to see the command and output they are based on. No words about tests means Klein can’t say, or that only text and images changed. Passing tests show that those tests passed, so check important work yourself.

**Review changes** opens the project’s changes beside the chat. **Undo** appears when Klein has a checkpoint from before the task. It lists the files that go back and asks first. On an earlier task it reads **Restore to before**, because later changes to those files are undone too. Commands that changed something outside the project’s files can’t be undone this way.

## Write while the agent works

When Codex asks a question in a local chat, choose an option or type your own answer. For a single question, clicking an option sends it immediately. **Skip** dismisses the question. Codex can keep working while you decide. If it finishes first, your answer starts a follow-up in the same chat.

With Claude, Codex or Antigravity, **Enter** adds your message to the turn under way. The agent reads it at its next step and keeps going. Until then it waits under **Queued**, where you can still edit or remove it. If the turn ends first, the message starts the next one.

To hold a message until the turn is over, press **Alt+Enter** (**⌥Enter** on macOS) or click **Queue**. The arrow on a queued message adds it to the turn after all.

Cursor, OpenCode and Pi cannot read a message mid-turn, so **Enter** queues it there. The same goes for slash commands, for Antigravity before 1.5, for older versions of Claude Code, for agents with several accounts, and for paired servers that run an older Klein. An empty message box tells you which one applies: **Add to this turn…** or **Queue a follow-up…**.

## Pick up where you left off

Remote chats show the computer name and its operating system icon when available. Point at a chat to pin, snooze or settle it. Open **Projects**, **Snoozed** or **Settled** at the bottom of the list to revisit a chat.

| Group | What is in it |
| --- | --- |
| **Needs you** | Chats that wait for you, the longest wait first, then those that failed. The line under the title is the command to allow, the question to answer or the reason it failed. |
| **Done** | Unread replies come first, followed by pins and recent chats. Older chats are under **Earlier**. The right side says how many files changed, or **Tests failed** when the last test run did. Point at the row for the whole result. |
| **Working** | Chats whose agent is still busy. Select the heading to hide or show them. They move to **Done** or **Needs you** by themselves. |

Press **Ctrl+Shift+A** or **⇧⌘A** to go to the next chat that needs you. **Ctrl+Enter** or **⌘Enter** in the message box sends your message and goes on to the next one.

When you open a chat after a day away, a short summary at its end says where it was left. If the agent finished or asked something in the meantime, an hour away is enough.

- **You asked** is your last message. Select it to go there.
- **Since then** is how the work ended. If files changed on this computer, select it to review them.
- **Next** is the request to answer or the next open step. For a step from the chat’s checklist, **Continue** asks the agent to start on it.

The summary goes away when you write, answer or dismiss it.

## Dictate a message

Click the microphone in an empty message box, or press **Ctrl+Shift+H** (**⇧⌘H** on macOS) whenever the message box can take text: in a message you have begun, or while an agent works. Allow microphone access. The microphone turns into a line that moves with your voice, in Send's place, or beside Stop while an agent works. Speak in English, then click the waveform, press the shortcut again or press **Enter** to stop, or wait for the 90-second limit. The line shimmers while Klein transcribes.

The words go in at the cursor, or replace the selected text, and one undo takes them back. You can keep typing while you dictate. Nothing is sent: review the draft, especially names and commands, and press **Enter** to send it. Press **Esc** to discard the recording. Switching chats also discards it.

On supported devices, Klein briefly lowers the default output volume while recording and fades it back up as soon as you stop. If you adjust the volume yourself, Klein keeps your setting. Microphone gain and mute stay unchanged.

Klein transcribes audio on this computer with Whisper small.en and cleans up the text with "S1-mini" by "Superwhisper". Audio stays in memory. Packaged builds include both models. When running from source, the first use downloads about 674 MB from Hugging Face before recording.

## Use a local or paired computer

Open **Settings → Machines**. This computer comes first, then each paired one
with **Open screen** and **Open terminal**. **Pair a device…** adds a phone or
another computer, and **Paired devices may** decides what they can do here:
chat, also work, or also use the screen. Shell commands change files directly
on the selected computer.

A chat on another computer has its terminal, files and changes in its side
panel. A link in a reply to a file in the chat's folder opens it there, under
**Files**, where **Save as…** copies it to this computer. **Move to another
computer…** in a chat's menu continues it elsewhere.
See [Running work on other computers](remote-compute.md).

## Keyboard reference

Press **F1** in the workspace for the full shortcut list. Use **Ctrl+K** or **⌘K** to search chats, projects and commands. Move with the arrow keys, press Enter to select and Escape to dismiss. A result under **Found in chats** opens the chat at the matching message, with find in chat ready to step through the other matches: **F3** for the next, **Shift+F3** for the previous.

| Action | Windows and Linux | macOS |
| --- | --- | --- |
| Open Settings | Ctrl+, | ⌘, |
| Open a project folder | Ctrl+O | ⌘O |
| New chat in the project you last used (press again for the one before) | Ctrl+T | ⌘T |
| New chat in this project | Ctrl+N | ⌘N |
| Back to the chat you were in before; hold Ctrl and press Tab again to go further | Ctrl+Tab | ⌃Tab |
| Next or previous chat in the list | Ctrl+PageDown / PageUp | ⌃PageDown / PageUp |
| Next chat that needs you | Ctrl+Shift+A | ⇧⌘A |
| Open a chat by its number in the list. Hold Ctrl or ⌘ to see the numbers; 9 is the last chat | Ctrl+1 to 9 | ⌘1 to 9 |
| Find in the chat or document | Ctrl+F | ⌘F |
| Settle this chat | Ctrl+W | ⌘W |
| Bring back the last settled chat, removed project or closed draft | Ctrl+Shift+T | ⇧⌘T |
| Stash or restore a draft | Ctrl+S | ⌘S |
| Bring back an earlier message, from an empty message box | ↑ | ↑ |
| Queue a message for after the turn | Alt+Enter | ⌥Enter |
| Review changes | Ctrl+Shift+D | ⇧⌘D |
| Choose the agent and model | Ctrl+Shift+M | ⇧⌘M |
| Start or stop dictating | Ctrl+Shift+H | ⇧⌘H |

Settling takes a chat and its subthreads out of the list and stops nothing: an agent at work goes on, and the chat comes back when it finishes or has a question. A chat that waits for your answer stays until you have answered. With nothing else open, Klein shows a new chat. A draft you haven’t sent closes instead, and **Undo** or Ctrl+Shift+T brings it back.

**Snooze** takes a chat out of the list for a while. Its button, S on a focused chat, and dropping it on **Snoozed** all use the time under **Settings → Chats → Snooze for**. It comes back unread when the time is up, or sooner with a question, a new turn or an error. **Wake** brings it back at once.

Press ↑ again to go further back: first through what you sent in this chat, then through what you typed in the project's other chats, newest first. ↓ comes forward again. Messages from other threads or from Klein are left out. In a new chat ↑ starts with the project's other chats, and a chat without a project goes through the others without one. In Vim mode, use the arrows in Insert mode.

Close open menus or dialogs before using workspace shortcuts. When you take control of a remote desktop, keyboard input can go to that desktop. Return focus to Klein first.

## Troubleshooting

### Why can’t I send a message?

Check the selected computer and agent. Open **Show welcome**, go to **Account** and check that yours says **Signed in**. If it works in a terminal but Klein cannot find it after installation, let current tasks finish and relaunch Klein. For a remote chat, the agent must be installed and signed in on the remote computer. Remote chats need a folder there.

### What can I do when a message fails?

Klein says what went wrong in one line, with a button for what can help. **Show details** has the agent’s own message, to read or copy, and what helps less often. Nothing is sent, switched or paid for until you choose it. Your unsent text and files stay in the message box.

| Klein says | What to do |
| --- | --- |
| The agent isn’t installed, or needs you to sign in | Choose **Open setup** and follow the steps for that agent. For a chat on another computer, run the command shown in a terminal there. Then choose **Retry** or **Try again**, or send your message again in a new chat. If you prefer a terminal on this computer, **Show details** has the command, and **Check again** looks for the agent without sending anything. |
| A limit is used up | Choose **Continue with** and the account named there, or **Add another account** if you have one more. Otherwise wait for the reset, which Klein shows if the agent reported it, or select **Choose a model**. **See usage**, in the details, opens your limits. |
| The model isn’t available | Select **Choose a model**, pick another, then choose **Retry**. |
| The chat is too long | Start a new chat, or choose a model with more room. |
| The service is busy, or its connection failed | Wait a minute or check the internet connection, then choose **Retry**. |

For other errors you see the agent’s own words, or find them in the details if they are long. If the task had changed files or run commands, Klein says how many a retry may repeat. They stay as they are. **Retry** asks first and then sends the whole message again, so review earlier changes before you confirm. If you pick another agent, your next message goes to it with the conversation, while **Retry** stays with the agent that failed.

### Why did my chat stop progressing?

Check for a question or approval using **Next chat that needs you**. Check **Settings → Usage** for account limits. Some agents expose only part of their usage, so verify any billing or reset time with the provider. For a disconnected session, Klein names the computer and what the agent was last seen doing. Klein reconnects by itself, and **Reconnect now** skips the wait. If Klein has no access to it any more, choose **Open connections**; **Show details** has the reason. The server may still be working. Check its status before submitting the task again.

### Why are an MCP server’s tools missing?

The server may need you to sign in, or may have failed to start. Klein says so in one chat, not in every chat after it. **Settings → Tools and MCP** keeps a note under the server, for each agent that couldn’t connect, until that agent connects to it. Klein tells you again if the server worked in between, has a different problem, or you changed its settings.

### Does Stop undo a task?

No. Stop interrupts the current turn. Review any edits or external actions that already happened. For a Git project with checkpoints enabled, review the saved diff before choosing **Undo**. A file restore cannot reverse actions like sending a message.

### Can I write before the agent is ready?

Yes. You can type as soon as a chat opens, while its agent is still starting. A message you send then waits above the message box and goes out when the agent is ready. You can edit or remove it until then. If the agent can’t start, your text is back in the box next to the error and **Try again**. Files, the model and permissions can be changed once the agent is running.

### What happens to queued messages when I press Stop?

They wait above the message box, under **Queued for after your next message**. Select that heading to see them. Send another message and they follow it in order, or use **Send now** on one of them to start it and let the others follow. You can also edit or remove them. A chat on a server that runs an older Klein goes on with the next queued message instead. Settling a chat keeps them.

### Where did my chat go?

Open **Settled** at the bottom of the sidebar to bring a chat back. For bulk actions, look under **Settings → Settled chats**. You can search there, restore a chat, or delete it for good. The search in the chat list (Ctrl+K or ⌘K) also finds settled chats by title or by words from their messages, and opening one brings it back to the list. If the window became unresponsive, try **Reload window** from the View menu. Copy any unsaved text first.

**Remove project**, in a project's menu, takes the project out of the lists and moves its chats to the same page. Nothing is deleted. **Undo**, Ctrl+Shift+T (⇧⌘T) or the search brings the project back with those chats. Restoring one of its chats, or opening its folder again, brings back the project too and leaves the other chats settled.

### Can I back up conversations?

Use **Settings → General → Chat history → Export…**. Store the unencrypted file privately. **Restore…** adds text copies to **Settings → Settled chats**. Keep separate backups of project files and attachments. A restored conversation is a record of the messages. It cannot resume the original provider session. See [Recovering Klein desktop data](1.0/recovery.md) to back up a full workspace.

### What does usage sharing include?

Klein’s product analytics include random installation and session IDs, the operating system’s country or region, app version, platform, prompt submissions, feature use, crash counts, agent outcomes, token counts and reported costs. Prompts and replies are excluded. Turn off **Share usage data and check feature flags** under **Settings → General → Privacy and data** to stop both reporting and feature flag requests. To count your computers together, open **Link analytics across computers**, choose **Create and copy code** on one computer, then paste it and choose **Link** on your other computers. Use only your own code. Pairing a device for remote access does not link analytics. Choose **Unlink this computer** to stop sharing that identifier. Opting out clears the local analytics identity and pending retries and leaves local chat history and your provider’s own data practices unchanged. Features like generated titles and composer suggestions can use a separately configured text model. Review these in **Settings → Chats**.

### How do I check for updates?

Open **Settings → Help and about** to find your version, release channel and update status. Klein also checks by itself. While an update downloads, the toolbar shows its progress, then **Restart to update**. If it shows **Couldn’t update**, select it and choose **Check now**. Some installations use a package manager. Follow the update instructions for your installation. Finish active work and back up important files before changing versions.

## Get help or give feedback

Press **F1** or choose **Settings → Help & feedback → Report issue**. Your default browser opens a GitHub draft with your Klein version and platform filled in. Finish the title, describe how to reproduce the issue and review the draft before submitting it on GitHub.

If you lack repository access, prefer private feedback or have a security concern, use the email link in Help or write to [hello@yves.computer](mailto:hello@yves.computer?subject=Klein%20feedback).

Explain which controls you used, what you expected and what happened instead. Include your operating system and Klein version if writing by email. **Copy diagnostics** copies the details in the preview only. Review them before pasting. Keep prompts, replies, chat exports, screenshots of private work, file paths, pairing codes and credentials out of reports.

Read more about [working on other computers](remote-compute.md), [computer use](computer-use.md) and [desktop features](../apps/klein/README.md).
