import { ATTENTION_DESCRIPTIONS, ATTENTION_LABELS, type Attention } from "./attention.js";

/**
 * Why a chat needs the user, in a word on a tinted pill: amber while it waits
 * on an answer, blue once it finished unseen, rose when that finish failed,
 * grey when it stopped short (a turn limit, an interrupt, a canceled workflow).
 * The same pill in the strip, the sidebar and the palette.
 */
export function AttentionBadge({ kind }: { kind: Attention }) {
  return (
    <span aria-label={ATTENTION_DESCRIPTIONS[kind]} className="attention-badge" data-kind={kind} role="img">
      {ATTENTION_LABELS[kind]}
    </span>
  );
}
