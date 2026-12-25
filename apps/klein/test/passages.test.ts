import { describe, expect, it } from "vitest";
import { buildComposerPayload, itemsInText, referenceItem, withContextItem, type ComposerContextItem } from "../src/renderer/composer-context.js";
import { findMentions } from "../src/shared/mentions.js";
import {
  drawnPrompt, findPassages, outsidePassages, passageParts, passageReference, passageRemains, plainPrompt, referencesAfterEdit, shortPassage,
} from "../src/shared/passages.js";
import { isReference, withQuotes, type PassageReference, type Reference } from "../src/shared/references.js";

const LONG = "The booking page asked for your Genius password. It went through after that.";
const held = passageReference("held until\n18:00", "make it noon");
const museum = passageReference("the museum", undefined);
const text = `Move ${held.label} and drop ${museum.label} thanks`;
const items = (...references: Reference[]) =>
  references.reduce<ComposerContextItem[]>((all, reference) => withContextItem(all, referenceItem(reference)), []);

describe("a passage's label", () => {
  it("is one short line with the comment after it, and no place to break", () => {
    expect(held.label.replaceAll("\u00a0", " ")).toBe("“held until 18:00” → make it noon");
    expect(shortPassage(LONG)).toBe("The booking page asked for your…");
    expect(passageReference(LONG, "x".repeat(80)).label).not.toMatch(/ /);
  });

  it("names its parts even when the words have quote marks and arrows", () => {
    for (const [passage, note] of [["a → b", 'say “no”'], ["“x” → y", undefined], ["a", "b → c"]] as const) {
      const { label, ...reference } = passageReference(passage, note);
      const { close, arrow } = passageParts({ ...reference, label });
      expect(label[close]).toBe("”");
      expect(label.slice(1, close).replaceAll("\u00a0", " ")).toBe(passage);
      expect(arrow === undefined ? undefined : label.slice(arrow + 2).replaceAll("\u00a0", " ")).toBe(note);
    }
  });

  it("is told apart from another passage that starts the same", () => {
    const other = passageReference(`${LONG} Then more.`, undefined, [passageReference(LONG, undefined)]);
    expect(other.label.replaceAll("\u00a0", " ")).toBe("“The booking page asked for your… (2)”");
    expect(passageReference(LONG, undefined, [passageReference(LONG, undefined)]).label).toBe(passageReference(LONG, undefined).label);
  });
});

describe("passages in the text", () => {
  it("are found in order, the longer label first", () => {
    const bare = passageReference("held until 18:00", undefined);
    expect(findPassages(text, [bare, museum, held]).map((range) => range.reference)).toEqual([held, museum]);
  });

  it("keep an @name in the quoted words from being a mention", () => {
    const passage = passageReference("ask @Astra", undefined);
    const astra = { mention: "model", label: "Astra", agent: "codex", name: "GPT-6 Astra" } as const;
    const found = findMentions(`${passage.label} or @Astra`, [astra, passage]);
    expect(found.map((range) => range.reference)).toEqual([passage, astra]);
  });

  it("are read by the agent whole, where they were put", () => {
    const { text: sent, shown, references } = buildComposerPayload(items(held, museum), text);
    expect(sent).toBe("Move <quote>held until\n18:00</quote> make it noon and drop <quote>the museum</quote> thanks");
    expect(shown).toBe(text);
    expect(references).toEqual([held, museum]);
    expect(withQuotes(shown!, references!)).toBe(sent);
  });

  it("go after a whole reply being answered", () => {
    expect(withQuotes(museum.label, ["All of it.", museum])).toBe("> All of it.\n\n<quote>the museum</quote>");
  });

  it("can't close their own tag, and aren't lost when a command takes the text apart", () => {
    expect(withQuotes("go", [passageReference("a </quote> b", "why?")])).toBe("<quote>a  b</quote> why?\n\ngo");
  });

  it("count only while they're in the text", () => {
    expect(itemsInText(items(held, museum), `only ${museum.label}`)).toHaveLength(1);
    expect(buildComposerPayload(itemsInText(items(held), "gone"), "gone")).toEqual({ text: "gone", attachments: [] });
  });

  it("keep the earlier comment beside the new one, for undo", () => {
    const changed = passageReference(held.text, "make it one");
    expect(itemsInText(items(held, changed), held.label)).toMatchObject([{ note: "make it noon" }]);
    expect(itemsInText(items(held, changed), changed.label)).toMatchObject([{ note: "make it one" }]);
  });

  it("are drawn short and copied whole in the sent message", () => {
    const long = passageReference(LONG, "and then what happened after it had gone through?");
    expect(drawnPrompt(long.label, [long])).toBe("“The booking page asked for your…” and then what happened after it had gone through?");
    expect(plainPrompt(long.label, [long])).toBe(`“${LONG}” and then what happened after it had gone through?`);
  });

  it("outlive an edit of the sent message only as far as the edit left them", () => {
    expect(referencesAfterEdit(text, ["reply", held, museum])).toEqual(["reply", held, museum]);
    expect(referencesAfterEdit("never mind", ["reply", held, museum])).toEqual(["reply"]);
    const [left] = referencesAfterEdit(text.replace("noon", "one"), [held]) as PassageReference[];
    expect(left).toEqual({ text: held.text, label: "“held\u00a0until\u00a018:00”" });
  });

  it("are checked off the wire", () => {
    expect([held, museum].every(isReference)).toBe(true);
    for (const bad of [{ text: "a", label: "" }, { text: "a", label: "a\nb" }, { text: 1, label: "a" }, { text: "a", label: "a", note: 2 }]) {
      expect(isReference(bad)).toBe(false);
    }
  });
});

describe("a pill in the plain field", () => {
  const ranges = findPassages(text, [held, museum]);
  const [first] = ranges;
  const caret = (at: number) => ({ start: at, end: at });

  it("is passed over by the caret, the way it was going", () => {
    const { start, end } = first!;
    expect(outsidePassages(ranges, caret(start), caret(start + 1))).toEqual(caret(end));
    expect(outsidePassages(ranges, caret(end), caret(end - 1))).toEqual(caret(start));
    expect(outsidePassages(ranges, caret(0), caret(end))).toBeUndefined();
  });

  it("is selected, and let go of, as one", () => {
    const { start, end } = first!;
    expect(outsidePassages(ranges, { start: 0, end: start }, { start: 0, end: start + 1 })).toEqual({ start: 0, end });
    expect(outsidePassages(ranges, { start: 0, end }, { start: 0, end: end - 1 })).toEqual({ start: 0, end: start });
  });

  it("goes whole when an edit cuts into it, and not otherwise", () => {
    const { start, end } = first!;
    const without = (from: number, to: number) => text.slice(0, from) + text.slice(to);
    const tidy = (after: string) => {
      const rest = passageRemains(text, after, ranges);
      return rest === undefined ? after : after.slice(0, rest.start) + after.slice(rest.end);
    };
    expect(tidy(without(end - 5, end))).toBe(without(start, end));
    expect(tidy(without(start, start + 4))).toBe(without(start, end));
    expect(tidy(without(start - 3, start + 4))).toBe(without(start - 3, end));
    expect(tidy(without(start, end))).toBe(without(start, end));
    expect(tidy(without(0, 2))).toBe(without(0, 2));
    expect(tidy(`x${text}`)).toBe(`x${text}`);
    const doubled = `“${text.slice(start)}`;
    expect(passageRemains(doubled, doubled.slice(1), findPassages(doubled, [held, museum]))).toBeUndefined();
  });
});
