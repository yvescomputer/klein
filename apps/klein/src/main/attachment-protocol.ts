import { readFile, realpath } from "node:fs/promises";
import { extname, relative, resolve, sep } from "node:path";
import { protocol } from "electron";
import { IMAGE_MIME_BY_EXTENSION } from "./attachments.js";

/**
 * Attachment previews are served through `klein-attachment://files/<chat>/<file>`
 * rather than file:, so the renderer's CSP never has to allow the whole disk:
 * the handler only answers for image files that resolve inside the
 * attachments directory.
 */
export const ATTACHMENT_SCHEME = "klein-attachment";
const HOST = "files";

/** For registerSchemesAsPrivileged, before app `ready`. */
export const ATTACHMENT_SCHEME_PRIVILEGES = { scheme: ATTACHMENT_SCHEME, privileges: { standard: true, secure: true } } as const;

/** Preview URL for an app-owned file, or "" when `path` is outside `root`. */
export function attachmentUrl(root: string, path: string): string {
  const rel = relative(resolve(root), resolve(path));
  if (!rel || rel.startsWith("..") || resolve(root, rel) !== resolve(path)) return "";
  const segments = rel.split(sep).map((segment) => encodeURIComponent(segment));
  return `${ATTACHMENT_SCHEME}://${HOST}/${segments.join("/")}`;
}

/**
 * The file an attachment URL names, or null unless it is a previewable image
 * lexically inside `root`. Symlinks are checked separately by the handler.
 */
export function resolveAttachmentUrl(root: string, url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${ATTACHMENT_SCHEME}:` || parsed.hostname !== HOST) return null;
  if (parsed.search || parsed.username || parsed.password) return null;
  let segments: string[];
  try {
    segments = parsed.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (
    segments.length === 0
    || segments.some(
      (part) => part === "." || part === ".." || part.includes("/") || part.includes("\\") || part.includes("\0"),
    )
  ) {
    return null;
  }
  const base = resolve(root);
  const path = resolve(base, ...segments);
  if (!path.startsWith(`${base}${sep}`)) return null;
  if (IMAGE_MIME_BY_EXTENSION[extname(path).toLowerCase()] === undefined) return null;
  return path;
}

/** Serve attachment previews. Call once, after app `ready`. */
export function handleAttachmentProtocol(root: string): void {
  protocol.handle(ATTACHMENT_SCHEME, async (request) => {
    const path = resolveAttachmentUrl(root, request.url);
    if (path === null) return new Response(null, { status: 404 });
    try {
      // A symlink planted inside the directory must not lead back out of it.
      const [realRoot, realFile] = await Promise.all([realpath(resolve(root)), realpath(path)]);
      if (!realFile.startsWith(`${realRoot}${sep}`)) return new Response(null, { status: 404 });
      const body = await readFile(realFile);
      return new Response(body, {
        headers: {
          "content-type": IMAGE_MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream",
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
