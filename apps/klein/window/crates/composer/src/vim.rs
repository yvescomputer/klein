//! Vim's keys for the field, over plain text: the part of them `@replit/codemirror-vim` gave the page that a message needs.
//! Knows nothing of elements. `field.rs` hands it keys and does what comes back.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ops::Range;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    #[default]
    Normal,
    Insert,
    Replace,
    Visual,
    /// Whole lines.
    Lines,
}

/// What a key comes to.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct Turn {
    /// One change, which one undo takes back.
    pub edit: Option<(Range<usize>, String)>,
    /// Undo when below 0, redo above.
    pub history: i32,
    /// Where the selection starts and where its cursor is. With nothing selected both are the same.
    pub select: Option<(usize, usize)>,
}

#[derive(Clone, Default, Debug)]
struct Register {
    text: String,
    lines: bool,
}

#[derive(Default)]
struct State {
    mode: Mode,
    /// Of a command that isn't complete.
    keys: Vec<String>,
    /// In the visual modes: both are on a character.
    anchor: usize,
    head: usize,
    /// The column Up and Down go back to on a longer line.
    column: Option<usize>,
    registers: HashMap<char, Register>,
    /// What `f` and its kin looked for last.
    sought: Option<(char, char)>,
    search: Option<(String, bool)>,
    marks: HashMap<char, usize>,
    /// The line under the text, while `:`, `/` or `?` is typed.
    line: Option<String>,
    /// The last change: its keys, and what was typed in the insert mode it went into.
    last: Vec<String>,
    typed: String,
    /// The text and cursor as insert mode began, how often it is to be written, and the keys that led there.
    began: Option<(String, usize, usize, Vec<String>)>,
    recording: Option<(char, Vec<String>)>,
    macros: HashMap<char, Vec<String>>,
    replaying: bool,
}

#[derive(Default)]
pub struct Vim(RefCell<State>);

/// Where a motion leads.
#[derive(Clone, Copy, Debug)]
struct Motion {
    to: usize,
    lines: bool,
    /// The character at the far end goes with it.
    inclusive: bool,
}

enum Parsed {
    Partial,
    Nothing,
    Done(Turn),
}

fn next(t: &str, at: usize) -> usize {
    t[at..].chars().next().map_or(at, |c| at + c.len_utf8())
}
fn prev(t: &str, at: usize) -> usize {
    t[..at].chars().next_back().map_or(0, |c| at - c.len_utf8())
}
fn line_start(t: &str, at: usize) -> usize {
    t[..at].rfind('\n').map_or(0, |i| i + 1)
}
fn line_end(t: &str, at: usize) -> usize {
    t[at..].find('\n').map_or(t.len(), |i| at + i)
}
fn first_word(t: &str, start: usize) -> usize {
    let end = line_end(t, start);
    t[start..end].find(|c: char| !c.is_whitespace()).map_or(end, |i| start + i)
}
fn char_at(t: &str, at: usize) -> Option<char> {
    t[at..].chars().next()
}
/// Of a word, of signs, or a space.
fn class(c: char, big: bool) -> u8 {
    if c.is_whitespace() { 0 } else if big || c.is_alphanumeric() || c == '_' { 1 } else { 2 }
}
/// The cursor of normal mode stays on a character of its line.
fn on_line(t: &str, at: usize) -> usize {
    let (start, end) = (line_start(t, at), line_end(t, at));
    if at >= end && end > start { prev(t, end) } else { at }
}

fn word_ahead(t: &str, mut at: usize, big: bool) -> usize {
    let Some(c) = char_at(t, at) else { return at };
    let own = class(c, big);
    while let Some(c) = char_at(t, at).filter(|c| own != 0 && class(*c, big) == own) {
        at += c.len_utf8();
    }
    while let Some(c) = char_at(t, at).filter(|c| c.is_whitespace()) {
        // An empty line counts as a word.
        if c == '\n' && at > 0 && t.as_bytes()[at - 1] == b'\n' {
            break;
        }
        at += c.len_utf8();
    }
    at
}
fn word_end(t: &str, at: usize, big: bool) -> usize {
    let mut at = next(t, at);
    while let Some(c) = char_at(t, at).filter(|c| c.is_whitespace()) {
        at += c.len_utf8();
    }
    let Some(own) = char_at(t, at).map(|c| class(c, big)) else { return prev(t, t.len()) };
    while char_at(t, next(t, at)).is_some_and(|c| class(c, big) == own) {
        at = next(t, at);
    }
    at
}
fn word_back(t: &str, mut at: usize, big: bool) -> usize {
    while let Some(c) = t[..at].chars().next_back().filter(|c| c.is_whitespace()) {
        at -= c.len_utf8();
        if c == '\n' && (at == 0 || t.as_bytes()[at - 1] == b'\n') {
            return at;
        }
    }
    let Some(own) = t[..at].chars().next_back().map(|c| class(c, big)) else { return at };
    while let Some(c) = t[..at].chars().next_back().filter(|c| class(*c, big) == own) {
        at -= c.len_utf8();
    }
    at
}
fn word_end_back(t: &str, mut at: usize, big: bool) -> usize {
    if let Some(own) = char_at(t, at).map(|c| class(c, big)).filter(|c| *c != 0) {
        while let Some(c) = t[..at].chars().next_back().filter(|c| class(*c, big) == own) {
            at -= c.len_utf8();
        }
    }
    while let Some(c) = t[..at].chars().next_back().filter(|c| c.is_whitespace()) {
        at -= c.len_utf8();
    }
    prev(t, at)
}
fn paragraph(t: &str, at: usize, down: bool) -> usize {
    let empty = |s: usize| line_end(t, s) == s;
    let mut s = line_start(t, at);
    let mut words = !empty(s);
    loop {
        if down {
            let end = line_end(t, s);
            if end == t.len() {
                return t.len();
            }
            s = end + 1;
        } else {
            if s == 0 {
                return 0;
            }
            s = line_start(t, s - 1);
        }
        if empty(s) && words {
            return s;
        }
        words |= !empty(s);
    }
}
fn matching(t: &str, at: usize) -> Option<usize> {
    const PAIRS: [(char, char); 3] = [('(', ')'), ('[', ']'), ('{', '}')];
    let end = line_end(t, at);
    let from = t[at..end].char_indices().find(|(_, c)| PAIRS.iter().any(|(a, b)| c == a || c == b)).map(|(i, _)| at + i)?;
    let c = char_at(t, from)?;
    let (open, close) = *PAIRS.iter().find(|(a, b)| c == *a || c == *b)?;
    let mut deep = 0;
    if c == open {
        for (i, x) in t[from..].char_indices() {
            deep += i32::from(x == open) - i32::from(x == close);
            if deep == 0 {
                return Some(from + i);
            }
        }
    } else {
        for (i, x) in t[..next(t, from)].char_indices().rev() {
            deep += i32::from(x == close) - i32::from(x == open);
            if deep == 0 {
                return Some(i);
            }
        }
    }
    None
}

/// The bytes of `iw`, `a"`, `i(` and the like.
fn object(t: &str, at: usize, around: bool, what: char) -> Option<(Range<usize>, bool)> {
    match what {
        'w' | 'W' => {
            let big = what == 'W';
            let (start, end) = (line_start(t, at), line_end(t, at));
            let own = class(char_at(t, at).filter(|_| at < end)?, big);
            let run = |mut a: usize, mut b: usize, own: u8| {
                while a > start && t[..a].chars().next_back().is_some_and(|c| class(c, big) == own) {
                    a = prev(t, a);
                }
                while b < end && char_at(t, b).is_some_and(|c| class(c, big) == own) {
                    b = next(t, b);
                }
                a..b
            };
            let mut r = run(at, at, own);
            if around {
                if own == 0 {
                    if let Some(c) = char_at(t, r.end).filter(|_| r.end < end) {
                        r.end = run(r.end, r.end, class(c, big)).end;
                    }
                } else {
                    let after = run(r.end, r.end, 0).end;
                    if after > r.end { r.end = after } else { r.start = run(r.start, r.start, 0).start }
                }
            }
            Some((r, false))
        }
        '"' | '\'' | '`' => {
            let (start, end) = (line_start(t, at), line_end(t, at));
            let all: Vec<usize> = t[start..end].char_indices().filter(|(_, c)| *c == what).map(|(i, _)| start + i).collect();
            let pair = all.chunks_exact(2).find(|p| at <= p[1])?;
            Some((if around { pair[0]..pair[1] + 1 } else { pair[0] + 1..pair[1] }, false))
        }
        '(' | ')' | 'b' | '[' | ']' | '{' | '}' | 'B' | '<' | '>' => {
            let (open, close) = match what {
                '(' | ')' | 'b' => ('(', ')'),
                '[' | ']' => ('[', ']'),
                '<' | '>' => ('<', '>'),
                _ => ('{', '}'),
            };
            let mut deep = 0;
            let here = if char_at(t, at) == Some(close) { at } else { next(t, at) };
            let from = t[..here].char_indices().rev().find(|(_, c)| {
                deep += i32::from(*c == open) - i32::from(*c == close);
                deep == 1
            })?.0;
            deep = 0;
            let to = from + t[from..].char_indices().find(|(_, c)| {
                deep += i32::from(*c == open) - i32::from(*c == close);
                deep == 0
            })?.0;
            Some((if around { from..to + 1 } else { from + 1..to }, false))
        }
        'p' => {
            let empty = |s: usize| t[s..line_end(t, s)].trim().is_empty();
            let mut a = line_start(t, at);
            let own = empty(a);
            let mut b = line_end(t, a);
            while a > 0 && empty(line_start(t, a - 1)) == own {
                a = line_start(t, a - 1);
            }
            while b < t.len() && empty(b + 1) == own {
                b = line_end(t, b + 1);
            }
            while around && b < t.len() && empty(b + 1) != own {
                b = line_end(t, b + 1);
            }
            Some((a..b, true))
        }
        _ => None,
    }
}

fn swap_case(c: char) -> String {
    if c.is_uppercase() { c.to_lowercase().collect() } else { c.to_uppercase().collect() }
}

/// What was written between two texts that are otherwise the same.
fn written(before: &str, now: &str) -> String {
    let same = |a: &mut dyn Iterator<Item = char>, b: &mut dyn Iterator<Item = char>| a.zip(b).take_while(|(x, y)| x == y).map(|(x, _)| x.len_utf8()).sum::<usize>();
    let head = same(&mut before.chars(), &mut now.chars());
    let tail = same(&mut before[head..].chars().rev(), &mut now[head..].chars().rev());
    now[head..now.len() - tail].to_owned()
}

/// Keeps quoted passages whole: a change that cuts into one takes all of it, and what is put into one goes after it.
fn whole(passages: &[Range<usize>], (range, text): (Range<usize>, String)) -> (Range<usize>, String) {
    let mut r = range.clone();
    for p in passages {
        if range.is_empty() {
            if range.start > p.start && range.start < p.end {
                return (p.end..p.end, text);
            }
        } else if range.start < p.end && range.end > p.start {
            r = r.start.min(p.start)..r.end.max(p.end);
        }
    }
    (r, text)
}
/// The cursor passes over a passage.
fn outside(passages: &[Range<usize>], was: usize, at: usize) -> usize {
    passages.iter().find(|p| at > p.start && at < p.end).map_or(at, |p| if at > was { p.end } else { p.start })
}

struct Here<'a> {
    t: &'a str,
    at: usize,
    passages: &'a [Range<usize>],
}

impl Vim {
    pub fn new() -> Vim {
        Vim::default()
    }
    pub fn mode(&self) -> Mode {
        self.0.borrow().mode
    }
    /// It writes: keys go to the field and the composer.
    pub fn inserts(&self) -> bool {
        matches!(self.mode(), Mode::Insert | Mode::Replace)
    }
    pub fn label(&self) -> &'static str {
        match self.mode() {
            Mode::Normal => "Normal",
            Mode::Insert => "Insert",
            Mode::Replace => "Replace",
            Mode::Visual | Mode::Lines => "Visual",
        }
    }
    /// What is typed after `:`, `/` or `?`.
    pub fn line(&self) -> Option<String> {
        self.0.borrow().line.clone()
    }
    /// Back to where it starts, as when the field is made.
    pub fn reset(&self) {
        let mut s = self.0.borrow_mut();
        (s.mode, s.line, s.began) = (Mode::Normal, None, None);
        s.keys.clear();
    }

    /// One key: a character, or a name such as `<Esc>`, `<C-r>`, `<Left>`. `selection` is where the field's starts and
    /// where its cursor is. None when it isn't Vim's.
    pub fn key(&self, key: &str, t: &str, selection: (usize, usize), passages: &[Range<usize>]) -> Option<Turn> {
        let s = &mut *self.0.borrow_mut();
        if let Some((_, keys)) = &mut s.recording && !s.replaying {
            keys.push(key.to_owned());
        }
        if s.line.is_some() {
            return Some(s.type_line(key, &Here { t, at: selection.1, passages }));
        }
        if matches!(s.mode, Mode::Insert | Mode::Replace) {
            return s.insert_key(key, t, selection.1);
        }
        // Selected with the pointer, or before Vim was there.
        if s.mode == Mode::Normal && selection.0 != selection.1 {
            s.mode = Mode::Visual;
            let (a, b) = (selection.0.min(selection.1), prev(t, selection.0.max(selection.1)));
            (s.anchor, s.head) = if selection.0 < selection.1 { (a, b) } else { (b, a) };
        }
        let at = if s.mode == Mode::Normal { selection.1 } else { s.head.min(t.len()) };
        let here = Here { t, at, passages };
        s.keys.push(key.to_owned());
        let keys = s.keys.clone();
        match s.run(&keys, &here) {
            Parsed::Partial => Some(Turn::default()),
            Parsed::Nothing => {
                s.keys.clear();
                Some(Turn::default())
            }
            Parsed::Done(turn) => {
                s.keys.clear();
                Some(turn)
            }
        }
    }
}

impl State {
    fn insert_key(&mut self, key: &str, t: &str, at: usize) -> Option<Turn> {
        match key {
            "<Esc>" | "<C-[>" | "<C-c>" => {
                let (before, _, times, keys) = self.began.take().unwrap_or((t.to_owned(), at, 1, vec![]));
                let typed = written(&before, t);
                self.mode = Mode::Normal;
                let mut edit = None;
                let mut end = at;
                if times > 1 && !typed.is_empty() {
                    let more = typed.repeat(times - 1);
                    end = at + more.len();
                    edit = Some((at..at, more));
                }
                if !keys.is_empty() && !self.replaying {
                    (self.last, self.typed) = (keys, typed);
                }
                let back = if edit.is_none() && end > line_start(t, end) { prev(t, end) } else if edit.is_some() { end - 1 } else { end };
                Some(Turn { edit, select: Some((back, back)), ..Turn::default() })
            }
            "<C-w>" => {
                let to = word_back(t, at, false).max(line_start(t, at));
                Some(Turn { edit: Some((to..at, String::new())), select: Some((to, to)), ..Turn::default() })
            }
            "<C-u>" => {
                let to = line_start(t, at);
                Some(Turn { edit: Some((to..at, String::new())), select: Some((to, to)), ..Turn::default() })
            }
            "<C-h>" => {
                let to = prev(t, at);
                Some(Turn { edit: Some((to..at, String::new())), select: Some((to, to)), ..Turn::default() })
            }
            // Writes over what is there.
            k if self.mode == Mode::Replace && k.chars().count() == 1 => {
                let to = if at < line_end(t, at) { next(t, at) } else { at };
                let end = at + k.len();
                Some(Turn { edit: Some((at..to, k.to_owned())), select: Some((end, end)), ..Turn::default() })
            }
            _ => None,
        }
    }

    fn type_line(&mut self, key: &str, h: &Here) -> Turn {
        let line = self.line.as_mut().expect("only called with one");
        match key {
            "<Esc>" | "<C-[>" | "<C-c>" => self.line = None,
            "<BS>" => {
                line.pop();
                if line.is_empty() {
                    self.line = None;
                }
            }
            "<C-u>" => line.truncate(1),
            "<CR>" => {
                let line = self.line.take().expect("just there");
                let (sign, rest) = line.split_at(1);
                if sign != ":" {
                    if !rest.is_empty() {
                        self.search = Some((rest.to_owned(), sign == "?"));
                    }
                    return self.search_again(h, false).map(|to| self.moved(h, to)).unwrap_or_default();
                }
                return self.command(rest.trim(), h);
            }
            k if k.chars().count() == 1 => line.push_str(k),
            _ => {}
        }
        Turn::default()
    }

    fn command(&mut self, line: &str, h: &Here) -> Turn {
        let t = h.t;
        let (lines, rest): (Range<usize>, &str) = if let Some(rest) = line.strip_prefix('%') {
            (0..t.len(), rest)
        } else if let Some(rest) = line.strip_prefix("'<,'>") {
            let (a, b) = (self.anchor.min(self.head).min(t.len()), self.anchor.max(self.head).min(t.len()));
            (line_start(t, a)..line_end(t, b), rest)
        } else if let Some((first, last, rest)) = addressed(t, h.at, line).filter(|a| !a.2.is_empty()) {
            (first..line_end(t, last.max(first)), rest)
        } else {
            (line_start(t, h.at)..line_end(t, h.at), line)
        };
        self.mode = Mode::Normal;
        if let Ok(n) = rest.parse::<usize>() {
            let to = nth_line(t, n);
            return self.moved(h, first_word(t, to));
        }
        if rest == "d" || rest == "delete" {
            return self.cut(h, lines, true, None);
        }
        let Some(rest) = rest.strip_prefix('s').filter(|r| r.starts_with(|c: char| !c.is_alphanumeric())) else { return Turn::default() };
        let by = rest.chars().next().expect("just seen");
        let mut parts = rest[by.len_utf8()..].split(by);
        let (find, with, flags) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
        if find.is_empty() {
            return Turn::default();
        }
        let many = flags.contains('g');
        let new: Vec<String> = t[lines.clone()].split('\n').map(|l| if many { l.replace(find, with) } else { l.replacen(find, with, 1) }).collect();
        let new = new.join("\n");
        if new == t[lines.clone()] {
            return Turn::default();
        }
        Turn { select: Some((lines.start, lines.start)), edit: Some((lines, new)), ..Turn::default() }
    }

    fn search_again(&self, h: &Here, turned: bool) -> Option<usize> {
        let (what, back) = self.search.clone()?;
        let exact = what.chars().any(char::is_uppercase);
        // Only where that leaves every letter as long as it was.
        let low = h.t.to_lowercase();
        let (t, what) = if exact || low.len() != h.t.len() { (h.t.to_owned(), what) } else { (low, what.to_lowercase()) };
        if back != turned {
            t[..h.at].rfind(&what).or_else(|| t.rfind(&what))
        } else {
            let from = next(&t, h.at);
            t[from..].find(&what).map(|i| from + i).or_else(|| t.find(&what))
        }
    }

    /// The cursor goes there, and the selection with it.
    fn moved(&mut self, h: &Here, to: usize) -> Turn {
        let to = outside(h.passages, h.at, to);
        if self.mode == Mode::Normal {
            let to = on_line(h.t, to);
            let to = outside(h.passages, to + 1, to);
            return Turn { select: Some((to, to)), ..Turn::default() };
        }
        self.head = to;
        Turn { select: Some(self.shown(h.t)), ..Turn::default() }
    }
    fn shown(&self, t: &str) -> (usize, usize) {
        let (a, b) = (self.anchor.min(t.len()), self.head.min(t.len()));
        match (self.mode, a <= b) {
            (Mode::Lines, true) => (line_start(t, a), line_end(t, b)),
            (Mode::Lines, false) => (line_end(t, a), line_start(t, b)),
            (_, true) => (a, next(t, b)),
            (_, false) => (next(t, a), b),
        }
    }

    fn keep(&mut self, register: Option<char>, text: String, lines: bool, yanked: bool) {
        let r = Register { text, lines };
        if let Some(name) = register.filter(|c| *c != '"' && *c != '_') {
            if name.is_ascii_uppercase() {
                let own = self.registers.entry(name.to_ascii_lowercase()).or_default();
                own.text.push_str(&r.text);
                own.lines |= lines;
            } else {
                self.registers.insert(name, r.clone());
            }
        }
        if register != Some('_') {
            if yanked {
                self.registers.insert('0', r.clone());
            }
            self.registers.insert('"', r);
        }
    }

    /// Deletes. Whole lines take one line break with them.
    fn cut(&mut self, h: &Here, r: Range<usize>, lines: bool, register: Option<char>) -> Turn {
        let t = h.t;
        let (r, _) = whole(h.passages, (r, String::new()));
        let mut kept = t[r.clone()].to_owned();
        let mut cut = r.clone();
        if lines {
            kept = kept.trim_end_matches('\n').to_owned() + "\n";
            if cut.end < t.len() {
                cut.end += 1;
            } else if cut.start > 0 {
                cut.start -= 1;
            }
        }
        self.keep(register, kept, lines, false);
        let now = format!("{}{}", &t[..cut.start], &t[cut.end..]);
        let at = if lines {
            first_word(&now, line_start(&now, r.start.min(now.len())))
        } else {
            on_line(&now, cut.start)
        };
        Turn { edit: Some((cut, String::new())), select: Some((at, at)), ..Turn::default() }
    }

    fn start_insert(&mut self, mode: Mode, h: &Here, edit: Option<(Range<usize>, String)>, at: usize, times: usize, keys: &[String]) -> Turn {
        let edit = edit.map(|e| whole(h.passages, e));
        let at = outside(h.passages, 0, at);
        self.mode = mode;
        let text = edit.as_ref().map_or_else(|| h.t.to_owned(), |(r, new)| format!("{}{new}{}", &h.t[..r.start], &h.t[r.end..]));
        let at = at.min(text.len());
        self.began = Some((text, at, times, keys.to_vec()));
        Turn { edit, select: Some((at, at)), ..Turn::default() }
    }

    fn changed(&mut self, keys: &[String]) {
        if !self.replaying {
            self.last = keys.to_vec();
            self.typed.clear();
        }
    }

    /// Where a motion leads, which `k` starts with. `n` is None without a count. `op`: an operator waits for it.
    fn motion(&mut self, k: &[String], h: &Here, n: Option<usize>, op: Option<char>) -> Option<Result<Motion, ()>> {
        let (t, at) = (h.t, h.at);
        let count = n.unwrap_or(1);
        let plain = |to| Some(Ok(Motion { to, lines: false, inclusive: false }));
        let upto = |to| Some(Ok(Motion { to, lines: false, inclusive: true }));
        let times = |f: &dyn Fn(usize) -> usize| {
            let mut to = at;
            for _ in 0..count.min(t.len() + 1) {
                let was = to;
                to = outside(h.passages, was, f(to));
                if to == was {
                    break;
                }
            }
            to
        };
        let first = k[0].as_str();
        if !matches!(first, "j" | "k" | "<Up>" | "<Down>") {
            self.column = None;
        }
        match first {
            "h" | "<Left>" | "<BS>" | "<C-h>" => plain(times(&|a| if a > line_start(t, a) { prev(t, a) } else { a })),
            "l" | "<Right>" | " " => plain(times(&|a| if a < line_end(t, a) { next(t, a) } else { a })),
            "0" | "<Home>" => plain(line_start(t, at)),
            "^" => plain(first_word(t, line_start(t, at))),
            "$" | "<End>" => {
                let mut end = line_end(t, at);
                for _ in 1..count {
                    if end < t.len() {
                        end = line_end(t, end + 1);
                    }
                }
                plain(end)
            }
            "j" | "k" | "<Up>" | "<Down>" | "+" | "-" | "<CR>" | "_" => {
                let down = matches!(first, "j" | "<Down>" | "+" | "<CR>");
                let column = self.column.unwrap_or_else(|| t[line_start(t, at)..at].chars().count());
                let mut start = line_start(t, at);
                for _ in 0..if first == "_" { count - 1 } else { count } {
                    if down || first == "_" {
                        let end = line_end(t, start);
                        if end == t.len() {
                            if start == line_start(t, at) && op.is_some() { return Some(Err(())) }
                            break;
                        }
                        start = end + 1;
                    } else if start > 0 {
                        start = line_start(t, start - 1);
                    } else {
                        break;
                    }
                }
                let to = if matches!(first, "j" | "k" | "<Up>" | "<Down>") {
                    self.column = Some(column);
                    t[start..line_end(t, start)].char_indices().nth(column).map_or(line_end(t, start), |(i, _)| start + i)
                } else {
                    first_word(t, start)
                };
                Some(Ok(Motion { to, lines: true, inclusive: false }))
            }
            "w" | "W" => {
                let big = first == "W";
                // `cw` leaves the space after the word, as `ce` does.
                if op == Some('c') && char_at(t, at).is_some_and(|c| !c.is_whitespace()) {
                    let own = class(char_at(t, at).expect("just seen"), big);
                    let mut to = at;
                    while char_at(t, next(t, to)).is_some_and(|c| class(c, big) == own) {
                        to = next(t, to);
                    }
                    for _ in 1..count {
                        to = word_end(t, to, big);
                    }
                    return upto(to);
                }
                let to = times(&|a| word_ahead(t, a, big));
                // The last word of a line doesn't take the next line with it.
                if op.is_some() && t[at..to].contains('\n') {
                    let end = at + t[at..to].trim_end().len();
                    if !t[at..end].contains('\n') {
                        return plain(end.max(line_end(t, at)));
                    }
                }
                plain(to)
            }
            "e" | "E" => upto(times(&|a| word_end(t, a, first == "E"))),
            "b" | "B" => plain(times(&|a| word_back(t, a, first == "B"))),
            "{" => plain(times(&|a| paragraph(t, a, false))),
            "}" => plain(times(&|a| paragraph(t, a, true))),
            "G" => Some(Ok(Motion { to: first_word(t, n.map_or(line_start(t, t.len()), |n| nth_line(t, n))), lines: true, inclusive: false })),
            "%" => matching(t, at).map_or(Some(Err(())), upto),
            "|" => {
                let start = line_start(t, at);
                plain(t[start..line_end(t, at)].char_indices().nth(count - 1).map_or(line_end(t, at), |(i, _)| start + i))
            }
            "n" | "N" => self.search_again(h, first == "N").map_or(Some(Err(())), plain),
            "*" | "#" => {
                let (r, _) = object(t, at, false, 'w')?;
                self.search = Some((t[r].to_owned(), first == "#"));
                self.search_again(h, false).map_or(Some(Err(())), plain)
            }
            "g" => match k.get(1)?.as_str() {
                "g" => Some(Ok(Motion { to: first_word(t, nth_line(t, count)), lines: true, inclusive: false })),
                "e" | "E" => upto(times(&|a| word_end_back(t, a, k[1] == "E"))),
                "_" => upto(line_start(t, at) + prev(t[line_start(t, at)..line_end(t, at)].trim_end(), t[line_start(t, at)..line_end(t, at)].trim_end().len())),
                "j" => self.motion(&["j".into()], h, n, op),
                "k" => self.motion(&["k".into()], h, n, op),
                _ => Some(Err(())),
            },
            "f" | "F" | "t" | "T" | ";" | "," => {
                let (how, c) = if matches!(first, ";" | ",") {
                    let Some((how, c)) = self.sought else { return Some(Err(())) };
                    let turned = if how.is_lowercase() { how.to_ascii_uppercase() } else { how.to_ascii_lowercase() };
                    (if first == "," { turned } else { how }, c)
                } else {
                    let key = k.get(1)?;
                    let c = if key == "<CR>" { '\n' } else { key.chars().next()? };
                    let how = first.chars().next()?;
                    self.sought = Some((how, c));
                    (how, c)
                };
                let (start, end) = (line_start(t, at), line_end(t, at));
                let again = matches!(first, ";" | ",");
                let mut to = at;
                for i in 0..count {
                    let found = if how.is_lowercase() {
                        let mut from = next(t, to).min(end);
                        // `t` again goes on from the character it stands before.
                        if how == 't' && again && i == 0 && char_at(t, from) == Some(c) { from = next(t, from).min(end) }
                        t[from..end].find(c).map(|i| from + i)
                    } else {
                        let mut until = to;
                        if how == 'T' && again && i == 0 && t[..until].ends_with(c) { until = prev(t, until) }
                        t[start..until.max(start)].rfind(c).map(|i| start + i)
                    };
                    match found {
                        Some(f) => to = f,
                        None => return Some(Err(())),
                    }
                }
                match how {
                    'f' => upto(to),
                    't' => upto(prev(t, to)),
                    'F' => plain(to),
                    _ => plain(next(t, to)),
                }
            }
            "'" | "`" => {
                let to = k.get(1)?.chars().next().and_then(|c| self.marks.get(&c).copied());
                to.map_or(Some(Err(())), |to| {
                    let to = super::state::floor(t, to);
                    Some(Ok(if first == "'" { Motion { to: first_word(t, line_start(t, to)), lines: true, inclusive: false } } else { Motion { to, lines: false, inclusive: false } }))
                })
            }
            _ => Some(Err(())),
        }
    }

    fn run(&mut self, keys: &[String], h: &Here) -> Parsed {
        let (mut i, mut register, mut count) = (0, None, None::<usize>);
        loop {
            match keys.get(i).map(String::as_str) {
                None => return Parsed::Partial,
                Some("\"") => {
                    let Some(name) = keys.get(i + 1) else { return Parsed::Partial };
                    register = name.chars().next();
                    i += 2;
                }
                Some(k) if k.len() == 1 && k.as_bytes()[0].is_ascii_digit() && (k != "0" || count.is_some()) => {
                    count = Some((count.unwrap_or(0) * 10 + usize::from(k.as_bytes()[0] - b'0')).min(10_000));
                    i += 1;
                }
                Some(_) => break,
            }
        }
        let k = &keys[i..];
        if self.mode == Mode::Normal { self.normal(keys, k, h, register, count) } else { self.visual(keys, k, h, register, count) }
    }

    fn paste(&mut self, keys: &[String], h: &Here, register: Option<char>, times: usize, after: bool, over: Option<Range<usize>>) -> Parsed {
        let Some(r) = self.registers.get(&register.map_or('"', |c| c.to_ascii_lowercase())).cloned().filter(|r| !r.text.is_empty()) else { return Parsed::Nothing };
        let t = h.t;
        self.changed(keys);
        let text = r.text.repeat(times);
        if let Some(over) = over {
            let old = t[over.clone()].to_owned();
            let text = if r.lines { format!("\n{text}") } else { text };
            self.keep(None, old, false, false);
            self.mode = Mode::Normal;
            let end = over.start + text.len();
            let at = prev(&text, text.len()) + over.start;
            return Parsed::Done(Turn { select: Some((at.min(end), at.min(end))), edit: Some(whole(h.passages, (over, text))), ..Turn::default() });
        }
        let (at, text, cursor) = if r.lines {
            let body = text.trim_end_matches('\n');
            if after {
                let end = line_end(t, h.at);
                (end, format!("\n{body}"), end + 1)
            } else {
                let start = line_start(t, h.at);
                (start, format!("{body}\n"), start)
            }
        } else {
            let at = if after && h.at < line_end(t, h.at) { next(t, h.at) } else { h.at };
            let last = prev(&text, text.len());
            (at, text, at + last)
        };
        let (range, text) = whole(h.passages, (at..at, text));
        let cursor = cursor + range.start - at;
        Parsed::Done(Turn { edit: Some((range, text)), select: Some((cursor, cursor)), ..Turn::default() })
    }

    fn replay(&mut self, keys: Vec<String>, typed: &str, h: &Here) -> Parsed {
        // Each key works on the text the one before it left; all of them make one change.
        let (mut t, mut sel) = (h.t.to_owned(), (h.at, h.at));
        let mut history = 0;
        let was = std::mem::replace(&mut self.replaying, true);
        self.keys.clear();
        let apply = |t: &mut String, sel: &mut (usize, usize), turn: Turn| {
            if let Some((r, new)) = turn.edit {
                t.replace_range(r, &new);
            }
            if let Some(s) = turn.select {
                *sel = s;
            }
        };
        let mut pass: Vec<String> = keys;
        if !typed.is_empty() || !pass.is_empty() && pass.last().is_some_and(|_| false) {
            pass.extend(typed.chars().map(|c| if c == '\n' { "<CR>".to_owned() } else { c.to_string() }));
        }
        // Passages are where they were only until the first change.
        let mut passages = h.passages.to_vec();
        for key in pass {
            let inserting = matches!(self.mode, Mode::Insert | Mode::Replace) && self.line.is_none();
            let here = Here { t: &t, at: sel.1, passages: &passages };
            let turn = if self.line.is_some() {
                self.type_line(&key, &here)
            } else if inserting {
                match self.insert_key(&key, &t, sel.1) {
                    Some(turn) => turn,
                    None => {
                        let new = match key.as_str() { "<CR>" => "\n", "<Tab>" => "\t", k => k };
                        let (r, new) = if key == "<BS>" { (prev(&t, sel.1)..sel.1, String::new()) } else { (sel.1..sel.1, new.to_owned()) };
                        let end = r.start + new.len();
                        Turn { edit: Some((r, new)), select: Some((end, end)), ..Turn::default() }
                    }
                }
            } else {
                self.keys.push(key);
                let all = self.keys.clone();
                match self.run(&all, &here) {
                    Parsed::Partial => continue,
                    Parsed::Nothing => { self.keys.clear(); continue }
                    Parsed::Done(turn) => { self.keys.clear(); turn }
                }
            };
            history += turn.history;
            if turn.edit.is_some() {
                passages.clear();
            }
            apply(&mut t, &mut sel, turn);
        }
        self.replaying = was;
        let edit = (t != h.t).then(|| {
            let head: usize = h.t.chars().zip(t.chars()).take_while(|(a, b)| a == b).map(|(a, _)| a.len_utf8()).sum();
            let tail: usize = h.t[head..].chars().rev().zip(t[head..].chars().rev()).take_while(|(a, b)| a == b).map(|(a, _)| a.len_utf8()).sum();
            (head..h.t.len() - tail, t[head..t.len() - tail].to_owned())
        });
        Parsed::Done(Turn { edit, history, select: Some(sel) })
    }

    fn normal(&mut self, keys: &[String], k: &[String], h: &Here, register: Option<char>, count: Option<usize>) -> Parsed {
        let (t, at) = (h.t, h.at);
        let n = count.unwrap_or(1);
        let end = line_end(t, at);
        let Some(first) = k.first() else { return Parsed::Partial };
        let insert = |s: &mut State, at: usize| Parsed::Done(s.start_insert(Mode::Insert, h, None, at, n, keys));
        match first.as_str() {
            "<Esc>" | "<C-[>" | "<C-c>" => Parsed::Nothing,
            "i" | "<Ins>" => insert(self, at),
            "a" => insert(self, if at < end { next(t, at) } else { at }),
            "I" => insert(self, first_word(t, line_start(t, at))),
            "A" => insert(self, end),
            "o" => Parsed::Done(self.start_insert(Mode::Insert, h, Some((end..end, "\n".into())), end + 1, n, keys)),
            "O" => {
                let start = line_start(t, at);
                Parsed::Done(self.start_insert(Mode::Insert, h, Some((start..start, "\n".into())), start, n, keys))
            }
            "R" => Parsed::Done(self.start_insert(Mode::Replace, h, None, at, n, keys)),
            "v" | "V" => {
                self.mode = if first == "v" { Mode::Visual } else { Mode::Lines };
                (self.anchor, self.head) = (at, at);
                Parsed::Done(Turn { select: Some(self.shown(t)), ..Turn::default() })
            }
            "x" | "<Del>" | "X" => {
                let mut r = at..at;
                for _ in 0..n {
                    if first == "X" {
                        if r.start > line_start(t, at) { r.start = prev(t, r.start) }
                    } else if r.end < end {
                        r.end = next(t, r.end);
                    }
                }
                if r.is_empty() {
                    return Parsed::Nothing;
                }
                self.changed(keys);
                Parsed::Done(self.cut(h, r, false, register))
            }
            "D" | "C" | "S" | "s" => {
                let r = match first.as_str() {
                    "S" => first_word(t, line_start(t, at))..end,
                    "s" => at..(0..n).fold(at, |a, _| if a < end { next(t, a) } else { a }),
                    _ => at..end,
                };
                let (r, _) = whole(h.passages, (r, String::new()));
                self.keep(register, t[r.clone()].to_owned(), first == "S", false);
                if first == "D" {
                    self.changed(keys);
                    return Parsed::Done(self.cut(h, r, false, register));
                }
                let from = r.start;
                Parsed::Done(self.start_insert(Mode::Insert, h, Some((r, String::new())), from, 1, keys))
            }
            "Y" => self.operate('y', keys, &["y".into()], h, register, count),
            "p" | "P" => self.paste(keys, h, register, n, first == "p", None),
            "u" => Parsed::Done(Turn { history: -(n as i32), ..Turn::default() }),
            "<C-r>" => Parsed::Done(Turn { history: n as i32, ..Turn::default() }),
            "." => {
                let (keys, typed) = (self.last.clone(), self.typed.clone());
                if keys.is_empty() {
                    return Parsed::Nothing;
                }
                let writes = !typed.is_empty();
                let mut all = keys;
                if writes {
                    all.extend(typed.chars().map(|c| if c == '\n' { "<CR>".to_owned() } else { c.to_string() }));
                }
                let done = self.replay(all, "", h);
                // What it went into writing is over at once.
                if matches!(self.mode, Mode::Insert | Mode::Replace) {
                    self.mode = Mode::Normal;
                    self.began = None;
                    if let Parsed::Done(mut turn) = done {
                        if let Some((a, b)) = turn.select.as_mut().filter(|_| writes) {
                            *b = b.saturating_sub(typed.chars().next_back().map_or(1, char::len_utf8));
                            *a = *b;
                        }
                        return Parsed::Done(turn);
                    }
                }
                done
            }
            "~" => {
                if at >= end {
                    return Parsed::Nothing;
                }
                let to = (0..n).fold(at, |a, _| if a < end { next(t, a) } else { a });
                let new: String = t[at..to].chars().map(swap_case).collect();
                self.changed(keys);
                let stop = at + new.len();
                let cursor = if to < end { stop } else { stop - new.chars().next_back().map_or(0, char::len_utf8) };
                Parsed::Done(Turn { edit: Some(whole(h.passages, (at..to, new))), select: Some((cursor, cursor)), ..Turn::default() })
            }
            "J" => {
                self.changed(keys);
                Parsed::Done(join(t, at, line_start(t, at), n.max(2) - 1))
            }
            "r" => {
                let Some(c) = k.get(1) else { return Parsed::Partial };
                let to = (0..n).fold(at, |a, _| if a < end { next(t, a) } else { a });
                if c.starts_with('<') && c.len() > 1 && c != "<CR>" || t[at..to].chars().count() < n {
                    return Parsed::Nothing;
                }
                self.changed(keys);
                let new = if c == "<CR>" { "\n".to_owned() } else { c.repeat(n) };
                let cursor = if c == "<CR>" { at + 1 } else { at + new.len() - c.len() };
                Parsed::Done(Turn { edit: Some(whole(h.passages, (at..to, new))), select: Some((cursor, cursor)), ..Turn::default() })
            }
            "m" => {
                let Some(c) = k.get(1).and_then(|c| c.chars().next()) else { return Parsed::Partial };
                self.marks.insert(c, at);
                Parsed::Done(Turn::default())
            }
            "q" => {
                if let Some((name, mut keys)) = self.recording.take() {
                    keys.pop();
                    self.macros.insert(name, keys);
                    return Parsed::Done(Turn::default());
                }
                let Some(c) = k.get(1).and_then(|c| c.chars().next()) else { return Parsed::Partial };
                self.recording = Some((c, vec![]));
                Parsed::Done(Turn::default())
            }
            "@" => {
                let Some(c) = k.get(1).and_then(|c| c.chars().next()) else { return Parsed::Partial };
                let keys = if c == '@' { self.macros.get(&'@') } else { self.macros.get(&c) }.cloned();
                let Some(keys) = keys.filter(|_| !self.replaying) else { return Parsed::Nothing };
                self.macros.insert('@', keys.clone());
                self.replay(std::iter::repeat_n(keys, n).flatten().collect(), "", h)
            }
            ":" | "/" | "?" => {
                self.line = Some(first.clone());
                Parsed::Done(Turn::default())
            }
            "d" | "c" | "y" | "<" | ">" => self.operate(first.chars().next().expect("has one"), keys, &k[1..], h, register, count),
            "g" => match k.get(1).map(String::as_str) {
                None => Parsed::Partial,
                Some(c @ ("u" | "U" | "~")) => self.operate(c.chars().next().expect("has one"), keys, &k[2..], h, register, count),
                Some("J") => {
                    self.changed(keys);
                    let end = line_end(t, at);
                    if end == t.len() { Parsed::Nothing } else { Parsed::Done(Turn { edit: Some((end..end + 1, String::new())), select: Some((end, end)), ..Turn::default() }) }
                }
                Some("v") => {
                    self.mode = Mode::Visual;
                    (self.anchor, self.head) = (self.anchor.min(t.len()), self.head.min(t.len()));
                    Parsed::Done(Turn { select: Some(self.shown(t)), ..Turn::default() })
                }
                _ => self.go(k, h, count),
            },
            _ => self.go(k, h, count),
        }
    }

    fn go(&mut self, k: &[String], h: &Here, count: Option<usize>) -> Parsed {
        match self.motion(k, h, count, None) {
            None => Parsed::Partial,
            Some(Err(())) => Parsed::Nothing,
            Some(Ok(m)) => Parsed::Done(self.moved(h, m.to)),
        }
    }

    /// An operator, and what it is for in `k`.
    fn operate(&mut self, op: char, keys: &[String], k: &[String], h: &Here, register: Option<char>, count: Option<usize>) -> Parsed {
        let (t, at) = (h.t, h.at);
        let mut i = 0;
        let mut own = None::<usize>;
        while let Some(d) = k.get(i).filter(|d| d.len() == 1 && d.as_bytes()[0].is_ascii_digit() && (*d != "0" || own.is_some())) {
            own = Some((own.unwrap_or(0) * 10 + usize::from(d.as_bytes()[0] - b'0')).min(10_000));
            i += 1;
        }
        let n = match (count, own) {
            (None, None) => None,
            (a, b) => Some((a.unwrap_or(1) * b.unwrap_or(1)).min(10_000)),
        };
        let k = &k[i..];
        let Some(first) = k.first() else { return Parsed::Partial };
        let twice = first.chars().eq([op]) || first == "g" && k.get(1).is_some_and(|x| x.chars().eq([op]));
        let (range, lines) = if twice {
            let mut end = line_end(t, at);
            for _ in 1..n.unwrap_or(1) {
                if end < t.len() {
                    end = line_end(t, end + 1);
                }
            }
            (line_start(t, at)..end, true)
        } else if matches!(first.as_str(), "i" | "a") {
            let Some(what) = k.get(1) else { return Parsed::Partial };
            match what.chars().next().and_then(|c| object(t, at, first == "a", c)) {
                Some(found) => found,
                None => return Parsed::Nothing,
            }
        } else {
            match self.motion(k, h, n, Some(op)) {
                None => return Parsed::Partial,
                Some(Err(())) => return Parsed::Nothing,
                Some(Ok(m)) => {
                    let (a, b) = (at.min(m.to), at.max(m.to));
                    if m.lines { (line_start(t, a)..line_end(t, b), true) } else { (a..if m.inclusive { next(t, b) } else { b }, false) }
                }
            }
        };
        self.act(op, keys, h, range, lines, register)
    }

    fn act(&mut self, op: char, keys: &[String], h: &Here, range: Range<usize>, lines: bool, register: Option<char>) -> Parsed {
        let t = h.t;
        let (range, _) = if range.is_empty() { (range, String::new()) } else { whole(h.passages, (range, String::new())) };
        let was = self.mode;
        self.mode = Mode::Normal;
        if op != 'y' && !(op == 'c') {
            self.changed(keys);
        }
        match op {
            'y' => {
                let text = t[range.clone()].to_owned();
                self.keep(register, if lines { text + "\n" } else { text }, lines, true);
                let at = if lines && was == Mode::Normal { if range.contains(&h.at) { h.at } else { range.start } } else { range.start };
                Parsed::Done(Turn { select: Some((at, at)), ..Turn::default() })
            }
            'd' => {
                if range.is_empty() && !lines {
                    return Parsed::Nothing;
                }
                Parsed::Done(self.cut(h, range, lines, register))
            }
            'c' => {
                let text = t[range.clone()].to_owned();
                self.keep(register, if lines { text + "\n" } else { text }, lines, false);
                let from = if lines { first_word(t, range.start).min(range.end) } else { range.start };
                Parsed::Done(self.start_insert(Mode::Insert, h, Some((from..range.end, String::new())), from, 1, keys))
            }
            '>' | '<' => {
                let r = line_start(t, range.start)..line_end(t, range.end);
                let new: Vec<String> = t[r.clone()].split('\n').map(|l| {
                    if op == '>' {
                        if l.is_empty() { String::new() } else { format!("  {l}") }
                    } else {
                        let cut = l.chars().take(2).take_while(|c| *c == ' ').count();
                        l[cut..].to_owned()
                    }
                }).collect();
                let new = new.join("\n");
                let at = first_word(&new, 0) + r.start;
                Parsed::Done(Turn { edit: Some((r, new)), select: Some((at, at)), ..Turn::default() })
            }
            _ => {
                let old = &t[range.clone()];
                let new = match op { 'u' => old.to_lowercase(), 'U' => old.to_uppercase(), _ => old.chars().map(swap_case).collect() };
                Parsed::Done(Turn { select: Some((range.start, range.start)), edit: Some((range, new)), ..Turn::default() })
            }
        }
    }

    fn visual(&mut self, keys: &[String], k: &[String], h: &Here, register: Option<char>, count: Option<usize>) -> Parsed {
        let t = h.t;
        let Some(first) = k.first() else { return Parsed::Partial };
        let (a, b) = (self.anchor.min(self.head).min(t.len()), self.anchor.max(self.head).min(t.len()));
        let lines = self.mode == Mode::Lines;
        let range = if lines { line_start(t, a)..line_end(t, b) } else { a..next(t, b) };
        let leave = |s: &mut State| {
            s.mode = Mode::Normal;
            let at = on_line(t, s.head.min(t.len()));
            Parsed::Done(Turn { select: Some((at, at)), ..Turn::default() })
        };
        match first.as_str() {
            "<Esc>" | "<C-[>" | "<C-c>" => leave(self),
            "v" | "V" => {
                let to = if first == "v" { Mode::Visual } else { Mode::Lines };
                if self.mode == to {
                    return leave(self);
                }
                self.mode = to;
                Parsed::Done(Turn { select: Some(self.shown(t)), ..Turn::default() })
            }
            "o" | "O" => {
                std::mem::swap(&mut self.anchor, &mut self.head);
                Parsed::Done(Turn { select: Some(self.shown(t)), ..Turn::default() })
            }
            "d" | "x" | "<Del>" | "<BS>" => self.act('d', &[], h, range, lines, register),
            "X" | "D" => self.act('d', &[], h, line_start(t, a)..line_end(t, b), true, register),
            "y" => self.act('y', keys, h, range, lines, register),
            "Y" => self.act('y', keys, h, line_start(t, a)..line_end(t, b), true, register),
            "c" | "s" => self.act('c', &[], h, range, lines, register),
            "C" | "S" | "R" => self.act('c', &[], h, line_start(t, a)..line_end(t, b), true, register),
            "u" | "U" | "~" | ">" | "<" => self.act(first.chars().next().expect("has one"), &[], h, range, lines, register),
            "p" | "P" => self.paste(&[], h, register, count.unwrap_or(1), true, Some(range)),
            "J" => {
                self.mode = Mode::Normal;
                let joins = t[range.clone()].matches('\n').count().max(1);
                Parsed::Done(join(t, a, line_start(t, a), joins))
            }
            "r" => {
                let Some(c) = k.get(1).filter(|c| c.chars().count() == 1) else { return if k.len() == 1 { Parsed::Partial } else { Parsed::Nothing } };
                self.mode = Mode::Normal;
                let new: String = t[range.clone()].chars().map(|x| if x == '\n' { "\n".to_owned() } else { c.clone() }).collect();
                Parsed::Done(Turn { select: Some((range.start, range.start)), edit: Some(whole(h.passages, (range, new))), ..Turn::default() })
            }
            ":" => {
                self.line = Some(":'<,'>".into());
                Parsed::Done(Turn::default())
            }
            "/" | "?" => {
                self.line = Some(first.clone());
                Parsed::Done(Turn::default())
            }
            "I" | "A" if !lines => {
                self.mode = Mode::Normal;
                let at = if first == "I" { range.start } else { range.end };
                Parsed::Done(self.start_insert(Mode::Insert, h, None, at, 1, &[]))
            }
            "i" | "a" => {
                let Some(what) = k.get(1) else { return Parsed::Partial };
                match what.chars().next().and_then(|c| object(t, h.at, first == "a", c)) {
                    Some((r, whole)) if !r.is_empty() => {
                        if whole {
                            self.mode = Mode::Lines;
                        }
                        (self.anchor, self.head) = (r.start, prev(t, r.end));
                        Parsed::Done(Turn { select: Some(self.shown(t)), ..Turn::default() })
                    }
                    _ => Parsed::Nothing,
                }
            }
            "g" if matches!(k.get(1).map(String::as_str), Some("u" | "U" | "~")) => self.act(k[1].chars().next().expect("has one"), &[], h, range, lines, register),
            _ => match self.motion(k, h, count, None) {
                None => Parsed::Partial,
                Some(Err(())) => Parsed::Nothing,
                Some(Ok(m)) => {
                    // Past the end of a line there is nothing to select but the line break.
                    let to = if matches!(first.as_str(), "l" | "<Right>" | "$" | "<End>") { on_line(t, m.to) } else { m.to };
                    Parsed::Done(self.moved(h, to))
                }
            },
        }
    }
}

/// The lines a command starts with, as `2`, `.,$` or `1,3`: where the first and the last begin, and the rest.
fn addressed<'a>(t: &str, at: usize, line: &'a str) -> Option<(usize, usize, &'a str)> {
    let one = |s: &'a str| -> Option<(usize, &'a str)> {
        if let Some(rest) = s.strip_prefix('.') {
            return Some((line_start(t, at), rest));
        }
        if let Some(rest) = s.strip_prefix('$') {
            return Some((line_start(t, t.len()), rest));
        }
        let digits = s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        Some((nth_line(t, s[..digits].parse().ok()?), &s[digits..]))
    };
    let (first, rest) = one(line)?;
    match rest.strip_prefix(',') {
        Some(rest) => one(rest).map(|(last, rest)| (first, last, rest)),
        None => Some((first, first, rest)),
    }
}

fn nth_line(t: &str, n: usize) -> usize {
    let mut at = 0;
    for _ in 1..n.max(1) {
        match t[at..].find('\n') {
            Some(i) => at += i + 1,
            None => break,
        }
    }
    at
}

fn join(t: &str, at: usize, start: usize, times: usize) -> Turn {
    let (mut from, mut to) = (None, at);
    let mut new = String::new();
    let mut seam = at;
    let mut end = line_end(t, at);
    for _ in 0..times {
        if end >= t.len() {
            break;
        }
        let first = from.is_none();
        if first {
            from = Some(end);
        }
        let begin = first_word(t, end + 1).min(line_end(t, end + 1));
        let next_end = line_end(t, end + 1);
        let gap = if (first && t[start..end].ends_with(char::is_whitespace)) || begin == next_end || t[begin..].starts_with(')') { "" } else { " " };
        seam = from.expect("just set") + new.len();
        new.push_str(gap);
        new.push_str(&t[begin..next_end]);
        to = next_end;
        end = next_end;
    }
    match from {
        Some(from) => Turn { edit: Some((from..to, new)), select: Some((seam, seam)), ..Turn::default() },
        None => Turn::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Types keys, `<..>` being one, into a text with the cursor at `|`.
    fn press(text: &str, keys: &str) -> String {
        let vim = Vim::new();
        let at = text.find('|').unwrap();
        let mut t = text.replacen('|', "", 1);
        let mut sel = (at, at);
        let (mut past, mut ahead) = (Vec::<(String, usize)>::new(), Vec::<(String, usize)>::new());
        let mut rest = keys;
        while let Some(c) = rest.chars().next() {
            let n = if c == '<' && rest.contains('>') && rest.len() > 2 && rest.as_bytes()[1].is_ascii_uppercase() { rest.find('>').unwrap() + 1 } else { c.len_utf8() };
            let key = &rest[..n];
            rest = &rest[n..];
            match vim.key(key, &t, sel, &[]) {
                Some(turn) => {
                    for _ in 0..turn.history.abs() {
                        let (from, to) = if turn.history < 0 { (&mut past, &mut ahead) } else { (&mut ahead, &mut past) };
                        if let Some((old, at)) = from.pop() {
                            to.push((std::mem::replace(&mut t, old), sel.1));
                            sel = (at, at);
                        }
                    }
                    if let Some((r, new)) = turn.edit {
                        past.push((t.clone(), sel.1));
                        ahead.clear();
                        t.replace_range(r, &new);
                    }
                    if let Some(s) = turn.select {
                        sel = s;
                    }
                }
                None => {
                    let new = if key == "<CR>" { "\n" } else { key };
                    past.push((t.clone(), sel.1));
                    t.insert_str(sel.1, new);
                    sel = (sel.1 + new.len(), sel.1 + new.len());
                }
            }
            assert!(t.is_char_boundary(sel.1) && sel.1 <= t.len(), "{key} left the cursor at {} of {t:?}", sel.1);
        }
        t.insert(sel.1, '|');
        t
    }

    #[test]
    fn motions_go_where_vim_goes() {
        for (text, keys, want) in [
            ("|one two three", "w", "one |two three"),
            ("|one two three", "2w", "one two |three"),
            ("one two |three", "b", "one |two three"),
            ("|one two", "e", "on|e two"),
            ("|one two", "$", "one tw|o"),
            ("one tw|o", "0", "|one two"),
            ("  one| two", "^", "  |one two"),
            ("|ab\ncdef\ngh", "jll", "ab\ncd|ef\ngh"),
            ("ab\ncde|f\ngh", "k", "a|b\ncdef\ngh"),
            ("ab\ncde|f\ngh\nijkl", "jj", "ab\ncdef\ngh\nijk|l"),
            ("|a\nb\nc", "G", "a\nb\n|c"),
            ("a\nb\n|c", "gg", "|a\nb\nc"),
            ("|a\nb\nc", "2G", "a\n|b\nc"),
            ("|a, b, c", "f,", "a|, b, c"),
            ("|a, b, c", "f,;", "a, b|, c"),
            ("|a, b, c", "t,", "|a, b, c"),
            ("|a (b) c", "%", "a (b|) c"),
            ("|one two one", "/one<CR>", "one two |one"),
            ("|one two one", "*", "one two |one"),
            ("|a\n\nb", "}", "a\n|\nb"),
            ("|käse öl", "w", "käse |öl"),
        ] {
            assert_eq!(press(text, keys), want, "{text:?} {keys}");
        }
    }

    #[test]
    fn operators_take_what_their_motions_cover() {
        for (text, keys, want) in [
            ("|one two", "dw", "|two"),
            ("one |two\nthree", "dw", "one| \nthree".replacen("one| ", "one| ", 1).as_str()),
            ("|one two three", "d2w", "|three"),
            ("|one\ntwo\nthree", "dd", "|two\nthree"),
            ("one\n|two", "dd", "|one"),
            ("|one\ntwo\nthree", "2dd", "|three"),
            ("|one\ntwo\nthree", "dj", "|three"),
            ("one |two three", "D", "one| "),
            ("one |two three", "cwx<Esc>", "one |x three"),
            ("one t|wo three", "ciwx<Esc>", "one |x three"),
            ("one t|wo three", "daw", "one |three"),
            ("say \"a| b\" now", "di\"", "say \"|\" now"),
            ("f(a|, b)", "ci(x<Esc>", "f(|x)"),
            ("f(a|, b)", "da(", "|f"),
            ("|one two", "dtt", "|two".replacen("|two", "|two", 1).as_str()),
            ("|one", "yyp", "one\n|one"),
            ("|ab", "xp", "b|a"),
            ("|one", "gUU", "|ONE"),
            ("|one two", "gUw", "|ONE two"),
            ("|one", "~~", "ON|e"),
            ("|a\nb\nc", "J", "a| b\nc"),
            ("|a", ">>", "  |a"),
            ("  |a", "<<", "|a"),
            ("|one", "rx", "|xne"),
            ("|one one", ":s/one/two/g<CR>", "|two two"),
            ("|a\na", ":%s/a/b/<CR>", "|b\nb"),
        ] {
            assert_eq!(press(text, keys), want, "{text:?} {keys}");
        }
    }

    #[test]
    fn changes_repeat_undo_and_play_back() {
        for (text, keys, want) in [
            ("|one two three", "dw.", "|three"),
            ("|one two", "cwx<Esc>w.", "x |x"),
            ("|a", "3ix<Esc>", "xx|xa"),
            ("|one", "xu", "|one"),
            ("|one", "xxuu<C-r>", "|ne"),
            ("|a\na\na", "qqxjq@q@@", "\n\n|"),
            ("|one", "AX<Esc>", "one|X"),
            ("|a", "ob<Esc>", "a\n|b"),
            ("|a", "Ob<Esc>", "|b\na"),
            ("|abc", "Rxy<Esc>", "x|yc"),
        ] {
            assert_eq!(press(text, keys), want, "{text:?} {keys}");
        }
    }

    #[test]
    fn visual_mode_selects_and_acts() {
        for (text, keys, want) in [
            ("|one two", "vlld", "| two"),
            ("one tw|o", "vbd", "one| "),
            ("|one\ntwo", "Vd", "|two"),
            ("|one two", "viwy$p", "one two".to_owned().as_str().replacen("two", "twoon|e", 1).as_str()),
            ("|one two", "vey", "|one two"),
            ("|one", "v$cX<Esc>", "|X"),
            ("|one", "vlU", "|ONe"),
        ] {
            assert_eq!(press(text, keys), want, "{text:?} {keys}");
        }
        let vim = Vim::new();
        vim.key("v", "one two", (0, 0), &[]);
        assert_eq!(vim.key("l", "one two", (0, 1), &[]).unwrap().select, Some((0, 2)));
        assert_eq!(vim.label(), "Visual");
        vim.key("<Esc>", "one two", (0, 2), &[]);
        assert_eq!(vim.label(), "Normal");
    }

    #[test]
    fn passages_stay_whole() {
        // The passage is "[held]".
        let (t, p) = ("Move [held] please", [5..11]);
        let vim = Vim::new();
        let key = |k: &str, at: usize| vim.key(k, t, (at, at), &p).unwrap();
        assert_eq!(key("l", 5).select, Some((11, 11)));
        assert_eq!(key("h", 11).select, Some((5, 5)));
        assert_eq!(key("x", 5).edit, Some((5..11, String::new())));
        key("d", 0);
        key("2", 0);
        assert_eq!(key("w", 0).edit.unwrap().0, 0..11);
        // What is put into it goes after it.
        vim.key("x", "M", (0, 0), &[]);
        assert_eq!(key("p", 5).edit, Some((11..11, "M".into())));
    }
}
