//! A reply's Markdown as HTML, one string per top-level block: `markdown.ts`, answer for answer.
//!
//! What a block holds is read back into elements by `view`. A formula is an empty `<span class="math" data-tex>`, and a
//! code block's head has its language only: those are drawn from there.

use crate::{
    highlight,
    js::{self, group, re, trim},
    marked::{self, Kind, Lexed, Links, Token, Viz},
};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    hash::Hash,
    rc::Rc,
};

/// The HTML of a block. The same pointer as before means the same block.
pub type Html = Rc<str>;

/// Past this, guessing a fence's language costs more than it's worth.
const AUTO_DETECT_LIMIT: usize = 4_000;
const MAX_CACHED_CODE: usize = 64_000;
const MAX_CACHED_TEXT: usize = 128_000;
/// Code of a reply still being written is coloured line by line past this.
const INCREMENTAL_MIN: usize = 400;

/// Keeps what was asked for last.
struct Lru<K, V> {
    map: HashMap<K, (V, u64)>,
    max: usize,
    now: u64,
}
impl<K: Hash + Eq + Clone, V: Clone> Lru<K, V> {
    fn new(max: usize) -> Self {
        Self { map: HashMap::new(), max, now: 0 }
    }
    fn get(&mut self, key: &K) -> Option<V> {
        self.now += 1;
        let (value, used) = self.map.get_mut(key)?;
        *used = self.now;
        Some(value.clone())
    }
    fn set(&mut self, key: K, value: V) {
        if self.map.len() >= self.max && !self.map.contains_key(&key) {
            let oldest = self.map.iter().min_by_key(|(_, (_, used))| *used).map(|(key, _)| key.clone());
            oldest.and_then(|key| self.map.remove(&key));
        }
        self.now += 1;
        self.map.insert(key, (value, self.now));
    }
}

thread_local! {
    static HIGHLIGHTED: RefCell<Lru<(String, String), Html>> = RefCell::new(Lru::new(512));
    static GUESSED: RefCell<Lru<String, (Html, String)>> = RefCell::new(Lru::new(256));
    static SETTLED: RefCell<Lru<String, Vec<Html>>> = RefCell::new(Lru::new(256));
}

pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    escape_into(&mut out, text);
    out
}
fn escape_into(out: &mut String, text: &str) {
    for char in text.chars() {
        match char {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(char),
        }
    }
}
/// marked's own, which leaves the entities a text already has.
fn escape_marked(text: &str) -> String {
    js::replace_all(text, re!(r#"[<>"']|&(?!(#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)"#), |found, out| escape_into(out, &text[found.range()]))
}

/// Raw HTML an agent writes is about HTML, not for us to run: only these formatting tags come through (attributes dropped),
/// and anything else shows as the text it is.
const KEPT: [&str; 22] = [
    "b", "blockquote", "br", "code", "del", "details", "em", "hr", "i", "ins", "kbd", "mark", "p", "s", "small", "strike", "strong", "sub", "summary", "sup", "u", "wbr",
];

pub fn tame_html(html: &str) -> String {
    if !html.contains('<') {
        return html.to_owned();
    }
    let bare = js::replace_all(html, re!(r"<!--[\s\S]*?-->"), |_, _| {});
    js::replace_all(&bare, re!(r"<(\/?)([a-zA-Z][\w-]*)(?:[\s/][^<>]*)?>|<"), |found, out| {
        let name = group(&bare, found, 2).map(str::to_lowercase);
        match name.filter(|name| KEPT.contains(&name.as_str())) {
            Some(name) => {
                out.push('<');
                out.push_str(group(&bare, found, 1).unwrap_or(""));
                out.push_str(&name);
                out.push('>');
            }
            None => escape_into(out, &bare[found.range()]),
        }
    })
}

fn decode_uri(text: &str) -> Option<String> {
    let (mut bytes, mut from) = (Vec::with_capacity(text.len()), text.as_bytes());
    while let Some((first, rest)) = from.split_first() {
        from = rest;
        if *first == b'%' {
            let digits = rest.get(..2).filter(|digits| digits.iter().all(u8::is_ascii_hexdigit))?;
            bytes.push(u8::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()?);
            from = &rest[2..];
        } else {
            bytes.push(*first);
        }
    }
    String::from_utf8(bytes).ok()
}

/// The file a link in a reply points at, as `path` or `path:line`, or None when it is a web link. Agents link files as
/// `/abs/file.ts#L42`, `src/file.ts`, `file:///abs/file.ts` or `file.ts:42`.
pub fn link_target(href: &str) -> Option<String> {
    if is_web(href) {
        return None;
    }
    let drive = |path: &str| re!(r"^[a-z]:[\\/]", "i").find(path).is_some();
    let mut path = href.to_owned();
    if let Some(found) = re!(r"^file:(?:\/\/(?:localhost)?)?", "i").find(href) {
        path = href[found.end()..].to_owned();
    } else if re!(r"^[a-z][a-z\d+.-]*:(?!\d)", "i").find(href).is_some() && !drive(href) {
        // A Windows drive ("C:/x") reads like a scheme; anything else that does isn't a file.
        return None;
    }
    let mut line = String::new();
    if let Some((file, anchor)) = path.split_once('#') {
        if let Some(found) = re!(r"^L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$", "i").find(anchor) {
            line = format!(":{}", group(anchor, &found, 1).unwrap_or(""));
            if let Some(column) = group(anchor, &found, 2) {
                line.push(':');
                line.push_str(column);
            }
        }
        // A PDF's page is for the document pane, which opens there.
        if let Some(found) = re!(r"^page=(\d+)$", "i").find(anchor)
            && file.to_lowercase().ends_with(".pdf")
        {
            line = format!("#page={}", group(anchor, &found, 1).unwrap_or(""));
        }
        path = file.to_owned();
    }
    if let Some(found) = re!(r"\?.*$").find(&path) {
        path.truncate(found.start());
    }
    // A stray % in a path: keep it as written.
    path = decode_uri(&path).unwrap_or(path);
    // `file:///C:/x` leaves a slash before the drive.
    if path.strip_prefix('/').is_some_and(drive) {
        path.remove(0);
    }
    (!path.is_empty()).then(|| path + &line)
}

/// Whether the browser opens it; everything else is a path in the project.
pub fn is_web(href: &str) -> bool {
    re!("^(?:https?|mailto):", "i").find(href).is_some()
}

/// The frame URL of a fragment Codex wrote, wherever it wrote it.
fn viz_url(path: &str) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = "klein-viz://codex/".to_owned();
    for chunk in path.as_bytes().chunks(3) {
        let bits = (0..3).fold(0u32, |bits, i| bits << 8 | u32::from(chunk.get(i).copied().unwrap_or(0)));
        out.extend((0..=chunk.len()).map(|i| LETTERS[(bits >> (18 - 6 * i) & 63) as usize] as char));
    }
    out
}

fn viz_slot(Viz { path, title, wide }: &Viz) -> String {
    let title = escape_html(title.as_deref().unwrap_or("Visualization"));
    format!("<span class=\"viz-slot\" data-viz-src=\"{}\" data-viz-title=\"{title}\"{}></span>", escape_html(&viz_url(path)), if *wide { " data-viz-wide=\"true\"" } else { "" })
}

/// Codex's desktop app cites a file as `:codex-file-citation{path="…"}` and marks footnotes with `:codex-annotation{…}`,
/// for its own UI to draw. Here a citation is a link to the file and a marker is dropped.
pub fn without_codex_directives(text: &str) -> String {
    if !text.contains(":codex-") {
        return text.to_owned();
    }
    let text = js::replace_all(text, re!(r"[ \t]*:codex-annotation\{[^}\n]*\}"), |_, _| {});
    js::replace_all(&text, re!(r":codex-file-citation\{([^}\n]*)\}"), |found, out| {
        let attributes = group(&text, found, 1).unwrap_or("");
        let Some(path) = re!(r#"\bpath=(?:"((?:[^"\\]|\\.)*)"|([^\s"}]+))"#).find(attributes) else { return out.push_str(&text[found.range()]) };
        let file = match group(attributes, &path, 1) {
            Some(quoted) => js::replace_all(quoted, re!(r"\\(.)"), |found, out| out.push_str(group(quoted, found, 1).unwrap_or(""))),
            None => group(attributes, &path, 2).unwrap_or("").to_owned(),
        };
        let name = file.split(['\\', '/']).rfind(|part| !part.is_empty()).unwrap_or(&file);
        out.push('[');
        for char in name.chars() {
            if "[]\\".contains(char) {
                out.push('\\');
            }
            out.push(char);
        }
        out.push_str(&format!("](<{file}>)"));
    })
}

/// A reply's last code block while it is written: the lines that are done keep their colours.
#[derive(Clone)]
struct StreamCode {
    language: String,
    text: String,
    html: String,
    /// The line being written, as it was last coloured.
    line: Option<(String, String)>,
}

#[derive(Default)]
struct Live {
    code: Option<StreamCode>,
    used: bool,
}

fn coloured(language: &str, text: &str) -> String {
    highlight::highlight(language, text).map_or_else(|| escape_html(text), |found| found.html)
}

fn with_line(line: &str, state: &mut StreamCode) -> String {
    state.line = None;
    if line.is_empty() {
        return state.html.clone();
    }
    let html = coloured(&state.language, line);
    if !line.contains("//") {
        // A comment to the end of the line closes at the line break.
        state.line = Some((line.to_owned(), html.clone()));
    }
    state.html.clone() + &html
}

fn code_html(text: &str, language: &str, live: Option<&mut Live>) -> Html {
    let key = (language.to_owned(), text.to_owned());
    if let Some(html) = HIGHLIGHTED.with_borrow_mut(|cache| cache.get(&key)) {
        return html;
    }
    if let Some(live) = live.filter(|_| utf16(text) >= INCREMENTAL_MIN) {
        if let Some(state) = live.code.as_mut().filter(|state| state.language == language && text.starts_with(&state.text)) {
            live.used = true;
            let tail = &text[state.text.len()..];
            if tail.is_empty() {
                return state.html.as_str().into();
            }
            if let Some(end) = tail.rfind('\n') {
                let (done, rest) = tail.split_at(end + 1);
                let html = match state.line.take() {
                    Some((line, html)) if done[..end] == line => html + "\n",
                    _ => coloured(language, done),
                };
                state.text.push_str(done);
                state.html.push_str(&html);
                return with_line(rest, state).into();
            }
            state.line = None;
            return (state.html.clone() + &coloured(language, tail)).into();
        }
        if let Some(end) = text.rfind('\n') {
            let (done, rest) = text.split_at(end + 1);
            let mut state = StreamCode { language: language.to_owned(), text: done.to_owned(), html: coloured(language, done), line: None };
            let html = with_line(rest, &mut state);
            *live = Live { code: Some(state), used: true };
            return html.into();
        }
    }
    let html: Html = coloured(language, text).into();
    if text.len() <= MAX_CACHED_CODE {
        HIGHLIGHTED.with_borrow_mut(|cache| cache.set(key, html.clone()));
    }
    html
}

/// The limits count as TypeScript does.
fn utf16(text: &str) -> usize {
    if text.is_ascii() { text.len() } else { text.encode_utf16().count() }
}

/// `live` while a reply is written: guessing the language of a fence without one waits for the end.
fn code_block(text: &str, lang: &str, live: Option<&mut Live>) -> String {
    let language = trim(lang).split(js::is_space).next().unwrap_or("").to_lowercase();
    let mut label = language.clone();
    let html = if !language.is_empty() && highlight::known(&language) {
        code_html(text, &language, live)
    } else if language.is_empty() && live.is_none() && utf16(text) < AUTO_DETECT_LIMIT {
        let cached = GUESSED.with_borrow_mut(|cache| cache.get(&text.to_owned()));
        let (html, guessed) = cached.unwrap_or_else(|| {
            let guess = highlight::highlight_auto(text);
            let found = if guess.relevance >= 5.0 { (guess.html.into(), guess.language.unwrap_or_default()) } else { (escape_html(text).into(), String::new()) };
            GUESSED.with_borrow_mut(|cache| cache.set(text.to_owned(), found.clone()));
            found
        });
        label = guessed;
        html
    } else {
        escape_html(text).into()
    };
    let label = if label.is_empty() { "text" } else { &label };
    format!("<div class=\"code-block\"><div class=\"code-head\"><span class=\"code-lang\">{}</span></div><pre><code class=\"hljs\">{html}</code></pre></div>", escape_html(label))
}

/// Like `marked.parser`.
fn parse(lexed: &Lexed, live: &mut Option<&mut Live>, tokens: &[Token], top: bool, out: &mut String) {
    let mut tokens = tokens.iter().peekable();
    while let Some(token) = tokens.next() {
        let inside = token.inside.map_or(&[][..], |list| &lexed.lists[list]);
        match &token.kind {
            Kind::Hr => out.push_str("<hr>\n"),
            Kind::Heading(depth) => {
                out.push_str(&format!("<h{depth}>"));
                inline(lexed, inside, out);
                out.push_str(&format!("</h{depth}>\n"));
            }
            Kind::Code { lang } => out.push_str(&code_block(&token.text, lang.as_deref().unwrap_or(""), live.as_deref_mut())),
            Kind::Table { align, head, rows } => {
                let row = |cells: &[usize], tag: &str, out: &mut String| {
                    out.push_str("<tr>\n");
                    for (cell, align) in cells.iter().zip(align) {
                        out.push_str(&align.map_or_else(|| format!("<{tag}>"), |align| format!("<{tag} align=\"{align}\">")));
                        inline(lexed, &lexed.lists[*cell], out);
                        out.push_str(&format!("</{tag}>\n"));
                    }
                    out.push_str("</tr>\n");
                };
                out.push_str("<table>\n<thead>\n");
                row(head, "th", out);
                out.push_str("</thead>\n");
                if !rows.is_empty() {
                    out.push_str("<tbody>");
                    rows.iter().for_each(|cells| row(cells, "td", out));
                    out.push_str("</tbody>");
                }
                out.push_str("</table>\n");
            }
            Kind::Quote => {
                out.push_str("<blockquote>\n");
                parse(lexed, live, inside, true, out);
                out.push_str("</blockquote>\n");
            }
            Kind::List { start, loose, items } => {
                let tag = if start.is_some() { "ol" } else { "ul" };
                match start.filter(|start| *start != 1) {
                    Some(start) => out.push_str(&format!("<ol start=\"{start}\">\n")),
                    None => out.push_str(&format!("<{tag}>\n")),
                }
                for item in items {
                    out.push_str("<li>");
                    let mut inside = lexed.lists[item.inside].as_slice();
                    let first;
                    if let Some(done) = item.task {
                        let check = if done { "<input checked=\"\" disabled=\"\" type=\"checkbox\"> " } else { "<input disabled=\"\" type=\"checkbox\"> " };
                        match inside.first() {
                            _ if !loose => out.push_str(check),
                            Some(Token { kind: Kind::Paragraph, inside: Some(list), .. }) => {
                                // Into the paragraph, when it starts with words; else marked has it nowhere.
                                out.push_str("<p>");
                                let words = lexed.lists[*list].as_slice();
                                if let Some(text) = words.first().filter(|first| matches!(first.kind, Kind::Text { .. })) {
                                    out.push_str(check);
                                    out.push_str(&escape_marked(&text.text));
                                    inline(lexed, &words[1..], out);
                                } else {
                                    inline(lexed, words, out);
                                }
                                out.push_str("</p>\n");
                                inside = &inside[1..];
                            }
                            _ => {
                                // It joins the texts that follow.
                                first = std::iter::once(Token { kind: Kind::Text { raw: true }, raw: check.to_owned(), text: check.to_owned(), inside: None }).chain(inside.iter().cloned()).collect::<Vec<_>>();
                                inside = &first;
                            }
                        }
                    }
                    parse(lexed, live, inside, *loose, out);
                    out.push_str("</li>\n");
                }
                out.push_str(&format!("</{tag}>\n"));
            }
            Kind::Html { block } => html(&token.text, *block, out),
            Kind::Paragraph => {
                out.push_str("<p>");
                inline(lexed, inside, out);
                out.push_str("</p>\n");
            }
            Kind::Text { .. } => {
                if top {
                    out.push_str("<p>");
                }
                inline_one(lexed, token, out);
                while let Some(next) = tokens.next_if(|next| matches!(next.kind, Kind::Text { .. })) {
                    out.push('\n');
                    inline_one(lexed, next, out);
                }
                if top {
                    out.push_str("</p>\n");
                }
            }
            Kind::Math { .. } => {
                out.push_str("<p class=\"math-block\">");
                math(&token.text, true, out);
                out.push_str("</p>\n");
            }
            Kind::Viz(viz) => out.push_str(&format!("<div class=\"viz-block\">{}</div>\n", viz_slot(viz))),
            _ => {}
        }
    }
}

fn math(tex: &str, display: bool, out: &mut String) {
    out.push_str(&format!("<span class=\"math{}\" data-tex=\"{}\"></span>", if display { " math-display" } else { "" }, escape_html(tex)));
}

fn html(text: &str, block: bool, out: &mut String) {
    let tamed = tame_html(text);
    // A comment, say, leaves nothing to show and no gap either.
    if trim(&tamed).is_empty() {
        return;
    }
    // A raw block that came out as plain text still reads as a paragraph, line breaks and all.
    if block && re!(r"^\s*<\/?[a-z]").find(&tamed).is_none() {
        out.push_str(&format!("<p class=\"markdown-raw\">{}</p>\n", trim(&tamed)));
    } else {
        out.push_str(&tamed);
    }
}

fn inline(lexed: &Lexed, tokens: &[Token], out: &mut String) {
    for token in tokens {
        inline_one(lexed, token, out);
    }
}

fn inline_one(lexed: &Lexed, token: &Token, out: &mut String) {
    let inside = token.inside.map(|list| lexed.lists[list].as_slice());
    let tagged = |tag: &str, out: &mut String| {
        out.push_str(&format!("<{tag}>"));
        inline(lexed, inside.unwrap_or(&[]), out);
        out.push_str(&format!("</{tag}>"));
    };
    match &token.kind {
        Kind::Text { raw } => match inside {
            Some(inside) => inline(lexed, inside, out),
            None if *raw => out.push_str(&token.text),
            None => out.push_str(&escape_marked(&token.text)),
        },
        Kind::Escape => out.push_str(&escape_marked(&token.text)),
        Kind::Strong => tagged("strong", out),
        Kind::Em => tagged("em", out),
        Kind::Del => tagged("del", out),
        Kind::Br => out.push_str("<br>"),
        Kind::Html { block } => html(&token.text, *block, out),
        Kind::Codespan => {
            // A document named in inline code (`slides.pdf#page=3`) opens like a link to it.
            let document = re!(r#"^(?:~\/|\/|\.{1,2}\/|file:\/\/)?[^\s`'"<>|;&$]+\.(?:pdf(?:#page=\d+)?|html?)$"#, "i");
            let text = escape_html(&token.text);
            match Some(trim(&token.text)).filter(|text| document.find(text).is_some()).and_then(link_target) {
                Some(file) => {
                    let file = escape_html(&file);
                    out.push_str(&format!("<a href=\"#\" class=\"code-link\" data-file=\"{file}\" title=\"{file}\"><code>{text}</code></a>"));
                }
                None => out.push_str(&format!("<code>{text}</code>")),
            }
        }
        Kind::Link { href, title } => {
            let file = link_target(href);
            let tip = escape_html(title.as_deref().filter(|title| !title.is_empty()).or(file.as_deref()).unwrap_or(href));
            let mut label = String::new();
            inline(lexed, inside.unwrap_or(&[]), &mut label);
            // A document's code span inside a link's text is the link's text, not a link of its own.
            let label = js::replace_all(&label, re!(r##"<a href="#" class="code-link"[^>]*>(<code>[\s\S]*?<\/code>)<\/a>"##), |found, out| out.push_str(group(&label, found, 1).unwrap_or("")));
            match file {
                Some(file) => out.push_str(&format!("<a href=\"#\" data-file=\"{}\" title=\"{tip}\">{label}</a>", escape_html(&file))),
                None => out.push_str(&format!("<a href=\"{}\" title=\"{tip}\">{label}</a>", escape_html(href))),
            }
        }
        Kind::Image { href, title } => {
            let tip = escape_html(title.as_deref().filter(|title| !title.is_empty()).unwrap_or(href));
            let (source, text) = (escape_html(href), escape_html(if token.text.is_empty() { href } else { &token.text }));
            if href.get(..11).is_some_and(|start| start.eq_ignore_ascii_case("data:image/")) {
                out.push_str(&format!("<img src=\"{source}\" alt=\"{}\" title=\"{tip}\">", escape_html(&token.text)));
            } else {
                out.push_str(&format!("<a class=\"markdown-image-link\" href=\"{source}\" title=\"{tip}\">{text}</a>"));
            }
        }
        Kind::Math { display } => math(&token.text, *display, out),
        Kind::Viz(viz) => out.push_str(&viz_slot(viz)),
        _ => {}
    }
}

/// What a reply was read into, for when more of it arrives.
#[derive(Default)]
pub struct BlockCache {
    html: HashMap<String, Html>,
    /// The reference links (`[1]: url`) it was read with: one arriving later changes earlier blocks.
    links: Option<Links>,
    streaming: Option<bool>,
    stream: Option<Stream>,
}

/// The part of a streamed reply that cannot change any more.
struct Stream {
    prefix: String,
    blocks: Vec<Html>,
    frozen: HashSet<String>,
    /// The sources of the blocks after it.
    tail: Vec<String>,
    code: Option<StreamCode>,
    /// Blocks whose code was coloured line by line: once more as a whole at the end.
    incremental: HashSet<String>,
}

/// How many raw wrappers (`<details>`, `<blockquote>`) are open after a block.
fn open_after(open: usize, html: &str) -> usize {
    if !html.contains("details>") && !html.contains("blockquote>") {
        return open;
    }
    re!("<(\\/?)(?:details|blockquote)>").find_iter(html).fold(open, |open, found| if found.group(1).is_some_and(|slash| !slash.is_empty()) { open.saturating_sub(1) } else { open + 1 })
}

fn mergeable(token: &Token) -> bool {
    match token.kind {
        Kind::List { .. } => true,
        // Indented code goes on over blank lines; a fence is closed once a block follows it.
        Kind::Code { .. } => !token.raw.trim_start_matches(js::is_space).starts_with("```") && !token.raw.trim_start_matches(js::is_space).starts_with("~~~"),
        _ => false,
    }
}

/// How many of the tokens are final whatever is added to the text.
fn frozen_tokens(tokens: &[Token], open: &[usize]) -> usize {
    let solid = |end: usize| tokens[..end].iter().rposition(|token| !matches!(token.kind, Kind::Space));
    let Some(last) = solid(tokens.len()) else { return 0 };
    let mut limit = last;
    while let Some(before) = solid(limit) {
        if !mergeable(&tokens[before]) {
            // Only where no raw wrapper is open.
            return open[..limit].iter().rposition(|open| *open == 0).map_or(0, |at| at + 1);
        }
        limit = before;
    }
    0
}

/// Adds a block's HTML to the blocks: to the last one while that has a wrapper open.
fn add(blocks: &mut Vec<Html>, open: &mut usize, html: &Html) {
    if trim(html).is_empty() {
        return;
    }
    match blocks.last_mut().filter(|_| *open > 0) {
        Some(last) => *last = format!("{last}{html}").into(),
        None => blocks.push(html.clone()),
    }
    *open = open_after(*open, html);
}

/// A reply as one HTML string per top-level block, so that the blocks that didn't change while the text streams are kept.
/// A raw `<details>` and the Markdown up to its `</details>` make one block. The cache keeps only what the text still has.
pub fn markdown_blocks(text: &str, streaming: bool, cache: Option<&mut BlockCache>) -> Vec<Html> {
    let keep = !streaming && text.len() <= MAX_CACHED_TEXT;
    if keep
        && cache.as_ref().is_none_or(|cache| cache.html.is_empty())
        && let Some(blocks) = SETTLED.with_borrow_mut(|cache| cache.get(&text.to_owned()))
    {
        return blocks;
    }
    let mut own = BlockCache::default();
    let blocks = blocks_of(text, streaming, cache.unwrap_or(&mut own));
    if keep {
        SETTLED.with_borrow_mut(|cache| cache.set(text.to_owned(), blocks.clone()));
    }
    blocks
}

fn blocks_of(text: &str, streaming: bool, cache: &mut BlockCache) -> Vec<Html> {
    if cache.streaming.is_some_and(|before| before != streaming) {
        if streaming {
            cache.stream = None;
        } else {
            // Only fences without a language and code coloured line by line are read again.
            let mut stream = cache.stream.take();
            let mut whole = true;
            cache.html.retain(|raw, html| {
                let stale = html.contains("<span class=\"code-lang\">text</span>") || stream.as_ref().is_some_and(|stream| stream.incremental.contains(raw));
                whole &= !(stale && stream.as_ref().is_some_and(|stream| stream.frozen.contains(raw)));
                !stale
            });
            if let Some(stream) = &mut stream {
                stream.code = None;
                stream.incremental.clear();
            }
            cache.stream = stream.filter(|_| whole);
        }
    }
    cache.streaming = Some(streaming);

    let goes_on = cache.links.as_ref().is_some_and(HashMap::is_empty)
        && cache.stream.as_ref().is_some_and(|stream| text.strip_prefix(stream.prefix.as_str()).is_some_and(|tail| !tail.contains(":codex-")));
    if goes_on && let Some(mut stream) = cache.stream.take() {
        if let Some(blocks) = tail_of(&text[stream.prefix.len()..], streaming, cache, &mut stream) {
            cache.stream = Some(stream);
            return blocks;
        }
        // A reference link's definition arrived: all of it is read again.
    }

    let directives = text.contains(":codex-");
    let source = if directives { without_codex_directives(text) } else { text.to_owned() };
    let lexed = marked::lex(&source);
    if cache.links.as_ref() != Some(&lexed.links) {
        cache.html.clear();
        cache.links = Some(lexed.links.clone());
        cache.stream = None;
    }
    let mut stream = Stream { prefix: String::new(), blocks: Vec::new(), frozen: HashSet::new(), tail: Vec::new(), code: None, incremental: HashSet::new() };
    let before = std::mem::take(&mut cache.html);
    let blocks = read(&lexed, &source, streaming, &before, cache, &mut stream);
    cache.stream = (!directives && lexed.links.is_empty()).then_some(stream);
    blocks
}

/// The blocks when only the text after the frozen part is read; None when it defines a link.
fn tail_of(tail: &str, streaming: bool, cache: &mut BlockCache, stream: &mut Stream) -> Option<Vec<Html>> {
    // An open fence grows by a few letters at a time: no need to read all of it again to see that.
    if streaming
        && tail.starts_with("```")
        && !tail[3..].starts_with('`')
        && let Some((info, text)) = tail[3..].split_once('\n')
        && !info.contains('`')
        && !text.contains("```")
    {
        let mut live = Live { code: stream.code.take(), used: false };
        let html: Html = code_block(text, info, Some(&mut live)).into();
        stream.code = live.code;
        for raw in std::mem::replace(&mut stream.tail, vec![tail.to_owned()]) {
            if raw != tail && !stream.frozen.contains(&raw) {
                cache.html.remove(&raw);
                stream.incremental.remove(&raw);
            }
        }
        cache.html.insert(tail.to_owned(), html.clone());
        if live.used {
            stream.incremental.insert(tail.to_owned());
        }
        let mut blocks = stream.blocks.clone();
        blocks.push(html);
        return Some(blocks);
    }
    let lexed = marked::lex(tail);
    if !lexed.links.is_empty() {
        return None;
    }
    let old = std::mem::take(&mut stream.tail);
    let before = cache.html.clone();
    let blocks = read(&lexed, tail, streaming, &before, cache, stream);
    for raw in old {
        if !stream.frozen.contains(&raw) && !lexed.tokens.iter().any(|token| token.raw == raw) {
            cache.html.remove(&raw);
            stream.incremental.remove(&raw);
        }
    }
    Some(blocks)
}

/// Reads the tokens of `source`, which follows on the stream's frozen part, and freezes more of it.
fn read(lexed: &Lexed, source: &str, streaming: bool, before: &HashMap<String, Html>, cache: &mut BlockCache, stream: &mut Stream) -> Vec<Html> {
    let mut live = Live { code: stream.code.take(), used: false };
    let (mut blocks, mut open, mut opens, mut htmls) = (stream.blocks.clone(), 0, Vec::new(), Vec::new());
    for token in &lexed.tokens {
        if matches!(token.kind, Kind::Space) {
            opens.push(open);
            htmls.push(None);
            continue;
        }
        let html = cache.html.get(&token.raw).or_else(|| before.get(&token.raw)).cloned().unwrap_or_else(|| {
            live.used = false;
            let mut html = String::new();
            parse(lexed, &mut streaming.then_some(&mut live), std::slice::from_ref(token), true, &mut html);
            if live.used {
                stream.incremental.insert(token.raw.clone());
            }
            // A frame for the table to scroll inside: a table can't round its own corners.
            if matches!(token.kind, Kind::Table { .. }) { format!("<div class=\"table-wrap\">{html}</div>").into() } else { html.into() }
        });
        cache.html.insert(token.raw.clone(), html.clone());
        add(&mut blocks, &mut open, &html);
        opens.push(open);
        htmls.push(Some(html));
    }
    let end = frozen_tokens(&lexed.tokens, &opens);
    let (mut length, mut open) = (0, 0);
    for (token, html) in lexed.tokens.iter().zip(&htmls).take(end) {
        length += token.raw.len();
        if let Some(html) = html {
            stream.frozen.insert(token.raw.clone());
            add(&mut stream.blocks, &mut open, html);
        }
    }
    stream.prefix.push_str(source.get(..length).unwrap_or(source));
    // Once another block has started, the code before it is done.
    stream.code = live.code.filter(|_| length == 0);
    stream.tail = lexed.tokens[end..].iter().filter(|token| !matches!(token.kind, Kind::Space)).map(|token| token.raw.clone()).collect();
    blocks
}
