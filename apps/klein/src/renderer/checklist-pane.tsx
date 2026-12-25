import { createPortal } from "react-dom";
import { useDismiss, useMenuKeys } from "./hooks.js";
import { ConfirmDialog } from "./menu.js";
import { memo, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Check,
  Circle,
  CircleDot,
  FileCode2,
  ListChecks,
  MinusCircle,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "./icons/index.js";
import type { ProviderId, ProviderStatus } from "@klein-kit/core";
import { Button, Checkbox, IconButton, ItemButton, SelectField, TextArea, TextField } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import {
  CHECKLIST_TEMPLATES,
  checklistProgress,
  exportChecklistMarkdown,
  type ChatChecklist,
  type ChecklistStatus,
  type ChecklistStep,
  type ChecklistStepInput,
  type ChecklistStepPatch,
} from "../shared/checklists.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { OrbIcon } from "./orb.js";

const STATUS_OPTIONS: ReadonlyArray<{ value: ChecklistStatus; label: string }> = [
  { value: "pending", label: "Pending" },
  { value: "in_progress", label: "In progress" },
  { value: "completed", label: "Completed" },
  { value: "blocked", label: "Blocked" },
  { value: "skipped", label: "Skipped" },
];

function StatusGlyph({ status, running }: { status: ChecklistStatus; running: boolean }) {
  switch (status) {
    case "completed":
      return <Check size={12} />;
    case "in_progress":
      return running ? <OrbIcon state="working" /> : <CircleDot size={12} />;
    case "blocked":
      return <AlertCircle size={12} />;
    case "skipped":
      return <MinusCircle size={12} />;
    default:
      return <Circle size={12} />;
  }
}

function originLabel(source: ChatChecklist["source"], hasMcp: boolean): string {
  switch (source) {
    case "mcp":
      return "Live MCP";
    case "native":
      return "Agent native";
    case "parsed":
      return "Synced inline";
    case "user":
      return hasMcp ? "Interactive" : "Prompt-synced";
  }
}

/**
 * Full Antigravity-style interactive checklist panel inside Klein's right
 * SidePanel. Works across every provider (Claude, Codex, Antigravity,
 * OpenCode, Pi, and Cursor) and supports user creation, templates, markdown
 * paste import, inline editing, reordering, file links, targeted step runs,
 * and cross-provider handoffs.
 */
export const ChecklistPane = memo(function ChecklistPane({
  chatId,
  checklist,
  provider,
  hasMcp,
  running,
  canSend,
  providers,
  onSetTitle,
  onSetAutoTrack,
  onAddItem,
  onUpdateItem,
  onToggleItem,
  onRemoveItem,
  onReorder,
  onImportMarkdown,
  onApplyTemplate,
  onClear,
  onPlanChecklist,
  onRunStep,
  onContinueRemaining,
  onHandoff,
  onOpenFile,
}: {
  chatId: string | undefined;
  checklist: ChatChecklist | undefined;
  provider: ProviderId | undefined;
  hasMcp: boolean;
  running: boolean;
  canSend: boolean;
  providers: readonly ProviderStatus[] | null;
  onSetTitle: (title: string) => void;
  onSetAutoTrack: (enabled: boolean) => void;
  onAddItem: (item: ChecklistStepInput) => void;
  onUpdateItem: (itemId: string, patch: ChecklistStepPatch) => void;
  onToggleItem: (itemId: string, status?: ChecklistStatus) => void;
  onRemoveItem: (itemId: string) => void;
  onReorder: (orderedIds: string[]) => void;
  onImportMarkdown: (markdown: string, title?: string) => void;
  onApplyTemplate: (title: string, items: readonly ChecklistStepInput[]) => void;
  onClear: () => void;
  onPlanChecklist: (goal: string) => void;
  onRunStep: (step: ChecklistStep) => void;
  onContinueRemaining: () => void;
  onHandoff: (targetProvider: ProviderId) => void;
  onOpenFile?: ((path: string) => void) | undefined;
}) {
  const [newStep, setNewStep] = useState("");
  const [planGoal, setPlanGoal] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editStepText, setEditStepText] = useState("");
  const [editStepNote, setEditStepNote] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const handoffWrap = useRef<HTMLDivElement>(null);
  const handoffList = useRef<HTMLDivElement>(null);
  const handoffButton = useRef<HTMLButtonElement>(null);
  const closeHandoff = () => setHandoffOpen(false);
  useDismiss(handoffOpen, handoffWrap, closeHandoff);
  const handoffKeys = useMenuKeys(handoffList, handoffOpen, { returnFocus: handoffButton, onClose: closeHandoff });
  const addInputRef = useRef<HTMLInputElement>(null);

  const progress = useMemo(() => checklistProgress(checklist), [checklist]);
  const hasItems = checklist !== undefined && checklist.items.length > 0;
  const pendingUserSync = checklist !== undefined && checklist.version > checklist.agentSyncedVersion && hasItems;

  const installedProviders = useMemo(() => {
    const list = (providers ?? []).filter((entry) => entry.installed).map((entry) => entry.provider);
    if (list.length > 0) return list;
    return (["claude", "codex", "antigravity", "opencode", "pi", "cursor"] as ProviderId[]);
  }, [providers]);

  if (chatId === undefined) {
    return (
      <div className="cl-pane">
        <div className="cl-empty">
          <ListChecks className="cl-empty-icon" size={20} />
          <div className="cl-empty-title">No active chat</div>
          <p className="cl-empty-copy">Open or start a chat to create and track a live checklist across any agent.</p>
        </div>
      </div>
    );
  }

  const submitNewStep = (event: React.FormEvent) => {
    event.preventDefault();
    const raw = newStep.trim();
    if (!raw) return;
    // Support optional "Section: Step text" shorthand.
    const colon = /^([^:]{2,28}):\s+(.+)$/.exec(raw);
    if (colon?.[1] && colon[2]) {
      onAddItem({ group: colon[1].trim(), text: colon[2].trim(), status: "pending", owner: "user" });
    } else {
      const lastGroup = checklist?.items[checklist.items.length - 1]?.group;
      onAddItem({ text: raw, ...(lastGroup !== undefined ? { group: lastGroup } : {}), status: "pending", owner: "user" });
    }
    setNewStep("");
  };

  const submitImport = (event: React.FormEvent) => {
    event.preventDefault();
    if (!importDraft.trim()) return;
    onImportMarkdown(importDraft);
    setImportDraft("");
    setImportOpen(false);
  };

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed && checklist !== undefined && trimmed !== checklist.title) {
      onSetTitle(trimmed);
    }
  };

  const startEditStep = (step: ChecklistStep) => {
    setEditingStepId(step.id);
    setEditStepText(step.text);
    setEditStepNote(step.note ?? "");
  };

  const commitEditStep = (stepId: string) => {
    const trimmed = editStepText.trim();
    if (trimmed) {
      onUpdateItem(stepId, {
        text: trimmed,
        note: editStepNote.trim() ? editStepNote.trim() : null,
      });
    }
    setEditingStepId(null);
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    if (checklist === undefined) return;
    const next = index + delta;
    if (next < 0 || next >= checklist.items.length) return;
    const ids = checklist.items.map((item) => item.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(next, 0, moved!);
    onReorder(ids);
  };

  // Group contiguous items by `group` while preserving their global index for reordering.
  const sections: Array<{ group?: string; entries: Array<{ step: ChecklistStep; index: number }> }> = [];
  if (checklist !== undefined) {
    checklist.items.forEach((step, index) => {
      const last = sections[sections.length - 1];
      if (last !== undefined && last.group === step.group) {
        last.entries.push({ step, index });
      } else {
        sections.push({ ...(step.group !== undefined ? { group: step.group } : {}), entries: [{ step, index }] });
      }
    });
  }

  return (
    <div className="cl-pane">
      {hasItems && checklist !== undefined ? (
        <>
          <div className="cl-head">
            <div className="cl-head-top">
              {editingTitle ? (
                <TextField
                  inline
                  autoFocus
                  aria-label="Checklist title" className="cl-title-input"
                  value={titleDraft}
                  onBlur={commitTitle}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitTitle();
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setEditingTitle(false);
                    }
                  }}
                />
              ) : (
                <ItemButton
                  kind="inline"
                  className="cl-title-btn"
                  onClick={() => {
                    setTitleDraft(checklist.title);
                    setEditingTitle(true);
                  }}
                  title="Rename checklist"
                >
                  {checklist.title || "Checklist"}
                </ItemButton>
              )}
              <div className="cl-head-actions">
                <CopyButton
                  size="sm"
                  label="Copy checklist as Markdown"
                  text={() => exportChecklistMarkdown(checklist)}
                />
                <IconButton
                  size="sm"
                  aria-label="Import Markdown checklist"
                  aria-expanded={importOpen}
                  onClick={() => setImportOpen((value) => !value)}
                  title="Paste Markdown checklist"
                >
                  <Upload size={14} />
                </IconButton>
                <IconButton
                  danger
                  size="sm"
                  aria-label="Clear checklist"
                  aria-haspopup="dialog"
                  onClick={() => setConfirmClear(true)}
                  title="Clear checklist"
                >
                  <Trash2 size={14} />
                </IconButton>
              </div>
            </div>

            <div className="cl-meta-row">
              <span className="cl-progress-label tabular-nums" role="status">
                {progress.done} of {progress.total} done ({progress.percent}%)
              </span>
              <span className="cl-origin-pill" title={hasMcp ? "Synced via klein-checklist MCP" : "Synced via prompt context & fenced blocks"}>
                {provider !== undefined && (
                  <BrandIcon brand={PROVIDER_BRANDS[provider]} size={12} title={PROVIDER_LABELS[provider]} />
                )}
                {originLabel(checklist.source, hasMcp)}
              </span>
            </div>

            <div aria-hidden="true" className="cl-progress-track">
              <div
                className="cl-progress-fill"
                data-tone={progress.blocked > 0 ? "blocked" : progress.allDone ? "done" : "active"}
                style={{ width: `${progress.percent}%` }}
              />
            </div>

            {pendingUserSync && (
              <div className="cl-sync-hint">
                Edited in Klein — changes sync to the agent on your next message.
              </div>
            )}
          </div>

          {confirmClear && createPortal(
            <ConfirmDialog
              title="Clear checklist?"
              body={`This removes all ${progress.total} steps and their notes from this chat.`}
              confirmLabel="Clear checklist"
              danger
              onClose={() => setConfirmClear(false)}
              onConfirm={onClear}
            />,
            document.body,
          )}
          {importOpen && (
            <form className="cl-import-box" onSubmit={submitImport}>
              <TextArea
                autoFocus
                aria-label="Markdown checklist" mono
                placeholder={"Paste Markdown or one step per line:\n## Build\n- [ ] Wire API\n- [ ] Add tests"}
                rows={4}
                value={importDraft}
                onChange={(event) => setImportDraft(event.target.value)}
              />
              <div className="cl-import-actions">
                <Button size="sm" onClick={() => setImportOpen(false)}>
                  Cancel
                </Button>
                <Button size="sm" variant="primary" disabled={!importDraft.trim()} type="submit">
                  Replace checklist
                </Button>
              </div>
            </form>
          )}

          <div className="cl-list">
            {sections.map((section, sectionIdx) => (
              <div className="cl-section" key={`${section.group ?? "default"}-${sectionIdx}`}>
                {section.group !== undefined && <div className="cl-section-head">{section.group}</div>}
                {section.entries.map(({ step, index }) => {
                  const editing = editingStepId === step.id;
                  return (
                    <div className="cl-item" role="group"
                      aria-label={`Step ${index + 1}, ${STATUS_OPTIONS.find((item) => item.value === step.status)?.label}`}
                      data-editing={editing ? "true" : undefined} data-status={step.status} key={step.id}>
                      <ItemButton
                        kind="tile"
                        aria-label={step.status === "completed" ? `Mark "${step.text}" incomplete` : `Mark "${step.text}" complete`}
                        className="cl-step-check"
                        data-status={step.status}
                        onClick={() => onToggleItem(step.id)}
                      >
                        <StatusGlyph running={running} status={step.status} />
                      </ItemButton>

                      {editing ? (
                        <div className="cl-edit-box">
                          <TextField
                            inline
                            autoFocus
                            aria-label="Step text" className="cl-edit-input"
                            value={editStepText}
                            onChange={(event) => setEditStepText(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") commitEditStep(step.id);
                              if (event.key === "Escape") {
                                event.preventDefault();
                                setEditingStepId(null);
                              }
                            }}
                          />
                          <TextField
                            inline
                            aria-label="Step note" className="cl-edit-note"
                            placeholder="Optional note or verification detail…"
                            value={editStepNote}
                            onChange={(event) => setEditStepNote(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") commitEditStep(step.id);
                              if (event.key === "Escape") {
                                event.preventDefault();
                                setEditingStepId(null);
                              }
                            }}
                          />
                          <div className="cl-edit-bar">
                            <SelectField
                              aria-label="Step status"
                              value={step.status}
                              onChange={(event) => onToggleItem(step.id, event.target.value as ChecklistStatus)}
                            >
                              {STATUS_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </SelectField>
                            <div className="cl-edit-btns">
                              <Button size="sm" onClick={() => setEditingStepId(null)}>
                                Cancel
                              </Button>
                              <Button size="sm" variant="primary" onClick={() => commitEditStep(step.id)}>
                                Save
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="cl-item-body" onDoubleClick={() => startEditStep(step)}>
                            <ItemButton
                              kind="inline"
                              className="cl-item-text"
                              onClick={() => startEditStep(step)}
                              title="Click to edit step or status"
                            >
                              {step.text}
                            </ItemButton>
                            {step.note !== undefined && <div className="cl-item-note">{step.note}</div>}
                            {step.files !== undefined && step.files.length > 0 && (
                              <div className="cl-file-chips">
                                {step.files.map((file) => (
                                  <ItemButton
                                    kind="inline"
                                    className="cl-file-chip"
                                    disabled={onOpenFile === undefined}
                                    key={file}
                                    onClick={() => onOpenFile?.(file)}
                                    title={file}
                                  >
                                    <FileCode2 size={12} />
                                    <span>{file.split(/[\\/]/).pop() || file}</span>
                                  </ItemButton>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className="cl-item-actions">
                            {canSend && step.status !== "completed" && step.status !== "skipped" && (
                              <IconButton
                                size="sm"
                                aria-label="Work on this step"
                                onClick={() => onRunStep(step)}
                                title="Ask agent to work on this step"
                              >
                                <Play size={12} />
                              </IconButton>
                            )}
                            <IconButton
                              size="sm"
                              aria-label="Move up"
                              disabled={index === 0}
                              onClick={() => moveStep(index, -1)}
                              title="Move up"
                            >
                              <ArrowUp size={12} />
                            </IconButton>
                            <IconButton
                              size="sm"
                              aria-label="Move down"
                              disabled={index === checklist.items.length - 1}
                              onClick={() => moveStep(index, 1)}
                              title="Move down"
                            >
                              <ArrowDown size={12} />
                            </IconButton>
                            <IconButton
                              danger
                              size="sm"
                              aria-label="Delete step"
                              onClick={() => onRemoveItem(step.id)}
                              title="Delete step"
                            >
                              <Trash2 size={12} />
                            </IconButton>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="cl-foot">
            {/* The agent's list is the agent's; you add to one you started. */}
            {checklist.source === "user" && (
              <form className="cl-add-form" onSubmit={submitNewStep}>
                <Plus className="cl-add-icon" size={14} />
                <TextField
                  inline
                  aria-label="Add step" className="cl-add-input"
                  placeholder="Add step (or Section: Step)…"
                  ref={addInputRef}
                  value={newStep}
                  onChange={(event) => setNewStep(event.target.value)}
                />
                {newStep.trim() !== "" && (
                  <Button size="sm" variant="primary" type="submit">
                    Add
                  </Button>
                )}
              </form>
            )}

            <div className="cl-foot-actions">
              {canSend && progress.remaining > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={running}
                  onClick={onContinueRemaining}
                  title="Ask the current agent to work through the remaining unchecked items"
                >
                  <Play size={12} />
                  Continue ({progress.remaining})
                </Button>
              )}
              <div className="cl-handoff-wrap" ref={handoffWrap} onKeyDown={(event) => {
                if (handoffOpen && event.key === "Escape") {
                  event.preventDefault();
                  closeHandoff();
                }
              }}>
                <Button
                  size="sm"
                  aria-expanded={handoffOpen}
                  aria-haspopup="menu"
                  ref={handoffButton}
                  onClick={() => setHandoffOpen((value) => !value)}
                  title="Hand off remaining checklist items to a new chat with another agent"
                >
                  <ArrowRightLeft size={12} />
                  Hand off…
                </Button>
                {handoffOpen && (
                  <div className="cl-handoff-menu" role="menu" ref={handoffList} aria-label="Hand off checklist" onKeyDown={handoffKeys}>
                    <div className="cl-handoff-head">Continue checklist in new chat with…</div>
                    {installedProviders.map((target) => (
                      <ItemButton
                        kind="row"
                        className="cl-handoff-option"
                        key={target}
                        onClick={() => {
                          setHandoffOpen(false);
                          onHandoff(target);
                        }}
                        role="menuitem"
                        tabIndex={-1}
                      >
                        <BrandIcon brand={PROVIDER_BRANDS[target]} size={14} />
                        <span>{PROVIDER_LABELS[target]}</span>
                      </ItemButton>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="cl-empty-wrap">
          <div className="cl-empty">
            <ListChecks className="cl-empty-icon" size={20} />
            <div className="cl-empty-title">Live checklist</div>
            <p className="cl-empty-copy">
              Track multi-step work in real time with any provider—{provider !== undefined ? PROVIDER_LABELS[provider] : "your agent"} updates it live as it works, and you can edit or hand off steps at any time.
            </p>
          </div>

          {canSend && (
            <form
              className="cl-plan-card"
              onSubmit={(event) => {
                event.preventDefault();
                onPlanChecklist(planGoal);
                setPlanGoal("");
              }}
            >
              <label className="cl-card-label" htmlFor="cl-plan-goal">
                Plan with {provider !== undefined ? PROVIDER_LABELS[provider] : "agent"}
              </label>
              <div className="cl-plan-row">
                <TextField
                  id="cl-plan-goal"
                  placeholder="Optional goal (or leave blank for current task)…"
                  value={planGoal}
                  onChange={(event) => setPlanGoal(event.target.value)}
                />
                <Button size="sm" variant="primary" disabled={running} type="submit">
                  <Sparkles size={12} />
                  Plan
                </Button>
              </div>
            </form>
          )}

          {!hasMcp && (
            <label className="cl-autotrack-row">
              <Checkbox
                checked={checklist?.autoTrack === true}
                onChange={(event) => onSetAutoTrack(event.target.checked)}
              />
              <span>
                Always ask {provider !== undefined ? PROVIDER_LABELS[provider] : "this agent"} to report checklist progress inline
              </span>
            </label>
          )}

          <div className="cl-templates">
            <div className="cl-card-label">Starter templates</div>
            <div className="cl-template-grid">
              {CHECKLIST_TEMPLATES.map((tpl) => (
                <ItemButton
                  kind="row"
                  className="cl-template-btn"
                  key={tpl.id}
                  onClick={() => onApplyTemplate(tpl.title, tpl.items)}
                >
                  <span className="cl-template-name">{tpl.label}</span>
                  <span className="cl-template-count">{tpl.items.length} steps</span>
                </ItemButton>
              ))}
            </div>
          </div>

          <form className="cl-manual-card" onSubmit={submitNewStep}>
            <div className="cl-card-label">Or create manually</div>
            <div className="cl-add-form">
              <Plus className="cl-add-icon" size={14} />
              <TextField
                inline
                aria-label="Add step" className="cl-add-input"
                placeholder="First step (or Section: Step)…"
                value={newStep}
                onChange={(event) => setNewStep(event.target.value)}
              />
              <Button size="sm" disabled={!newStep.trim()} type="submit">
                Add
              </Button>
            </div>
          </form>

          <form className="cl-import-card" onSubmit={submitImport}>
            <div className="cl-card-label">Paste Markdown checklist</div>
            <TextArea
              aria-label="Markdown checklist" mono
              placeholder={"- [ ] Audit existing code\n- [ ] Implement changes\n- [ ] Run tests"}
              rows={3}
              value={importDraft}
              onChange={(event) => setImportDraft(event.target.value)}
            />
            <div className="cl-import-actions">
              <Button size="sm" disabled={!importDraft.trim()} type="submit">
                <Upload size={12} />
                Import steps
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
});
