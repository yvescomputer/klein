import { Fragment } from "react";
import { File, Folder, MessagesSquare, Monitor, Reply } from "./icons/index.js";
import type { InlineReference, PassageReference } from "../shared/references.js";
import { isPassage, passageParts } from "../shared/passages.js";
import { agentBrand, BrandIcon, modelBrand } from "./brand-icons.js";

/** What a mention is, as a glyph: its maker's mark, a computer, a chat, a file; on a passage, the reply to it. */
export function MentionIcon({ reference, size = 14 }: { reference: InlineReference; size?: number }) {
  if (isPassage(reference)) return <Reply aria-hidden="true" size={size} />;
  if (!("mention" in reference)) return <MessagesSquare aria-hidden="true" size={size} />;
  if (reference.mention === "machine") return <Monitor aria-hidden="true" size={size} />;
  if (reference.mention === "file") {
    return reference.directory ? <Folder aria-hidden="true" size={size} /> : <File aria-hidden="true" size={size} />;
  }
  const { agent, model, name } = reference;
  const brand = agent === "claude" || model === undefined ? agentBrand(agent) : modelBrand(agent, `${model} ${name}`);
  return <BrandIcon brand={brand} size={size} />;
}

/** Short enough to go to the next line whole; a long path has to break somewhere. */
const WHOLE = 48;

export function mentionClass(length: number): string {
  return length <= WHOLE ? "mention mention-whole" : "mention";
}

/** A passage as the field has it: the same characters, so it is exactly as wide. */
function PassageChip({ reference }: { reference: PassageReference }) {
  const text = reference.label;
  const { close, arrow } = passageParts(reference);
  const hidden = [0, close, ...(arrow !== undefined ? [arrow] : [])];
  let at = 0;
  const parts = hidden.map((mark) => {
    const before = text.slice(at, mark);
    at = mark + 1;
    return (
      <Fragment key={mark}>
        {before}
        <span className="mention-at">{text.slice(mark, at)}</span>
        {mark === arrow && <span className="mention-glyph"><MentionIcon reference={reference} size={14} /></span>}
      </Fragment>
    );
  });
  return (
    <span className="mention mention-passage" data-kind="passage">
      {parts}
      {arrow !== undefined && <span className="mention-note">{text.slice(at)}</span>}
    </span>
  );
}

/**
 * `@label` as the text has it, drawn as a chip. The icon sits over the "@",
 * which stays in the text, so the chip is exactly as wide as what was typed
 * and copies as it reads.
 */
export function MentionChip({ reference, text }: { reference: InlineReference; text: string }) {
  if (isPassage(reference)) return <PassageChip reference={reference} />;
  return (
    <span className={mentionClass(text.length)} data-kind={"mention" in reference ? reference.mention : "thread"}>
      <span className="mention-at">{text.slice(0, 1)}</span>
      <span className="mention-glyph"><MentionIcon reference={reference} size={14} /></span>
      {text.slice(1)}
    </span>
  );
}

/** What hovering a mention says: the exact model, computer, chat, path or passage. */
export function mentionTitle(reference: InlineReference): string {
  if (isPassage(reference)) return reference.note === undefined ? reference.text : `${reference.text}\n\n${reference.note}`;
  if (!("mention" in reference)) return `Open “${reference.title}”`;
  if (reference.mention === "file") return reference.path;
  return reference.mention === "model" ? reference.name : `${reference.label}, in Machines`;
}
