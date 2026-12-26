import { ArrowUp, ChevronRight } from "./icons/index.js";
import { forwardRef, useId, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { radioKeys } from "./radio-keys.js";

type NativeButton = ComponentPropsWithoutRef<"button">;
type Size = "xs" | "sm" | "md" | "lg";
export type ButtonVariant = "secondary" | "primary" | "ghost" | "link" | "danger" | "danger-ghost";
type Action = { variant?: ButtonVariant; size?: Size };
type Named = { "aria-label": string } | { "aria-labelledby": string };

function classes(...names: (string | false | undefined)[]) {
  return names.filter(Boolean).join(" ");
}

function actionClass({ variant = "secondary", size = "md", className }: Action & { className?: string | undefined }) {
  return classes("btn", size !== "md" && size, variant !== "secondary" && variant, className);
}

// aria-disabled keeps unavailable choices in the focus order, with their
// explanations. It does not suppress form submission or click handlers by itself.
function activation(props: NativeButton): NativeButton["onClick"] {
  if (props["aria-disabled"] !== true && props["aria-disabled"] !== "true") return props.onClick;
  return (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
}

/** A text action, with an optional leading or trailing icon. Only explicit submits send a form. */
export const Button = forwardRef<HTMLButtonElement, NativeButton & Action>(function Button(
  { variant = "secondary", size = "md", className, type = "button", ...props }, ref,
) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={actionClass({ variant, size, className })}
      onClick={activation(props)}
    />
  );
});

type IconAction = { size?: Size; danger?: boolean; overImage?: boolean };

function iconClass({ size = "md", danger, overImage }: IconAction, className?: string) {
  return classes("icon-button", size !== "md" && size, danger && "danger", overImage && "over-image", className);
}

/** The accessible name doubles as the tooltip when there is no shortcut or longer explanation. */
export const IconButton = forwardRef<HTMLButtonElement, NativeButton & Named & IconAction>(function IconButton(
  { size = "md", danger = false, overImage = false, className, type = "button", title, ...props }, ref,
) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      title={title ?? props["aria-label"]}
      className={iconClass({ size, danger, overImage }, className)}
      onClick={activation(props)}
    />
  );
});

/** Links retain native open/copy behaviour when presented alongside other actions. */
export function ButtonLink({
  icon, size = "md", variant = "secondary", className, ...props
}: ComponentPropsWithoutRef<"a"> & Action & ({ icon?: false } | ({ icon: true } & Named))) {
  return <a {...props} className={icon ? iconClass({ size }, className) : actionClass({ size, variant, className })} />;
}

/**
 * Composed interactive content. The layout belongs to the item (file row,
 * theme tile, disclosure header, etc.). Common states live in controls.css.
 * Use Button or IconButton for actions inside or alongside an item.
 */
export const ItemButton = forwardRef<HTMLButtonElement, NativeButton & {
  kind: "row" | "tile" | "trigger" | "disclosure" | "inline";
}>(function ItemButton({ kind, className, type = "button", ...props }, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={classes("item-button", className)}
      data-item={kind}
      onClick={activation(props)}
    />
  );
});

/** The same optical centre, disabled state and Stop affordance in both composers. */
export function SendButton({
  stop = false, compact = false, children, type = "button", title, "aria-label": label = stop ? "Stop" : "Send", ...props
}: Pick<NativeButton, "type" | "title" | "aria-label" | "disabled" | "onClick" | "children"> & { stop?: boolean; compact?: boolean }) {
  return (
    <button
      {...props}
      aria-label={label}
      className={classes("send-button", compact && "sm")}
      data-stop={stop || undefined}
      title={title ?? label}
      type={type}
    >
      {stop ? <span className="stop-dot" /> : children ?? <ArrowUp size={16} strokeWidth={1.9} />}
    </button>
  );
}

/** A label above a native control. Clicks on the label focus the field. */
export function LabeledField({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <label className="labeled-field"><span>{label}</span>{children}</label>;
}

type FieldOptions = { mono?: boolean; inline?: boolean };
type TextFieldProps = Omit<ComponentPropsWithoutRef<"input">, "type"> & FieldOptions & {
  type?: "text" | "number" | "password" | "email" | "url" | "tel" | "search" | "time" | "date";
};

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(
  function TextField({ className, mono, inline, ...props }, ref) {
    return <input {...props} ref={ref} className={classes(inline ? "inline-field" : "field", mono && "mono", className)} />;
  },
);

export const TextArea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea"> & FieldOptions>(
  function TextArea({ className, mono, inline, ...props }, ref) {
    return <textarea {...props} ref={ref} className={classes(inline ? "inline-field" : "field", mono && "mono", className)} />;
  },
);

/** For forms that rely on native options, validity or fieldset disabling. For custom menus use Select. */
export const SelectField = forwardRef<HTMLSelectElement, ComponentPropsWithoutRef<"select">>(
  function SelectField({ className, ...props }, ref) {
    return <select {...props} ref={ref} className={classes("field", className)} />;
  },
);

type ChoiceProps = Omit<ComponentPropsWithoutRef<"input">, "type">;

export function Checkbox({ indeterminate = false, ...props }: ChoiceProps & { indeterminate?: boolean }) {
  return <input {...props} type="checkbox" ref={(input) => { if (input) input.indeterminate = indeterminate; }} />;
}

export function Radio(props: ChoiceProps) {
  return <input {...props} type="radio" />;
}

/** Every range uses its actual bounds for the filled part of the track. */
export function Slider({
  min = 0, max = 100, value, onChange, ...props
}: Omit<ChoiceProps, "max" | "min" | "value" | "onChange"> & {
  value: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  const fill = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  return (
    <input
      {...props}
      type="range"
      min={min}
      max={max}
      value={value}
      style={{ ...props.style, "--fill": `${fill * 100}%` } as React.CSSProperties}
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
    />
  );
}

export function ColorField(props: ChoiceProps & { value: string }) {
  return (
    <label className="color-field">
      <input {...props} type="color" />
      <span aria-hidden="true" className="color-swatch" style={{ background: props.value }} />
      <code>{props.value}</code>
    </label>
  );
}

export function ToggleTrack({ checked }: { checked: boolean }) {
  return <span className="toggle" data-on={checked} aria-hidden="true"><span className="toggle-knob" /></span>;
}

export function Toggle({
  checked, onChange, ...label
}: { checked: boolean; onChange: (value: boolean) => void } & Pick<NativeButton,
  "aria-label" | "aria-labelledby" | "aria-describedby" | "disabled" | "id" | "title">) {
  return (
    <button {...label} aria-checked={checked} className="switch" onClick={() => onChange(!checked)} role="switch" type="button">
      <ToggleTrack checked={checked} />
    </button>
  );
}

interface RowLabel {
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

export function Segmented<T extends string>({
  value, options, onChange, className, ...label
}: {
  value: T;
  options: readonly { value: T; label: ReactNode; disabled?: boolean }[];
  onChange: (value: T) => void;
  className?: string;
} & RowLabel) {
  const selected = options.findIndex((option) => option.value === value);
  const tabStop = selected >= 0 && !options[selected]?.disabled ? selected : options.findIndex((option) => !option.disabled);
  return (
    <div className={classes("segmented", className)} role="radiogroup" onKeyDown={radioKeys} {...label}>
      {options.map((option, index) => (
        <button
          aria-checked={index === selected}
          className="segmented-option"
          disabled={option.disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
          role="radio"
          tabIndex={index === tabStop ? 0 : -1}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** A setting's title and explanation are also its control's accessible name and description. */
export function Row({
  title, hint, more, children,
}: {
  title: ReactNode;
  /** One line. What it can cost or expose belongs here, not under Learn more. */
  hint?: ReactNode;
  /** The rest of the explanation, folded until asked for. */
  more?: ReactNode;
  children: (label: RowLabel) => ReactNode;
}) {
  const id = useId();
  const label = { "aria-labelledby": `${id}-title`, ...(hint != null && { "aria-describedby": `${id}-hint` }) };
  return (
    <div className="settings-row">
      <div className="settings-label">
        <span id={label["aria-labelledby"]}>{title}</span>
        {hint != null && <small id={label["aria-describedby"]}>{hint}</small>}
        {more != null && (
          <details className="row-more">
            <summary>Learn more</summary>
            <small>{more}</small>
          </details>
        )}
      </div>
      <div className="settings-control">{children(label)}</div>
    </div>
  );
}

type DisclosureProps = Pick<ComponentPropsWithoutRef<"details">, "className" | "onToggle" | "open"> & {
  title: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  titleId?: string;
};

/** Keep content mounted so Settings can find and reveal the exact matching row. */
export const Disclosure = forwardRef<HTMLDetailsElement, DisclosureProps>(function Disclosure(
  { title, hint, children, className, titleId, ...props }, ref,
) {
  return (
    <details {...props} ref={ref} className={classes("disclosure", className)}>
      <summary>
        <span className="disclosure-title" id={titleId}>{title}</span>
        {hint != null && <span className="disclosure-hint">{hint}</span>}
        <ChevronRight aria-hidden="true" className="disclosure-arrow" size={16} />
      </summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
});
