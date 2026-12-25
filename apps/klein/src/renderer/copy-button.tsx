import { useEffect, useState } from "react";
import { Check, Copy, TriangleAlert, type KleinIcon } from "./icons/index.js";
import { Button, IconButton, type ButtonVariant } from "./controls.js";

/** Read sensitive values only on demand. Never echo clipboard contents or raw errors. */
export function CopyButton({
  text, label, icon: Icon = Copy, appearance = "icon", variant = "secondary", size = "md",
  disabled, "aria-label": name = label, onResult, write,
}: {
  text: string | (() => string | undefined | Promise<string | undefined>);
  label: string;
  icon?: KleinIcon;
  appearance?: "icon" | "text" | "both";
  variant?: ButtonVariant;
  size?: "sm" | "md";
  disabled?: boolean;
  "aria-label"?: string;
  onResult?: (success: boolean) => void;
  /** Chat messages also support the legacy selection fallback used for code blocks. */
  write?: (text: string) => Promise<boolean>;
}) {
  const [feedback, setFeedback] = useState<"Copied" | "Copy failed" | null>(null);
  useEffect(() => {
    if (feedback === null) return;
    const timer = window.setTimeout(() => setFeedback(null), feedback === "Copied" ? 1600 : 4000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const copy = async () => {
    let ok = false;
    try {
      const value = typeof text === "string" ? text : await text();
      if (value !== undefined) {
        if (write) ok = await write(value);
        else {
          await navigator.clipboard.writeText(value);
          ok = true;
        }
      }
    } catch {
      // The clipboard and secret store can both be unavailable.
    }
    setFeedback(ok ? "Copied" : "Copy failed");
    onResult?.(ok);
  };
  const Glyph = feedback === "Copied" ? Check : feedback === "Copy failed" ? TriangleAlert : Icon;
  const props = {
    "aria-label": name, "data-copied": feedback === "Copied", disabled,
    onClick: () => void copy(), title: feedback ?? name,
  };
  return (
    <>
      {appearance === "icon" ? (
        <IconButton {...props} size={size}><Glyph aria-hidden size={14} /></IconButton>
      ) : (
        <Button {...props} size={size} variant={variant}>
          {appearance === "both" && <Glyph aria-hidden size={14} />}
          {feedback ?? label}
        </Button>
      )}
      {!onResult && <span className="visually-hidden" role="status">{feedback}</span>}
    </>
  );
}
