# How Klein's window looks

One surface. The list, the conversation and the context beside it share a single
ground; position and grey level say what is what. A fill means "raised" (composer,
menus, a card that asks something) or "under the pointer", and nothing else.

## Rules

- Text is the interface. No boxes round rows, no tiles behind icons, no pills: a
  state is a word in its colour (`Approval`, `Failed`).
- One accent, for the one thing to do next. Send is the text colour.
- Sentence case. Facts on one line are set apart by space or a comma, not a dot.
- Hierarchy is grey first (`--foreground`, `--secondary`, `--muted`), then size.
  Weight 500 is for titles and labels only.
- Mono is for code, commands and diffs. Paths and numbers are in the text face.
- A line that opens has its caret after the words, never before them.
- Text sits on a shared edge and the wash reaches 8px past it: padding 8, margin -8.

## Tokens (`css/tokens.css`)

Everything derives from `--background`, `--foreground`, `--muted` and `--accent`,
because a colour theme sets only those. Fills are `--hover`, `--selected`,
`--pressed`, `--well`; raised things `--card`, `--popover`; lines `--hairline`
(separates) and `--border` (outlines). Write colours here, not in the other files
(the exceptions are the light composer ground, switch knobs and controls drawn over images).
Klein's own dark is true black. Mix solid fills on `--shade`, not on `--background`: a few
percent of grey mixed into black can't be seen. In light and in colour themes the two are equal.
Radii: 16 composer, dialogs and side chat, 12 menus, cards, messages and code, 8 rows and
controls, 6 controls of 28px and less, 4 chips. No others: `test/glass.test.ts` refuses a loose
number. What sits in the corner of something round takes that radius less the gap between them
(`--menu-row-radius`, `--tab-row-radius`).

## Files

`style.css` puts the sheets of `src/renderer` in `@layer base` and the ones here on top,
unlayered, so any rule here wins whatever its specificity. The base sheets hold structure
and the parts drawn the same everywhere; the look is here. The gallery, the island and the
browser extension use `controls.css` on its own.

- `css/controls.css`: the shared set. Buttons, fields, toggles, segmented controls,
  tabs, settings rows, states in words, facts. Panels and dialogs start here.
- `css/menus.css`: everything that pops up, including the palette and pickers.
- `css/shell.css`, `list.css`, `thread.css`, `cards.css`, `diff.css`,
  `composer.css`, `start.css`, `aside.css`: one per region.
- `css/panel.css` the side panel's frame, tabs, launcher, Changes and Run;
  `surfaces.css` what opens in it (files, browser, documents, checklist, a run's agents, computer).
- `css/settings.css`, `dialogs.css` (each dialog, image viewer, crash card),
  `welcome.css` (onboarding, whose blue
  pigment is the one thing here that isn't quiet: `pigment.tsx`).
- `shell.tsx` the window and toolbar, `list/` the chat list, `thread/` the
  conversation's own parts, `composer.tsx`, `start.tsx`, `context.tsx` the chat's
  context and the button that pins it.

`app.tsx` computes the pieces with their state, handlers and refs (`layout-props.ts`); the
parts here decide where they go. Messages, steps, plans, questions, the palette and menus
are in `src/renderer` and only styled here.

## A turn

One line leads a turn. While it runs it says the step in plain words, then what is done so far and the time;
the steps are folded behind it and the agent's last words stay below. Done, it says how long it took, and the
result is under the reply: files, tests, Review changes, Undo. Say about tests only what a run showed
(`turn-result.ts`): a pass is green while no edit followed it, amber after one, and grey where Klein can't tell.
Each fact is said in one place: with changes shown, the head doesn't repeat the tests.

## Settings and dialogs

A page is one column of rows between hairlines, under a heading in the title size. The
accent is for finishing something: a dialog's or form's main button. Buttons that only
start something in Settings are neutral, even when Klein marks them primary. The page
takes focus so the arrow keys scroll it; a line along the page's top shows it. Settings
is an overlay: a click beside it, the X and Escape close it.

A standing problem is told once, in the chat that met it, and then stays where it is set
right: an MCP server that needs a sign-in is an amber line under its own row, no badge.

Machines is one page: this computer, then the paired ones, each a row with one plain line on how it is doing,
Open screen, Open terminal and a small menu. What a paired computer may do is one choice (chat, work, screen),
shown the same way in the pairing dialog. No tabs, graphs or limits to set: Klein decides those.
What belongs to one chat on another computer (its files, changes and terminal) is in that chat's side panel.
A chat's own copy of the project is a worktree on every computer: one button in the composer, one Changes view
to review it, one set of rules in the project's settings. A notice that asks something shows all of its text, with the answers under it.

Klein joins facts with " · ". `Facts` (`src/renderer/facts.tsx`) wraps that dot, and
the look hides it and leaves space. Its parent must not be a flex row, or the row's gap adds to the space; put it in a span there.

## The list

One list, gone through like an inbox (`list/inbox.ts`). From the top: Needs you (the agent that has waited
longest first, then what failed), Done (finished and unread, the latest first), Chats (pinned ones, then
every read chat with a message or a visit in the last 24 hours, and never fewer than the last three visited),
`Earlier` with the rest behind one row, and Working. Reading a reply must not make its chat disappear: three
rows alone did that. Working is shut and says how many;
a chat that runs is never listed anywhere else, pinned or not, and comes back under Done when it finishes.
Earlier and Working stay open or shut as they were left. There is nothing to group or sort by: it was tried
with four groupings, five orders, and with the reply under the title, and one list was asked for.

Snoozed and Projects are closed rows at the foot, one open at a time, a word and a count without an
icon. An open one never replaces the list: its row rises and its chats unfold under it (`list/drawer.tsx`),
over half the height at most, or more where the list above leaves it free. The list above keeps its place and
only gets shorter.

There are two ways to put a chat away. Snoozed, it comes back by itself, unread, after the one time set in Settings:
a menu of times on every snooze was a question nobody wanted. Archived, it is out of the list until it is opened, or
until its agent finishes or asks. Neither stops an agent, both have Undo, and a chat that waits for an answer can't be
put away. Settle, Close and Delete were three more words for nearly the same thing. Nothing is archived without being
asked, as it would land in Settings unseen: quiet chats fold under Earlier. Archived chats is a page in Settings and the
only place that deletes; the list and a new chat say nothing about it.

Removing a project archives its chats and deletes nothing, so it isn't red and asks only when it would stop an agent.
Its name stays with its chats, and it is listed again as soon as one of them is.

Rows don't move while the pointer or the focus is in the list. What finishes meanwhile joins the end of Done,
and while the pointer is moving it waits even with that. A reply that was opened stays under Done until another
chat is opened.

Holding Ctrl (Cmd on a Mac) for half a second writes the digits of Ctrl+1 to 9 in the margin before the titles, 1 to 8
from the top and 9 on the last row (`useShortcutHeld`, `numberRows`). Nothing makes room for them and no row moves
until the key is let go.

Ctrl/Cmd+Enter in the message box sends and goes on to the next row under Needs you, else under Done (`nextUp`),
and stays put when there is none or the message didn't go out. On an approval the same keys allow it once, so
they do nothing in the first moment a chat is on screen: a double press must not allow what nobody read.

Ctrl+Tab goes by when a chat was last on screen, not by the list, whose rows move: one press is the chat before,
each further Tab one older until Ctrl is let go (`chat-walk.ts`). Chats passed on the way don't count as opened, and
one snoozed since isn't gone back to. Ctrl+PageDown and PageUp still go down and up the list.

Up in an empty message box walks the chat's own prompts, then what was typed in the project's other chats, newest
first and each text once; Down walks back to the empty box. The other chats' prompts come from main, which holds the
transcripts, and are asked for when Up starts a walk (`earlierPrompts`), never while typing or at launch. Nothing on
screen says where a prompt came from.

Only a row under Needs you has a second line: the command to allow, the question, or why it failed
(`attentionLine`). There are few of them and each is a decision, so it can be made, or put off, without opening
the chat. The reply under every title stays turned down. A finished chat that wasn't read says one fact on the
right, `Tests failed` before `2 files`; reading it takes the fact away. The rest is in the tooltip. What a chat
left behind is kept with its last visit as counts, never as text, so the row knows it before the history loads.

Unread is said by weight, not by a word or a dot. What runs is as quiet as what was read. A title fades where
it ends instead of taking an ellipsis, and has the whole row while nothing is said on the right. On hover there
are Snooze and Archive, nothing else, Archive always at the row's edge; both are in the menu too, with pin and
the rest. Chats aren't tabs: Ctrl/Cmd+W, middle click and Delete archive, and only a page that isn't a chat yet
closes. Ctrl/Cmd+Shift+T brings back the last one archived, or a closed draft. An `Approval` is never covered. What a
chat started is behind a count that shows on hover. Drop a row on Pinned, Archive or Snoozed at the foot, where the
first two only show during a drag, or on a project; projects are dragged in their drawer.
The note with Undo sits between the two. `focusPrompt` (from the row) puts the cursor in the message
box when a chat is picked with the pointer.

## The context beside a chat (`aside-host.ts`, `context.tsx`)

A card with what the chat stands on. It is out of sight until the pointer rests at the window's
right edge or on its button in the bar, and goes when the pointer does. The button pins it: from
1360px with no side panel it then takes the right margin, as plain text, for every chat and after
a restart. Narrower, there is no margin to pin it to, so a click holds it open until Escape or a
click elsewhere.

`shell.tsx` gives the element through `AsideHost`; pinned, `thread/layout.tsx` hands it to the pane in
front through `PaneAside`, and the checklist and running agents draw into it with a portal, so
their state survives. Otherwise those sit over the composer. It reads files and git only while seen.

## Focus (`css/soft.css`)

Depth of field: what you read is sharp, what is in front of it, behind it or leaving is
not. Blur has five uses and no others: text passing under the bar and the composer, things
that float (`--glass` and `--frost`), the window behind a dialog, search or Settings,
the lamp on the ground (light and colour themes only; black stays black), and the line behind a new chat. A wallpaper fills the window, with the list as frosted glass on it.

- A frosted element is the backdrop of all it contains, so never frost something that
  holds a menu: the menu would show the page through it sharp. The composer's tray and the side
  panel draw their glass on `::before` instead, behind what they hold. The composer is a nearly solid tint; `.composer-fade` behind it does the
  blurring, over the last 40px only, and the chat itself fades out there (a mask on `.thread`).
- The composer has no outline: its own shade and a shadow set it apart. On black
  the shadow can't show, so the shade does the work.
- Never put a mask on a scroller that has a blur strip in it: the sharp rows show through.
- Tints over the lit ground are radial gradients that end by themselves. A masked tint
  draws rings on a dark ground, and a full-width one shows its edge.
- Only chats rise behind the bar (`--rise`). The start page stays below it, and so
  does what grows up from the prompt, however short the window.
- The same goes for a mask, a filter or an opacity on an ancestor: it makes a layer with no ground,
  where glass is drawn over the sharp words instead of in their place. The chat has such a mask, so
  nothing in `.thread` may be glass. "Add to chat" hangs from a mark in the text (CSS anchors) but
  lives beside the thread. `test/ui/studio/glass.cjs` measures it on pixels; styles don't tell.
- Over a wallpaper nothing readable stands on the picture: the list, the side panel and the
  pinned context are sheets of the same glass (`--list-glass`).
- A page of Settings leaves under its title out of focus, like a chat under the bar.
- Reduced transparency and forced colours turn all of it solid.

## A new chat

The composer under one centred line about the time of day (`greeting.ts`): a remark, never a question
or an offer to help (the user asked for that gone). Behind it a
curve of light crosses the whole window, in focus at one point and blurred away from it.
`start-line-draw.ts` has its motion and shader, `start-line.tsx` when it runs.

- It opens on the project last used (`recent-projects.ts`): where the user last was, not where an agent
  last wrote. Ctrl+T on the page moves the page to the project before that, with everything on it. The
  New chat button never steps, so a double click can't. "No project" comes last, and first only when
  there are no folders.
- The project list has a field to filter it; its rows are the ones it always had.

The curve of light:

- It enters quickly, lingers in the middle and leaves again (`travel`), then rests in the dark; each
  crossing takes another curve. Never let it move at one speed.
- It is WebGL at a capped size. Without WebGL, or with a wallpaper, the page is simply without it.
- An unfocused window finishes its crossing and stops. Reduced motion shows one still curve.
- See it with `GL=1 test/ui/studio/run.sh`; without that the studio has no WebGL.

## The bar

Project and title sit right after the list, or after the two buttons when it is hidden, never over
the chat's column. At the right, the context's button and the side panel's; no menu of leftovers.

## Work in a turn

Nothing opens by itself, running or not: a group of steps is one line until it is clicked, and stays
as the user left it. Rows of work follow each other without a gap; text has 20px around it.
Steps inside an opened group or agent keep the same left edge as the line above them, no indent.

Back in a chat after a day, or after an hour if it finished or asked something meanwhile, up to three short rows
end it: what was asked, how it went, what is next (`return-line.ts`). The first goes to the message, the second
opens the changes, Continue starts the checklist's open step. A chat that waits leaves out the middle row, because the
request is right above. Sending or answering takes them away.

A Claude workflow, an Antigravity swarm and Codex at Ultra are one thing here, a run of many agents, and look the
same (`workflows.ts`, `thread/workflow.tsx`). In the chat it is a line, a bar with a mark per agent, and who is at
work; opened, everyone by phase. It is the one step that isn't folded away while it goes on, even past its turn, and
it stands under the words that announced it, or over a finished reply. What an agent does is in the side panel
(`workflow-panel.tsx`): there its steps are what was asked for, so they start open. The panel never opens by itself and
doesn't leave an agent because it ended. Only what a provider has is shown: phases are Claude's, the board is the
swarm's, and Codex doesn't say what it asked an agent to do. There is no Stop for one agent, as no common way to do it
exists; Stop ends the turn. Above 48 agents the bar has one part per state.

## Above the prompt

Everything that appears there is one tab joined to the composer, the same as on a new chat: a
notice, the checklist, what is running, the queue. "Running" and "Queued" start closed. Each heading
is a muted word followed by a caret and opens its own list. Counts stay in the tooltip. A queued
message has its files at the end of its line. One the agent already has says "At the next step"
there, in place of the arrow that would send it.
After Stop the queue waits for the user, and its word says so ("Queued for after your next message"); the
rows stay as they are, with Send now in the place of Steer. An open list stays open through it.

A chat has its composer from the first frame, before its agent is up, and it doesn't move when the agent is.
The placeholder says who is starting; a row over the box would move the conversation as it left. What is sent
meanwhile waits in the queue, which then starts open and says what it waits for. If the agent doesn't start, the
reason and Try again are in the box, over the text that came back. Only an ended chat has a bar instead.

A queued message is edited in its row, in a sent message's editor at the row's text size. The draft in
the box stays as it is, and the message box has the keyboard again afterwards.

The checklist has no word: its line is the step at hand, behind a ring for how far along it is (a tick
when all is done, amber when it is stuck). Opened, the line has the list's name and the steps stand under
it on the same two edges; a long list opens at the step at hand. Hidden once finished, it stays away
until the list changes.

The stash is a small tab of its own, joined without a gap to the tab under it, or to the composer without one,
at the right and 16px in from the edge. On the tab it is a step stronger than the tab. It shows while a message is stashed; its list opens over it and the count is in the tooltip. (Tried and turned down: a
row in the tab, an icon beside the permission, a loose word over the tab.)

## Motion

Things come into focus: opacity, a little blur, transform. One curve (`--ease`), 120 to 220ms. `list/slide.ts`
moves rows. Reduced motion turns all of it off.

## Details that look like mistakes

- `--list-more` (32px) is added to the stored sidebar width, so widths saved by earlier
  versions still fit. The resizer takes it off again.
- `.review-spacer` in the Changes bar wraps as a zero-height row, so Discard all never
  ends up alone on a line in a narrow panel.
- Paired access and remote control each get a row above the chat while in use. The chat runs under the toolbar only when both are absent.
- The merge graph is grey but for the merge's own state; its branches need no colours.
- A panel tab's X uses the gap after its name, so tabs don't change width on hover.
- What asks the user is an outline without a fill. An approval (`ask-line.tsx`, Klein Computer's
  too) is one line: what it is, the start of what it would do, then Deny and Allow in words. A click
  on the line unfolds all of it in place: the whole command, the diffs, the note, the screenshot. A
  warning takes the place of the start, in amber. Only a very narrow pane puts the answers on a
  second line.
- An answered request folds to one line, all of it a click away.
- `option` has its own colours: a native popup would otherwise be white on white.
- `forced-colors` rules in `list.css` outline the open chat, whose fill is dropped there.

## Traps

- Setting `gap` on a shared class also resets its variants.
- A row's buttons show with `:focus-within`, not `:focus-visible`: Tab takes the focus off the
  row before it reaches them, and what isn't drawn can't take it.
- `--icon-hit` exists only on `.icon-button`.
- Icons come from `src/renderer/icons` (rules in its README). Menus and search look theirs up by label in
  `menu-icons.ts`, so one action has one picture ("Open in Neovim" gets the editor's own logo, `editor-icons.tsx`). Only the list of chats itself goes without.
- Popovers get inline `left`/`right` from `useMenuPlacement`; overriding needs
  `!important`.
- A settled turn clips to its box. `thread.css` gives it 10px at each side; a wash or
  ring that reaches further is cut.
- `background` on a native `select` removes its chevron; set `background-color`.
- The tab strip's fade is a scroll-driven animation. It never finishes, so nothing may
  wait for every animation to end.
- A `:has()` rule whose last part names no element or class (`> :first-child`, `> *`)
  doubles the style work while a reply streams. Run `perf.cjs` after adding a `:has()`.
- Never put `container-type` above the panes: it crashes the renderer.
- A chat behind the open one has no layout (`parked-pane.ts`): everything in it measures 0. What measures
  in a pane from an observer or a timer asks `inHiddenPane` first, and keeps what it had.

## The composer's menus (`choice-menu.tsx`)

Model, reasoning and permission sit on the composer's line, each with one small menu: 28px rows of
plain words, a tick on the one in use, at most a word or two at a row's end. The model has its agent's
logo in the brand's own colours; permission is an icon and its name at the right, beside Send: an
eye for Just looking, a shield with a question mark for Ask first, ticked for Auto, struck out and orange for Full
access. A stricter policy its agent isn't held to is a plain shield, "Restricted", and isn't offered (`modeHolds` in
`shared/chat-modes.ts` says where, `test/permission-modes.test.ts` checks why). The words are the same in Settings,
`/mode` and the terminal. "Auto" always means the permission: reasoning left to the model shows the
level it gives, or "Default". Settings → Models controls the default model, reasoning effort and visible models. No descriptions,
headings, pills or meters; what a model is good for is in its tooltip. (Tried and
turned down: a wide panel of all agents, a scale for reasoning, options unfolding on the line itself.)

- A box under 400px (`COMPACT_WIDTH`, `data-compact`) has one button for the model and its reasoning, which
  is a tab of the model's menu. Queue is only its keys.
- A box under 600px (`NAMED_MODE_WIDTH`) shows the permission as its icon alone: the model never gives it room.
- Where the machine only allows more access than was picked, the permission says "Choose access" at every width,
  and nothing starts until the user does.
- The microphone is only shown in an empty box with no agent at work; its shortcut works whenever the box takes
  text. The waveform then stands in Send's place, or in Queue's beside a running agent's Stop, until the words are in.
  Enter ends the recording and sends nothing.
- Queue shows the keys that queue: Enter's sign, or Alt (⌥) and Enter's sign where Enter alone adds to the
  running turn. The placeholder says which of the two Enter does.
- The Vim mode is at the end of the prompt's first line, focused or not: its word, or its first three letters
  in a narrow box. It has a fill in every mode but Insert, where keys are text.
- A mention in the text is a small button: it lights up and takes the press without moving the caret.
  A press does nothing yet. The plain field does it by position (`chipPointer`), Vim's by the chip.
- A folder dropped on the chat becomes its `@` mention at the cursor, or its full path in quotes when it is outside the
  chat's folder. Only a chat on another machine says no, and why.
- Models (`model-menu.tsx`) open as a list to pick from, not as agents to look through: the pinned ones, then those in
  use here lately, then one of every agent that has none (`usualModels`). Each has its agent's logo. After the pins they
  keep the agents' order, not the latest first, so a model is where it was last time.
- The agents' logos are tabs at the menu's foot, right over the button that opened it. One lists all of that agent's
  models in the same place, older ones apart; pressed again, or with the arrows, it goes back. The foot doesn't move
  while the list over it changes, and nothing opens beside the menu. The field's placeholder names what is listed.
- The chat's account is a word at the end of that line once there are several, and so is its reasoning in a narrow box.
  Both belong to the chat's own agent, so they are out of sight beside another one's models.
- A plan is mentioned only when it is running out. An agent that isn't installed or signed in is left out, unless the
  chat runs on it. With one agent its models are the list, and there are no tabs.
- A model's row ends in one place for its tick, or a small pin when it is pinned; under the pointer that is the
  pin to press. Alt+P does it from the keyboard. Pins are a setting (`pinnedModels`), in the order they were made.
- The focus stays in the search field, so typing always works. "astra high" sets both, and "astra hi" is enough.
  Reasoning and permission have no field to see, but a letter jumps to its row.
- `useChooseModel` answers only in the pane with the focus: hidden panes stay mounted.

## What the context lists

In this order: folder, branch, pull request (its checks fold under it), changes and "Open in
<editor>"; files the chat changed; context and plan limits; agents and commands; then "Run a command" and
the checklist. Rows are 24px, groups 6px apart, and icons and words share two edges all the way
down. A value that can't fit gets shorter words (↑2 ↓1), not an ellipsis.

Usage is only here, never in the composer. "Context used" opens into tokens and cost; a plan limit
opens the usage of all agents.
