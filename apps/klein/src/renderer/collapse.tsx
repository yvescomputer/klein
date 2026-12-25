import { memo, useEffect, useState, type ReactNode } from "react";

/**
 * Animated disclosure: eases open from zero height on mount, and on close
 * plays the collapse out before unmounting the (possibly heavy) children.
 * `keep` holds them mounted once shown, hidden rather than gone.
 */
export const Collapse = memo(function Collapse({ open, keep = false, children }: { open: boolean; keep?: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (keep) return;
    const timer = setTimeout(() => setMounted(false), 280);
    return () => clearTimeout(timer);
  }, [open, keep]);
  if (!mounted) return null;
  return (
    <div className="expand" data-open={open ? "true" : "false"} {...(!open ? { inert: "" } : {})}>
      <div className="expand-clip">
        <div className="expand-fade">{children}</div>
      </div>
    </div>
  );
});
