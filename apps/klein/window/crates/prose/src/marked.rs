//! marked 15 (GFM) with Klein's formulas and Codex's visualizations: the same tokens from the same expressions
//! (`data/marked.json`, from `tools/rules.mjs`).

use crate::js::{self, group, is_space, re, trim, trim_end};
use regress::Regex;
use std::{
    collections::HashMap,
    sync::{LazyLock, OnceLock},
};

pub(crate) type Links = HashMap<String, (String, Option<String>)>;

#[derive(Clone, Debug)]
pub(crate) struct Token {
    pub kind: Kind,
    pub raw: String,
    pub text: String,
    /// What is inside, as a place in `Lexed::lists`.
    pub inside: Option<usize>,
}

#[derive(Clone, Debug)]
pub(crate) enum Kind {
    Space,
    Code { lang: Option<String> },
    Heading(u8),
    Hr,
    Quote,
    List { start: Option<u32>, loose: bool, items: Vec<Item> },
    Html { block: bool },
    Def { tag: String, href: String, title: Option<String> },
    Table { align: Vec<Option<&'static str>>, head: Vec<usize>, rows: Vec<Vec<usize>> },
    Paragraph,
    /// Whether it is HTML already.
    Text { raw: bool },
    Escape,
    Link { href: String, title: Option<String> },
    Image { href: String, title: Option<String> },
    Strong,
    Em,
    Codespan,
    Br,
    Del,
    Math { display: bool },
    Viz(Viz),
}

#[derive(Clone, Debug)]
pub(crate) struct Item {
    /// Some for a task: whether it is done.
    pub task: Option<bool>,
    pub inside: usize,
    text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Viz {
    pub path: String,
    pub title: Option<String>,
    pub wide: bool,
}

#[derive(Default)]
pub(crate) struct Lexed {
    pub tokens: Vec<Token>,
    pub lists: Vec<Vec<Token>>,
    pub links: Links,
}

struct Rule {
    source: String,
    flags: String,
    compiled: OnceLock<Regex>,
}
static RULES: LazyLock<HashMap<String, Rule>> = LazyLock::new(|| {
    let all: HashMap<String, (String, String)> = serde_json::from_str(include_str!("data/marked.json")).expect("the rules are ours");
    (all.into_iter())
        .map(|(name, (source, flags))| {
            // Bound to the start as a whole, so that no later place is tried. An emphasis may end anywhere.
            let source = if source.starts_with('^') && !name.contains("RDelim") { format!("^(?:{source})") } else { source };
            (name, Rule { source, flags, compiled: OnceLock::new() })
        })
        .collect()
});
/// A rule of marked, looked up once.
macro_rules! rule {
    ($name:expr) => {{
        static RE: LazyLock<&'static Regex> = LazyLock::new(|| {
            let rule = &RULES[$name];
            rule.compiled.get_or_init(|| js::regex(&rule.source, &rule.flags))
        });
        &**RE
    }};
}

fn token(kind: Kind, raw: &str, text: &str) -> Token {
    Token { kind, raw: raw.to_owned(), text: text.to_owned(), inside: None }
}

/// `text.replace(anyPunctuation, "$1")`
fn unescape(text: &str) -> String {
    js::replace_all(text, rule!("inline.anyPunctuation"), |found, out| out.push_str(group(text, found, 1).unwrap_or("")))
}

fn spaces(text: &str) -> String {
    js::replace_all(text, re!(r"\s+"), |_, out| out.push(' '))
}

/// What comes after at most `most` spaces.
fn dedented(line: &str, most: usize) -> Option<&str> {
    let rest = line.trim_start_matches(' ');
    (line.len() - rest.len() <= most).then_some(rest)
}
fn is_rule(line: &str, most: usize) -> bool {
    dedented(line, most).is_some_and(|rest| ['-', '_', '*'].iter().any(|mark| rest.starts_with(*mark) && rest.chars().all(|char| char == *mark || char == ' ') && rest.matches(*mark).count() >= 3))
}
fn bullet(rest: &str) -> Option<usize> {
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    match rest.as_bytes().get(digits) {
        Some(b'*' | b'+' | b'-') if digits == 0 => Some(1),
        Some(b'.' | b')') if (1..=9).contains(&digits) => Some(digits + 1),
        _ => None,
    }
}
fn first_line(text: &str) -> &str {
    text.split('\n').next().unwrap_or("")
}
/// `text.slice(from)`, which in TypeScript may also start past the end.
fn after(text: &str, from: usize) -> &str {
    let mut from = from.min(text.len());
    while !text.is_char_boundary(from) {
        from += 1;
    }
    &text[from..]
}
fn cut(text: &str, by: usize) -> &str {
    after(text, by)
}

fn cells(row: &str, count: Option<usize>) -> Vec<String> {
    // A bar after an odd number of backslashes is a letter.
    let (mut cells, mut cell, mut slashes) = (Vec::new(), String::new(), 0);
    for char in row.chars() {
        if char == '|' && slashes % 2 == 0 {
            cells.push(std::mem::take(&mut cell));
        } else {
            cell.push(char);
        }
        slashes = if char == '\\' { slashes + 1 } else { 0 };
    }
    cells.push(cell);
    if trim(&cells[0]).is_empty() {
        cells.remove(0);
    }
    if cells.last().is_some_and(|cell| trim(cell).is_empty()) {
        cells.pop();
    }
    if let Some(count) = count {
        cells.resize(count, String::new());
    }
    cells.iter().map(|cell| trim(cell).replace("\\|", "|")).collect()
}

/// Where the bracket that was open before the text closes: Err(true) when more are open than closed.
fn closing(text: &str) -> Result<usize, bool> {
    if !text.contains(')') {
        return Err(false);
    }
    let (mut level, mut escaped) = (0, false);
    for (at, char) in text.char_indices() {
        match char {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '(' => level += 1,
            ')' if level == 0 => return Ok(at),
            ')' => level -= 1,
            _ => {}
        }
    }
    Err(level > 0)
}

const VIZ: &str = "\u{e200}visualize\u{e202}";

fn viz(json: &str) -> Option<Viz> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let path = value.get("path")?.as_str().filter(|path| !path.is_empty())?.to_owned();
    let title = value.get("title").and_then(|title| title.as_str()).map(trim).filter(|title| !title.is_empty()).map(str::to_owned);
    Some(Viz { path, title, wide: value.get("mode").and_then(|mode| mode.as_str()) == Some("wide") })
}

/// Klein's own blocks, before marked's.
fn own_block(src: &str) -> Option<Token> {
    let start = dedented(src, 3)?;
    if start.starts_with("$$") || start.starts_with("\\[") {
        let math = re!(r"^ {0,3}(?:\$\$((?:(?!\n[ \t]*\n)[\s\S])+?)\$\$|\\\[((?:(?!\n[ \t]*\n)[\s\S])+?)\\\])[ \t]*(?:\n+|$)");
        let found = math.find(src)?;
        let tex = trim(group(src, &found, 1).or_else(|| group(src, &found, 2))?);
        return (!tex.is_empty()).then(|| token(Kind::Math { display: true }, &src[found.range()], tex));
    }
    if start.starts_with(VIZ) {
        let found = re!("^ {0,3}\u{e200}visualize\u{e202}(\\{[^\\n]*?\\})\u{e201}[ \\t]*(?:\\n+|$)").find(src)?;
        return Some(token(Kind::Viz(viz(group(src, &found, 1)?)?), &src[found.range()], ""));
    }
    None
}
fn own_block_start(src: &str) -> Option<usize> {
    let math = (src.contains("$$") || src.contains("\\[")).then(|| re!(r"^ {0,3}(?:\$\$|\\\[)", "m").find(src).map(|found| found.start())).flatten();
    let viz = src.contains(VIZ).then(|| re!("^ {0,3}\u{e200}visualize\u{e202}", "m").find(src).map(|found| found.start())).flatten();
    [math, viz].into_iter().flatten().min()
}

fn own_inline(src: &str) -> Option<Token> {
    if src.starts_with(['$', '\\']) {
        let math = re!(
            r"^(?:\\\(((?:(?!\n[ \t]*\n)[\s\S])+?)\\\)|\\\[((?:(?!\n[ \t]*\n)[\s\S])+?)\\\]|\$\$((?:(?!\n[ \t]*\n)[^$])+?)\$\$|\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d))"
        );
        let found = math.find(src)?;
        let display = found.group(2).is_some() || found.group(3).is_some();
        let tex = trim((1..=4).find_map(|index| group(src, &found, index)).unwrap_or(""));
        return (!tex.is_empty()).then(|| token(Kind::Math { display }, &src[found.range()], tex));
    }
    if src.starts_with(VIZ) {
        let found = re!("^\u{e200}visualize\u{e202}(\\{[^\\n]*?\\})\u{e201}").find(src)?;
        return Some(token(Kind::Viz(viz(group(src, &found, 1)?)?), &src[found.range()], ""));
    }
    None
}
fn own_inline_start(src: &str) -> Option<usize> {
    let bytes = src.as_bytes();
    let math = (bytes.iter().enumerate()).position(|(at, byte)| *byte == b'$' || *byte == b'\\' && matches!(bytes.get(at + 1), Some(b'$' | b'(' | b'[')));
    [math, src.find(VIZ)].into_iter().flatten().min()
}

struct Lexer {
    lists: Vec<Vec<Token>>,
    links: Links,
    /// Inline texts still to be read, once all links are known.
    queue: Vec<(String, usize)>,
    in_link: bool,
    in_raw: bool,
    top: bool,
}

pub(crate) fn lex(text: &str) -> Lexed {
    let text = if text.contains('\r') { text.replace("\r\n", "\n").replace('\r', "\n") } else { text.to_owned() };
    let mut lexer = Lexer { lists: vec![Vec::new()], links: Links::new(), queue: Vec::new(), in_link: false, in_raw: false, top: true };
    lexer.blocks(&text, 0, false);
    for (text, list) in std::mem::take(&mut lexer.queue) {
        let tokens = lexer.inline(&text);
        lexer.lists[list].extend(tokens);
    }
    Lexed { tokens: std::mem::take(&mut lexer.lists[0]), lists: lexer.lists, links: lexer.links }
}

impl Lexer {
    fn later(&mut self, text: &str) -> usize {
        self.lists.push(Vec::new());
        self.queue.push((text.to_owned(), self.lists.len() - 1));
        self.lists.len() - 1
    }

    fn blocks(&mut self, text: &str, list: usize, mut clipped: bool) {
        let mut src = text;
        while !src.is_empty() {
            if let Some(token) = own_block(src) {
                src = cut(src, token.raw.len());
                self.lists[list].push(token);
                continue;
            }
            if let Some(found) = rule!("block.newline").find(src)
                && !found.range().is_empty()
            {
                let raw = &src[found.range()];
                src = cut(src, raw.len());
                match self.lists[list].last_mut() {
                    // One that ends the line before belongs to it.
                    Some(last) if raw.len() == 1 => last.raw.push('\n'),
                    _ => self.lists[list].push(token(Kind::Space, raw, "")),
                }
                continue;
            }
            if let Some(found) = rule!("block.code").find(src) {
                let raw = &src[found.range()];
                let text = js::replace_all(raw, re!(r"^(?: {1,4}| {0,3}\t)", "m"), |_, _| {});
                let text = text.trim_end_matches('\n');
                src = cut(src, raw.len());
                // It cannot interrupt a paragraph.
                if !self.goes_on(list, raw, text) {
                    self.lists[list].push(token(Kind::Code { lang: None }, raw, text));
                }
                continue;
            }
            let found = self.fences(src).or_else(|| self.heading(src)).or_else(|| {
                let found = rule!("block.hr").find(src)?;
                Some(token(Kind::Hr, src[found.range()].trim_end_matches('\n'), ""))
            });
            if let Some(token) = found.or_else(|| self.quote(src)).or_else(|| self.list(src)).or_else(|| {
                let found = rule!("block.html").find(src)?;
                Some(token(Kind::Html { block: true }, &src[found.range()], &src[found.range()]))
            }) {
                src = cut(src, token.raw.len());
                self.lists[list].push(token);
                continue;
            }
            if let Some(Token { kind: Kind::Def { tag, href, title }, raw, .. }) = def(src) {
                src = cut(src, raw.len());
                if !self.goes_on(list, &raw, &raw) {
                    self.links.entry(tag).or_insert((href, title));
                }
                continue;
            }
            if let Some(token) = self.table(src).or_else(|| self.underlined(src)) {
                src = cut(src, token.raw.len());
                self.lists[list].push(token);
                continue;
            }
            let first = src.chars().next().map_or(0, char::len_utf8);
            let clip = own_block_start(&src[first..]).map_or(src, |at| &src[..first + at]);
            if self.top
                && let Some(found) = rule!("block.paragraph").find(clip)
            {
                let (raw, text) = (&clip[found.range()], group(clip, &found, 1).unwrap_or(""));
                let text = text.strip_suffix('\n').unwrap_or(text);
                let joins = clipped && matches!(self.lists[list].last(), Some(Token { kind: Kind::Paragraph, .. }));
                if !(joins && self.goes_on(list, raw, text)) {
                    let inside = self.later(text);
                    self.lists[list].push(Token { inside: Some(inside), ..token(Kind::Paragraph, raw, text) });
                }
                clipped = clip.len() != src.len();
                src = cut(src, raw.len());
                continue;
            }
            let raw = first_line(src);
            src = cut(src, raw.len());
            if matches!(self.lists[list].last(), Some(Token { kind: Kind::Text { .. }, .. })) {
                self.goes_on(list, raw, raw);
            } else {
                let inside = self.later(raw);
                self.lists[list].push(Token { inside: Some(inside), ..token(Kind::Text { raw: false }, raw, raw) });
            }
        }
        self.top = true;
    }

    /// Puts more lines onto the paragraph or text that comes last, if one does.
    fn goes_on(&mut self, list: usize, raw: &str, text: &str) -> bool {
        let Some(last) = self.lists[list].last_mut().filter(|last| matches!(last.kind, Kind::Paragraph | Kind::Text { .. })) else { return false };
        last.raw.push('\n');
        last.raw.push_str(raw);
        last.text.push('\n');
        last.text.push_str(text);
        if let Some((text, _)) = self.queue.last_mut() {
            last.text.clone_into(text);
        }
        true
    }

    fn fences(&self, src: &str) -> Option<Token> {
        dedented(src, 3).filter(|rest| rest.starts_with("```") || rest.starts_with("~~~"))?;
        let found = rule!("block.fences").find(src)?;
        let (raw, lang, text) = (&src[found.range()], group(src, &found, 2).unwrap_or(""), group(src, &found, 3).unwrap_or(""));
        let indent = re!(r"^(\s+)(?:```)").find(raw).and_then(|found| found.group(1)).map_or(0, |range| range.len());
        let text = match indent {
            0 => text.to_owned(),
            _ => text.split('\n').map(|line| if line.len() - line.trim_start_matches(is_space).len() >= indent { after(line, indent) } else { line }).collect::<Vec<_>>().join("\n"),
        };
        Some(token(Kind::Code { lang: (!lang.is_empty()).then(|| unescape(trim(lang))) }, raw, &text))
    }

    fn heading(&mut self, src: &str) -> Option<Token> {
        dedented(src, 3).filter(|rest| rest.starts_with('#'))?;
        let found = rule!("block.heading").find(src)?;
        let mut text = trim(group(src, &found, 2).unwrap_or(""));
        if text.ends_with('#') {
            let rest = text.trim_end_matches('#');
            if rest.is_empty() || rest.ends_with(' ') {
                text = trim(rest);
            }
        }
        let depth = group(src, &found, 1).unwrap_or("").len() as u8;
        Some(Token { inside: Some(self.later(text)), ..token(Kind::Heading(depth), &src[found.range()], text) })
    }

    fn underlined(&mut self, src: &str) -> Option<Token> {
        let found = rule!("block.lheading").find(src)?;
        let text = group(src, &found, 1).unwrap_or("");
        let depth = if group(src, &found, 2).unwrap_or("").starts_with('=') { 1 } else { 2 };
        Some(Token { inside: Some(self.later(text)), ..token(Kind::Heading(depth), &src[found.range()], text) })
    }

    fn quote(&mut self, src: &str) -> Option<Token> {
        dedented(src, 3).filter(|rest| rest.starts_with('>'))?;
        let found = rule!("block.blockquote").find(src)?;
        let mut lines: Vec<String> = src[found.range()].trim_end_matches('\n').split('\n').map(str::to_owned).collect();
        let (mut raw, mut text) = (String::new(), String::new());
        self.lists.push(Vec::new());
        let list = self.lists.len() - 1;
        let join = |all: &mut String, more: &str| {
            if !all.is_empty() {
                all.push('\n');
            }
            all.push_str(more);
        };
        while !lines.is_empty() {
            let quoted = |line: &String| dedented(line, 3).is_some_and(|rest| rest.starts_with('>'));
            let start = lines.iter().position(quoted).unwrap_or(lines.len());
            let end = start + lines[start..].iter().take_while(|line| quoted(line)).count();
            let rest = lines.split_off(end);
            let now = lines.join("\n");
            lines = rest;
            // A line that would underline the one before gets four spaces, so that it is none.
            let inner = js::replace_all(&now, re!(r"\n {0,3}((?:=+|-+) *)(?=\n|$)"), |found, out| {
                out.push_str("\n    ");
                out.push_str(group(&now, found, 1).unwrap_or(""));
            });
            let inner = js::replace_all(&inner, re!(r"^ {0,3}>[ \t]?", "m"), |_, _| {});
            join(&mut raw, &now);
            join(&mut text, &inner);
            let top = std::mem::replace(&mut self.top, true);
            self.blocks(&inner, list, true);
            self.top = top;
            if lines.is_empty() {
                break;
            }
            // The lines after go on with the quote or list the quote ends with.
            let Some(last) = self.lists[list].last().cloned() else { continue };
            match last.kind {
                Kind::Code { .. } => break,
                Kind::Quote => {
                    let Some(new) = self.quote(&format!("{}\n{}", last.raw, lines.join("\n"))) else { break };
                    raw.truncate(raw.len().saturating_sub(last.raw.len()));
                    raw.push_str(&new.raw);
                    text.truncate(text.len().saturating_sub(last.text.len()));
                    text.push_str(&new.text);
                    *self.lists[list].last_mut()? = new;
                    break;
                }
                Kind::List { .. } => {
                    let whole = format!("{}\n{}", last.raw, lines.join("\n"));
                    let Some(new) = self.list(&whole) else { break };
                    raw.truncate(raw.len().saturating_sub(last.raw.len()));
                    raw.push_str(&new.raw);
                    text.truncate(text.len().saturating_sub(last.raw.len()));
                    text.push_str(&new.raw);
                    lines = cut(&whole, new.raw.len()).split('\n').map(str::to_owned).collect();
                    *self.lists[list].last_mut()? = new;
                }
                _ => {}
            }
        }
        Some(Token { inside: Some(list), ..token(Kind::Quote, &raw, &text) })
    }

    fn list(&mut self, text: &str) -> Option<Token> {
        let rest = dedented(text, 3)?;
        bullet(rest)?;
        let found = rule!("block.list").find(text)?;
        let mark = trim(group(text, &found, 1).unwrap_or(""));
        let (ordered, kind) = (mark.len() > 1, mark.chars().next_back()?);
        let start = ordered.then(|| mark[..mark.len() - 1].parse().unwrap_or(0));
        let (mut src, mut whole, mut items) = (text, String::new(), Vec::<Item>::new());
        let (mut loose, mut blank_end) = (false, false);
        while !src.is_empty() {
            let Some(rest) = dedented(src, 3) else { break };
            let Some(length) = bullet(rest).filter(|length| rest[..*length].ends_with(kind) && (*length > 1) == ordered) else { break };
            let head = src.len() - rest.len() + length;
            let line = first_line(&src[head..]);
            if !line.is_empty() && !line.starts_with([' ', '\t']) || rule!("block.hr").find(src).is_some() {
                break;
            }
            let own = &src[head..(head + line.len() + 1).min(src.len())];
            let mut raw = src[..head + own.len()].to_owned();
            src = cut(src, raw.len());
            let tabs = line.len() - line.trim_start_matches('\t').len();
            let mut line = format!("{}{}", " ".repeat(3 * tabs), &line[tabs..]);
            let mut next = first_line(src);
            let mut blank = trim(&line).is_empty();
            let (indent, mut contents);
            if blank {
                (indent, contents) = (head + 1, String::new());
            } else {
                let first = own.find(|char| char != ' ').unwrap_or(0);
                // More than four spaces are code inside.
                let first = if first > 4 { 1 } else { first };
                (indent, contents) = (first + head, after(&line, first).to_owned());
            }
            let mut early = false;
            if blank && next.chars().all(|char| char == ' ' || char == '\t') {
                raw.push_str(next);
                raw.push('\n');
                src = cut(src, next.len() + 1);
                early = true;
            }
            let most = (indent - 1).min(3);
            let fence = |line: &str| dedented(line, most).is_some_and(|rest| rest.starts_with("```") || rest.starts_with("~~~"));
            let heading = |line: &str| dedented(line, most).is_some_and(|rest| rest.starts_with('#'));
            while !early && !src.is_empty() {
                next = first_line(src);
                let bare = next.replace('\t', "    ");
                let bulleted = |rest: &str| bullet(rest).is_some_and(|length| matches!(rest.as_bytes().get(length), None | Some(b' ' | b'\t')));
                if fence(next) || heading(next) || is_rule(next, most) {
                    break;
                }
                if dedented(next, most).is_some_and(|rest| bulleted(rest) || rest.starts_with('<') && re!(r"^<(?:[a-z].*>|!--)", "i").find(rest).is_some()) {
                    break;
                }
                let empty = trim(next).is_empty();
                if empty || bare.find(|char| char != ' ').is_some_and(|at| at >= indent) {
                    contents.push('\n');
                    contents.push_str(after(&bare, indent));
                } else {
                    if blank || line.replace('\t', "    ").find(|char| char != ' ').is_some_and(|at| at >= 4) || fence(&line) || heading(&line) || is_rule(&line, most) {
                        break;
                    }
                    contents.push('\n');
                    contents.push_str(next);
                }
                blank |= empty;
                raw.push_str(next);
                raw.push('\n');
                src = cut(src, next.len() + 1);
                line = after(&bare, indent).to_owned();
            }
            if !loose {
                if blank_end {
                    loose = true;
                } else if re!(r"\n[ \t]*\n[ \t]*$").find(&raw).is_some() {
                    blank_end = true;
                }
            }
            let mut task = None;
            if let Some(rest) = ["[ ] ", "[x] ", "[X] "].iter().find_map(|mark| contents.strip_prefix(mark)) {
                task = Some(!contents.starts_with("[ ]"));
                contents = rest.trim_start_matches(' ').to_owned();
            }
            whole.push_str(&raw);
            items.push(Item { task, inside: 0, text: contents });
        }
        let last = items.last_mut()?;
        last.text.truncate(trim_end(&last.text).len());
        whole.truncate(trim_end(&whole).len());
        for item in &mut items {
            self.top = false;
            self.lists.push(Vec::new());
            item.inside = self.lists.len() - 1;
            self.blocks(&item.text, item.inside, false);
            loose |= self.lists[item.inside].iter().any(|token| matches!(token.kind, Kind::Space) && token.raw.matches('\n').count() > 1);
        }
        Some(token(Kind::List { start, loose, items }, &whole, ""))
    }

    fn table(&mut self, src: &str) -> Option<Token> {
        let (_, below) = src.split_once('\n')?;
        if !first_line(below).contains(['|', ':', '-']) {
            return None;
        }
        let found = rule!("block.table").find(src)?;
        let (head, line, body) = (group(src, &found, 1)?, group(src, &found, 2)?, group(src, &found, 3).unwrap_or(""));
        if !line.contains([':', '|']) {
            return None;
        }
        let head = cells(head, None);
        let line = line.trim_end_matches(' ');
        let line = line.strip_prefix('|').unwrap_or(line);
        let line = line.strip_suffix('|').unwrap_or(line);
        let align: Vec<_> = (line.split('|'))
            .map(|mark| match (trim(mark).starts_with(':'), trim(mark).ends_with(':')) {
                (true, true) => Some("center"),
                (false, true) => Some("right"),
                (true, false) => Some("left"),
                _ => None,
            })
            .collect();
        if head.len() != align.len() {
            return None;
        }
        let body = re!(r"\n[ \t]*$").find(body).map_or(body, |found| &body[..found.start()]);
        let rows = if trim(body).is_empty() { Vec::new() } else { body.split('\n').map(|row| cells(row, Some(head.len()))).collect() };
        let head = head.iter().map(|cell| self.later(cell)).collect();
        let rows = rows.iter().map(|row| row.iter().map(|cell| self.later(cell)).collect()).collect();
        Some(token(Kind::Table { align, head, rows }, &src[found.range()], ""))
    }

    fn inline(&mut self, text: &str) -> Vec<Token> {
        // The text with what is no emphasis covered up; every byte stays in its place.
        let mut masked = text.to_owned();
        let cover = |masked: &mut String, re: &Regex, with: &dyn Fn(&str) -> Option<String>| {
            let covered = js::replace_all(masked, re, |found, out| {
                let text = &masked[found.range()];
                out.push_str(&with(text).unwrap_or_else(|| text.to_owned()));
            });
            *masked = covered;
        };
        let boxed = |text: &str| Some(format!("[{}]", "a".repeat(text.len() - 2)));
        if !self.links.is_empty() {
            let links = &self.links;
            cover(&mut masked, rule!("inline.reflinkSearch"), &|text| {
                let name = &text[text.rfind('[').map_or(0, |at| at + 1)..text.len() - 1];
                links.contains_key(name).then(|| boxed(text)).flatten()
            });
        }
        if masked.contains('\\') {
            cover(&mut masked, rule!("inline.anyPunctuation"), &|text| Some("+".repeat(text.len())));
        }
        cover(&mut masked, rule!("inline.blockSkip"), &boxed);

        let (mut src, mut tokens) = (text, Vec::<Token>::new());
        // The letter before, for emphasis: none after anything but text.
        let mut before: Option<char> = None;
        while let Some(first) = src.chars().next() {
            let previous = before.take();
            if let Some(token) = own_inline(src).or_else(|| self.marked(src, &masked[masked.len() - src.len()..], first, previous)) {
                src = cut(src, token.raw.len());
                match tokens.last_mut() {
                    Some(last) if matches!((&last.kind, &token.kind), (Kind::Text { .. }, Kind::Text { .. })) => {
                        last.raw.push_str(&token.raw);
                        last.text.push_str(&token.text);
                    }
                    _ => tokens.push(token),
                }
                continue;
            }
            let clip = own_inline_start(&src[first.len_utf8()..]).map_or(src, |at| &src[..first.len_utf8() + at]);
            let Some(found) = rule!("inline.text").find(clip) else { break };
            let raw = &clip[found.range()];
            src = cut(src, raw.len());
            before = match raw.chars().next_back() {
                Some('_') => previous,
                // Half of such a letter is what TypeScript sees, and that is neither a letter nor a mark.
                Some(char) if char.len_utf16() > 1 => Some('\u{e000}'),
                char => char,
            };
            match tokens.last_mut() {
                Some(last) if matches!(last.kind, Kind::Text { .. }) => {
                    last.raw.push_str(raw);
                    last.text.push_str(raw);
                }
                _ => tokens.push(token(Kind::Text { raw: self.in_raw }, raw, raw)),
            }
        }
        tokens
    }

    /// Everything inline but plain text.
    fn marked(&mut self, src: &str, masked: &str, first: char, before: Option<char>) -> Option<Token> {
        match first {
            '\\' => {
                if let Some(found) = rule!("inline.escape").find(src) {
                    return Some(token(Kind::Escape, &src[found.range()], group(src, &found, 1).unwrap_or("")));
                }
            }
            '<' => {
                if let Some(found) = rule!("inline.tag").find(src) {
                    let text = &src[found.range()];
                    let lower = text.to_ascii_lowercase();
                    self.in_link = if self.in_link { !lower.starts_with("</a>") } else { lower.starts_with("<a ") };
                    let raw = |text: &str| re!(r"^(?:pre|code|kbd|script)(\s|>)").find(text).is_some();
                    self.in_raw = if self.in_raw { !lower.strip_prefix("</").is_some_and(raw) } else { lower.strip_prefix('<').is_some_and(raw) };
                    return Some(token(Kind::Html { block: false }, text, text));
                }
            }
            '!' | '[' => {
                if let Some(token) = self.link(src).or_else(|| self.reference(src)) {
                    return Some(token);
                }
            }
            '*' | '_' => {
                if let Some(token) = self.emphasis(src, masked, before) {
                    return Some(token);
                }
            }
            '`' => {
                if let Some(found) = rule!("inline.code").find(src) {
                    let text = group(src, &found, 2).unwrap_or("").replace('\n', " ");
                    let padded = text.starts_with(' ') && text.ends_with(' ') && text.contains(|char| char != ' ');
                    return Some(token(Kind::Codespan, &src[found.range()], if padded { &text[1..text.len() - 1] } else { &text }));
                }
            }
            _ => {}
        }
        if let ' ' | '\\' = first
            && let Some(found) = rule!("inline.br").find(src)
        {
            return Some(token(Kind::Br, &src[found.range()], ""));
        }
        if first == '~'
            && let Some(found) = rule!("inline.del").find(src)
        {
            let text = group(src, &found, 2).unwrap_or("");
            return Some(self.holding(Kind::Del, &src[found.range()], text));
        }
        if first == '<'
            && let Some(found) = rule!("inline.autolink").find(src)
        {
            let text = group(src, &found, 1).unwrap_or("");
            let href = if found.group(2).is_some() { format!("mailto:{text}") } else { text.to_owned() };
            return Some(self.plain_link(&src[found.range()], text, href));
        }
        if !self.in_link
            && (first.is_ascii_alphanumeric() || "._+-".contains(first))
            && let Some(found) = rule!("inline.url").find(src)
        {
            let mut text = src[found.range()].to_owned();
            if found.group(2).is_some() {
                return Some(self.plain_link(&text, &text, format!("mailto:{text}")));
            }
            loop {
                let shorter = rule!("inline._backpedal").find(&text).map_or("", |found| &text[found.range()]).to_owned();
                if shorter == text {
                    break;
                }
                text = shorter;
            }
            let href = if group(src, &found, 1) == Some("www.") { format!("http://{text}") } else { text.clone() };
            return Some(self.plain_link(&text, &text, href));
        }
        None
    }

    fn holding(&mut self, kind: Kind, raw: &str, text: &str) -> Token {
        let inside = self.inline(text);
        self.lists.push(inside);
        Token { inside: Some(self.lists.len() - 1), ..token(kind, raw, text) }
    }

    fn plain_link(&mut self, raw: &str, text: &str, href: String) -> Token {
        self.lists.push(vec![token(Kind::Text { raw: false }, text, text)]);
        Token { inside: Some(self.lists.len() - 1), ..token(Kind::Link { href, title: None }, raw, text) }
    }

    fn link_to(&mut self, raw: &str, label: &str, href: String, title: Option<String>) -> Token {
        let text = js::replace_all(label, re!(r"\\([\[\]])"), |found, out| out.push_str(group(label, found, 1).unwrap_or("")));
        let title = title.filter(|title| !title.is_empty());
        self.in_link = true;
        let token = self.holding(if raw.starts_with('!') { Kind::Image { href, title } } else { Kind::Link { href, title } }, raw, &text);
        self.in_link = false;
        token
    }

    fn link(&mut self, src: &str) -> Option<Token> {
        let found = rule!("inline.link").find(src)?;
        let (mut raw, label) = (&src[found.range()], group(src, &found, 1).unwrap_or(""));
        let (mut href, mut title) = (group(src, &found, 2).unwrap_or(""), group(src, &found, 3).unwrap_or(""));
        let url = trim(href);
        if url.starts_with('<') {
            let inner = url.strip_suffix('>')?;
            if (inner.len() - inner.trim_end_matches('\\').len()) % 2 == 1 {
                return None;
            }
        } else {
            match closing(href) {
                Err(true) => return None,
                Err(false) => {}
                Ok(at) => {
                    let length = if raw.starts_with('!') { 5 } else { 4 } + label.len() + at;
                    (href, raw, title) = (&href[..at], trim(raw.get(..length).unwrap_or(raw)), "");
                }
            }
        }
        let title = title.get(1..title.len().max(2) - 1).unwrap_or("");
        let href = trim(href);
        let href = if href.starts_with('<') { &href[1..href.len() - 1] } else { href };
        Some(self.link_to(raw, label, unescape(href), Some(unescape(title))))
    }

    fn reference(&mut self, src: &str) -> Option<Token> {
        let found = rule!("inline.reflink").find(src).or_else(|| rule!("inline.nolink").find(src))?;
        let label = group(src, &found, 1).unwrap_or("");
        let name = spaces(group(src, &found, 2).filter(|name| !name.is_empty()).unwrap_or(label)).to_lowercase();
        let Some((href, title)) = self.links.get(&name).cloned() else {
            return Some(token(Kind::Text { raw: false }, &src[..1], &src[..1]));
        };
        Some(self.link_to(&src[found.range()], label, href, title))
    }

    fn emphasis(&mut self, src: &str, masked: &str, before: Option<char>) -> Option<Token> {
        let found = rule!("inline.emStrongLDelim").find(src)?;
        if found.group(3).is_some() && before.is_some_and(|char| re!(r"[\p{L}\p{N}]", "u").find(char.encode_utf8(&mut [0; 4])).is_some()) {
            return None;
        }
        let next = found.group(1).is_some() || found.group(2).is_some();
        if next && before.is_some_and(|char| rule!("inline.punctuation").find(char.encode_utf8(&mut [0; 4])).is_none()) {
            return None;
        }
        let left = src[found.range()].chars().count() as i32 - 1;
        let (mut open, mut middle) = (left, 0);
        let ends = if src.starts_with('*') { rule!("inline.emStrongRDelimAst") } else { rule!("inline.emStrongRDelimUnd") };
        let rest = &masked[left as usize..];
        for end in ends.find_iter(rest) {
            let Some(mut right) = (1..=6).find_map(|index| group(rest, &end, index).filter(|marks| !marks.is_empty())).map(|marks| marks.len() as i32) else { continue };
            if end.group(3).is_some() || end.group(4).is_some() {
                open += right;
                continue;
            }
            if (end.group(5).is_some() || end.group(6).is_some()) && left % 3 != 0 && (left + right) % 3 == 0 {
                middle += right;
                continue;
            }
            open -= right;
            if open > 0 {
                continue;
            }
            right = right.min(right + open + middle);
            let first = rest[end.range()].chars().next().map_or(0, char::len_utf8);
            let raw = src.get(..left as usize + end.start() + first + right as usize)?;
            let (kind, marks) = if left.min(right) % 2 != 0 { (Kind::Em, 1) } else { (Kind::Strong, 2) };
            let text = raw.get(marks..raw.len() - marks)?.to_owned();
            return Some(self.holding(kind, raw, &text));
        }
        None
    }
}

fn def(src: &str) -> Option<Token> {
    dedented(src, 3).filter(|rest| rest.starts_with('['))?;
    let found = rule!("block.def").find(src)?;
    let tag = spaces(&group(src, &found, 1)?.to_lowercase());
    let href = group(src, &found, 2).unwrap_or("");
    let href = href.strip_prefix('<').and_then(|href| href.strip_suffix('>')).unwrap_or(href);
    let title = group(src, &found, 3).map(|title| unescape(&title[1..title.len() - 1]));
    Some(token(Kind::Def { tag, href: unescape(href), title }, &src[found.range()], ""))
}
