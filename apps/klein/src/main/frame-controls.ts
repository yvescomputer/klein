/**
 * Sandboxed documents and exported pages cannot load renderer stylesheets.
 * Keep the public .btn-primary class and bare HTML controls working there.
 * The host supplies --primary and --primary-foreground from Send at runtime.
 */
export const FRAME_CONTROLS = `
:root { --primary: #1b4ed8; --primary-foreground: #fff; }
@media (prefers-color-scheme: dark) { :root { --primary: #346bf1; } }
button, input, select, textarea { font: inherit; color: inherit; }
.btn, button:not([class]) {
  appearance: none; background: var(--popover); color: var(--foreground);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  box-sizing: border-box; max-width: 100%; text-decoration: none; overflow-wrap: anywhere;
  border: 1px solid var(--border); border-radius: 9px; box-shadow: 0 1px 2px rgb(8 32 88 / 6%);
  cursor: pointer; font-size: 13px; font-weight: 540; line-height: 18px; min-height: 32px; padding: 5px 12px;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
.btn.sm { border-radius: 7px; font-size: 12px; gap: 5px; line-height: 16px; min-height: 26px; padding: 3px 9px; }
:is(.btn, button:not([class])):where(:hover:not(:disabled)) {
  border-color: color-mix(in oklab, var(--ring) 38%, var(--border));
  color: color-mix(in oklab, var(--ring) 78%, var(--foreground));
}
.btn-primary, .btn.primary, .btn[aria-pressed="true"], .btn.is-selected {
  background: linear-gradient(transparent 30%, rgb(0 12 64 / 11%)), var(--primary);
  border-color: color-mix(in oklab, var(--primary) 87%, black); color: var(--primary-foreground);
  box-shadow: inset 0 1px rgb(255 255 255 / 24%), 0 1px 2px rgb(8 32 88 / 15%);
}
:is(.btn-primary, .btn.primary):hover:not(:disabled) {
  background-color: color-mix(in oklab, var(--primary) 92%, black);
}
.btn-danger { background: var(--destructive); color: var(--destructive-foreground, white); border-color: transparent; }
select, input:not([type]), input:is([type="text"], [type="number"], [type="search"], [type="password"]), textarea {
  background: var(--popover); color: var(--foreground); border: 1px solid var(--input);
  border-radius: 9px; min-height: 32px; padding: 5px 10px;
}
:is(button, input, select, textarea):disabled { cursor: default; opacity: .5; }
:is(button, input, select, textarea):focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
input:is([type="range"], [type="checkbox"], [type="radio"]) { accent-color: var(--primary); }
@media (prefers-reduced-motion: reduce) { .btn, button:not([class]) { transition: none; } }
`;
