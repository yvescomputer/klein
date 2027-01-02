import { Globe } from "../../icons/index.js";

/** A remote destination. Older hosts and offline peers may have no health sample. */
export function MachineMark({ name, platform }: { name: string; platform: string | undefined }) {
  const os = platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : platform === "linux" ? "Linux" : undefined;
  const label = os ? `On ${name} · ${os}` : `On ${name}`;
  return (
    <span className="machine-mark" role="img" aria-label={label} title={label}>
      {!os ? <Globe size={14} /> : (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
          {os === "Windows" && <path d="M1 2.8 7 2v5.5H1zM8 1.9 15 1v6.5H8zM1 8.5h6V14l-6-.8zM8 8.5h7V15l-7-.9z" />}
          {os === "macOS" && <path d="M8 4C8 2 9.5.5 11.5.2 11.4 2.3 10 3.9 8 4ZM14 5.7c-2.7 1.7-2.4 5 .4 6.1-.7 1.8-2 3.8-3.4 3.8-1 0-1.7-.7-2.8-.7s-1.9.7-2.8.7C3.7 15.6 1.6 11.7 1.6 9c0-3.2 1.9-4.9 4-4.9 1 0 1.8.6 2.6.6 1.3 0 3.6-1.9 5.8 1Z" />}
          {os === "Linux" && <path fillRule="evenodd" d="M8 .3c2.6 0 3.4 2 3.4 4.5 0 2.1 2.8 3.6 2.5 7l1.4 2.2-4.4 1.6-1.2-1.1H6.3l-1.2 1.1L.7 14l1.4-2.2c-.3-3.4 2.5-4.9 2.5-7C4.6 2.3 5.4.3 8 .3Zm-2 6-2 4.4 2.2 2.8h3.6l2.2-2.8-2-4.4L8 7.5Zm.5-3.6a.8 1.2 0 1 0 .01 2.4.8 1.2 0 1 0-.01-2.4Zm3 0a.8 1.2 0 1 0 .01 2.4.8 1.2 0 1 0-.01-2.4ZM6.4 5.6 8 6.7l1.6-1.1L8 5Z" />}
        </svg>
      )}
    </span>
  );
}
