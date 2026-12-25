// Settings > Appearance > Pet: picking the pet, where it shows, a pet per
// agent, and getting new ones (made by Codex, or added from a file).

import { radioKeys } from "./radio-keys.js";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { CircleSlash, FolderOpen, Plus, Sparkles, X } from "./icons/index.js";
import type { ProviderId } from "@klein-kit/core";
import { Button, Disclosure, IconButton, ItemButton, Row, Segmented, TextArea, TextField, Toggle } from "./controls.js";
import { Dialog } from "./dialog.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import type { PetInfo, PetSettings, PetSize, PetState, PetVisibility } from "../shared/pets.js";
import { ConfirmDialog } from "./menu.js";
import { PetSprite } from "./pets.js";
import { Select, type SelectOption } from "./select.js";

/** What a pet card says under the name. */
function petMeta(pet: PetInfo): string {
  if (pet.error !== undefined) return "Can't be shown";
  if (pet.source === "codex") return "From Codex";
  return pet.version === 2 ? "Looks around" : "Animated";
}

/** A pet on a card: idling, and waving while the card is hovered or picked. */
function PetCard({
  pet,
  selected,
  onPick,
  onRemove,
}: {
  pet: PetInfo;
  selected: boolean;
  onPick: () => void;
  onRemove?: () => void;
}) {
  const [hover, setHover] = useState(false);
  const broken = pet.error !== undefined;
  return (
    <div className="pet-card-wrap">
      <ItemButton
        kind="tile"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        className="pet-card"
        data-pet-id={pet.id}
        data-selected={selected ? "true" : "false"}
        disabled={broken}
        role="radio"
        title={broken ? `${pet.folder}: ${pet.error}` : pet.description || pet.name}
        onBlur={() => setHover(false)}
        onClick={onPick}
        onFocus={() => setHover(true)}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
      >
        <span className="pet-card-stage">
          {broken ? <span className="pet-card-none">?</span> : <PetSprite height={68} pet={pet} state={hover ? "waving" : "idle"} />}
        </span>
        <span className="pet-card-name">{pet.name}</span>
        <span className="pet-card-meta">{petMeta(pet)}</span>
      </ItemButton>
      {onRemove !== undefined && (
        <IconButton danger overImage size="xs" aria-label={`Remove ${pet.name}`} className="pet-card-remove" title="Remove" onClick={onRemove}>
          <X size={12} />
        </IconButton>
      )}
    </div>
  );
}

/** Every pet as a card, and "None". */
export function PetPicker({
  pets,
  value,
  labelledBy,
  onChange,
  onRemove,
}: {
  pets: readonly PetInfo[];
  value: string;
  labelledBy: string;
  onChange: (id: string) => void;
  onRemove: (pet: PetInfo) => void;
}) {
  return (
    <div aria-labelledby={labelledBy} className="pet-grid" role="radiogroup" onKeyDown={radioKeys}>
      <ItemButton
        kind="tile"
        aria-checked={value === ""}
        tabIndex={pets.some((pet) => pet.id === value && pet.error === undefined) ? -1 : 0}
        className="pet-card"
        data-selected={value === "" ? "true" : "false"}
        role="radio"
        onClick={() => onChange("")}
      >
        <span className="pet-card-none">
          <CircleSlash size={20} />
        </span>
        <span className="pet-card-name">None</span>
        <span className="pet-card-meta">No pet</span>
      </ItemButton>
      {pets.map((pet) => (
        <PetCard
          key={pet.id}
          pet={pet}
          selected={pet.id === value}
          onPick={() => onChange(pet.id)}
          {...(pet.source === "klein" ? { onRemove: () => onRemove(pet) } : {})}
        />
      ))}
    </div>
  );
}

/** The states a pet acts out, to watch each: the picked pet, one stop per state. */
const SHOWN_STATES: Array<{ state: PetState; label: string }> = [
  { state: "idle", label: "Idle" },
  { state: "running", label: "Working" },
  { state: "waiting", label: "Needs you" },
  { state: "review", label: "Done" },
  { state: "jumping", label: "Finished" },
  { state: "failed", label: "Failed" },
];

function PetStates({ pet }: { pet: PetInfo }) {
  return (
    <div className="pet-states">
      {SHOWN_STATES.map(({ state, label }) => (
        <span className="pet-state" key={state} title={label}>
          <PetSprite height={44} pet={pet} state={state} />
          {label}
        </span>
      ))}
    </div>
  );
}

/** Choices for "this agent's chats get": the default, none, or any pet. */
function petOptions(pets: readonly PetInfo[], inherit: string): SelectOption<string>[] {
  return [
    { value: "inherit", label: inherit },
    { value: "", label: "No pet" },
    ...pets.filter((pet) => pet.error === undefined).map((pet) => ({ value: pet.id, label: pet.name })),
  ];
}

/** Settings > Appearance's pet: which one, where it shows, per agent, and new ones. */
export function PetSection({
  pets,
  value,
  onChange,
  onHatch,
}: {
  pets: readonly PetInfo[];
  value: PetSettings;
  onChange: (next: PetSettings) => void;
  /** Open the dialog that has Codex make a new pet. */
  onHatch: () => void;
}) {
  const titleId = useId();
  const [removing, setRemoving] = useState<PetInfo | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const current = pets.find((pet) => pet.id === value.id && pet.error === undefined);
  // The file picker can stay open while the pet settings change (an agent, another
  // control): the import applies its id on top of whatever they are by then.
  const latest = useRef(value);
  latest.current = value;
  const add = async () => {
    setFailure(undefined);
    try {
      const id = await window.klein.importPet();
      if (id !== null) onChange({ ...latest.current, id });
    } catch (error) {
      setFailure(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error));
    }
  };
  const providers = Object.keys(PROVIDER_LABELS) as ProviderId[];
  return (
    <Disclosure title="Pet" titleId={titleId} hint={current?.name ?? "None"}>
      <PetPicker
        labelledBy={titleId}
        pets={pets}
        value={current?.id ?? ""}
        onChange={(id) => onChange({ ...value, id })}
        onRemove={setRemoving}
      />
      <div className="pet-actions">
        <Button size="sm" onClick={onHatch}>
          <Sparkles size={14} />
          Create with Claude…
        </Button>
        <Button size="sm" onClick={() => void add()}>
          <Plus size={14} />
          Add from file…
        </Button>
        <Button size="sm" onClick={() => void window.klein.openPetsFolder()}>
          <FolderOpen size={14} />
          Open folder
        </Button>
      </div>
      <p className="settings-note pet-note">
        Pets are Codex pets: a folder with a <code>pet.json</code> and a sprite sheet. Klein shows the ones in its pets folder and
        in Codex's. Add one by its <code>pet.json</code>, a <code>.zip</code> (as codex-pets.net hands them out) or a bare sheet.
      </p>
      {failure !== undefined && <p className="settings-note computer-alert" role="alert">{failure}</p>}
      {/* How a pet shows is only a question once there is one. */}
      {current !== undefined && (
        <>
          <PetStates pet={current} />
          <div className="settings-group">
            <Row hint="All the time, or only while a chat is working or needs you." title="Show">
              {(label) => (
                <Segmented<PetVisibility>
                  {...label}
                  options={[
                    { value: "always", label: "Always" },
                    { value: "busy", label: "While working" },
                  ]}
                  value={value.visibility}
                  onChange={(visibility) => onChange({ ...value, visibility })}
                />
              )}
            </Row>
            <Row title="Size">
              {(label) => (
                <Segmented<PetSize>
                  {...label}
                  options={[
                    { value: "small", label: "Small" },
                    { value: "medium", label: "Medium" },
                    { value: "large", label: "Large" },
                  ]}
                  value={value.size}
                  onChange={(size) => onChange({ ...value, size })}
                />
              )}
            </Row>
            <Row hint="Beside chats that are working, need you, or finished unseen." title="In the chat list">
              {(label) => <Toggle {...label} checked={value.chatList} onChange={(chatList) => onChange({ ...value, chatList })} />}
            </Row>
          </div>
          <Disclosure title="Per agent">
            <div className="settings-group">
              {providers.map((provider) => (
                <Row key={provider} title={PROVIDER_LABELS[provider]}>
                  {(label) => (
                    <Select<string>
                      {...label}
                      options={petOptions(pets, "Same as above")}
                      value={value.byProvider[provider] ?? "inherit"}
                      onChange={(id) => {
                        const byProvider = { ...value.byProvider };
                        if (id === "inherit") delete byProvider[provider];
                        else byProvider[provider] = id;
                        onChange({ ...value, byProvider });
                      }}
                    />
                  )}
                </Row>
              ))}
            </div>
          </Disclosure>
        </>
      )}
      {removing !== undefined && (
        <ConfirmDialog
          body={`${removing.name}'s folder goes to the trash.`}
          confirmLabel="Move to Trash"
          danger
          title={`Remove ${removing.name}?`}
          onClose={() => setRemoving(undefined)}
          onConfirm={() => {
            const pet = removing;
            setRemoving(undefined);
            void window.klein.removePet(pet.id).catch((error: unknown) => setFailure(String(error)));
          }}
        />
      )}
    </Disclosure>
  );
}

/** A project's pet, over the agent's and the default (Project settings). */
export function ProjectPetSelect({
  pets,
  value,
  onChange,
  label,
}: {
  pets: readonly PetInfo[];
  value: string | undefined;
  onChange: (id: string | null) => void;
  label: { "aria-labelledby"?: string; "aria-describedby"?: string };
}) {
  return (
    <Select<string>
      {...label}
      options={petOptions(pets, "Same as Settings")}
      value={value ?? "inherit"}
      onChange={(id) => onChange(id === "inherit" ? null : id)}
    />
  );
}

/**
 * What the new pet should be: Claude takes it from there in a new chat, with
 * the hatch-pet skill, and the pet shows up here once it's done.
 */
export function HatchPetDialog({ onStart, onClose }: { onStart: (name: string, description: string) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const titleId = useId();
  const first = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => first.current?.focus(), []);
  const submit = () => {
    onClose();
    onStart(name.trim(), description.trim());
  };
  return (
    <Dialog aria-labelledby={titleId} className="dialog-compact hatch-dialog" onClose={onClose}>
      <div className="dialog-title" id={titleId}>
        New pet
      </div>
      <p className="hatch-note">
        Claude draws it in a new chat with the hatch-pet skill, which takes a while. It shows up in Settings when it's
        done.
      </p>
      <TextField
        aria-label="Name"
        placeholder="Name (optional)"
        ref={first}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <TextArea
        aria-label="What it looks like"
        className="hatch-description"
        placeholder="What it looks like: a sleepy capybara in a raincoat, pixel art. Or leave it to Claude."
        rows={4}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
        }}
      />
      <div className="dialog-actions">
        <Button onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={submit}>
          Start in Claude
        </Button>
      </div>
    </Dialog>
  );
}

/** What the new chat's composer starts with: the brief for Claude. Sent by the user. */
export function hatchPrompt(
  hatch: { path: string; workPath: string; skillPath?: string },
  name: string,
  description: string,
): string {
  const skill =
    hatch.skillPath !== undefined
      ? `Use the hatch-pet skill: read ${hatch.skillPath}/SKILL.md first and follow it, running its scripts from that folder.`
      : "Use Codex's hatch-pet skill from github.com/openai/skills (skills/.curated/hatch-pet): fetch its SKILL.md, references and scripts into the drafts folder, read SKILL.md and follow it.";
  return [
    `Hatch a new pet for Klein${name !== "" ? ` called ${name}` : ""}.`,
    "",
    description !== "" ? description : "Base it on what you know about me.",
    "",
    skill,
    "Where the skill uses $imagegen, use the image generation you have; if you have none, tell me before drawing the frames another way.",
    // The skill only asks these rows to "face and travel right", which image models draw as a
    // three-quarter view still turned to the viewer; on the composer that reads as running at you.
    "The running-right and running-left rows run sideways: draw them in strict side view, the pet in profile seen from the side, its whole body turned toward the direction it runs, like a side-scrolling game's run cycle. Not three-quarter or front view: its face and chest don't turn toward the viewer. Add this to those rows' prompts, and fail either row in QA if the pet looks toward the viewer.",
    "Package it for Klein instead of Codex:",
    `- Keep drafts, frames, previews and QA files in ${hatch.workPath}`,
    `- Write the finished spritesheet.webp, then pet.json, to ${hatch.path} (not ~/.codex/pets). Klein shows the pet once pet.json is there.`,
    "- If the skill's load_workspace_dependencies tool isn't available, use any Python 3 with Pillow (make a venv in the drafts folder if you need one).",
  ].join("\n");
}

