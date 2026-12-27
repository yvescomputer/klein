// What the agent may do: an icon that says it, and one short menu.

import type { PermissionMode, ProviderId } from "@klein-kit/core";
import { ItemButton } from "../controls.js";
import { Shield, ShieldCheck, ShieldOff } from "../icons/index.js";
import { LiveUiShield } from "../live-ui-shield.js";
import { MODE_OPTIONS, modeLabel } from "../../shared/chat-modes.js";
import { ChoiceMenu, useChoice } from "./choice-menu.js";

interface Props {
  mode: PermissionMode;
  /** No session to change yet: what it shows may only be a placeholder. */
  disabled: boolean;
  provider: ProviderId | undefined;
  /** The modes the chat's machine allows; all when undefined. */
  modes: readonly PermissionMode[] | undefined;
  onModeChange: (mode: PermissionMode) => void;
}

const MODES = MODE_OPTIONS.map((option) => ({
  ...option,
  ...(option.value === "accept-edits"
    ? { hint: "Asks first if risky", icon: ShieldCheck }
    : { hint: "Never asks", icon: ShieldOff }),
}));

export function ModeMenu({ mode, disabled, modes, onModeChange }: Props) {
  const { wrapRef, open, show, close } = useChoice();
  const available = MODES.filter((option) => modes === undefined || modes.includes(option.value));
  // Older chats and restricted machines can have a stricter policy than Auto.
  const active = MODES.find((option) => option.value === mode);
  const label = modeLabel(mode);
  const Icon = active?.icon ?? Shield;
  return (
    <div className="mode-wrap" ref={wrapRef}>
      <ItemButton
        kind="trigger"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={disabled ? "Permissions" : `Permissions: ${label}`}
        className="mode-trigger mode-trigger-icon-only permission-trigger"
        data-mode={mode}
        disabled={disabled || available.length === 0}
        onClick={() => (open ? close() : show())}
        title={disabled ? "Can be changed once the chat is running" : [label, active?.hint].filter(Boolean).join("\n")}
      >
        <Icon size={16} />
      </ItemButton>
      {/* Picking here can raise what the agent may do: custom CSS and surfaces stand aside meanwhile. */}
      {open && <LiveUiShield />}
      {open && (
        <ChoiceMenu
          wrapRef={wrapRef}
          label="Permissions"
          close={close}
          align="end"
          items={available.map((option) => ({
            key: option.value,
            name: option.label,
            text: option.label,
            lead: <option.icon size={14} />,
            hint: option.hint,
            selected: option.value === mode,
            run: () => onModeChange(option.value),
          }))}
        />
      )}
    </div>
  );
}
