#![allow(dead_code)]

use klein_model::js::same_value;
use regex::{Captures, Regex};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::LazyLock;

/// New items, tabs and chips get ids with a word of their window and a count in them, or a random one. Numbered by where
/// they first stand, two windows' say the same.
pub fn plain_ids(value: &Value) -> Value {
    static MADE: LazyLock<Regex> = LazyLock::new(|| {
        let made = r"browser:[0-9a-z]+|closed-\d+|item-[0-9a-z]+-\d+|tab-\d+-[0-9a-z]+|context-[0-9a-z]+-\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
        Regex::new(made).unwrap()
    });
    fn text(text: &str, seen: &mut HashMap<String, usize>) -> String {
        let number = |found: &Captures| {
            let next = seen.len();
            format!("#{}", seen.entry(found[0].to_owned()).or_insert(next))
        };
        MADE.replace_all(text, number).into_owned()
    }
    fn walk(value: &Value, seen: &mut HashMap<String, usize>) -> Value {
        match value {
            Value::String(own) => text(own, seen).into(),
            Value::Array(entries) => entries.iter().map(|entry| walk(entry, seen)).collect(),
            Value::Object(entries) => {
                let mut keys: Vec<&String> = entries.keys().collect();
                keys.sort();
                let read = keys
                    .into_iter()
                    .map(|key| (text(key, seen), walk(&entries[key], seen)));
                Value::Object(read.collect::<Map<_, _>>())
            }
            _ => value.clone(),
        }
    }
    walk(value, &mut HashMap::new())
}

/// Where two values first differ, if they do: the same as two JavaScript values written as JSON would.
pub fn difference(is: &Value, should: &Value, path: &str) -> Option<String> {
    match (is, should) {
        (Value::Object(a), Value::Object(b)) => {
            let keys = a.keys().chain(b.keys().filter(|key| !a.contains_key(*key)));
            keys.into_iter()
                .find_map(|key| match (a.get(key), b.get(key)) {
                    (Some(a), Some(b)) => difference(a, b, &format!("{path}.{key}")),
                    (is, should) => Some(format!("{path}.{key}: is {is:?}, should be {should:?}")),
                })
        }
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => a
            .iter()
            .zip(b)
            .enumerate()
            .find_map(|(at, (a, b))| difference(a, b, &format!("{path}[{at}]"))),
        _ => (!same_value(is, should)).then(|| format!("{path}: is {is}, should be {should}")),
    }
}
