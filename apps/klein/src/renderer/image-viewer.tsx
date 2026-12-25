import { createPortal } from "react-dom";
import { X } from "./icons/index.js";
import { IconButton } from "./controls.js";
import { useModal } from "./hooks.js";

/** An image at full size, over everything; a click or Escape puts it away. */
export function ImageViewer({ name, src, onClose }: { name: string; src: string; onClose: () => void }) {
  const ref = useModal(onClose);
  return createPortal(
    <div
      aria-label={name}
      aria-modal="true"
      className="overlay image-viewer"
      onClick={onClose}
      ref={ref}
      role="dialog"
      tabIndex={-1}
    >
      <img alt={name} referrerPolicy="no-referrer" src={src} />
      <div className="image-viewer-caption">
        <span>{name}</span>
        <IconButton size="sm" aria-label="Close image" autoFocus>
          <X size={14} />
        </IconButton>
      </div>
    </div>,
    document.body,
  );
}
