import { radioKeys } from "./radio-keys.js";
import { Facts } from "./facts.js";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { Folder, FolderCog, FolderGit2, FolderPlus, ImagePlus, Loader2, Trash2, X } from "./icons/index.js";
import { Button, IconButton, ItemButton, Row, Segmented, TextArea, TextField, Toggle } from "./controls.js";
import { Dialog, DialogHeader } from "./dialog.js";
import { PROJECT_COLORS, PROJECT_SYMBOLS, WORKTREE_SETUP_FILE } from "../shared/ipc.js";
import type {
  OrphanWorktree,
  Project,
  ProjectChanges,
  ProjectColor,
  ProjectSetupInfo,
  WorktreeSetup,
} from "../shared/ipc.js";
import { orphanLosses, quoted } from "../shared/worktree-setup.js";
import { FolderBrowser } from "./folder-browser.js";
import { useMachines } from "./machine-status.js";
import { ConfirmDialog } from "./menu.js";
import { ProjectIcon, SYMBOL_ICONS } from "./project-icon.js";
import { formatAge, shortenPath } from "./state.js";
import { ProjectPetSelect } from "./pet-settings.js";
import { usePets } from "./pets.js";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The patterns as the box shows them: one per line. */
function patternText(setup: WorktreeSetup): string {
  return setup.copy.join("\n");
}

function sameSetup(a: WorktreeSetup, b: WorktreeSetup): boolean {
  return a.command === b.command && a.copy.length === b.copy.length && a.copy.every((entry, at) => entry === b.copy[at]);
}

/** The box's text as patterns: one per line, blanks dropped (main trims and checks them again). */
function parsePatterns(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** The last part of a path, whichever separator it uses. */
function leaf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The icon as the dialog holds it: a pick not saved yet carries its image as data. */
type IconDraft = NonNullable<ProjectChanges["icon"]> | null;

function sameIcon(a: IconDraft, b: IconDraft): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "symbol") return b.kind === "symbol" && a.name === b.name;
  return b.kind === "image" && "file" in a && "file" in b && a.file === b.file;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, at) => entry === b[at]);
}

/**
 * One project's settings: how its new worktrees are set up (ignored files
 * copied in, a setup command run), from Klein or from the repository's
 * committed `.klein/worktree.json`, and the worktrees it left behind.
 */
export function ProjectSettingsDialog({
  project,
  projects,
  homeDir,
  connectionLabel,
  onClose,
  onUpdated,
  onSaved,
}: {
  project: Project;
  /** Every project, so the worktree list can name where each came from. */
  projects: readonly Project[];
  homeDir: string;
  /** The remote machine a remote project's folders are on, for the folder browser. */
  connectionLabel: string;
  onClose: () => void;
  /** Its name, color, icon or folders were saved. */
  onUpdated: (project: Project) => void;
  /** Opened from a chat's setup notice: once saved, that chat's worktree runs the setup as it now stands. */
  onSaved?: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [color, setColor] = useState<ProjectColor>(project.color);
  const [icon, setIcon] = useState<IconDraft>(project.icon ?? null);
  const [folders, setFolders] = useState<string[]>(project.additionalFolders ?? []);
  const [commands, setCommands] = useState<string[]>(project.allowedCommands ?? []);
  const [pet, setPet] = useState<string | undefined>(project.pet);
  const { pets } = usePets();
  const [pickingIcon, setPickingIcon] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const remote = project.connectionId !== undefined;
  const [info, setInfo] = useState<ProjectSetupInfo | null>(null);
  const [source, setSource] = useState<"repo" | "custom">("custom");
  const [patterns, setPatterns] = useState("");
  const [command, setCommand] = useState("");
  /** The repository's setup command may run here. */
  const [allow, setAllow] = useState(false);
  const machines = useMachines(!remote);
  const saved = machines?.settings.projects[project.id];
  /** How its copies on other computers are made; undefined until edited. */
  const [extras, setExtras] = useState<string>();
  const [remoteSetup, setRemoteSetup] = useState<string>();
  const copies = { extras: extras === undefined ? saved?.extras ?? [] : parsePatterns(extras), setup: (remoteSetup ?? saved?.setup ?? "").trim() };
  const copiesEdited = !sameList(copies.extras, saved?.extras ?? []) || copies.setup !== (saved?.setup ?? "");
  const showCopies = !remote && (saved !== undefined || machines?.machines.some((machine) => machine.connection.kind === "remote") === true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [orphans, setOrphans] = useState<OrphanWorktree[] | null>(null);
  const titleId = useId();

  const loadOrphans = useCallback(() => {
    void window.klein.listOrphanWorktrees().then(
      (all) => setOrphans(all.filter((orphan) => orphan.projectId === project.id)),
      () => setOrphans([]),
    );
  }, [project.id]);

  useEffect(() => {
    // Worktrees (and so their setup) are for folders on this computer.
    if (remote) return;
    let live = true;
    void window.klein.projectSetup(project.id).then(
      (loaded) => {
        if (!live) return;
        setInfo(loaded);
        // The repository's file is followed until this computer says otherwise.
        const own = loaded.custom === undefined && loaded.repo !== undefined ? "repo" : "custom";
        setSource(own);
        setPatterns(patternText(loaded.effective));
        setCommand(loaded.effective.command);
        setAllow(loaded.repoAllowed === true);
      },
      (failure: unknown) => live && setError(message(failure)),
    );
    loadOrphans();
    return () => {
      live = false;
    };
  }, [project.id, remote, loadOrphans]);

  const following = source === "repo" && info?.repo !== undefined;
  const draft: WorktreeSetup = { copy: parsePatterns(patterns), command: command.trim() };
  /** What Save stores: this computer's own setup, or none (the repository's file, or the default). */
  const wanted: WorktreeSetup | null = following ? null : draft;
  /** The repository's command, which only runs once it is allowed here. */
  const repoCommand = info?.repo?.command ?? "";
  const asksToRun = following && repoCommand !== "";
  const allowChanged = asksToRun && allow !== (info?.repoAllowed === true);
  // Picking a source is a change of its own, even when both say the same thing today.
  const startedFollowing = info !== null && info.custom === undefined && info.repo !== undefined;
  const setupEdited =
    info !== null &&
    (following !== startedFollowing ||
      (wanted !== null && !sameSetup(info.custom ?? info.effective, wanted)) ||
      allowChanged);
  const changes: ProjectChanges = {
    ...(name.trim() !== project.name ? { name: name.trim() } : {}),
    ...(color !== project.color ? { color } : {}),
    ...(!sameIcon(icon, project.icon ?? null) ? { icon } : {}),
    ...(!sameList(folders, project.additionalFolders ?? []) ? { additionalFolders: folders } : {}),
    ...(!sameList(commands, project.allowedCommands ?? []) ? { allowedCommands: commands } : {}),
    ...(pet !== project.pet ? { pet: pet ?? null } : {}),
  };
  const edited = setupEdited || copiesEdited || Object.keys(changes).length > 0;
  const dismiss = () => (edited ? setDiscarding(true) : onClose());

  const save = async () => {
    if (!edited) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (Object.keys(changes).length > 0) onUpdated(await window.klein.updateProject(project.id, changes));
      if (copiesEdited) {
        await window.klein.machines.call("configure", {
          projectId: project.id, copies: { extras: copies.extras, ...(copies.setup && { setup: copies.setup }) },
        });
      }
      if (setupEdited) {
        await window.klein.saveProjectSetup(project.id, wanted, allowChanged ? (allow ? repoCommand : null) : undefined);
        onSaved?.();
      }
      onClose();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setSaving(false);
    }
  };

  const pickImage = async () => {
    setError(null);
    try {
      const data = await window.klein.pickProjectImage();
      if (data !== null) setIcon({ kind: "image", data });
    } catch (failure) {
      setError(message(failure));
    }
  };

  const addFolder = async () => {
    if (remote) {
      setBrowsing(true);
      return;
    }
    setError(null);
    try {
      const path = await window.klein.pickFolder();
      if (path !== null) addPath(path);
    } catch (failure) {
      setError(message(failure));
    }
  };

  const addPath = (path: string) => {
    if (path === project.path) {
      setError(`${leaf(path)} is this project's main folder already.`);
      return;
    }
    setFolders((current) => (current.includes(path) ? current : [...current, path]));
  };

  const preview = icon?.kind === "image" && "data" in icon ? icon.data : undefined;
  const shownIcon = icon === null || "data" in icon ? undefined : icon;

  const switchSource = (next: "repo" | "custom") => {
    setSource(next);
    // Following the file shows it; taking it over starts from what it says.
    const base = next === "repo" ? info?.repo : (info?.custom ?? info?.repo ?? info?.effective);
    if (base !== undefined) {
      setPatterns(patternText(base));
      setCommand(base.command);
    }
  };

  const unused = orphans?.length ?? 0;
  return (
    <>
      <Dialog aria-labelledby={titleId} className="settings project-settings" onClose={dismiss}>
        <DialogHeader id={titleId} icon={<FolderCog size={16} />} onClose={dismiss}>{project.name}</DialogHeader>

        <div className="settings-body">
          <section className="settings-section project-identity">
            <div className="project-identity-row">
              <ItemButton
                kind="tile"
                aria-expanded={pickingIcon}
                aria-label="Change icon"
                className="project-icon-button"
                data-open={pickingIcon ? "true" : "false"}
                onClick={() => setPickingIcon((open) => !open)}
                title="Change icon"
              >
                <ProjectIcon color={color} icon={shownIcon} preview={preview} projectId={project.id} size={16} />
              </ItemButton>
              <TextField
                aria-label="Project name"
                className="project-name-field"
                placeholder={leaf(project.path)}
                spellCheck={false}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {pickingIcon && (
              <IconPicker
                color={color}
                icon={icon}
                preview={preview}
                projectId={project.id}
                onColor={setColor}
                onIcon={setIcon}
                onPickImage={() => void pickImage()}
              />
            )}
          </section>

          <section className="settings-section">
            <h3>Folders</h3>
            <p className="settings-note">
              Agents can read and edit all listed folders. Worktrees isolate only the main folder.
            </p>
            <div className="project-folders" role="list">
              <div className="server-row project-folder" role="listitem">
                <Folder className="worktree-row-icon" size={14} />
                <div className="server-text">
                  <span className="server-label">{leaf(project.path)}</span>
                  <span className="server-meta" title={project.path}>
                    <Facts text={`Main folder · ${shortenPath(project.path, homeDir)}`} />
                  </span>
                </div>
              </div>
              {folders.map((folder) => (
                <div className="server-row project-folder" key={folder} role="listitem">
                  <Folder className="worktree-row-icon" size={14} />
                  <div className="server-text">
                    <span className="server-label">{leaf(folder)}</span>
                    <span className="server-meta" title={folder}>
                      {remote ? folder : shortenPath(folder, homeDir)}
                    </span>
                  </div>
                  <IconButton
                    size="sm"
                    aria-label={`Remove ${leaf(folder)}`}
                    className="project-folder-remove"
                    onClick={() => setFolders((current) => current.filter((entry) => entry !== folder))}
                    title="Remove from the project (the folder stays on disk)"
                  >
                    <X size={14} />
                  </IconButton>
                </div>
              ))}
            </div>
            <Button onClick={() => void addFolder()}>
              <FolderPlus size={14} />
              Add folder…
            </Button>
          </section>

          {(project.allowedCommands?.length ?? 0) > 0 && (
            <section className="settings-section">
              <h3>Runs without asking</h3>
              <p className="settings-note">
                These checks run the project’s scripts.
              </p>
              <div className="project-folders" role="list">
                {commands.map((entry) => (
                  <div className="server-row project-folder" key={entry} role="listitem">
                    <code className="project-command" title={entry}>{entry}</code>
                    <IconButton
                      size="sm"
                      aria-label={`Ask again before ${entry}`}
                      className="project-folder-remove"
                      onClick={() => setCommands((current) => current.filter((command) => command !== entry))}
                      title="Ask again before running this"
                    >
                      <X size={14} />
                    </IconButton>
                  </div>
                ))}
                {commands.length === 0 && <p className="settings-note">Chats will ask again once you save.</p>}
              </div>
            </section>
          )}

          {pets.length > 0 && (
            <section className="settings-section">
              <div className="settings-group">
                <Row hint="Overrides global and agent preferences." title="Pet">
                  {(label) => (
                    <ProjectPetSelect label={label} pets={pets} value={pet} onChange={(id) => setPet(id ?? undefined)} />
                  )}
                </Row>
              </div>
            </section>
          )}

          {!remote && (
            <>
            <section className="settings-section">
              <h3>New worktrees</h3>
              <p className="settings-note">
                Klein copies ignored files before setup. See Terminal for output. Chats continue if setup fails.
              </p>
              {info === null && error === null && (
                <div className="project-settings-loading" role="status" aria-label="Loading">
                  <Loader2 className="spin" size={14} />
                </div>
              )}
              {info !== null && (
                <>
                  {info.repo !== undefined && (
                    <Row hint={`${WORKTREE_SETUP_FILE} is committed to the repository.`} title="Settings from">
                      {(label) => (
                        <Segmented<"repo" | "custom">
                          {...label}
                          options={[
                            { value: "repo", label: "Repository" },
                            { value: "custom", label: "This computer" },
                          ]}
                          value={source}
                          onChange={switchSource}
                        />
                      )}
                    </Row>
                  )}
                  {info.repoError !== undefined && (
                    <div className="project-settings-warning">
                      {WORKTREE_SETUP_FILE} {info.repoError}, so it's ignored.
                    </div>
                  )}
                  <StackedRow
                    hint="One .gitignore pattern per line. Wildcards match files. Name a folder to copy it whole."
                    title="Copy ignored files"
                  >
                    {(label) => (
                      <TextArea
                        mono
                        {...label}
                        placeholder="Nothing is copied"
                        readOnly={following}
                        rows={3}
                        spellCheck={false}
                        value={patterns}
                        onChange={(event) => setPatterns(event.target.value)}
                      />
                    )}
                  </StackedRow>
                  <StackedRow hint="Runs in your login shell." title="Setup command">
                    {(label) => (
                      <TextField
                        mono
                        {...label}
                        placeholder="Nothing runs, e.g. pnpm install"
                        readOnly={following}
                        spellCheck={false}
                        value={command}
                        onChange={(event) => setCommand(event.target.value)}
                      />
                    )}
                  </StackedRow>
                  {asksToRun && (
                    <Row
                      hint={[
                        info.repoAllowedBefore !== undefined && !allow
                          ? `The command changed. You approved ${quoted(info.repoAllowedBefore)}.`
                          : "Requires approval here and after each change.",
                        ...(onSaved !== undefined && allow ? ["Saving also runs it in this chat's worktree."] : []),
                      ].join(" ")}
                      title="Run the repository's command"
                    >
                      {(label) => <Toggle {...label} checked={allow} onChange={setAllow} />}
                    </Row>
                  )}
                  {info.repo === undefined && info.repoError === undefined && (
                    <p className="settings-note">
                      Share by committing{" "}
                      <code>{WORKTREE_SETUP_FILE}</code>.
                    </p>
                  )}
                </>
              )}
            </section>

            {showCopies && (
              <section className="settings-section">
                <h3>Copies on other computers</h3>
                <p className="settings-note">Ignored files stay here unless you list them.</p>
                <StackedRow hint="One path per line." title="Also send these ignored files">
                  {(label) => (
                    <TextArea
                      mono
                      {...label}
                      placeholder="Nothing else is sent"
                      rows={2}
                      spellCheck={false}
                      value={extras ?? copies.extras.join("\n")}
                      onChange={(event) => setExtras(event.target.value)}
                    />
                  )}
                </StackedRow>
                <StackedRow hint="Runs in each new copy." title="Setup command there">
                  {(label) => (
                    <TextField
                      mono
                      {...label}
                      placeholder="Nothing runs, e.g. pnpm install"
                      spellCheck={false}
                      value={remoteSetup ?? copies.setup}
                      onChange={(event) => setRemoteSetup(event.target.value)}
                    />
                  )}
                </StackedRow>
              </section>
            )}

            <section className="settings-section">
              <Row
                hint={orphans === null ? "Checking…" : unused === 0 ? "None" : `${unused} found`}
                title="Unused worktrees"
              >
                {(label) => (
                  <Button aria-describedby={label["aria-describedby"]} onClick={() => setCleaning(true)}>
                    <Trash2 size={14} />
                    Clean up…
                  </Button>
                )}
              </Row>
            </section>
            </>
          )}
        </div>

        {error !== null && <div className="dialog-error" role="alert">{error}</div>}
        <div className="dialog-actions">
          <Button onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={saving || (!remote && info === null && error === null)} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </Dialog>
      {browsing && project.connectionId !== undefined && (
        <FolderBrowser
          connectionLabel={connectionLabel}
          list={(path) => window.klein.listFolders(project.connectionId ?? "", path)}
          make={(parent, folder) => window.klein.makeFolder(project.connectionId ?? "", parent, folder)}
          onChoose={async (path) => {
            addPath(path);
            setBrowsing(false);
          }}
          onClose={() => setBrowsing(false)}
        />
      )}
      {cleaning && (
        <WorktreesDialog
          homeDir={homeDir}
          projectId={project.id}
          projects={projects}
          onClose={() => {
            setCleaning(false);
            loadOrphans();
          }}
        />
      )}
      {discarding && (
        <ConfirmDialog
          body={`Your changes to ${project.name}'s settings haven't been saved.`}
          confirmLabel="Discard"
          danger
          title="Discard changes?"
          onClose={() => setDiscarding(false)}
          onConfirm={onClose}
        />
      )}
    </>
  );
}

/**
 * The icon choices, under the icon: the project's color, then the automatic
 * icon (its repository owner's avatar, or a folder), the symbols, and an
 * image from disk.
 */
function IconPicker({
  projectId,
  color,
  icon,
  preview,
  onColor,
  onIcon,
  onPickImage,
}: {
  projectId: string;
  color: ProjectColor;
  icon: IconDraft;
  preview: string | undefined;
  onColor: (color: ProjectColor) => void;
  onIcon: (icon: IconDraft) => void;
  onPickImage: () => void;
}) {
  const image = icon?.kind === "image" ? icon : null;
  return (
    <div className="icon-picker" style={{ ["--project" as string]: `var(--p-${color})` }}>
      <div aria-label="Color" className="icon-picker-colors" role="radiogroup" onKeyDown={radioKeys}>
        {PROJECT_COLORS.map((entry) => (
          <ItemButton
            kind="tile"
            aria-checked={entry === color}
            tabIndex={entry === color ? 0 : -1}
            aria-label={entry}
            className="menu-swatch"
            data-selected={entry === color ? "true" : "false"}
            key={entry}
            role="radio"
            style={{ background: `var(--p-${entry})`, color: `var(--p-${entry})` }}
            onClick={() => onColor(entry)}
          />
        ))}
      </div>
      <div aria-label="Icon" className="icon-picker-grid" role="radiogroup" onKeyDown={radioKeys}>
        <ItemButton
          kind="tile"
          aria-checked={icon === null}
          tabIndex={icon === null ? 0 : -1}
          aria-label="Automatic"
          className="icon-picker-cell"
          role="radio"
          title="Automatic: the repository owner's GitHub avatar, or a folder"
          onClick={() => onIcon(null)}
        >
          <ProjectIcon color={color} projectId={projectId} size={16} />
        </ItemButton>
        {PROJECT_SYMBOLS.map((symbol) => {
          const Glyph = SYMBOL_ICONS[symbol];
          const selected = icon?.kind === "symbol" && icon.name === symbol;
          return (
            <ItemButton
              kind="tile"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              aria-label={symbol.replace(/-\d+$/, "").replace(/-/g, " ")}
              className="icon-picker-cell"
              key={symbol}
              role="radio"
              onClick={() => onIcon({ kind: "symbol", name: symbol })}
            >
              <Glyph size={16} />
            </ItemButton>
          );
        })}
        {image !== null && (
          <ItemButton kind="tile" aria-checked aria-label="Image" className="icon-picker-cell" role="radio" title="This image">
            <ProjectIcon
              color={color}
              icon={"file" in image ? image : undefined}
              preview={preview}
              projectId={projectId}
              size={16}
            />
          </ItemButton>
        )}
        <ItemButton
          kind="tile"
          aria-label="Choose an image…"
          className="icon-picker-cell"
          title="Choose an image…"
          onClick={onPickImage}
        >
          <ImagePlus size={16} />
        </ItemButton>
      </div>
    </div>
  );
}

/** A settings row whose control takes the full width under its title (a text box). */
function StackedRow({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: (label: { "aria-labelledby": string; "aria-describedby"?: string }) => React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="settings-row stacked">
      <div className="settings-label">
        <span id={`${id}-title`}>{title}</span>
        {hint !== undefined && <small id={`${id}-hint`}>{hint}</small>}
      </div>
      {children({
        "aria-labelledby": `${id}-title`,
        ...(hint !== undefined ? { "aria-describedby": `${id}-hint` } : {}),
      })}
    </div>
  );
}

/**
 * What a worktree's row says about it, after its name: first what removing
 * it would lose (`warn`), then where it came from and when, and its branch
 * last, where being cut off costs least.
 */
function orphanMeta(
  orphan: OrphanWorktree,
  projects: readonly Project[],
  withProject: boolean,
): { text: string; warn?: boolean }[] {
  if (orphan.detached) {
    const parts = [{ text: orphan.repoGone === true ? "repository gone" : "not a git worktree", warn: true }];
    return orphan.modifiedAt !== undefined ? [...parts, { text: formatAge(Date.now() - orphan.modifiedAt, true) }] : parts;
  }
  const parts: { text: string; warn?: boolean }[] = [];
  if (orphan.missing) parts.push({ text: "folder already gone" });
  if (orphan.unowned === true) parts.push({ text: "may be another Klein's", warn: true });
  if (orphan.dirty) parts.push({ text: "uncommitted changes", warn: true });
  if (orphan.unmerged > 0) {
    parts.push({ text: `${orphan.unmerged} unmerged ${orphan.unmerged === 1 ? "commit" : "commits"}`, warn: true });
  }
  if (withProject) {
    const project = projects.find((entry) => entry.id === orphan.projectId);
    parts.push({ text: project?.name ?? (orphan.repo !== undefined ? leaf(orphan.repo) : "unknown repository") });
  }
  if (orphan.modifiedAt !== undefined) parts.push({ text: formatAge(Date.now() - orphan.modifiedAt, true) });
  // A chat's branch is its folder's name over again (web-app-7542f81d, klein/7542f81d).
  const own = orphan.branch?.startsWith("klein/") === true && leaf(orphan.path).endsWith(orphan.branch.slice("klein/".length));
  if (orphan.branch !== undefined && !own) parts.push({ text: orphan.branch });
  return parts;
}

/**
 * The worktrees Klein made that nothing uses any more (left by deleted
 * chats or a crash), each removable with its
 * branch. One holding work asks first. With `projectId`, only that
 * project's.
 */
export function WorktreesDialog({
  projects,
  projectId,
  homeDir,
  onClose,
}: {
  projects: readonly Project[];
  projectId?: string;
  homeDir: string;
  onClose: () => void;
}) {
  const [orphans, setOrphans] = useState<OrphanWorktree[] | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<OrphanWorktree | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  /** Where focus goes once a removal takes its row away: that row's place in the list, or -1 for Done. */
  const refocus = useRef<number | null>(null);
  const project = projectId !== undefined ? projects.find((entry) => entry.id === projectId) : undefined;

  const load = useCallback(() => {
    void window.klein.listOrphanWorktrees().then(
      (all) => setOrphans(projectId !== undefined ? all.filter((orphan) => orphan.projectId === projectId) : all),
      (failure: unknown) => {
        setOrphans([]);
        setError(message(failure));
      },
    );
  }, [projectId]);
  useEffect(load, [load]);

  // The row's button went with it: the next row's Remove (or Done) takes focus, so it stays in the dialog.
  useEffect(() => {
    const at = refocus.current;
    if (at === null || orphans === null) return;
    refocus.current = null;
    const buttons = ref.current?.querySelectorAll<HTMLButtonElement>(".worktree-row .btn");
    const next = at >= 0 && buttons !== undefined && buttons.length > 0 ? buttons[Math.min(at, buttons.length - 1)] : undefined;
    (next ?? closeButton.current)?.focus();
  }, [orphans, ref]);

  const remove = async (targets: OrphanWorktree[], force: boolean) => {
    setError(null);
    refocus.current = targets.length === 1 ? (orphans?.findIndex((orphan) => orphan.path === targets[0]!.path) ?? -1) : -1;
    setBusy((current) => new Set([...current, ...targets.map((orphan) => orphan.path)]));
    const failures: string[] = [];
    for (const orphan of targets) {
      try {
        await window.klein.removeOrphanWorktree(orphan.path, force);
        setOrphans((current) => current?.filter((entry) => entry.path !== orphan.path) ?? null);
      } catch (failure) {
        failures.push(`${leaf(orphan.path)}: ${message(failure)}`);
      }
    }
    setBusy((current) => new Set([...current].filter((path) => !targets.some((orphan) => orphan.path === path))));
    if (failures.length > 0) setError(failures.join("\n"));
    // The list may have moved on (a chat started in one, say).
    load();
  };

  const clean = orphans?.filter((orphan) => orphanLosses(orphan) === undefined) ?? [];
  const asked = asking !== null ? orphanLosses(asking) : undefined;
  return (
    <>
      <Dialog aria-labelledby={titleId} className="worktrees-dialog" ref={ref} onClose={onClose}>
        <DialogHeader id={titleId} icon={<FolderGit2 size={16} />} onClose={onClose}>{project !== undefined ? `Unused worktrees in ${project.name}` : "Unused worktrees"}</DialogHeader>
        <p className="settings-note">
          Removing a worktree deletes its folder and its klein/ branch.
        </p>
        {orphans === null ? (
          <div className="project-settings-loading" role="status" aria-label="Loading">
            <Loader2 className="spin" size={14} />
          </div>
        ) : orphans.length === 0 ? (
          <div className="worktrees-empty">No unused worktrees.</div>
        ) : (
          <div className="worktrees-list" role="list">
            {orphans.map((orphan) => {
              const working = busy.has(orphan.path);
              return (
                <div className="server-row worktree-row" key={orphan.path} role="listitem">
                  <FolderGit2 className="worktree-row-icon" size={14} />
                  <div className="server-text">
                    <span className="server-label" title={shortenPath(orphan.path, homeDir)}>
                      {leaf(orphan.path)}
                    </span>
                    <span className="server-meta">
                      {orphanMeta(orphan, projects, projectId === undefined).map((part, index) => (
                        <Fragment key={part.text}>
                          {index > 0 ? <Facts text=" · " /> : ""}
                          <span {...(part.warn ? { "data-warn": "true" } : {})}>{part.text}</span>
                        </Fragment>
                      ))}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    aria-label={`Remove ${leaf(orphan.path)}`}
                    disabled={working}
                    onClick={() => (orphanLosses(orphan) !== undefined ? setAsking(orphan) : void remove([orphan], false))}
                  >
                    {working ? <Loader2 className="spin" size={12} /> : null}
                    Remove
                  </Button>
                </div>
              );
            })}
          </div>
        )}
        {error !== null && <div className="dialog-error worktrees-error" role="alert">{error}</div>}
        <div className="dialog-actions">
          {clean.length > 1 && (
            <Button disabled={busy.size > 0} onClick={() => void remove(clean, false)}>
              Remove {clean.length} without work
            </Button>
          )}
          <Button variant="primary" onClick={onClose} ref={closeButton}>
            Done
          </Button>
        </div>
      </Dialog>
      {asking !== null && (
        <ConfirmDialog
          body={asked ?? ""}
          list={[shortenPath(asking.path, homeDir)]}
          confirmLabel="Remove anyway"
          danger
          title={`Remove ${leaf(asking.path)}?`}
          onClose={() => setAsking(null)}
          onConfirm={() => void remove([asking], true)}
        />
      )}
    </>
  );
}
