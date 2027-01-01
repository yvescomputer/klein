//! What KaTeX knows about letters, commands and shapes (`data/tex.json`, from `tools/tex.mjs`).

use serde::Deserialize;
use std::{collections::HashMap, sync::LazyLock};

#[derive(Deserialize)]
pub struct Data {
    /// Of each font the letters by number: depth, height, italic, skew and width, in ems.
    pub metrics: HashMap<String, HashMap<String, [f64; 5]>>,
    pub symbols: Modes,
    pub macros: HashMap<String, String>,
    pub functions: HashMap<String, Function>,
    /// How many arguments each takes.
    pub environments: HashMap<String, usize>,
    pub paths: HashMap<String, String>,
    pub images: HashMap<String, Image>,
    pub accents: HashMap<String, Accent>,
    /// Letters with an accent in one sign, and what they are made of.
    pub unicode: HashMap<String, String>,
    /// Ranges of letters no font of KaTeX has, which count as high as an M.
    pub scripts: Vec<(u32, u32)>,
    /// Raised and lowered signs: whether lowered, and the sign itself.
    pub letters: HashMap<String, (bool, String)>,
    /// Letters measured like another.
    pub alike: HashMap<String, String>,
    pub colors: HashMap<String, u32>,
}
#[derive(Deserialize)]
pub struct Modes {
    pub math: HashMap<String, Symbol>,
    pub text: HashMap<String, Symbol>,
}
/// Whether it is in the font AMS, its kind, and the sign that is drawn.
#[derive(Deserialize)]
#[serde(from = "Vec<serde_json::Value>")]
pub struct Symbol {
    pub ams: bool,
    pub group: String,
    pub replace: Option<String>,
}
impl From<Vec<serde_json::Value>> for Symbol {
    fn from(v: Vec<serde_json::Value>) -> Symbol {
        let text = |at: usize| v.get(at).and_then(|v| v.as_str()).map(str::to_owned);
        Symbol { ams: v.first().and_then(|v| v.as_bool()).unwrap_or(false), group: text(1).unwrap_or_default(), replace: text(2) }
    }
}
#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[derive(Default)]
pub struct Function {
    pub kind: String,
    pub args: usize,
    pub optional: usize,
    pub types: Vec<String>,
    pub in_argument: bool,
    pub in_text: bool,
    pub not_in_math: bool,
    pub infix: bool,
    pub primitive: bool,
}
/// An arrow or a brace: the names of its parts, its least width, its height, and the side it is held at.
#[derive(Deserialize)]
#[serde(from = "(Vec<String>, f64, f64, Option<String>)")]
pub struct Image {
    pub parts: Vec<String>,
    pub width: f64,
    pub height: f64,
    pub right: bool,
}
impl From<(Vec<String>, f64, f64, Option<String>)> for Image {
    fn from((parts, width, height, side): (Vec<String>, f64, f64, Option<String>)) -> Image {
        Image { parts, width, height, right: side.is_some_and(|side| side.starts_with("xMax")) }
    }
}
#[derive(Deserialize)]
pub struct Accent {
    pub text: String,
    pub math: Option<String>,
}

pub static DATA: LazyLock<Data> = LazyLock::new(|| serde_json::from_str(include_str!("../data/tex.json")).expect("the tables are ours"));

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Math,
    Text,
}

pub fn symbol(mode: Mode, name: &str) -> Option<&'static Symbol> {
    match mode {
        Mode::Math => &DATA.symbols.math,
        Mode::Text => &DATA.symbols.text,
    }.get(name)
}
