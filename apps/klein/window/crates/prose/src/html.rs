//! The HTML of a block as a tree. It only has to read what `markdown` writes: the tags that are kept, without surprises but
//! for raw ones an agent left open.

use crate::js::is_space;
use std::rc::Rc;

#[derive(Clone, Debug)]
pub(crate) enum Node {
    Text(Rc<str>),
    Element(Rc<Element>),
}

#[derive(Debug, PartialEq)]
pub(crate) struct Element {
    pub tag: String,
    pub attributes: Vec<(String, String)>,
    pub children: Vec<Node>,
}

impl PartialEq for Node {
    fn eq(&self, other: &Node) -> bool {
        match (self, other) {
            (Node::Text(a), Node::Text(b)) => Rc::ptr_eq(a, b) || a == b,
            (Node::Element(a), Node::Element(b)) => Rc::ptr_eq(a, b) || a == b,
            _ => false,
        }
    }
}

impl Node {
    pub fn element(&self) -> Option<&Rc<Element>> {
        match self {
            Node::Element(element) => Some(element),
            Node::Text(_) => None,
        }
    }
    pub fn is_blank(&self) -> bool {
        matches!(self, Node::Text(text) if text.chars().all(is_space))
    }
}

impl Element {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.attributes.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }
    pub fn is(&self, class: &str) -> bool {
        self.get("class").is_some_and(|all| all.split(' ').any(|one| one == class))
    }
}

/// Tags that begin a block of their own, which ends an open paragraph.
pub(crate) fn is_block(tag: &str) -> bool {
    matches!(tag, "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "ul" | "ol" | "li" | "blockquote" | "details" | "summary" | "div" | "pre" | "table" | "thead" | "tbody" | "tr" | "th" | "td" | "hr")
}

pub(crate) fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let found = rest[1..].find(';').filter(|end| *end <= 32).and_then(|end| Some((entity(&rest[1..=end])?, end + 2)));
        match found {
            Some((char, length)) => {
                out.push_str(&char);
                rest = &rest[length..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn entity(name: &str) -> Option<String> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return Some(char::from_u32(code).filter(|char| *char != '\0').unwrap_or('\u{fffd}').to_string());
    }
    // Of the two thousand names, those that stand in texts.
    let char = match name {
        "amp" => "&", "lt" => "<", "gt" => ">", "quot" => "\"", "apos" => "'", "nbsp" => "\u{a0}", "copy" => "©", "reg" => "®", "trade" => "™", "hellip" => "…",
        "mdash" => "—", "ndash" => "–", "lsquo" => "‘", "rsquo" => "’", "ldquo" => "“", "rdquo" => "”", "sbquo" => "‚", "bdquo" => "„", "laquo" => "«", "raquo" => "»",
        "lsaquo" => "‹", "rsaquo" => "›", "bull" => "•", "middot" => "·", "deg" => "°", "plusmn" => "±", "times" => "×", "divide" => "÷", "minus" => "−", "ne" => "≠",
        "le" => "≤", "ge" => "≥", "asymp" => "≈", "infin" => "∞", "sum" => "∑", "prod" => "∏", "radic" => "√", "int" => "∫", "part" => "∂", "larr" => "←", "uarr" => "↑",
        "rarr" => "→", "darr" => "↓", "harr" => "↔", "rArr" => "⇒", "lArr" => "⇐", "hArr" => "⇔", "euro" => "€", "pound" => "£", "yen" => "¥", "cent" => "¢", "sect" => "§",
        "para" => "¶", "dagger" => "†", "Dagger" => "‡", "permil" => "‰", "frac12" => "½", "frac14" => "¼", "frac34" => "¾", "sup1" => "¹", "sup2" => "²", "sup3" => "³",
        "micro" => "µ", "ensp" => "\u{2002}", "emsp" => "\u{2003}", "thinsp" => "\u{2009}", "zwnj" => "\u{200c}", "zwj" => "\u{200d}", "shy" => "\u{ad}", "check" => "✓",
        "cross" => "✗", "star" => "☆", "starf" => "★", "hearts" => "♥", "alpha" => "α", "beta" => "β", "gamma" => "γ", "delta" => "δ", "epsilon" => "ε", "theta" => "θ",
        "lambda" => "λ", "mu" => "μ", "pi" => "π", "sigma" => "σ", "phi" => "φ", "omega" => "ω", "Delta" => "Δ", "Sigma" => "Σ", "Omega" => "Ω", "Pi" => "Π",
        "auml" => "ä", "ouml" => "ö", "uuml" => "ü", "Auml" => "Ä", "Ouml" => "Ö", "Uuml" => "Ü", "szlig" => "ß", "eacute" => "é", "egrave" => "è", "ecirc" => "ê",
        "agrave" => "à", "aacute" => "á", "acirc" => "â", "ccedil" => "ç", "ntilde" => "ñ", "aring" => "å", "aelig" => "æ", "oslash" => "ø", "iexcl" => "¡", "iquest" => "¿",
        _ => return None,
    };
    Some(char.to_owned())
}

struct Open {
    tag: String,
    attributes: Vec<(String, String)>,
    children: Vec<Node>,
}

fn close(stack: &mut Vec<Open>) {
    if stack.len() > 1
        && let Some(Open { tag, attributes, children }) = stack.pop()
        && let Some(parent) = stack.last_mut()
    {
        parent.children.push(Node::Element(Rc::new(Element { tag, attributes, children })));
    }
}

pub(crate) fn parse(html: &str) -> Vec<Node> {
    let mut stack = vec![Open { tag: String::new(), attributes: Vec::new(), children: Vec::new() }];
    let mut rest = html;
    while !rest.is_empty() {
        let end = rest.find('<').unwrap_or(rest.len());
        if end > 0 {
            stack.last_mut().expect("the root stays").children.push(Node::Text(unescape(&rest[..end]).into()));
            rest = &rest[end..];
            continue;
        }
        let Some(end) = tag_end(rest) else {
            stack.last_mut().expect("the root stays").children.push(Node::Text(unescape(rest).into()));
            break;
        };
        let inner = &rest[1..end];
        rest = &rest[end + 1..];
        if let Some(name) = inner.strip_prefix('/') {
            // An end without a beginning is nothing.
            if let Some(at) = stack.iter().rposition(|open| open.tag == name).filter(|at| *at > 0) {
                while stack.len() > at {
                    close(&mut stack);
                }
            }
            continue;
        }
        let name = inner.split([' ', '/']).next().unwrap_or("").to_owned();
        if is_block(&name) && stack.last().is_some_and(|open| open.tag == "p") {
            close(&mut stack);
        }
        let attributes = attributes(&inner[name.len()..]);
        stack.push(Open { tag: name.clone(), attributes, children: Vec::new() });
        if matches!(name.as_str(), "br" | "wbr" | "hr" | "img" | "input") {
            close(&mut stack);
        }
    }
    while stack.len() > 1 {
        close(&mut stack);
    }
    stack.pop().map(|root| root.children).unwrap_or_default()
}

fn tag_end(text: &str) -> Option<usize> {
    let mut quoted = false;
    text.bytes().position(|byte| {
        quoted ^= byte == b'"';
        byte == b'>' && !quoted
    })
}

fn attributes(mut text: &str) -> Vec<(String, String)> {
    let mut all = Vec::new();
    while let Some((name, rest)) = text.split_once("=\"") {
        let Some((value, rest)) = rest.split_once('"') else { break };
        all.push((name.trim().to_owned(), unescape(value)));
        text = rest;
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_is_left_open() {
        let tree = parse("<p>a &amp; <b>b<br>c</p>\n<hr><details><summary>s</summary>x");
        let p = tree[0].element().unwrap();
        assert_eq!((p.tag.as_str(), p.children.len()), ("p", 2));
        assert_eq!(p.children[0], Node::Text("a & ".into()));
        assert_eq!(p.children[1].element().unwrap().children.len(), 3);
        assert!(tree[1].is_blank());
        assert_eq!(tree[3].element().unwrap().tag, "details");
        assert_eq!(parse("<a href=\"x\" title=\"a &lt;b&gt;\">t</a>")[0].element().unwrap().get("title"), Some("a <b>"));
    }
}
