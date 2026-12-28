// What the agent may do: an icon and a word that say it, and one short menu.

import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { ItemButton } from "../controls.js";
import { Eye, Shield, ShieldCheck, ShieldOff, ShieldQuestion } from "../icons/index.js";
import { LiveUiShield } from "../live-ui-shield.js";
import { modeHint, modeHolds, modeLabel, modeNote, modeOptions } from "../../shared/chat-modes.js";
import { ChoiceMenu, useChoice } from "./choice-menu.js";

interface Props {
  mode: PermissionMode;
  /** No session to change yet. */
  disabled: boolean;
  /** What the chat was left in isn't known before it runs, so `mode` is only a placeholder. */
  unknown?: boolean;
  provider: ProviderId | undefined;
  /** The modes the chat's machine allows; all when undefined. */
  modes: readonly PermissionMode[] | undefined;
  /** The chat runs on another computer. */
  remote?: boolean;
  /** The machine only allows more than `mode`: nothing starts until the user picks. */
  choose?: boolean;
  /** A narrow box: only the icon, unless a choice is needed. */
  compact?: boolean;
  onModeChange: (mode: PermissionMode) => void;
}

const ICONS = { "read-only": Eye, ask: ShieldQuestion, "accept-edits": ShieldCheck, "full-auto": ShieldOff };

export function ModeMenu({ mode, disabled, unknown = false, provider, modes, remote = false, choose = false, compact = false, onModeChange }: Props) {
  const { wrapRef, open, show, close } = useChoice();
  const available = modeOptions(modes, provider, remote);
  // Older chats, restricted machines and agents Klein can't hold to it have a stricter policy without a name.
  const label = modeLabel(mode, provider, remote);
  const Icon = (!unknown && !choose && modeHolds(mode, provider, remote) ? ICONS[mode] : undefined) ?? Shield;
  const named = choose || (!compact && !unknown);
  return (
    <div className="mode-wrap" ref={wrapRef}>
      <ItemButton
        kind="trigger"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={choose ? `Choose a permission: ${label} isn’t allowed on this computer` : unknown ? "Permissions" : `Permissions: ${label}`}
        className={`mode-trigger permission-trigger${named ? "" : " mode-trigger-icon-only"}`}
        data-choose={choose || undefined}
        data-mode={unknown ? undefined : mode}
        disabled={disabled || available.length === 0}
        onClick={() => (open ? close() : show())}
        title={choose
          ? `This computer doesn’t allow ${label}`
          : [!unknown && label, disabled ? "Can be changed once the chat is running" : modeHint(mode, provider, remote)].filter(Boolean).join("\n")}
      >
        <Icon size={16} />
        {named && <span className="permission-trigger-label">{choose ? "Choose access" : label}</span>}
      </ItemButton>
      {/* Picking here can raise what the agent may do: custom CSS and surfaces stand aside meanwhile. */}
      {open && <LiveUiShield />}
      {open && (
        <ChoiceMenu
          wrapRef={wrapRef}
          label="Permissions"
          close={close}
          align="end"
          note={modeNote(modes, provider, remote)}
          items={available.map((option) => {
            const Lead = ICONS[option.value];
            return {
              key: option.value,
              name: option.label,
              text: option.label,
              lead: <Lead size={14} />,
              hint: modeHint(option.value, provider, remote),
              selected: !choose && option.value === mode,
              run: () => onModeChange(option.value),
            };
          })}
        />
      )}
    </div>
  );
}
