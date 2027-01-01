// Writes ../src/data: the grammars of highlight.js as it compiles them, and the rules of marked.
//   node window/crates/prose/tools/rules.mjs        (in apps/klein)
import hljs from "highlight.js/lib/common";
import { Lexer } from "marked";
import { writeFileSync } from "node:fs";

const src = (re) => (re === null || re === undefined ? "" : typeof re === "string" ? re : re.source);
const groups = (re) => new RegExp(src(re) + "|").exec("").length - 1;
/** Callbacks are written again in Rust: what a function does is told from what it says. */
const CALLS = [
  ["_beginMatch = m[1] || m[2]", "keep-either"], ["_beginMatch = m[1]", "keep"], ["_beginMatch !== m[1]", "same"],
  ["_beginLen = ", "keep-length"], ["length < resp.data._beginLen", "as-long"],
  ["charBeforeMatch = match.input", "after-space"], ["/[\\w.]/.test(charBeforeMatch)", "bare-value"], ["NODE_START_BEFORE_RE", "node-start"],
  ["m.index !== 0", "at-start"],
  ["withinImplicitKeyLimit", "key-limit"], ["probe.test(", "key-limit"], ["nextChar === ", "tag"],
];
const languages = [], kinds = [];
for (const name of hljs.listLanguages()) {
  hljs.highlight("x", { language: name });
  const lang = hljs.getLanguage(name), ids = new Map(), modes = [], words = [], tables = new Map();
  const scope = (s) => (!s ? undefined : typeof s === "string" ? s : s._wrap ? s._wrap : { at: Object.keys(s._emit).map(Number), names: Object.fromEntries(Object.entries(s).filter(([k, v]) => !k.startsWith("_") && v)) });
  const call = (f) => {
    if (!f) return undefined;
    const text = f.toString();
    if (text.includes("last[kind]")) return "link";
    const known = CALLS.find(([part]) => text.includes(part));
    if (!known) throw new Error(`${name}: unknown callback ${text}`);
    return known[1];
  };
  const keywords = (table) => {
    if (!table) return undefined;
    const sets = {};
    for (const [word, [kind, score]] of Object.entries(table)) {
      if (/\s/.test(word)) continue; // No keyword pattern takes a space: it can never be met.
      (sets[`${kind} ${score}`] ??= []).push(word);
    }
    const key = JSON.stringify(sets);
    if (!tables.has(key)) { tables.set(key, words.length); words.push(Object.entries(sets).map(([k, w]) => [k.slice(0, k.lastIndexOf(" ")), Number(k.slice(k.lastIndexOf(" ") + 1)), w.join(" ")])); }
    return tables.get(key);
  };
  const add = (mode) => {
    if (ids.has(mode)) return ids.get(mode);
    const id = modes.length, out = {};
    ids.set(mode, id); modes.push(out);
    Object.assign(out, {
      scope: mode.scope || undefined, begin_scope: scope(mode.beginScope), end_scope: scope(mode.endScope), words: keywords(mode.keywords),
      word: mode.keywords && mode.keywordPatternRe.source !== "\\w+" ? mode.keywordPatternRe.source : undefined,
      end: mode.endRe?.source, relevance: mode.relevance ?? 0, starts: mode.starts ? add(mode.starts) : undefined,
      sub: mode.subLanguage === undefined || mode.subLanguage === null ? undefined : [mode.subLanguage].flat(), sub_auto: Array.isArray(mode.subLanguage) || undefined,
      on_begin: call(mode["on:begin"]), on_end: call(mode["on:end"]), no_dot: mode.__beforeBegin ? true : undefined,
      ...Object.fromEntries([["endsWithParent", "ends_with_parent"], ["endsParent", "ends_parent"], ["skip", "skip"], ["excludeBegin", "exclude_begin"], ["excludeEnd", "exclude_end"], ["returnBegin", "return_begin"], ["returnEnd", "return_end"]].map(([a, b]) => [b, mode[a] ? true : undefined])),
    });
    // The four kinds of links in Markdown differ only in what their closure holds.
    if (out.on_begin === "link") out.on_begin = "link-" + ["reference", "absolute", "relative", "any"][kinds.push(1) - 1 & 3];
    out.rules = mode.matcher.rules.map(([re, o]) => [src(re), groups(re), o.type === "begin" ? add(o.rule) : o.type === "end" ? -1 : -2]);
    return id;
  };
  add(lang);
  // The grammar goes in as text, read when the language is first used.
  const grammar = JSON.stringify({ ignore_case: !!lang.case_insensitive, unicode: !!lang.unicodeRegex, scopes: lang.classNameAliases, words, modes });
  languages.push({ name, aliases: lang.aliases ?? [], auto: !lang.disableAutodetect, superset_of: lang.supersetOf, grammar });
}
writeFileSync(new URL("../src/data/grammars.json", import.meta.url), JSON.stringify(languages));

const { block, inline } = Lexer.rules, rules = {};
for (const [group, set] of [["block", block.gfm], ["inline", inline.gfm]])
  for (const [name, re] of Object.entries(set)) if (re.source) rules[`${group}.${name}`] = [re.source, re.flags.replace(/[gm]/g, "")];
writeFileSync(new URL("../src/data/marked.json", import.meta.url), JSON.stringify(rules, null, 1) + "\n");
