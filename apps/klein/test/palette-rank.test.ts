import { describe, expect, it } from "vitest";
import { SECTION_LIMIT, hitHint, paletteScore, rankPalette, termScore } from "../src/renderer/palette-rank.js";

const row = (group: string, label: string, keywords?: string) => ({
  group,
  label,
  ...(keywords !== undefined ? { keywords } : {}),
});

describe("termScore", () => {
  it("ranks whole, prefix, word-start, inside and initials matches in that order", () => {
    const scores = [
      termScore("chat", "Chat"),
      termScore("chat", "Chats in a sidebar"),
      termScore("chat", "Fork this chat"),
      termScore("hat", "Fork this chat"),
      termScore("nc", "New chat"),
    ];
    expect(scores.every((value) => value > 0)).toBe(true);
    for (let i = 1; i < scores.length; i++) expect(scores[i - 1]).toBeGreaterThan(scores[i]!);
  });

  it("rejects letters scattered through unrelated words", () => {
    expect(termScore("new", "What's in our latest commit?")).toBe(0);
    expect(termScore("chat", "Fix login bug")).toBe(0);
    expect(termScore("rvw", "Review changes")).toBe(0);
  });

  it("prefers a shorter label within a tier", () => {
    expect(termScore("new", "New chat")).toBeGreaterThan(termScore("new", "New project… choose a folder"));
  });
});

describe("paletteScore", () => {
  it("needs every term, from the label or the keywords", () => {
    const chat = row("Recent chats", "Fix the login bug", "klein");
    expect(paletteScore("klein login", chat)).toBeGreaterThan(0);
    expect(paletteScore("klein signup", chat)).toBe(0);
  });

  it("weighs a label match above the same keyword match", () => {
    expect(paletteScore("klein", row("Projects", "klein"))).toBeGreaterThan(
      paletteScore("klein", row("Recent chats", "Tidy up", "klein")),
    );
  });

  it("ranks a label that starts with the term above an exact keyword", () => {
    expect(paletteScore("klein", row("Recent chats", "Klein release notes", "klein"))).toBeGreaterThan(
      paletteScore("klein", row("Recent chats", "Tidy up", "klein")),
    );
  });

  it("never matches on the group name", () => {
    expect(paletteScore("recent", row("Recent chats", "Fix login bug"))).toBe(0);
  });
});

describe("rankPalette", () => {
  it("keeps the caller's order with nothing typed", () => {
    const rows = [row("Commands", "New chat"), row("Open tabs", "B"), row("Open tabs", "A"), row("Recent chats", "C")];
    const sections = rankPalette(rows, "");
    expect(sections.map((section) => section.group)).toEqual(["Commands", "Open tabs", "Recent chats"]);
    expect(sections[1]?.items.map((item) => item.label)).toEqual(["B", "A"]);
  });

  it("shows each group once, ordered by its best match", () => {
    const rows = [
      row("Commands", "Review changes"),
      row("Commands", "Open terminal here"),
      row("Open tabs", "Refactor the store"),
      row("Recent chats", "re"),
      row("Recent chats", "Where are we"),
    ];
    const sections = rankPalette(rows, "re");
    expect(sections.map((section) => section.group)).toEqual(["Recent chats", "Commands", "Open tabs"]);
    expect(sections[0]?.items.map((item) => item.label)).toEqual(["re", "Where are we"]);
    expect(sections[1]?.items.map((item) => item.label)).toEqual(["Review changes", "Open terminal here"]);
  });

  it("caps every group but the commands and counts what it hid", () => {
    const many = (group: string) => Array.from({ length: 30 }, (_, index) => row(group, `Item ${index}`));
    const sections = rankPalette([...many("Commands"), ...many("Open tabs"), ...many("Recent chats")], "");
    expect(sections.map((section) => [section.items.length, section.more])).toEqual([
      [30, 0],
      [SECTION_LIMIT, 30 - SECTION_LIMIT],
      [SECTION_LIMIT, 30 - SECTION_LIMIT],
    ]);
  });
});

describe("hitHint", () => {
  it("drops markdown and starts near the match", () => {
    const hint = hitHint("…we said the **check** only applies to `brand` names in the lists", "brand");
    expect(hint).toBe("…applies to brand names in the lists");
  });

  it("keeps a snippet whose match is already near the start", () => {
    expect(hitHint("Set the _brand_ colour", "brand")).toBe("Set the brand colour");
  });

  it("keeps underscores inside identifiers", () => {
    expect(hitHint("call search_chats here", "search_chats")).toBe("call search_chats here");
  });
});
