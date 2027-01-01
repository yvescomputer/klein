//! Reads TeX as KaTeX does: its tokens, its macros and its commands.

use super::data::{DATA, Mode, symbol};
use std::{collections::HashMap, rc::Rc};

/// Why a formula is shown as its source.
#[derive(Debug)]
pub struct Wrong(#[allow(dead_code, reason = "for whoever looks into it")] pub String);
type Res<T> = Result<T, Wrong>;
fn wrong<T>(why: impl Into<String>) -> Res<T> {
    Err(Wrong(why.into()))
}

#[derive(Clone, Debug)]
pub struct Token {
    text: Rc<str>,
    /// Not to be expanded, and to be read as `\relax` if it comes to that.
    fixed: bool,
    relax: bool,
}
impl Token {
    fn new(text: &str) -> Token {
        Token { text: text.into(), fixed: false, relax: false }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Size {
    pub number: f64,
    pub unit: &'static str,
}
const UNITS: [&str; 15] = ["pt", "mm", "cm", "in", "bp", "pc", "dd", "cc", "nd", "nc", "sp", "px", "ex", "em", "mu"];

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Style {
    Display,
    Text,
    Script,
    ScriptScript,
}

/// What a formula is made of, with the mode it was read in.
#[derive(Clone, Debug)]
pub struct Node {
    pub mode: Mode,
    pub kind: Kind,
}
type Nodes = Vec<Node>;
type One = Box<Node>;

#[derive(Clone, Debug)]
pub enum Kind {
    Math(String),
    Text(String),
    Space(String),
    Atom { family: &'static str, text: String },
    /// Signs that only stand for an accent or an operator.
    Token(String),
    Group { body: Nodes, open: bool },
    SupSub { base: Option<One>, sup: Option<One>, sub: Option<One> },
    Op { name: Option<String>, body: Option<Nodes>, limits: bool, always: bool, symbol: bool, flat: bool },
    Named { body: Nodes, limits: bool, always: bool },
    Frac { over: One, under: One, continued: bool, bar: bool, thick: Option<Size>, left: Option<String>, right: Option<String> },
    Infix { to: &'static str, size: Option<Size> },
    Root { body: One, index: Option<One> },
    Accent { label: String, stretchy: bool, shifty: bool, base: One },
    Under { label: String, base: One },
    Arrow { label: String, body: One, below: Option<One> },
    Brace { label: String, over: bool, base: One },
    Fenced { body: Nodes, left: String, right: String, color: Option<String> },
    Right { delim: String, color: Option<String> },
    Middle(String),
    Delim { delim: String, size: usize, class: &'static str },
    Class { class: &'static str, body: Nodes },
    Style { style: Style, reset: bool, body: Nodes },
    Sizing { size: usize, body: Nodes },
    Words { font: String, body: Nodes },
    Font { font: String, body: One },
    Color { color: String, body: Nodes },
    Overline(One),
    Underline(One),
    Phantom(Nodes),
    UprightPhantom(One),
    Rule { shift: Option<Size>, width: Size, height: Size },
    Kern(Size),
    Lap { side: &'static str, body: One },
    Smash { body: One, height: bool, depth: bool },
    Raise { by: Size, body: One },
    Choice(Box<[Nodes; 4]>),
    Centred(One),
    Enclose { label: String, back: Option<String>, border: Option<String>, body: One },
    Bold { class: &'static str, body: Nodes },
    Verb { body: String, star: bool },
    Either(Nodes),
    Box(Nodes),
    Newline(Option<Size>),
    Array(Box<Array>),
    Tagged { body: Nodes, tag: Nodes },
    // What only the parser sees.
    Nothing,
    Size { value: Size, blank: bool },
    Name(String),
    Raw(String),
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Column {
    Line { dashed: bool },
    Align { to: f64, before: Option<f64>, after: Option<f64> },
}
#[derive(Clone, PartialEq, Debug, Copy)]
pub enum Separation {
    None,
    Align,
    Small,
}
#[derive(Clone, Debug)]
pub enum Tag {
    None,
    Number,
    Own(Nodes),
}
#[derive(Clone, Debug)]
pub struct Array {
    pub jot: bool,
    pub stretch: f64,
    pub rows: Vec<Nodes>,
    pub columns: Vec<Column>,
    pub gaps: Vec<Option<Size>>,
    pub outside: bool,
    /// Before each row, and after the last: which of them are dashed.
    pub lines: Vec<Vec<bool>>,
    pub separation: Separation,
    pub tags: Vec<Tag>,
}

impl Node {
    fn new(mode: Mode, kind: Kind) -> Node {
        Node { mode, kind }
    }
    /// The text of a letter or sign.
    fn sign(&self) -> Option<&str> {
        match &self.kind {
            Kind::Math(text) | Kind::Text(text) | Kind::Space(text) | Kind::Token(text) | Kind::Atom { text, .. } => Some(text),
            _ => None,
        }
    }
    /// Whether it comes down to a single sign.
    pub fn single(&self) -> bool {
        match &self.kind {
            Kind::Math(_) | Kind::Text(_) | Kind::Atom { .. } => true,
            Kind::Group { body, .. } | Kind::Color { body, .. } => matches!(&body[..], [one] if one.single()),
            Kind::Font { body, .. } => body.single(),
            _ => false,
        }
    }
    fn listed(self) -> Nodes {
        match self.kind {
            Kind::Group { body, .. } => body,
            _ => vec![self],
        }
    }
    /// A group of one is that one.
    fn bare(self) -> Node {
        match self.kind {
            Kind::Group { mut body, .. } if body.len() == 1 => body.remove(0),
            _ => self,
        }
    }
    fn class(&self) -> &'static str {
        let first = match &self.kind {
            Kind::Group { body, .. } => body.first().unwrap_or(self),
            _ => self,
        };
        match first.kind {
            Kind::Atom { family: "bin", .. } => "bin",
            Kind::Atom { family: "rel", .. } => "rel",
            _ => "ord",
        }
    }
}

// ---- Tokens ----

struct Lexer {
    text: Vec<char>,
    at: usize,
}
fn letter(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '@'
}
fn mark(c: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&c)
}
fn blank(c: char) -> bool {
    matches!(c, ' ' | '\r' | '\n' | '\t')
}

impl Lexer {
    fn new(text: &str) -> Lexer {
        Lexer { text: text.chars().collect(), at: 0 }
    }
    fn run(&mut self, of: impl Fn(char) -> bool) {
        while self.text.get(self.at).is_some_and(|c| of(*c)) {
            self.at += 1;
        }
    }
    /// The next token; `percent` begins a comment unless it counts as any other sign.
    fn next(&mut self, percent: bool) -> Res<Token> {
        loop {
            let from = self.at;
            let Some(c) = self.text.get(from).copied() else { return Ok(Token::new("EOF")) };
            self.at += 1;
            if blank(c) {
                self.run(blank);
                return Ok(Token::new(" "));
            }
            if c == '%' && !percent {
                self.run(|c| c != '\n');
                self.at = (self.at + 1).min(self.text.len());
                continue;
            }
            if c == '\\' {
                let Some(c) = self.text.get(self.at).copied() else { return wrong("a backslash at the end") };
                if blank(c) {
                    self.run(|c| blank(c) && c != '\n');
                    if self.text.get(self.at) == Some(&'\n') {
                        self.at += 1;
                    }
                    self.run(|c| blank(c) && c != '\n');
                    return Ok(Token::new("\\ "));
                }
                if let Some(verb) = self.verb() {
                    return Ok(verb);
                }
                self.at += 1;
                if letter(c) {
                    self.run(letter);
                    let name: String = self.text[from..self.at].iter().collect();
                    self.run(blank);
                    return Ok(Token::new(&name));
                }
                return Ok(Token::new(&format!("\\{c}")));
            }
            if c < '!' || matches!(c, '\u{2028}' | '\u{2029}' | '\u{e000}'..='\u{f8ff}') {
                return wrong(format!("unexpected character {c:?}"));
            }
            self.run(mark);
            return Ok(Token::new(&self.text[from..self.at].iter().collect::<String>()));
        }
    }
    /// `\verb|...|` is one token, if it ends in the same line.
    fn verb(&mut self) -> Option<Token> {
        let rest = &self.text[self.at..];
        let after = rest.strip_prefix(&['v', 'e', 'r', 'b'])?;
        let star = after.first() == Some(&'*');
        let fence = *after.get(usize::from(star)).filter(|c| star || !c.is_ascii_alphabetic())?;
        let inside = &after[usize::from(star) + 1..];
        let end = inside.iter().position(|c| *c == fence || matches!(c, '\n' | '\r')).filter(|end| inside[*end] == fence)?;
        let long = 4 + usize::from(star) + 1 + end + 1;
        let text: String = rest[..long].iter().collect();
        self.at += long;
        Some(Token::new(&format!("\\{text}")))
    }
}

// ---- Macros ----

#[derive(Clone, Debug)]
enum Macro {
    /// From the tables, or a plain value.
    Words(Rc<str>),
    /// Tokens the last of which comes first.
    Own(Rc<Own>),
    /// Written here.
    Special(Special),
}
#[derive(Debug, Default)]
struct Own {
    tokens: Vec<Token>,
    args: usize,
    delims: Option<Vec<Vec<Rc<str>>>>,
    fixed: bool,
}
#[derive(Clone, Debug)]
enum Special {
    Named(&'static str),
    /// The sign between the halves of `\Set` and the like.
    Mid { doubled: bool, one: bool, single: Rc<Vec<Token>>, double: Rc<Vec<Token>>, was: Box<(Option<Macro>, Option<Macro>)> },
}
const SPECIAL: [&str; 20] = [
    "\\noexpand", "\\expandafter", "\\@firstoftwo", "\\@secondoftwo", "\\@ifnextchar", "\\TextOrMath", "\\char", "\\newcommand", "\\renewcommand", "\\providecommand", "\\message",
    "\\errmessage", "\\show", "\\dots", "\\dotso", "\\dotsc", "\\cdots", "\\tag@literal", "\\bra@ket", "\\bra@set",
];
const AFTER_DOTS: [&str; 19] = [")", "]", "\\rbrack", "\\}", "\\rbrace", "\\rangle", "\\rceil", "\\rfloor", "\\rgroup", "\\rmoustache", "\\right", "\\bigr", "\\biggr", "\\Bigr", "\\Biggr", "$", ";", ".", ","];

/// Macros that are forgotten at the end of a group.
#[derive(Default)]
struct Names {
    own: HashMap<Rc<str>, Option<Macro>>,
    groups: Vec<HashMap<Rc<str>, Option<Option<Macro>>>>,
}
impl Names {
    fn get(&self, name: &str) -> Option<Macro> {
        if let Some(own) = self.own.get(name) {
            return own.clone();
        }
        if let Some(words) = DATA.macros.get(name) {
            return Some(Macro::Words(words.as_str().into()));
        }
        SPECIAL.iter().find(|known| **known == name).map(|known| Macro::Special(Special::Named(known)))
    }
    fn set(&mut self, name: &str, value: Option<Macro>, global: bool) {
        let name = Rc::<str>::from(name);
        if global {
            for group in &mut self.groups {
                group.remove(&name);
            }
            if let Some(last) = self.groups.last_mut() {
                last.insert(name.clone(), Some(value.clone()));
            }
        } else {
            let was = self.own.get(&name).cloned();
            if let Some(last) = self.groups.last_mut() {
                last.entry(name.clone()).or_insert(was);
            }
        }
        self.own.insert(name, value);
    }
    fn end(&mut self) {
        for (name, was) in self.groups.pop().unwrap_or_default() {
            match was {
                Some(was) => self.own.insert(name, was),
                None => self.own.remove(&name),
            };
        }
    }
}

struct Gullet {
    lexer: Lexer,
    /// The next one is the last.
    stack: Vec<Token>,
    names: Names,
    mode: Mode,
    count: usize,
    percent: bool,
    /// `~` stands for itself.
    tilde: bool,
    deep: usize,
}

impl Gullet {
    fn future(&mut self) -> Res<&Token> {
        if self.stack.is_empty() {
            let next = self.lexer.next(self.percent)?;
            self.stack.push(next);
        }
        Ok(self.stack.last().unwrap())
    }
    fn next_is(&mut self, text: &str) -> Res<bool> {
        Ok(&*self.future()?.text == text)
    }
    fn pop(&mut self) -> Res<Token> {
        self.future()?;
        Ok(self.stack.pop().unwrap())
    }
    fn spaces(&mut self) -> Res<()> {
        while self.next_is(" ")? {
            self.stack.pop();
        }
        Ok(())
    }
    /// Puts the tokens of an argument before all others, with an end behind it. False if it is optional and not there.
    fn scan(&mut self, optional: bool) -> Res<bool> {
        let tokens = if optional {
            self.spaces()?;
            if !self.next_is("[")? {
                return Ok(false);
            }
            self.pop()?;
            self.arg(&["]".into()])?
        } else {
            self.arg(&[])?
        };
        self.stack.push(Token::new("EOF"));
        self.stack.extend(tokens);
        Ok(true)
    }
    /// The tokens of an argument, the last first.
    fn arg(&mut self, until: &[Rc<str>]) -> Res<Vec<Token>> {
        if until.is_empty() {
            self.spaces()?;
        }
        let (mut tokens, mut depth, mut met) = (Vec::new(), 0, 0);
        loop {
            let token = self.pop()?;
            let text = token.text.clone();
            tokens.push(token);
            match &*text {
                "{" => depth += 1,
                "}" if depth == 0 => return wrong("extra }"),
                "}" => depth -= 1,
                "EOF" => return wrong("the end inside an argument"),
                _ => {}
            }
            if !until.is_empty() {
                if (depth == 0 || depth == 1 && &*until[met] == "{") && text == until[met] {
                    met += 1;
                    if met == until.len() {
                        tokens.truncate(tokens.len() - met);
                        break;
                    }
                } else {
                    met = 0;
                }
            } else if depth == 0 {
                break;
            }
        }
        if tokens.len() > 1 && &*tokens[0].text == "{" && &*tokens[tokens.len() - 1].text == "}" {
            tokens.pop();
            tokens.remove(0);
        }
        tokens.reverse();
        Ok(tokens)
    }
    fn args(&mut self, count: usize, delims: Option<&Vec<Vec<Rc<str>>>>) -> Res<Vec<Vec<Token>>> {
        for want in delims.map_or(&[][..], |delims| &delims[0]) {
            if self.pop()?.text != *want {
                return wrong("a macro is not used as it is defined");
            }
        }
        (0..count).map(|at| self.arg(delims.map_or(&[], |delims| &delims[at + 1]))).collect()
    }
    fn counted(&mut self, by: usize) -> Res<()> {
        self.count += by;
        if self.count > 1000 { wrong("too many expansions") } else { Ok(()) }
    }

    /// Expands the next token once. False if there is nothing to expand in it, and it is the next still.
    fn expand(&mut self, only: bool) -> Res<bool> {
        let top = self.pop()?;
        let found = if top.fixed { None } else { self.expansion(&top.text)? };
        let Some(own) = found.filter(|own| !(only && own.fixed)) else {
            if only && !top.fixed && top.text.starts_with('\\') && !self.defined(&top.text) {
                return wrong(format!("undefined {}", top.text));
            }
            self.stack.push(top);
            return Ok(false);
        };
        self.counted(1)?;
        let args = self.args(own.args, own.delims.as_ref())?;
        if own.args == 0 {
            self.stack.extend(own.tokens.iter().cloned());
            return Ok(true);
        }
        // From the first to the last, so the sign before a number is met first.
        let mut out = Vec::new();
        let mut tokens = own.tokens.iter().rev();
        while let Some(token) = tokens.next() {
            if &*token.text != "#" {
                out.push(token.clone());
                continue;
            }
            match tokens.next().map(|token| (token, token.text.parse::<usize>())) {
                Some((token, _)) if &*token.text == "#" => out.push(token.clone()),
                Some((_, Ok(at @ 1..=9))) if at <= args.len() => out.extend(args[at - 1].iter().rev().cloned()),
                _ => return wrong("not a valid argument"),
            }
            if out.len() > 100_000 {
                return wrong("too long");
            }
        }
        out.reverse();
        self.stack.extend(out);
        if self.stack.len() > 200_000 { wrong("too long") } else { Ok(true) }
    }
    fn next(&mut self) -> Res<Token> {
        while self.expand(false)? {}
        let mut token = self.stack.pop().unwrap();
        if token.relax {
            token.text = "\\relax".into();
        }
        Ok(token)
    }
    /// All of these expanded, the first first.
    fn expanded(&mut self, tokens: Vec<Token>) -> Res<Vec<Token>> {
        let (mut out, from) = (Vec::new(), self.stack.len());
        self.stack.extend(tokens);
        while self.stack.len() > from {
            if !self.expand(true)? {
                let mut token = self.stack.pop().unwrap();
                if token.relax {
                    (token.fixed, token.relax) = (false, false);
                }
                out.push(token);
            }
        }
        self.counted(out.len())?;
        Ok(out)
    }
    fn as_text(&mut self, name: &str) -> Res<Option<String>> {
        if self.names.get(name).is_none() {
            return Ok(None);
        }
        Ok(Some(self.expanded(vec![Token::new(name)])?.iter().map(|token| &*token.text).collect()))
    }

    fn defined(&self, name: &str) -> bool {
        self.names.get(name).is_some() || DATA.functions.contains_key(name) || symbol(Mode::Math, name).is_some() || symbol(Mode::Text, name).is_some() || implicit(name)
    }
    fn expandable(&self, name: &str) -> bool {
        match self.names.get(name) {
            Some(Macro::Own(own)) => !own.fixed,
            Some(_) => true,
            None => DATA.functions.get(name).is_some_and(|function| !function.primitive),
        }
    }

    fn expansion(&mut self, name: &str) -> Res<Option<Rc<Own>>> {
        if name == "~" && self.tilde || name == "%" && !self.percent {
            return Ok(None);
        }
        let plain = |tokens| Ok(Some(Rc::new(Own { tokens, ..Own::default() })));
        match self.names.get(name) {
            None => Ok(None),
            Some(Macro::Own(own)) => Ok(Some(own)),
            Some(Macro::Words(words)) => words_of(&words).map(|own| Some(Rc::new(own))),
            Some(Macro::Special(Special::Mid { doubled, one, single, double, was })) => {
                if one {
                    self.names.set("|", was.0.clone(), false);
                    if !double.is_empty() {
                        self.names.set("\\|", was.1.clone(), false);
                    }
                }
                let mut doubled = doubled;
                if !doubled && !double.is_empty() && self.next_is("|")? {
                    self.pop()?;
                    doubled = true;
                }
                plain(if doubled { double.to_vec() } else { single.to_vec() })
            }
            Some(Macro::Special(Special::Named(name))) => match self.special(name)? {
                Out::Tokens(tokens) => plain(tokens),
                Out::Words(words) => words_of(&words).map(|own| Some(Rc::new(own))),
            },
        }
    }

    fn special(&mut self, name: &str) -> Res<Out> {
        let tokens = |tokens| Ok(Out::Tokens(tokens));
        let words = |words: &str| Ok(Out::Words(words.to_owned()));
        match name {
            "\\noexpand" => {
                let mut token = self.pop()?;
                if self.expandable(&token.text) {
                    (token.fixed, token.relax) = (true, true);
                }
                tokens(vec![token])
            }
            "\\expandafter" => {
                let token = self.pop()?;
                self.expand(true)?;
                tokens(vec![token])
            }
            "\\@firstoftwo" => tokens(self.args(2, None)?.swap_remove(0)),
            "\\@secondoftwo" => tokens(self.args(2, None)?.swap_remove(1)),
            "\\@ifnextchar" => {
                let mut args = self.args(3, None)?;
                self.spaces()?;
                let same = args[0].len() == 1 && args[0][0].text == self.future()?.text;
                tokens(args.swap_remove(if same { 1 } else { 2 }))
            }
            "\\TextOrMath" => {
                let mut args = self.args(2, None)?;
                tokens(args.swap_remove(usize::from(self.mode == Mode::Math)))
            }
            "\\char" => {
                let digit = |text: &str| text.chars().next().filter(|_| text.len() == 1).and_then(|c| c.to_digit(16));
                let mut token = self.pop()?;
                let base = match &*token.text {
                    "'" => 8,
                    "\"" => 16,
                    "`" => {
                        token = self.pop()?;
                        let mut chars = token.text.chars();
                        let first = chars.next().unwrap_or(' ');
                        let sign = if first == '\\' { chars.next().unwrap_or(' ') } else { first };
                        if &*token.text == "EOF" {
                            return wrong("\\char` without a sign");
                        }
                        return Ok(Out::Words(format!("\\@char{{{}}}", sign as u32)));
                    }
                    _ => 10,
                };
                if base != 10 {
                    token = self.pop()?;
                }
                let Some(mut number) = digit(&token.text).filter(|digit| *digit < base) else { return wrong("not a digit") };
                while let Some(digit) = digit(&self.future()?.text).filter(|digit| *digit < base) {
                    number = number.saturating_mul(base).saturating_add(digit);
                    self.pop()?;
                }
                Ok(Out::Words(format!("\\@char{{{number}}}")))
            }
            "\\newcommand" | "\\renewcommand" | "\\providecommand" => {
                let first = self.arg(&[])?;
                let [called] = &first[..] else { return wrong("not the name of a command") };
                let called = called.text.clone();
                let exists = self.defined(&called);
                if exists && name == "\\newcommand" || !exists && name == "\\renewcommand" {
                    return wrong(format!("{name} of {called}"));
                }
                let (mut body, mut args) = (self.arg(&[])?, 0);
                if matches!(&body[..], [one] if &*one.text == "[") {
                    let mut text = String::new();
                    loop {
                        let token = self.next()?;
                        if matches!(&*token.text, "]" | "EOF") {
                            break;
                        }
                        text.push_str(&token.text);
                    }
                    args = text.trim().parse().map_err(|_| Wrong("not a number of arguments".into()))?;
                    body = self.arg(&[])?;
                }
                if !(exists && name == "\\providecommand") {
                    self.names.set(&called, Some(Macro::Own(Rc::new(Own { tokens: body, args, ..Own::default() }))), false);
                }
                words("")
            }
            "\\message" | "\\errmessage" => {
                self.arg(&[])?;
                words("")
            }
            "\\show" => {
                self.pop()?;
                words("")
            }
            "\\dots" => {
                self.expand(false)?;
                let next = self.future()?.text.clone();
                let binary = ["+", "=", "<", ">", "-", "*", ":", "\\DOTSB", "\\And", "\\longrightarrow", "\\Longrightarrow", "\\longleftarrow", "\\Longleftarrow", "\\longleftrightarrow", "\\Longleftrightarrow",
                    "\\mapsto", "\\longmapsto", "\\hookrightarrow", "\\doteq", "\\mathbin", "\\mathrel", "\\relbar", "\\Relbar", "\\xrightarrow", "\\xleftarrow", "\\coprod", "\\bigvee", "\\bigwedge", "\\biguplus",
                    "\\bigcap", "\\bigcup", "\\prod", "\\sum", "\\bigotimes", "\\bigoplus", "\\bigodot", "\\bigsqcup"];
                words(match &*next {
                    "," => "\\dotsc",
                    "\\DOTSI" | "\\int" | "\\oint" | "\\iint" | "\\iiint" | "\\iiiint" | "\\idotsint" => "\\dotsi",
                    "\\DOTSX" => "\\dotsx",
                    next if binary.contains(&next) || next.starts_with("\\not") || symbol(Mode::Math, next).is_some_and(|sign| matches!(&*sign.group, "bin" | "rel")) => "\\dotsb",
                    _ => "\\dotso",
                })
            }
            "\\dotso" | "\\dotsc" | "\\cdots" => {
                let next = self.future()?.text.clone();
                let space = AFTER_DOTS.contains(&&*next) && !(name == "\\dotsc" && &*next == ",");
                Ok(Out::Words(format!("{}{}", if name == "\\cdots" { "\\@cdots" } else { "\\ldots" }, if space { "\\," } else { "" })))
            }
            "\\tag@literal" => if self.names.get("\\df@tag").is_some() { wrong("more than one \\tag") } else { words("\\gdef\\df@tag{\\text{#1}}") },
            _ => {
                let one = name == "\\bra@set";
                let (left, middle, double, right) = (self.arg(&[])?, Rc::new(self.arg(&[])?), Rc::new(self.arg(&[])?), self.arg(&[])?);
                let was = Box::new((self.names.get("|"), self.names.get("\\|")));
                self.names.groups.push(HashMap::new());
                let mid = |doubled| Some(Macro::Special(Special::Mid { doubled, one, single: middle.clone(), double: double.clone(), was: was.clone() }));
                self.names.set("|", mid(false), false);
                if !double.is_empty() {
                    self.names.set("\\|", mid(true), false);
                }
                let arg = self.arg(&[])?;
                self.deep += 1;
                if self.deep > 20 {
                    return wrong("too deep");
                }
                let mut all = self.expanded(right.into_iter().chain(arg).chain(left).collect())?;
                self.deep -= 1;
                self.names.end();
                all.reverse();
                tokens(all)
            }
        }
    }
}
enum Out {
    Tokens(Vec<Token>),
    Words(String),
}
fn implicit(name: &str) -> bool {
    matches!(name, "^" | "_" | "\\limits" | "\\nolimits")
}
fn words_of(words: &str) -> Res<Own> {
    let (mut lexer, mut tokens, mut args) = (Lexer::new(words), Vec::new(), 0);
    if words.contains('#') {
        let bare = words.replace("##", "");
        while bare.contains(&format!("#{}", args + 1)) {
            args += 1;
        }
    }
    loop {
        let token = lexer.next(false)?;
        if &*token.text == "EOF" {
            break;
        }
        tokens.push(token);
    }
    // Without arguments a doubled sign stays as it is, as in KaTeX.
    tokens.reverse();
    Ok(Own { tokens, args, ..Own::default() })
}

// ---- The parser ----

pub struct Parser {
    gullet: Gullet,
    next: Option<Token>,
    fenced: usize,
    display: bool,
    deep: usize,
}

/// The tree of a formula.
pub fn parse(tex: &str, display: bool) -> Res<Nodes> {
    let gullet = Gullet { lexer: Lexer::new(tex), stack: Vec::new(), names: Names::default(), mode: Mode::Math, count: 0, percent: false, tilde: false, deep: 0 };
    let mut parser = Parser { gullet, next: None, fenced: 0, display, deep: 0 };
    parser.gullet.names.groups.push(HashMap::new());
    let body = parser.expression(false, None)?;
    parser.expect("EOF")?;
    while !parser.gullet.names.groups.is_empty() {
        parser.gullet.names.end();
    }
    if parser.gullet.names.get("\\df@tag").is_none() {
        return Ok(body);
    }
    if !display {
        return wrong("\\tag works only in display equations");
    }
    let tag = parser.sub(vec![Token::new("\\df@tag")])?;
    Ok(vec![Node::new(Mode::Text, Kind::Tagged { body, tag })])
}

const SIZES: [&str; 11] = ["\\tiny", "\\sixptsize", "\\scriptsize", "\\footnotesize", "\\small", "\\normalsize", "\\large", "\\Large", "\\LARGE", "\\huge", "\\Huge"];
const DELIMITERS: [&str; 51] = [
    "(", "\\lparen", ")", "\\rparen", "[", "\\lbrack", "]", "\\rbrack", "\\{", "\\lbrace", "\\}", "\\rbrace", "\\lfloor", "\\rfloor", "\u{230a}", "\u{230b}", "\\lceil", "\\rceil", "\u{2308}", "\u{2309}",
    "<", ">", "\\langle", "\u{27e8}", "\\rangle", "\u{27e9}", "\\lt", "\\gt", "\\lvert", "\\rvert", "\\lVert", "\\rVert", "\\lgroup", "\\rgroup", "\u{27ee}", "\u{27ef}", "\\lmoustache", "\\rmoustache",
    "\u{23b0}", "\u{23b1}", "/", "\\backslash", "|", "\\vert", "\\|", "\\Vert", "\\uparrow", "\\Uparrow", "\\downarrow", "\\Downarrow", ".",
];

impl Parser {
    fn mode(&self) -> Mode {
        self.gullet.mode
    }
    fn fetch(&mut self) -> Res<Rc<str>> {
        if self.next.is_none() {
            self.next = Some(self.gullet.next()?);
        }
        Ok(self.next.as_ref().unwrap().text.clone())
    }
    fn is(&mut self, text: &str) -> Res<bool> {
        Ok(&*self.fetch()? == text)
    }
    fn consume(&mut self) {
        self.next = None;
    }
    fn expect(&mut self, text: &str) -> Res<()> {
        if !self.is(text)? {
            return wrong(format!("expected {text}"));
        }
        self.consume();
        Ok(())
    }
    fn spaces(&mut self) -> Res<()> {
        while self.is(" ")? {
            self.consume();
        }
        Ok(())
    }
    fn sub(&mut self, tokens: Vec<Token>) -> Res<Nodes> {
        let old = self.next.take();
        self.gullet.stack.push(Token::new("}"));
        self.gullet.stack.extend(tokens);
        let body = self.expression(false, None)?;
        self.expect("}")?;
        self.next = old;
        Ok(body)
    }
    fn node(&self, kind: Kind) -> Node {
        Node::new(self.mode(), kind)
    }

    fn expression(&mut self, infix: bool, until: Option<&str>) -> Res<Nodes> {
        self.deep += 1;
        if self.deep > 40 {
            return wrong("too deep");
        }
        let mut body = Vec::new();
        loop {
            if self.mode() == Mode::Math {
                self.spaces()?;
            }
            let next = self.fetch()?;
            if matches!(&*next, "}" | "\\endgroup" | "\\end" | "\\right" | "&") || until == Some(&*next) || infix && DATA.functions.get(&*next).is_some_and(|function| function.infix) {
                break;
            }
            match self.atom(until)? {
                None => break,
                Some(Node { kind: Kind::Nothing, .. }) => {}
                Some(node) => body.push(node),
            }
        }
        self.deep -= 1;
        if self.mode() == Mode::Text {
            ligatures(&mut body);
        }
        self.halves(body)
    }
    /// `a \over b` is a fraction.
    fn halves(&mut self, mut body: Nodes) -> Res<Nodes> {
        let infix = |node: &Node| matches!(node.kind, Kind::Infix { .. });
        let Some(at) = body.iter().position(infix) else { return Ok(body) };
        let after = body.split_off(at + 1);
        if after.iter().any(infix) {
            return wrong("more than one fraction in a group");
        }
        let Some(Node { kind: Kind::Infix { to, size }, .. }) = body.pop() else { unreachable!() };
        let mode = self.mode();
        let half = |mut nodes: Nodes| if matches!(&nodes[..], [Node { kind: Kind::Group { .. }, .. }]) { nodes.remove(0) } else { Node::new(mode, Kind::Group { body: nodes, open: false }) };
        let (over, under) = (half(body), half(after));
        if let Some(size) = size {
            return Ok(vec![self.node(Kind::Frac { over: over.into(), under: under.into(), continued: false, bar: size.number > 0.0, thick: Some(size), left: None, right: None })]);
        }
        Ok(vec![self.fraction(to, over, under)])
    }

    fn script(&mut self) -> Res<Node> {
        self.consume();
        self.spaces()?;
        loop {
            match self.group(Some("script"), None)? {
                None => return wrong("nothing to raise or lower"),
                Some(Node { kind: Kind::Nothing, .. }) => {}
                Some(node) => return Ok(node),
            }
        }
    }

    fn atom(&mut self, until: Option<&str>) -> Res<Option<Node>> {
        let mut base = self.group(None, until)?;
        if matches!(&base, Some(Node { kind: Kind::Nothing, .. })) || self.mode() == Mode::Text {
            return Ok(base);
        }
        let (mut sup, mut sub) = (None::<Node>, None::<Node>);
        loop {
            self.spaces()?;
            let next = self.fetch()?;
            match &*next {
                "\\limits" | "\\nolimits" => {
                    let on = &*next == "\\limits";
                    match base.as_mut().map(|base| &mut base.kind) {
                        Some(Kind::Op { limits, always, .. }) => (*limits, *always) = (on, true),
                        Some(Kind::Named { limits, always, .. }) => if *always { *limits = on },
                        _ => return wrong("limits without an operator"),
                    }
                    self.consume();
                }
                "^" => {
                    if sup.is_some() {
                        return wrong("double superscript");
                    }
                    sup = Some(self.script()?);
                }
                "_" => {
                    if sub.is_some() {
                        return wrong("double subscript");
                    }
                    sub = Some(self.script()?);
                }
                "'" => {
                    if sup.is_some() {
                        return wrong("double superscript");
                    }
                    let mut body = Vec::new();
                    while self.is("'")? {
                        body.push(self.node(Kind::Text("\\prime".into())));
                        self.consume();
                    }
                    if self.is("^")? {
                        body.push(self.script()?);
                    }
                    sup = Some(self.node(Kind::Group { body, open: false }));
                }
                other => {
                    let Some((low, _)) = DATA.letters.get(other) else { break };
                    let mut tokens = Vec::new();
                    while let Some((_, sign)) = DATA.letters.get(&*self.fetch()?).filter(|(own, _)| own == low) {
                        tokens.insert(0, Token::new(sign));
                        self.consume();
                    }
                    let body = Node::new(Mode::Math, Kind::Group { body: self.sub(tokens)?, open: false });
                    *(if *low { &mut sub } else { &mut sup }) = Some(body);
                }
            }
        }
        if sup.is_none() && sub.is_none() {
            return Ok(base);
        }
        Ok(Some(self.node(Kind::SupSub { base: base.map(Box::new), sup: sup.map(Box::new), sub: sub.map(Box::new) })))
    }

    /// A group in braces, a command with its arguments, or a sign. `name`: what it is an argument of.
    fn group(&mut self, name: Option<&str>, until: Option<&str>) -> Res<Option<Node>> {
        let text = self.fetch()?;
        if matches!(&*text, "{" | "\\begingroup") {
            self.consume();
            let open = &*text != "{";
            let end = if open { "\\endgroup" } else { "}" };
            self.gullet.names.groups.push(HashMap::new());
            let body = self.expression(false, Some(end))?;
            self.expect(end)?;
            self.gullet.names.end();
            return Ok(Some(self.node(Kind::Group { body, open })));
        }
        if let Some(node) = self.function(until, name)? {
            return Ok(Some(node));
        }
        if let Some(node) = self.sign()? {
            return Ok(Some(node));
        }
        if text.starts_with('\\') && !implicit(&text) {
            self.consume();
            return Ok(Some(self.unknown(&text)));
        }
        Ok(None)
    }
    /// A command nobody knows is shown in red.
    fn unknown(&self, name: &str) -> Node {
        let body = name.chars().map(|c| Node::new(Mode::Text, Kind::Text(c.into()))).collect();
        let words = self.node(Kind::Words { font: String::new(), body });
        self.node(Kind::Color { color: "#cc0000".into(), body: vec![words] })
    }

    fn function(&mut self, until: Option<&str>, name: Option<&str>) -> Res<Option<Node>> {
        let called = self.fetch()?;
        let Some(function) = DATA.functions.get(&*called) else { return Ok(None) };
        self.consume();
        if name.is_some() && !function.in_argument {
            return wrong(format!("{called} without arguments"));
        }
        match self.mode() {
            Mode::Text if !function.in_text => return wrong(format!("{called} in text")),
            Mode::Math if function.not_in_math => return wrong(format!("{called} in mathematics")),
            _ => {}
        }
        let (args, optional) = self.arguments(&function.kind, function.args, function.optional, &function.types, function.primitive)?;
        self.call(&called, &function.kind, args, optional, until).map(Some)
    }

    #[expect(clippy::type_complexity, reason = "arguments, and those that may be left out")]
    fn arguments(&mut self, kind: &str, count: usize, optional: usize, types: &[String], primitive: bool) -> Res<(Vec<Node>, Vec<Option<Node>>)> {
        let (mut args, mut left) = (Vec::new(), Vec::<Option<Node>>::new());
        for at in 0..count + optional {
            let may = at < optional;
            let mut wants = types.get(at).map(String::as_str);
            if primitive && wants.is_none() || kind == "sqrt" && at == 1 && left[0].is_none() {
                wants = Some("primitive");
            }
            let arg = self.argument(wants, may)?;
            match arg {
                arg if may => left.push(arg),
                Some(arg) => args.push(arg),
                None => return wrong("an argument is missing"),
            }
        }
        Ok((args, left))
    }
    fn argument(&mut self, wants: Option<&str>, optional: bool) -> Res<Option<Node>> {
        match wants {
            Some("color") => {
                let Some(text) = self.string(optional)? else { return Ok(None) };
                let hex = |text: &str| text.chars().all(|c| c.is_ascii_hexdigit());
                let color = match text.strip_prefix('#') {
                    Some(rest) if hex(rest) && matches!(rest.len(), 3 | 4 | 6 | 8) => text,
                    None if text.len() == 6 && hex(&text) => format!("#{text}"),
                    None if !text.is_empty() && text.chars().all(|c| c.is_ascii_alphabetic()) => text,
                    _ => return wrong("not a colour"),
                };
                Ok(Some(self.node(Kind::Raw(color))))
            }
            Some("size") => self.size(optional),
            Some("math") => self.grouped(optional, Some(Mode::Math)),
            Some("text") => self.grouped(optional, Some(Mode::Text)),
            Some("hbox") => Ok(self.grouped(optional, Some(Mode::Text))?.map(|group| Node::new(group.mode, Kind::Style { style: Style::Text, reset: true, body: vec![group] }))),
            Some("raw") => {
                self.gullet.spaces()?;
                let was = std::mem::replace(&mut self.gullet.percent, true);
                let text = self.string(optional);
                self.gullet.percent = was;
                Ok(text?.map(|text| self.node(Kind::Raw(text))))
            }
            Some("url") => {
                let was = (self.gullet.percent, self.gullet.tilde);
                (self.gullet.percent, self.gullet.tilde) = (true, true);
                let text = self.string(optional);
                (self.gullet.percent, self.gullet.tilde) = was;
                Ok(text?.map(|text| self.node(Kind::Raw(text))))
            }
            Some("primitive") => match self.group(Some("argument"), None)? {
                None => wrong("an argument is missing"),
                found => Ok(found),
            },
            _ => self.grouped(optional, None),
        }
    }
    fn string(&mut self, optional: bool) -> Res<Option<String>> {
        if !self.gullet.scan(optional)? {
            return Ok(None);
        }
        let mut text = String::new();
        loop {
            let next = self.fetch()?;
            self.consume();
            if &*next == "EOF" {
                return Ok(Some(text));
            }
            text.push_str(&next);
        }
    }
    fn grouped(&mut self, optional: bool, mode: Option<Mode>) -> Res<Option<Node>> {
        if !self.gullet.scan(optional)? {
            return Ok(None);
        }
        let outer = self.mode();
        self.gullet.mode = mode.unwrap_or(outer);
        self.gullet.names.groups.push(HashMap::new());
        let body = self.expression(false, Some("EOF"))?;
        self.expect("EOF")?;
        self.gullet.names.end();
        let node = self.node(Kind::Group { body, open: false });
        self.gullet.mode = outer;
        Ok(Some(node))
    }
    fn size(&mut self, optional: bool) -> Res<Option<Node>> {
        self.gullet.spaces()?;
        let mut text = if !optional && !self.gullet.next_is("{")? {
            let mut text = String::new();
            loop {
                let next = self.fetch()?;
                if &*next == "EOF" || !size_so_far(&format!("{text}{next}")) {
                    break;
                }
                text.push_str(&next);
                self.consume();
            }
            if text.is_empty() {
                return wrong("not a size");
            }
            text
        } else {
            match self.string(optional)? {
                Some(text) => text,
                None => return Ok(None),
            }
        };
        let blank = !optional && text.is_empty();
        if blank {
            text = "0pt".into();
        }
        let Some(value) = size_in(&text) else { return wrong("not a size") };
        Ok(Some(self.node(Kind::Size { value, blank })))
    }

    /// A letter or sign, with the accents written over it.
    fn sign(&mut self) -> Res<Option<Node>> {
        let token = self.fetch()?;
        if let Some(verb) = token.strip_prefix("\\verb").filter(|rest| rest.starts_with(|c: char| !c.is_ascii_alphabetic())) {
            self.consume();
            let (star, rest) = verb.strip_prefix('*').map_or((false, verb), |rest| (true, rest));
            let mut inside = rest.chars();
            (inside.next(), inside.next_back());
            return Ok(Some(Node::new(Mode::Text, Kind::Verb { body: inside.as_str().to_owned(), star })));
        }
        let mode = self.mode();
        let first: String = token.chars().take(1).collect();
        let mut text = match DATA.unicode.get(&first) {
            Some(made) if symbol(mode, &first).is_none() => format!("{made}{}", &token[first.len()..]),
            _ => token.to_string(),
        };
        let marks: Vec<char> = text.chars().skip(1).collect::<Vec<_>>().into_iter().rev().take_while(|c| mark(*c)).collect();
        if !marks.is_empty() {
            text.truncate(text.len() - marks.iter().map(|c| c.len_utf8()).sum::<usize>());
            match &*text {
                "i" => text = "\u{131}".into(),
                "j" => text = "\u{237}".into(),
                _ => {}
            }
        }
        let mut node = if let Some(found) = symbol(mode, &text) {
            self.node(match &*found.group {
                "mathord" => Kind::Math(text),
                "textord" => Kind::Text(text),
                "spacing" => Kind::Space(text),
                "bin" => Kind::Atom { family: "bin", text },
                "rel" => Kind::Atom { family: "rel", text },
                "open" => Kind::Atom { family: "open", text },
                "close" => Kind::Atom { family: "close", text },
                "punct" => Kind::Atom { family: "punct", text },
                "inner" => Kind::Atom { family: "inner", text },
                _ => Kind::Token(text),
            })
        } else if text.starts_with(|c: char| c >= '\u{80}') {
            Node::new(Mode::Text, Kind::Text(text))
        } else {
            return Ok(None);
        };
        self.consume();
        for accent in marks.into_iter().rev() {
            let Some(known) = DATA.accents.get(accent.encode_utf8(&mut [0; 4]) as &str) else { return wrong("unknown accent") };
            let label = known.math.as_ref().filter(|_| mode == Mode::Math).unwrap_or(&known.text).clone();
            node = self.node(Kind::Accent { label, stretchy: false, shifty: true, base: node.into() });
        }
        Ok(Some(node))
    }

    fn fraction(&self, name: &str, over: Node, under: Node) -> Node {
        let (left, right) = match name {
            "\\dbinom" | "\\binom" | "\\tbinom" => (Some("("), Some(")")),
            "\\\\bracefrac" => (Some("\\{"), Some("\\}")),
            "\\\\brackfrac" => (Some("["), Some("]")),
            _ => (None, None),
        };
        let continued = name == "\\cfrac";
        let bar = matches!(name, "\\cfrac" | "\\dfrac" | "\\frac" | "\\tfrac");
        let node = self.node(Kind::Frac { over: over.into(), under: under.into(), continued, bar, thick: None, left: left.map(str::to_owned), right: right.map(str::to_owned) });
        match name {
            _ if continued || name.starts_with("\\d") => self.node(Kind::Style { style: Style::Display, reset: false, body: vec![node] }),
            _ if name.starts_with("\\t") => self.node(Kind::Style { style: Style::Text, reset: false, body: vec![node] }),
            _ => node,
        }
    }

    fn call(&mut self, name: &str, kind: &str, args: Nodes, optional: Vec<Option<Node>>, until: Option<&str>) -> Res<Node> {
        let mut args = args.into_iter();
        let mut optional = optional.into_iter().flatten();
        let mut arg = || args.next().ok_or_else(|| Wrong("an argument is missing".into()));
        let size = |node: Node| match node.kind {
            Kind::Size { value, .. } => Ok(value),
            _ => wrong("not a size"),
        };
        let raw = |node: Node| match node.kind {
            Kind::Raw(text) => Ok(text),
            _ => wrong("not a word"),
        };
        let delimiter = |node: Node| match node.sign() {
            Some(sign) if DELIMITERS.contains(&sign) || matches!(sign, "\\updownarrow" | "\\Updownarrow") => Ok(sign.to_owned()),
            _ => wrong("not a delimiter"),
        };
        let bare = &name[1.min(name.len())..];
        let made = match kind {
            "accent" => {
                if !name.starts_with("\\") {
                    return wrong("not an accent");
                }
                if matches!(name, "\\'" | "\\`" | "\\^" | "\\~" | "\\=" | "\\u" | "\\." | "\\\"" | "\\c" | "\\r" | "\\H" | "\\v" | "\\textcircled") {
                    return Ok(Node::new(Mode::Text, Kind::Accent { label: name.into(), stretchy: false, shifty: true, base: arg()?.into() }));
                }
                let plain = matches!(name, "\\acute" | "\\grave" | "\\ddot" | "\\tilde" | "\\bar" | "\\breve" | "\\check" | "\\hat" | "\\vec" | "\\dot" | "\\mathring");
                let shifty = plain || matches!(name, "\\widehat" | "\\widetilde" | "\\widecheck");
                Kind::Accent { label: name.into(), stretchy: !plain, shifty, base: arg()?.bare().into() }
            }
            "accentUnder" => Kind::Under { label: name.into(), base: arg()?.into() },
            "xArrow" => Kind::Arrow { label: name.into(), body: arg()?.into(), below: optional.next().map(Box::new) },
            "mclass" => match name {
                "\\@binrel" => Kind::Class { class: arg()?.class(), body: arg()?.listed() },
                "\\stackrel" | "\\overset" | "\\underset" => {
                    let (moved, base) = (arg()?, arg()?);
                    let class = if name == "\\stackrel" { "rel" } else { base.class() };
                    let mode = base.mode;
                    let op = Node::new(mode, Kind::Op { name: None, body: Some(base.listed()), limits: true, always: true, symbol: false, flat: name != "\\stackrel" });
                    let (sup, sub) = if name == "\\underset" { (None, Some(moved)) } else { (Some(moved), None) };
                    let both = self.node(Kind::SupSub { base: Some(op.into()), sup: sup.map(Box::new), sub: sub.map(Box::new) });
                    Kind::Class { class, body: vec![both] }
                }
                "\\boldsymbol" | "\\bm" => {
                    let body = arg()?;
                    Kind::Class { class: body.class(), body: vec![self.node(Kind::Font { font: "boldsymbol".into(), body: body.into() })] }
                }
                _ => Kind::Class {
                    class: match name { "\\mathbin" => "bin", "\\mathrel" => "rel", "\\mathopen" => "open", "\\mathclose" => "close", "\\mathpunct" => "punct", "\\mathinner" => "inner", _ => "ord" },
                    body: arg()?.listed(),
                },
            },
            "pmb" => {
                let body = arg()?;
                Kind::Bold { class: body.class(), body: body.listed() }
            }
            "textord" => {
                let group = arg()?;
                let code: u32 = characters(&group, false)?.parse().map_err(|_| Wrong("not a number".into()))?;
                let Some(sign) = char::from_u32(code) else { return wrong("no such character") };
                Kind::Text(sign.into())
            }
            "color" => {
                let color = raw(arg()?)?;
                if name == "\\textcolor" {
                    Kind::Color { color, body: arg()?.listed() }
                } else {
                    self.gullet.names.set("\\current@color", Some(Macro::Words(color.as_str().into())), false);
                    Kind::Color { color, body: self.expression(true, until)? }
                }
            }
            "cr" => Kind::Newline(if self.gullet.next_is("[")? { self.size(true)?.map(size).transpose()? } else { None }),
            "internal" => {
                self.define(name)?;
                Kind::Nothing
            }
            "delimsizing" => {
                let delim = delimiter(arg()?.bare())?;
                let (bare, class) = match bare.as_bytes()[bare.len() - 1] {
                    b'l' => (&bare[..bare.len() - 1], "open"),
                    b'r' => (&bare[..bare.len() - 1], "close"),
                    b'm' => (&bare[..bare.len() - 1], "rel"),
                    _ => (bare, "ord"),
                };
                let size = ["big", "Big", "bigg", "Bigg"].iter().position(|own| *own == bare).unwrap_or(0) + 1;
                Kind::Delim { delim, size, class }
            }
            "leftright" => {
                let left = delimiter(arg()?)?;
                self.fenced += 1;
                let body = self.expression(false, None)?;
                self.fenced -= 1;
                if !self.is("\\right")? {
                    return wrong("\\left without \\right");
                }
                match self.function(None, None)? {
                    Some(Node { kind: Kind::Right { delim, color }, .. }) => Kind::Fenced { body, left, right: delim, color },
                    _ => return wrong("\\left without \\right"),
                }
            }
            "leftright-right" => {
                let color = match self.gullet.names.get("\\current@color") {
                    Some(Macro::Words(color)) => Some(color.to_string()),
                    _ => None,
                };
                Kind::Right { delim: delimiter(arg()?)?, color }
            }
            "middle" => {
                let delim = delimiter(arg()?)?;
                if self.fenced == 0 {
                    return wrong("\\middle without \\left");
                }
                Kind::Middle(delim)
            }
            "enclose" => match name {
                "\\phase" => return wrong("\\phase is not drawn"),
                "\\colorbox" => Kind::Enclose { label: bare.into(), back: Some(raw(arg()?)?), border: None, body: arg()?.into() },
                "\\fcolorbox" => Kind::Enclose { label: bare.into(), border: Some(raw(arg()?)?), back: Some(raw(arg()?)?), body: arg()?.into() },
                _ => Kind::Enclose { label: bare.into(), back: None, border: None, body: arg()?.into() },
            },
            "text" => match name {
                "\\hline" | "\\hdashline" | "\\)" | "\\]" => return wrong(format!("{name} out of place")),
                _ => Kind::Words { font: bare.into(), body: arg()?.listed() },
            },
            "environment" => return self.environment(name, arg()?),
            "font" => match name {
                "\\rm" | "\\sf" | "\\tt" | "\\bf" | "\\it" | "\\cal" => {
                    let body = self.expression(true, until)?;
                    Kind::Font { font: format!("math{bare}"), body: self.node(Kind::Group { body, open: false }).into() }
                }
                _ => {
                    let font = match name { "\\Bbb" => "mathbb", "\\bold" => "mathbf", "\\frak" => "mathfrak", _ => bare };
                    Kind::Font { font: font.into(), body: arg()?.bare().into() }
                }
            },
            "genfrac" if name == "\\genfrac" => {
                let side = |node: Node, want| match node.bare().kind {
                    Kind::Atom { family, text } if family == want && text != "." => Some(text),
                    _ => None,
                };
                let (left, right) = (side(arg()?, "open"), side(arg()?, "close"));
                let Kind::Size { value, blank } = arg()?.kind else { return wrong("not a size") };
                let style = match arg()?.listed().first() {
                    None => None,
                    Some(Node { kind: Kind::Text(text), .. }) => match &**text { "0" => Some(Style::Display), "1" => Some(Style::Text), "2" => Some(Style::Script), "3" => Some(Style::ScriptScript), _ => None },
                    Some(_) => return wrong("not a style"),
                };
                let (over, under) = (arg()?, arg()?);
                let frac = self.node(Kind::Frac { over: over.into(), under: under.into(), continued: false, bar: blank || value.number > 0.0, thick: (!blank).then_some(value), left, right });
                return Ok(match style {
                    Some(style) => self.node(Kind::Style { style, reset: false, body: vec![frac] }),
                    None => frac,
                });
            }
            "genfrac" => {
                let (over, under) = (arg()?, arg()?);
                return Ok(self.fraction(name, over, under));
            }
            "infix" => Kind::Infix {
                to: match name { "\\choose" => "\\binom", "\\atop" => "\\\\atopfrac", "\\brace" => "\\\\bracefrac", "\\brack" => "\\\\brackfrac", _ => "\\frac" },
                size: if name == "\\above" { Some(size(arg()?)?) } else { None },
            },
            "horizBrace" => Kind::Brace { label: name.into(), over: name.contains("\\over"), base: arg()?.into() },
            "hbox" => Kind::Box(arg()?.listed()),
            // Links and the like are not trusted, as in Klein: KaTeX shows their name.
            "href" | "html" | "includegraphics" => return Ok(self.unknown(name)),
            "htmlmathml" => Kind::Either(arg()?.listed()),
            "kern" => Kind::Kern(size(arg()?)?),
            "lap" => Kind::Lap { side: match name { "\\mathllap" => "left", "\\mathrlap" => "right", _ => "both" }, body: arg()?.into() },
            "styling" if matches!(name, "$" | "\\(") => {
                let outer = std::mem::replace(&mut self.gullet.mode, Mode::Math);
                let close = if name == "$" { "$" } else { "\\)" };
                let body = self.expression(false, Some(close))?;
                self.expect(close)?;
                self.gullet.mode = outer;
                Kind::Style { style: Style::Text, reset: true, body }
            }
            "styling" => {
                let body = self.expression(true, until)?;
                let style = match name { "\\displaystyle" => Style::Display, "\\textstyle" => Style::Text, "\\scriptstyle" => Style::Script, _ => Style::ScriptScript };
                Kind::Style { style, reset: false, body }
            }
            "sizing" => {
                let body = self.expression(false, until)?;
                Kind::Sizing { size: SIZES.iter().position(|own| *own == name).unwrap_or(5) + 1, body }
            }
            "mathchoice" => Kind::Choice(Box::new([arg()?.listed(), arg()?.listed(), arg()?.listed(), arg()?.listed()])),
            "op" => {
                let op = |name: &str, limits, symbol| Kind::Op { name: Some(name.into()), body: None, limits, always: false, symbol, flat: false };
                match name {
                    "\\mathop" => Kind::Op { name: None, body: Some(arg()?.listed()), limits: false, always: false, symbol: false, flat: false },
                    "\\det" | "\\gcd" | "\\inf" | "\\lim" | "\\max" | "\\min" | "\\Pr" | "\\sup" => op(name, true, false),
                    "\\int" | "\\iint" | "\\iiint" | "\\oint" | "\\oiint" | "\\oiiint" => op(name, false, true),
                    "\u{222b}" => op("\\int", false, true),
                    "\u{222c}" => op("\\iint", false, true),
                    "\u{222d}" => op("\\iiint", false, true),
                    "\u{222e}" => op("\\oint", false, true),
                    "\u{222f}" => op("\\oiint", false, true),
                    "\u{2230}" => op("\\oiiint", false, true),
                    "\u{220f}" => op("\\prod", true, true),
                    "\u{2210}" => op("\\coprod", true, true),
                    "\u{2211}" => op("\\sum", true, true),
                    "\u{22c0}" => op("\\bigwedge", true, true),
                    "\u{22c1}" => op("\\bigvee", true, true),
                    "\u{22c2}" => op("\\bigcap", true, true),
                    "\u{22c3}" => op("\\bigcup", true, true),
                    "\u{2a00}" => op("\\bigodot", true, true),
                    "\u{2a01}" => op("\\bigoplus", true, true),
                    "\u{2a02}" => op("\\bigotimes", true, true),
                    "\u{2a04}" => op("\\biguplus", true, true),
                    "\u{2a06}" => op("\\bigsqcup", true, true),
                    "\\coprod" | "\\bigvee" | "\\bigwedge" | "\\biguplus" | "\\bigcap" | "\\bigcup" | "\\intop" | "\\prod" | "\\sum" | "\\bigotimes" | "\\bigoplus" | "\\bigodot" | "\\bigsqcup" | "\\smallint" => op(name, true, true),
                    _ => op(name, false, false),
                }
            }
            "operatorname" => Kind::Named { body: arg()?.listed(), always: name == "\\operatornamewithlimits", limits: false },
            "overline" => Kind::Overline(arg()?.into()),
            "underline" => Kind::Underline(arg()?.into()),
            "phantom" => Kind::Phantom(arg()?.listed()),
            "vphantom" => Kind::UprightPhantom(arg()?.into()),
            "raisebox" => Kind::Raise { by: size(arg()?)?, body: arg()?.into() },
            "rule" => Kind::Rule { width: size(arg()?)?, height: size(arg()?)?, shift: optional.next().map(size).transpose()? },
            "smash" => {
                let (mut height, mut depth) = (true, true);
                if let Some(which) = optional.next() {
                    (height, depth) = (false, false);
                    for letter in which.listed() {
                        match letter.sign() {
                            Some("t") => height = true,
                            Some("b") => depth = true,
                            Some(_) => {
                                (height, depth) = (false, false);
                                break;
                            }
                            None => return wrong("not a letter"),
                        }
                    }
                }
                Kind::Smash { body: arg()?.into(), height, depth }
            }
            "sqrt" => Kind::Root { body: arg()?.into(), index: optional.next().map(Box::new) },
            "vcenter" => Kind::Centred(arg()?.into()),
            _ => return wrong(format!("{name} is not drawn")),
        };
        Ok(self.node(made))
    }

    /// `\def` and the like.
    fn define(&mut self, name: &str) -> Res<()> {
        let called = |token: &Token| if matches!(&*token.text, "\\" | "{" | "}" | "$" | "&" | "#" | "^" | "_" | "EOF") { wrong("not the name of a command") } else { Ok(token.text.clone()) };
        match name {
            "\\relax" => Ok(()),
            "\\global" | "\\long" | "\\\\globallong" => {
                self.spaces()?;
                let next = self.fetch()?;
                let to = match &*next {
                    "\\global" => "\\global",
                    "\\long" | "\\\\globallong" => "\\\\globallong",
                    "\\def" | "\\gdef" => "\\gdef",
                    "\\edef" | "\\xdef" => "\\xdef",
                    "\\let" => "\\\\globallet",
                    "\\futurelet" => "\\\\globalfuture",
                    _ => return wrong("nothing to define"),
                };
                if name != "\\long" {
                    self.next = Some(Token::new(to));
                }
                self.function(None, None).map(|_| ())
            }
            "\\def" | "\\gdef" | "\\edef" | "\\xdef" => {
                let to = called(&self.gullet.pop()?)?;
                let (mut args, mut insert, mut delims) = (0, None, vec![Vec::new()]);
                while !self.gullet.next_is("{")? {
                    let token = self.gullet.pop()?;
                    match &*token.text {
                        "#" => {
                            if self.gullet.next_is("{")? {
                                insert = Some(self.gullet.future()?.clone());
                                delims[args].push("{".into());
                                break;
                            }
                            if self.gullet.pop()?.text.parse() != Ok(args + 1) {
                                return wrong("arguments out of order");
                            }
                            args += 1;
                            delims.push(Vec::new());
                        }
                        "EOF" => return wrong("a definition without an end"),
                        _ => delims[args].push(token.text),
                    }
                }
                let mut tokens = self.gullet.arg(&[])?;
                if let Some(insert) = insert {
                    tokens.insert(0, insert);
                }
                if matches!(name, "\\edef" | "\\xdef") {
                    tokens = self.gullet.expanded(tokens)?;
                    tokens.reverse();
                }
                self.gullet.names.set(&to, Some(Macro::Own(Rc::new(Own { tokens, args, delims: Some(delims), fixed: false }))), matches!(name, "\\gdef" | "\\xdef"));
                Ok(())
            }
            _ => {
                let to = called(&self.gullet.pop()?)?;
                let after = if matches!(name, "\\let" | "\\\\globallet") {
                    self.gullet.spaces()?;
                    let mut token = self.gullet.pop()?;
                    if &*token.text == "=" {
                        token = self.gullet.pop()?;
                        if &*token.text == " " {
                            token = self.gullet.pop()?;
                        }
                    }
                    (None, token)
                } else {
                    (Some(self.gullet.pop()?), self.gullet.pop()?)
                };
                let (middle, token) = after;
                let value = self.gullet.names.get(&token.text).unwrap_or_else(|| {
                    let fixed = !self.gullet.expandable(&token.text);
                    Macro::Own(Rc::new(Own { tokens: vec![Token { fixed: true, ..token.clone() }], fixed, ..Own::default() }))
                });
                self.gullet.names.set(&to, Some(value), name.starts_with("\\\\"));
                if let Some(middle) = middle {
                    self.gullet.stack.extend([token, middle]);
                }
                Ok(())
            }
        }
    }

    fn environment(&mut self, name: &str, group: Node) -> Res<Node> {
        let env = characters(&group, true)?;
        if name == "\\end" {
            return Ok(self.node(Kind::Name(env)));
        }
        let Some(count) = DATA.environments.get(&env) else { return wrong(format!("no environment {env}")) };
        let (args, _) = self.arguments("environment", *count, 0, &[], false)?;
        let node = self.table(&env, args.into_iter().next())?;
        if !self.is("\\end")? {
            return wrong("expected \\end");
        }
        match self.function(None, None)? {
            Some(Node { kind: Kind::Name(end), .. }) if end == env => Ok(node),
            _ => wrong(format!("{env} does not end")),
        }
    }

    fn table(&mut self, env: &str, arg: Option<Node>) -> Res<Node> {
        let align = |to: f64| Column::Align { to, before: None, after: None };
        let plain = Rows { stretch: None, single: false, empty: false, most: None, style: if env.starts_with('d') { Style::Display } else { Style::Text }, tags: None, strict: false };
        let side = |letter: &str| match letter { "l" => Some(0.0), "c" => Some(0.5), "r" => Some(1.0), _ => None };
        let listed = arg.map(Node::listed);
        // One that ends with a star is not numbered, and one that is part of another formula neither.
        let tags = || (!env.contains("ed")).then(|| !env.contains('*'));
        if matches!(env.trim_end_matches('*'), "gather" | "align" | "alignat" | "equation" | "CD") && !self.display {
            return wrong(format!("{env} works only in display equations"));
        }
        Ok(match env {
            "array" | "darray" | "subarray" => {
                let columns = listed.unwrap_or_default().iter().map(|node| match node.sign() {
                    Some("|") if env != "subarray" => Ok(Column::Line { dashed: false }),
                    Some(":") if env != "subarray" => Ok(Column::Line { dashed: true }),
                    Some(letter) if side(letter).is_some() && !(env == "subarray" && letter == "r") => Ok(align(side(letter).unwrap())),
                    _ => wrong("unknown column"),
                }).collect::<Res<Vec<_>>>()?;
                let small = env == "subarray";
                if small && columns.len() > 1 {
                    return wrong("subarray has one column");
                }
                let rows = if small { Rows { stretch: Some(0.5), style: Style::Script, ..plain } } else { Rows { most: Some(columns.len()), ..plain } };
                let mut array = self.rows(rows)?;
                if small && array.rows.first().is_some_and(|row| row.len() > 1) {
                    return wrong("subarray has one column");
                }
                (array.columns, array.outside) = (columns, !small);
                self.node(Kind::Array(Box::new(array)))
            }
            "smallmatrix" => {
                let mut array = self.rows(Rows { stretch: Some(0.5), style: Style::Script, ..plain })?;
                array.separation = Separation::Small;
                self.node(Kind::Array(Box::new(array)))
            }
            "cases" | "dcases" | "rcases" | "drcases" => {
                let mut array = self.rows(Rows { stretch: Some(1.2), ..plain })?;
                array.columns = [1.0, 0.0].map(|after| Column::Align { to: 0.0, before: Some(0.0), after: Some(after) }).into();
                let body = vec![self.node(Kind::Array(Box::new(array)))];
                let (left, right) = if env.contains('r') { (".", "\\}") } else { ("\\{", ".") };
                self.node(Kind::Fenced { body, left: left.into(), right: right.into(), color: None })
            }
            "align" | "align*" | "aligned" | "split" | "alignat" | "alignat*" | "alignedat" => {
                let split = env == "split";
                let rows = Rows { style: Style::Display, empty: true, most: split.then_some(2), strict: split, tags: if split { None } else { tags() }, ..plain };
                let mut array = self.rows(rows)?;
                let pairs = match listed {
                    Some(nodes) => {
                        let number = characters(&Node::new(Mode::Math, Kind::Group { body: nodes, open: false }), false)?;
                        Some(number.parse::<usize>().ok().filter(|count| (1..1000).contains(count)).ok_or_else(|| Wrong("not a number of columns".into()))?)
                    }
                    None => None,
                };
                let mut count = pairs.map_or(0, |pairs| pairs * 2);
                for row in &mut array.rows {
                    for cell in row.iter_mut().skip(1).step_by(2) {
                        // So that a sign there has the room of one between two others.
                        if let Kind::Style { body, .. } = &mut cell.kind && let Kind::Group { body, .. } = &mut body[0].kind {
                            body.insert(0, Node::new(Mode::Math, Kind::Group { body: Vec::new(), open: false }));
                        }
                    }
                    match pairs {
                        Some(pairs) if row.len() > pairs * 2 => return wrong("too many columns"),
                        Some(_) => {}
                        None => count = count.max(row.len()),
                    }
                }
                array.columns = (0..count).map(|at| {
                    let before = if at > 0 && at % 2 == 0 && pairs.is_none() { 1.0 } else { 0.0 };
                    Column::Align { to: if at % 2 == 1 { 0.0 } else { 1.0 }, before: Some(before), after: Some(0.0) }
                }).collect();
                (array.jot, array.separation) = (true, Separation::Align);
                self.node(Kind::Array(Box::new(array)))
            }
            "gathered" | "gather" | "gather*" => {
                let mut array = self.rows(Rows { style: Style::Display, empty: true, strict: true, tags: tags(), ..plain })?;
                (array.columns, array.jot) = (vec![align(0.5)], true);
                self.node(Kind::Array(Box::new(array)))
            }
            "equation" | "equation*" => {
                let array = self.rows(Rows { style: Style::Display, empty: true, single: true, most: Some(1), strict: true, tags: tags(), ..plain })?;
                self.node(Kind::Array(Box::new(array)))
            }
            "CD" => return wrong("CD is not drawn"),
            _ => {
                let mut to = 0.5;
                if env.ends_with('*') {
                    self.spaces()?;
                    if self.is("[")? {
                        self.consume();
                        self.spaces()?;
                        let letter = self.fetch()?;
                        to = side(&letter).ok_or_else(|| Wrong("expected l, c or r".into()))?;
                        self.consume();
                        self.spaces()?;
                        self.expect("]")?;
                    }
                }
                let mut array = self.rows(plain)?;
                array.columns = vec![align(to); array.rows.iter().map(Vec::len).max().unwrap_or(0)];
                let node = self.node(Kind::Array(Box::new(array)));
                let (left, right) = match env.trim_end_matches('*') {
                    "pmatrix" => ("(", ")"),
                    "bmatrix" => ("[", "]"),
                    "Bmatrix" => ("\\{", "\\}"),
                    "vmatrix" => ("|", "|"),
                    "Vmatrix" => ("\\Vert", "\\Vert"),
                    _ => return Ok(node),
                };
                self.node(Kind::Fenced { body: vec![node], left: left.into(), right: right.into(), color: None })
            }
        })
    }

    fn lines(&mut self) -> Res<Vec<bool>> {
        let mut lines = Vec::new();
        self.spaces()?;
        if self.is("\\relax")? {
            self.consume();
            self.spaces()?;
        }
        loop {
            let next = self.fetch()?;
            if !matches!(&*next, "\\hline" | "\\hdashline") {
                return Ok(lines);
            }
            self.consume();
            lines.push(&*next == "\\hdashline");
            self.spaces()?;
        }
    }

    fn rows(&mut self, how: Rows) -> Res<Array> {
        self.gullet.names.groups.push(HashMap::new());
        if !how.single {
            self.gullet.names.set("\\cr", Some(Macro::Words("\\\\\\relax".into())), false);
        }
        let stretch = match how.stretch {
            Some(stretch) => stretch,
            None => match self.gullet.as_text("\\arraystretch")? {
                None => 1.0,
                Some(text) => text.trim().parse().ok().filter(|stretch| *stretch > 0.0 && *stretch < 1000.0).ok_or_else(|| Wrong("not a stretch".into()))?,
            },
        };
        self.gullet.names.groups.push(HashMap::new());
        let (mut rows, mut row, mut gaps, mut tags) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        let numbered = how.tags == Some(true);
        let begin = |parser: &mut Parser| if numbered {
            parser.gullet.names.set("\\@eqnsw", Some(Macro::Words("1".into())), true);
        };
        let end = |parser: &mut Parser, tags: &mut Vec<Tag>| -> Res<()> {
            if how.tags.is_none() {
                return Ok(());
            }
            if parser.gullet.names.get("\\df@tag").is_some() {
                let own = parser.sub(vec![Token::new("\\df@tag")])?;
                parser.gullet.names.set("\\df@tag", None, true);
                tags.push(Tag::Own(own));
            } else {
                // `\nonumber` sets it to tokens rather than to a word.
                let on = numbered && matches!(parser.gullet.names.get("\\@eqnsw"), Some(Macro::Words(on)) if &*on == "1");
                tags.push(if on { Tag::Number } else { Tag::None });
            }
            Ok(())
        };
        begin(self);
        let mut lines = vec![self.lines()?];
        loop {
            let cell = self.expression(false, Some(if how.single { "\\end" } else { "\\\\" }))?;
            self.gullet.names.end();
            self.gullet.names.groups.push(HashMap::new());
            let empty = cell.is_empty();
            let group = self.node(Kind::Group { body: cell, open: false });
            row.push(self.node(Kind::Style { style: how.style, reset: true, body: vec![group] }));
            let next = self.fetch()?;
            match &*next {
                "&" => {
                    if how.most == Some(row.len()) && (how.single || how.strict) {
                        return wrong("too many columns");
                    }
                    self.consume();
                }
                "\\end" => {
                    end(self, &mut tags)?;
                    let last = (rows.len() > 0 || !how.empty) && row.len() == 1 && empty && matches!(tags.last(), None | Some(Tag::None));
                    if !last {
                        rows.push(row);
                    }
                    if lines.len() < rows.len() + 1 {
                        lines.push(Vec::new());
                    }
                    break;
                }
                "\\\\" => {
                    self.consume();
                    let gap = if self.gullet.next_is(" ")? { None } else { self.size(true)? };
                    gaps.push(gap.and_then(|node| match node.kind { Kind::Size { value, .. } => Some(value), _ => None }));
                    end(self, &mut tags)?;
                    lines.push(self.lines()?);
                    rows.push(std::mem::take(&mut row));
                    begin(self);
                }
                _ => return wrong("expected & or \\\\ or \\end"),
            }
            if rows.len() > 2000 || row.len() > 2000 {
                return wrong("too large");
            }
        }
        self.gullet.names.end();
        self.gullet.names.end();
        Ok(Array { jot: false, stretch, rows, columns: Vec::new(), gaps, outside: false, lines, separation: Separation::None, tags })
    }
}

/// How the rows of an environment are read.
#[derive(Clone, Copy)]
struct Rows {
    stretch: Option<f64>,
    single: bool,
    /// A single empty row stays.
    empty: bool,
    most: Option<usize>,
    /// Whether more columns than that are a mistake.
    strict: bool,
    style: Style,
    /// Whether rows can have a tag, and have a number without one.
    tags: Option<bool>,
}

fn characters(group: &Node, spaces: bool) -> Res<String> {
    let Kind::Group { body, .. } = &group.kind else { return wrong("not a group") };
    body.iter().map(|node| match &node.kind {
        Kind::Text(text) => Ok(text.as_str()),
        Kind::Space(text) if spaces && text == " " => Ok(" "),
        _ => wrong("not plain characters"),
    }).collect()
}

fn ligatures(body: &mut Nodes) {
    let is = |node: Option<&Node>, text: &str| matches!(node, Some(Node { kind: Kind::Text(own), .. }) if own == text);
    let mut at = 0;
    while at + 1 < body.len() {
        for sign in ["-", "'", "`"] {
            if is(body.get(at), sign) && is(body.get(at + 1), sign) {
                let count = if sign == "-" && is(body.get(at + 2), sign) { 3 } else { 2 };
                body.splice(at..at + count, [Node::new(Mode::Text, Kind::Text(sign.repeat(count)))]);
                break;
            }
        }
        at += 1;
    }
}

/// `/^[-+]? *(?:$|\d+|\d+\.\d*|\.\d*) *[a-z]{0,2} *$/`
fn size_so_far(text: &str) -> bool {
    let rest = text.strip_prefix(['-', '+']).unwrap_or(text).trim_start_matches(' ');
    if rest.is_empty() {
        return true;
    }
    let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    let digits = after.len() < rest.len();
    let after = match after.strip_prefix('.') {
        Some(after) => after.trim_start_matches(|c: char| c.is_ascii_digit()),
        None if digits => after,
        None => return false,
    };
    let unit = after.trim_start_matches(' ');
    let end = unit.trim_start_matches(|c: char| c.is_ascii_lowercase());
    unit.len() - end.len() <= 2 && end.trim_start_matches(' ').is_empty()
}

/// `/([-+]?) *(\d+(?:\.\d*)?|\.\d+) *([a-z]{2})/` and a unit there is.
fn size_in(text: &str) -> Option<Size> {
    let chars: Vec<char> = text.chars().collect();
    (0..chars.len()).find_map(|from| {
        let mut at = from;
        let mut number = String::new();
        if matches!(chars[at], '-' | '+') {
            number.push(chars[at]);
            at += 1;
        }
        let skip = |at: &mut usize| while chars.get(*at) == Some(&' ') { *at += 1 };
        skip(&mut at);
        let start = number.len();
        while let Some(c) = chars.get(at).filter(|c| c.is_ascii_digit() || **c == '.' && !number.contains('.')) {
            number.push(*c);
            at += 1;
        }
        if !number[start..].contains(|c: char| c.is_ascii_digit()) {
            return None;
        }
        skip(&mut at);
        let unit: String = chars.get(at..at + 2)?.iter().collect();
        Some((number.parse().ok()?, unit)).filter(|(_, unit)| unit.chars().all(|c| c.is_ascii_lowercase()))
    }).and_then(|(number, unit)| UNITS.iter().find(|own| **own == unit).map(|unit| Size { number, unit }))
}
