// Built-in swear-word filter applied to outgoing prompts before submission when
// enabled in Settings > Chats. Backed by `obscenity` with the English dataset
// and recommended transformers (leetspeak, confusables, case-folding, etc.).

import {
  asteriskCensorStrategy,
  englishDataset,
  englishRecommendedTransformers,
  RegExpMatcher,
  TextCensor,
} from "obscenity";

const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
});

const censor = new TextCensor().setStrategy(asteriskCensorStrategy());

/** Replaces profane words and slurs in `text` with `*` characters. */
export function censorSwearWords(text: string): string {
  if (text === "") return text;
  const matches = matcher.getAllMatches(text);
  if (matches.length === 0) return text;
  return censor.applyTo(text, matches);
}
