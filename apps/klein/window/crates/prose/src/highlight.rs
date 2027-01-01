//! highlight.js: its engine, over the grammars it compiled itself (`data/grammars.json`, from `tools/rules.mjs`).
//!
//! It answers with the same HTML, down to the class names, so a colour is right when the text is.

use crate::js;
use regress::{Match, Regex};
use serde::Deserialize;
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{LazyLock, OnceLock},
};

/// How often a keyword counts when a language is guessed.
const MAX_KEYWORD_HITS: u32 = 7;
const END: i32 = -1;

#[derive(Deserialize)]
struct Language {
    name: String,
    aliases: Vec<String>,
    /// Whether it may be guessed.
    auto: bool,
    superset_of: Option<String>,
    grammar: String,
    #[serde(skip)]
    compiled: OnceLock<Grammar>,
}

#[derive(Deserialize)]
struct Source {
    ignore_case: bool,
    unicode: bool,
    scopes: HashMap<String, String>,
    words: Vec<Vec<(String, f64, String)>>,
    modes: Vec<Mode>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Scope {
    Whole(String),
    /// Groups of the match, each with its own.
    Parts { at: Vec<usize>, names: HashMap<String, String> },
}

/// Callbacks of the grammars, by what they do.
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Call {
    Keep,
    KeepEither,
    Same,
    KeepLength,
    AsLong,
    AfterSpace,
    AtStart,
    BareValue,
    NodeStart,
    KeyLimit,
    Tag,
    LinkReference,
    LinkAbsolute,
    LinkRelative,
    LinkAny,
}

#[derive(Deserialize)]
struct Mode {
    scope: Option<String>,
    begin_scope: Option<Scope>,
    end_scope: Option<Scope>,
    words: Option<usize>,
    word: Option<String>,
    end: Option<String>,
    relevance: f64,
    starts: Option<usize>,
    sub: Option<Vec<String>>,
    #[serde(default)]
    sub_auto: bool,
    on_begin: Option<Call>,
    on_end: Option<Call>,
    #[serde(default)]
    no_dot: bool,
    #[serde(default)]
    ends_with_parent: bool,
    #[serde(default)]
    ends_parent: bool,
    #[serde(default)]
    skip: bool,
    #[serde(default)]
    exclude_begin: bool,
    #[serde(default)]
    exclude_end: bool,
    #[serde(default)]
    return_begin: bool,
    #[serde(default)]
    return_end: bool,
    /// Source, its groups, and the mode it begins, or -1 for an end and -2 for what is illegal.
    rules: Vec<(String, usize, i32)>,
    #[serde(skip)]
    searches: Vec<usize>,
    #[serde(skip)]
    ending: OnceLock<Regex>,
    #[serde(skip)]
    wording: OnceLock<Regex>,
}

struct Grammar {
    flags: String,
    ignore_case: bool,
    scopes: HashMap<String, String>,
    words: Vec<HashMap<String, (String, f64)>>,
    modes: Vec<Mode>,
    /// The sources of all rules, each once.
    searches: Vec<(String, OnceLock<Regex>)>,
}

static LANGUAGES: LazyLock<Vec<Language>> = LazyLock::new(|| serde_json::from_str(include_str!("data/grammars.json")).expect("the grammars are ours"));

fn find(name: &str) -> Option<usize> {
    let name = name.to_lowercase();
    LANGUAGES
        .iter()
        .position(|language| language.name == name)
        .or_else(|| LANGUAGES.iter().rposition(|language| language.aliases.iter().any(|alias| alias.to_lowercase() == name)))
}

/// Whether highlight.js knows a language by this name.
pub fn known(language: &str) -> bool {
    find(language).is_some()
}

impl Language {
    fn grammar(&self) -> &Grammar {
        self.compiled.get_or_init(|| {
            let mut source: Source = serde_json::from_str(&self.grammar).expect("the grammars are ours");
            let (mut searches, mut ids) = (Vec::new(), HashMap::new());
            for mode in &mut source.modes {
                mode.searches = (mode.rules.iter())
                    .map(|(text, ..)| {
                        *ids.entry(text.clone()).or_insert_with(|| {
                            searches.push((text.clone(), OnceLock::new()));
                            searches.len() - 1
                        })
                    })
                    .collect();
            }
            let words = (source.words.into_iter())
                .map(|sets| sets.into_iter().flat_map(|(scope, score, words)| words.split(' ').map(|word| (word.to_owned(), (scope.clone(), score))).collect::<Vec<_>>()).collect())
                .collect();
            let flags = format!("m{}{}", if source.ignore_case { "i" } else { "" }, if source.unicode { "u" } else { "" });
            Grammar { flags, ignore_case: source.ignore_case, scopes: source.scopes, words, modes: source.modes, searches }
        })
    }
}

fn escape_into(out: &mut String, text: &str) {
    for char in text.chars() {
        match char {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(char),
        }
    }
}

fn open_into(out: &mut String, scope: &str) {
    out.push_str("<span class=\"");
    if let Some(language) = scope.strip_prefix("language:") {
        out.push_str("language-");
        out.push_str(language);
    } else {
        // `title.function` is `hljs-title function_`.
        for (i, part) in scope.split('.').enumerate() {
            out.push_str(if i == 0 { "hljs-" } else { " " });
            out.push_str(part);
            out.extend(std::iter::repeat_n('_', i));
        }
    }
    out.push_str("\">");
}

/// A highlighted text, as highlight.js gives it.
#[derive(Clone, Debug, PartialEq)]
pub struct Highlighted {
    /// None when it was guessed to be no language.
    pub language: Option<String>,
    pub html: String,
    pub relevance: f64,
}

struct Ran {
    html: String,
    relevance: f64,
    /// The modes still open at the end, for a text that goes on.
    stack: Vec<usize>,
}

/// What `code` looks like in `language`; None when there is no such language.
pub fn highlight(language: &str, code: &str) -> Option<Highlighted> {
    let index = find(language)?;
    let ran = run(index, code, true, None).expect("nothing is illegal here");
    Some(Highlighted { language: Some(LANGUAGES[index].name.clone()), html: ran.html, relevance: ran.relevance })
}

/// `code` in the language it looks most like.
pub fn highlight_auto(code: &str) -> Highlighted {
    auto(code, &[])
}

fn auto(code: &str, among: &[String]) -> Highlighted {
    let all: Vec<usize> = if among.is_empty() { (0..LANGUAGES.len()).collect() } else { among.iter().filter_map(|name| find(name)).collect() };
    let mut html = String::new();
    escape_into(&mut html, code);
    let plain = Highlighted { language: None, html: html.clone(), relevance: 0.0 };
    let mut results = vec![plain];
    for index in all.into_iter().filter(|index| LANGUAGES[*index].auto) {
        let ran = run(index, code, false, None);
        let (html, relevance) = ran.map_or_else(|| (html.clone(), 0.0), |ran| (ran.html, ran.relevance));
        results.push(Highlighted { language: Some(LANGUAGES[index].name.clone()), html, relevance });
    }
    let superset = |a: &Highlighted, b: &Highlighted| {
        let (Some(a), Some(b)) = (&a.language, &b.language) else { return false };
        find(a).is_some_and(|a| LANGUAGES[a].superset_of.as_ref() == Some(b))
    };
    // The first of the best, unless one further on is what it is a superset of.
    let best = results.into_iter().reduce(|best, next| if next.relevance > best.relevance || (next.relevance == best.relevance && superset(&best, &next)) { next } else { best });
    best.expect("plain text is always one")
}

thread_local! {
    /// What the begin of a mode caught, for its end. It outlives a run: a text inside another goes on where it stopped.
    static CAUGHT: RefCell<HashMap<(usize, usize), String>> = RefCell::default();
}

struct Run<'a> {
    index: usize,
    grammar: &'static Grammar,
    code: &'a str,
    ignore_illegal: bool,
    /// Where each search found its next match, and from where it looked.
    found: Vec<Option<(usize, Option<Match>)>>,
    stack: Vec<usize>,
    buffer: String,
    html: String,
    open: usize,
    relevance: f64,
    hits: HashMap<String, u32>,
    /// From which rule on to look.
    rule: usize,
    resume: bool,
    continued: HashMap<String, Vec<usize>>,
    /// Markdown's links on the line from .0 to .1: where the last whole one of each kind ends.
    links: Option<(usize, usize, [i64; 4])>,
    last_begin: Option<usize>,
}

/// None for an illegal text, which may only be met when a language is guessed.
fn run(index: usize, code: &str, ignore_illegal: bool, continued: Option<&Vec<usize>>) -> Option<Ran> {
    let grammar = LANGUAGES[index].grammar();
    let mut run = Run {
        index,
        grammar,
        code,
        ignore_illegal,
        found: vec![None; grammar.searches.len()],
        stack: continued.cloned().unwrap_or_else(|| vec![0]),
        buffer: String::new(),
        html: String::with_capacity(code.len() * 2),
        open: 0,
        relevance: 0.0,
        hits: HashMap::new(),
        rule: 0,
        resume: false,
        continued: HashMap::new(),
        links: None,
        last_begin: None,
    };
    for i in 1..run.stack.len() {
        if let Some(scope) = &grammar.modes[run.stack[i]].scope {
            run.enter(scope);
        }
    }
    let (mut at, mut steps) = (0, 0usize);
    loop {
        steps += 1;
        if !std::mem::take(&mut run.resume) {
            run.rule = 0;
        }
        let Some((found, to)) = run.next(at) else { break };
        run.buffer.push_str(&code[at..found.start()]);
        let moved = run.lexeme(&found, to)?;
        // highlight.js gives up here too.
        if steps > 100_000 && steps > found.start() * 3 {
            let mut html = String::new();
            escape_into(&mut html, code);
            return Some(Ran { html, relevance: 0.0, stack: run.stack });
        }
        at = found.start() + moved;
    }
    run.buffer.push_str(code.get(at..).unwrap_or(""));
    run.flush();
    for _ in 0..run.open {
        run.html.push_str("</span>");
    }
    Some(Ran { html: run.html, relevance: run.relevance, stack: run.stack })
}

impl Run<'_> {
    fn mode(&self) -> &'static Mode {
        &self.grammar.modes[*self.stack.last().expect("the root stays")]
    }

    fn named<'s>(&self, scope: &'s str) -> &'s str
    where
        Self: 's,
    {
        let grammar: &'static Grammar = self.grammar;
        grammar.scopes.get(scope).map_or(scope, |alias| alias.as_str())
    }

    fn enter(&mut self, scope: &str) {
        open_into(&mut self.html, scope);
        self.open += 1;
    }

    fn leave(&mut self) {
        if self.open > 0 {
            self.open -= 1;
            self.html.push_str("</span>");
        }
    }

    fn keyword(&mut self, text: &str, scope: &str) {
        if !text.is_empty() {
            let scope = self.named(scope);
            open_into(&mut self.html, scope);
            escape_into(&mut self.html, text);
            self.html.push_str("</span>");
        }
    }

    /// The first match from `at` on, of the first rule that has one there.
    ///
    /// highlight.js asks one expression of all rules; here each rule keeps its next match until the text is past it.
    fn search(&mut self, at: usize, from: usize) -> Option<(usize, usize)> {
        let mode = self.mode();
        let mut best: Option<(usize, usize)> = None;
        if at > self.code.len() {
            return None;
        }
        for (rule, id) in mode.searches.iter().enumerate().skip(from) {
            let fresh = match &self.found[*id] {
                Some((looked, None)) => *looked <= at,
                Some((looked, Some(found))) => *looked <= at && found.start() >= at,
                None => false,
            };
            if !fresh {
                let (source, compiled) = &self.grammar.searches[*id];
                let re = compiled.get_or_init(|| js::regex(source, &self.grammar.flags));
                self.found[*id] = Some((at, re.find_from(self.code, at).next()));
            }
            if let Some((_, Some(found))) = &self.found[*id]
                && best.is_none_or(|(_, start)| found.start() < start)
            {
                best = Some((rule, found.start()));
                if found.start() == at {
                    break;
                }
            }
        }
        best
    }

    fn next(&mut self, at: usize) -> Option<(Match, i32)> {
        let mut base = self.rule;
        let mut best = self.search(at, base);
        if self.rule != 0 && best.is_none_or(|(_, start)| start != at) {
            // The rules before the ignored one may come first further on.
            let after = at + self.code.get(at..).and_then(|rest| rest.chars().next()).map_or(1, char::len_utf8);
            base = 0;
            best = self.search(after, 0);
        }
        let (rule, _) = best?;
        let mode = self.mode();
        // Counted as highlight.js does, from where it resumed even if all rules were asked.
        self.rule += rule - base + 1;
        if self.rule == mode.rules.iter().filter(|(.., to)| *to >= 0).count() {
            self.rule = 0;
        }
        let (_, found) = self.found[mode.searches[rule]].as_ref()?;
        Some((found.clone()?, mode.rules[rule].2))
    }

    fn words(&mut self) {
        let text = std::mem::take(&mut self.buffer);
        self.words_of(&text);
    }

    fn words_of(&mut self, text: &str) {
        let (mode, grammar) = (self.mode(), self.grammar);
        let Some(table) = mode.words.map(|index| &grammar.words[index]) else { return escape_into(&mut self.html, text) };
        let mut from = 0;
        let mut at = 0;
        loop {
            let (start, end) = match &mode.word {
                None => {
                    let word = |byte: &u8| byte.is_ascii_alphanumeric() || *byte == b'_';
                    let Some(start) = text.as_bytes()[at..].iter().position(word).map(|i| at + i) else { break };
                    (start, text.as_bytes()[start..].iter().position(|byte| !word(byte)).map_or(text.len(), |i| start + i))
                }
                Some(source) => {
                    let re = mode.wording.get_or_init(|| js::regex(source, &grammar.flags));
                    let Some(found) = re.find_from(text, at).next() else { break };
                    (found.start(), found.end())
                }
            };
            at = end;
            let word = if grammar.ignore_case { text[start..end].to_lowercase() } else { text[start..end].to_owned() };
            if let Some((scope, score)) = table.get(&word) {
                escape_into(&mut self.html, &text[from..start]);
                from = start;
                let hits = self.hits.entry(word).or_default();
                *hits += 1;
                if *hits <= MAX_KEYWORD_HITS {
                    self.relevance += score;
                }
                // One that begins with _ only counts.
                if !scope.starts_with('_') {
                    self.keyword(&text[start..end], scope);
                    from = end;
                }
            }
        }
        escape_into(&mut self.html, &text[from..]);
    }

    fn flush(&mut self) {
        let mode = self.mode();
        let Some(sub) = &mode.sub else { return self.words() };
        let text = std::mem::take(&mut self.buffer);
        if text.is_empty() {
            return;
        }
        let (language, html, relevance) = if mode.sub_auto {
            let guess = auto(&text, sub);
            (guess.language, guess.html, guess.relevance)
        } else {
            let Some(index) = find(&sub[0]) else { return escape_into(&mut self.html, &text) };
            let ran = run(index, &text, true, self.continued.get(&sub[0])).expect("nothing is illegal here");
            self.continued.insert(sub[0].clone(), ran.stack);
            (Some(sub[0].clone()), ran.html, ran.relevance)
        };
        if mode.relevance > 0.0 {
            self.relevance += relevance;
        }
        match language {
            Some(language) => {
                open_into(&mut self.html, &format!("language:{language}"));
                self.html.push_str(&html);
                self.html.push_str("</span>");
            }
            None => self.html.push_str(&html),
        }
    }

    fn parts(&mut self, at: &[usize], names: &HashMap<String, String>, found: &Match) {
        for index in at {
            let text = js::group(self.code, found, *index).unwrap_or("").to_owned();
            match names.get(&index.to_string()) {
                Some(scope) => self.keyword(&text, scope),
                None => self.words_of(&text),
            }
        }
    }

    fn start(&mut self, index: usize, found: &Match) {
        let mode: &'static Mode = &self.grammar.modes[index];
        if let Some(scope) = &mode.scope {
            self.enter(self.named(scope));
        }
        match &mode.begin_scope {
            Some(Scope::Whole(scope)) => {
                let text = std::mem::take(&mut self.buffer);
                self.keyword(&text, scope);
            }
            Some(Scope::Parts { at, names }) => {
                self.parts(at, names, found);
                self.buffer.clear();
            }
            None => {}
        }
        self.stack.push(index);
    }

    /// How far to move on; None when the text is illegal.
    fn lexeme(&mut self, found: &Match, to: i32) -> Option<usize> {
        let code = self.code;
        let text = &code[found.range()];
        let one = code[found.start()..].chars().next().map_or(1, char::len_utf8);
        if to == END && text.is_empty() && self.last_begin == Some(found.start()) {
            // A mode that begins and ends with nothing would never move.
            self.buffer.push_str(code.get(found.start()..found.start() + one).unwrap_or(""));
            return Some(one);
        }
        self.last_begin = (to >= 0).then_some(found.start());
        if to >= 0 {
            return Some(self.begin(found, to as usize));
        }
        if to != END && !self.ignore_illegal {
            return None;
        }
        if to == END
            && let Some(moved) = self.end(found)
        {
            return Some(moved);
        }
        if to != END && text.is_empty() {
            if found.start() != code.len() {
                self.buffer.push('\n');
            }
            return Some(one);
        }
        self.buffer.push_str(text);
        Some(text.len())
    }

    fn begin(&mut self, found: &Match, index: usize) -> usize {
        let text = &self.code[found.range()];
        let mode = &self.grammar.modes[index];
        if mode.no_dot && self.code[..found.start()].ends_with('.') || mode.on_begin.is_some_and(|call| !self.allows(call, index, found)) {
            if self.rule != 0 {
                self.resume = true;
                return 0;
            }
            let first = text.chars().next().map_or(0, char::len_utf8);
            self.buffer.push_str(&text[..first]);
            return first.max(1);
        }
        if mode.skip {
            self.buffer.push_str(text);
        } else {
            if mode.exclude_begin {
                self.buffer.push_str(text);
            }
            self.flush();
            if !mode.return_begin && !mode.exclude_begin {
                text.clone_into(&mut self.buffer);
            }
        }
        self.start(index, found);
        if mode.return_begin { 0 } else { text.len() }
    }

    /// Which of the open modes ends here.
    fn ending(&mut self, found: &Match) -> Option<usize> {
        for level in (0..self.stack.len()).rev() {
            let index = self.stack[level];
            let mode = &self.grammar.modes[index];
            let ends = mode.end.as_ref().is_some_and(|end| {
                let re = mode.ending.get_or_init(|| js::regex(&format!("(?<![\\s\\S])(?:{end})"), &self.grammar.flags));
                re.find(&self.code[found.start()..]).is_some()
            });
            if ends && mode.on_end.is_none_or(|call| self.allows(call, index, found)) {
                let mut level = level;
                while level > 0 && self.grammar.modes[self.stack[level]].ends_parent {
                    level -= 1;
                }
                return Some(level);
            }
            if !mode.ends_with_parent {
                return None;
            }
        }
        None
    }

    fn end(&mut self, found: &Match) -> Option<usize> {
        let text = &self.code[found.range()];
        let level = self.ending(found)?;
        let (ended, origin) = (&self.grammar.modes[self.stack[level]], self.mode());
        match &origin.end_scope {
            Some(Scope::Whole(scope)) => {
                self.flush();
                // Without the language's own name for it, as highlight.js has it.
                open_into(&mut self.html, scope);
                escape_into(&mut self.html, text);
                self.html.push_str("</span>");
            }
            Some(Scope::Parts { at, names }) => {
                self.flush();
                self.parts(at, names, found);
            }
            None if origin.skip => self.buffer.push_str(text),
            None => {
                if !(origin.return_end || origin.exclude_end) {
                    self.buffer.push_str(text);
                }
                self.flush();
                if origin.exclude_end {
                    text.clone_into(&mut self.buffer);
                }
            }
        }
        while self.stack.len() > level {
            let Some(top) = self.stack.pop().map(|index| &self.grammar.modes[index]) else { break };
            if top.scope.is_some() {
                self.leave();
            }
            if !top.skip && top.sub.is_none() {
                self.relevance += top.relevance;
            }
        }
        if let Some(next) = ended.starts {
            self.start(next, found);
        }
        Some(if origin.return_end { 0 } else { text.len() })
    }

    /// The callbacks: false has the match ignored.
    fn allows(&mut self, call: Call, index: usize, found: &Match) -> bool {
        let code = self.code;
        let (before, after) = (&code[..found.start()], &code[found.end()..]);
        let caught = |group| js::group(code, found, group).unwrap_or("");
        let keep = |text: &str| CAUGHT.with_borrow_mut(|all| all.insert((self.index, index), text.to_owned()));
        let kept = || CAUGHT.with_borrow(|all| all.get(&(self.index, index)).cloned().unwrap_or_default());
        match call {
            Call::Keep | Call::KeepLength => {
                keep(caught(1));
                true
            }
            Call::KeepEither => {
                keep(if caught(1).is_empty() { caught(2) } else { caught(1) });
                true
            }
            Call::Same => kept() == caught(1),
            Call::AsLong => caught(1).len() >= kept().len(),
            Call::AfterSpace => before.chars().next_back().is_none_or(js::is_space),
            Call::AtStart => before.is_empty(),
            Call::BareValue => {
                let mut next = after.chars();
                !before.ends_with(|char: char| char.is_ascii_alphanumeric() || char == '_' || char == '.')
                    && !(next.next() == Some('.') && next.next().is_some_and(|char| char.is_ascii_digit()))
            }
            Call::NodeStart => {
                let from = before.char_indices().rev().take(128).last().map_or(before.len(), |(at, _)| at);
                let line = before[from..].rsplit('\n').next().unwrap_or("");
                js::re!(r"(?:^[ \t]*|[-?:][ \t]+|[[{,][ \t]*|(?:^|\s)!\S*[ \t]+)$").find(line).is_some()
            }
            Call::KeyLimit => {
                let room = 1025usize.saturating_sub(found.range().len() - 1);
                let run = before.chars().rev().take(room).take_while(|char| char.is_ascii_alphanumeric() || "_*@ :()./-".contains(*char)).count();
                run < room
            }
            Call::Tag => {
                if after.starts_with(['<', ',', '[']) {
                    return false;
                }
                if after.starts_with('>') && !after.contains(&format!("</{}", &code[found.range()][1..])) {
                    return false;
                }
                js::re!(r"^(?:\s*=|\s+extends\s+)").find(after).is_none()
            }
            Call::LinkReference => self.link(0, 2, found.start()),
            Call::LinkAbsolute => self.link(1, 2, found.start()),
            Call::LinkRelative => self.link(2, 2, found.start()),
            Call::LinkAny => self.link(3, 1, found.start()),
        }
    }

    /// Whether the rest of the line holds a whole link of a kind.
    fn link(&mut self, kind: usize, least: usize, at: usize) -> bool {
        if self.links.is_none_or(|(start, end, _)| at < start || at >= end) {
            let rest = &self.code[at..];
            let end = rest.find(['\n', '\r', '\u{2028}', '\u{2029}']).map_or(self.code.len(), |end| at + end);
            let (mut last, mut pending) = ([-1; 4], [-1; 4]);
            for (i, byte) in self.code.as_bytes()[at..end].iter().enumerate() {
                let (place, next) = (at + i, &self.code.as_bytes()[at + i + 1..]);
                if *byte == b']' {
                    last[0] = pending[0];
                    if next.first() == Some(&b'[') {
                        pending[0] = place as i64;
                    }
                    if next.first() != Some(&b'(') {
                        continue;
                    }
                    pending[3] = place as i64;
                    if js::re!(r"^(?:(?:data|javascript|mailto):|[A-Za-z][A-Za-z0-9+.-]*:\/\/)").find(&self.code[place + 2..]).is_some() {
                        pending[1] = place as i64;
                    }
                    if next.get(1).is_some_and(|byte| b"./?&#".contains(byte)) {
                        pending[2] = place as i64;
                    }
                } else if *byte == b')' {
                    last[1..].copy_from_slice(&pending[1..]);
                }
            }
            self.links = Some((at, end, last));
        }
        self.links.is_some_and(|(.., last)| last[kind] >= (at + least) as i64)
    }
}
