//! No method of preload.ts is missing, read from preload.ts itself: gen/wire.mjs could have been forgotten.

mod common;
use klein_wire::calls::METHODS;
use klein_wire::klein::Does;
use std::collections::BTreeSet;

fn read(path: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/../../../src/{path}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

/// Every `name: (…) => …invoke("channel"` of the `api` object, with its group.
fn methods_of(preload: &str) -> BTreeSet<(String, &'static str, String)> {
    let body = preload
        .split_once("const api: KleinApi = {\n")
        .unwrap()
        .1
        .split_once("\n};")
        .unwrap()
        .0;
    let mut out = BTreeSet::new();
    let mut group = String::new();
    let mut current: Option<String> = None;
    for line in body.lines() {
        let indent = line.len() - line.trim_start().len();
        let text = line.trim_start();
        if text.starts_with("//") {
            continue;
        }
        let level = if group.is_empty() { 2 } else { 4 };
        if indent == 2 && text == "}," && !group.is_empty() {
            group.clear();
            continue;
        }
        let name = text
            .split_once(':')
            .map(|(name, _)| name)
            .filter(|name| name.chars().all(char::is_alphanumeric));
        if let Some(name) = name.filter(|_| indent == level) {
            assert!(current.is_none(), "{current:?} has no channel");
            if text.ends_with(": {") {
                group = format!("{name}.");
                continue;
            }
            current = Some(format!("{group}{name}"));
        }
        for (calls, does) in [
            ("invoke(", "call"),
            ("ipcRenderer.send(", "send"),
            ("subscribe", "event"),
        ] {
            let Some((_, rest)) = text.split_once(calls) else {
                continue;
            };
            // `subscribe:` is also a method's name, and `subscribe<T>(` has its type in between.
            let Some((before, rest)) = rest.split_once('"') else {
                continue;
            };
            if does == "event" && !before.ends_with('(') || does != "event" && !before.is_empty() {
                continue;
            }
            let channel = rest.split_once('"').unwrap().0.to_owned();
            // The sends inside onSnapshot and onFlush come after their subscribe.
            if let Some(name) = current.take() {
                out.insert((name, does, channel));
            }
        }
    }
    assert!(current.is_none(), "{current:?} has no channel");
    out
}

#[test]
fn no_method_of_preload_is_missing() {
    let preload = read("preload.ts");
    let theirs = methods_of(&preload);
    let does = |does| match does {
        Does::Call => "call",
        Does::Send => "send",
        Does::Event => "event",
    };
    let ours: BTreeSet<_> = METHODS
        .iter()
        .map(|method| {
            (
                method.name.to_owned(),
                does(method.does),
                method.channel.to_owned(),
            )
        })
        .collect();
    assert!(theirs.len() > 250, "{} methods read", theirs.len());
    assert_eq!(
        theirs.difference(&ours).collect::<Vec<_>>(),
        Vec::<&_>::new(),
        "missing here: run gen/wire.mjs"
    );
    assert_eq!(
        ours.difference(&theirs).collect::<Vec<_>>(),
        Vec::<&_>::new(),
        "gone from preload.ts"
    );

    // And no channel of the file is left over.
    for part in preload
        .split('"')
        .filter(|part| part.contains(':') && !part.contains(char::is_whitespace))
    {
        let known = METHODS.iter().any(|method| method.channel == part)
            || ["app:snapshot", "app:flushed"].contains(&part);
        assert!(known, "{part} is used by no method");
    }
}

#[test]
fn every_method_is_called_by_a_test() {
    let sampled = common::sampled();
    // Written by hand, and tested in wrappers.rs.
    let by_hand = ["transcribe", "onSnapshot", "onFlush", "machines.call"];
    for method in METHODS {
        assert!(
            sampled.contains_key(method.name) || by_hand.contains(&method.name),
            "{} is not tested",
            method.name
        );
    }
    assert!(
        sampled
            .keys()
            .any(|name| name.starts_with("machines.call/"))
    );
}

#[test]
fn every_call_to_another_computer_has_a_method() {
    let machines = read("shared/machines.ts");
    let body = machines
        .split_once("export interface MachineCalls")
        .unwrap()
        .1;
    let body = body.split_once("\n}").unwrap().0;
    let sampled = common::sampled();
    let mut found = 0;
    for line in body
        .lines()
        .skip(1)
        .filter(|line| line.starts_with("  ") && !line.starts_with("   "))
    {
        let Some((name, _)) = line
            .trim()
            .split_once(':')
            .filter(|(name, _)| !name.contains(['/', '*', '}']))
        else {
            continue;
        };
        let name = name.trim_matches('"');
        assert!(
            sampled.contains_key(&format!("machines.call/{name}")),
            "{name}"
        );
        found += 1;
    }
    assert!(found >= 15, "{found}");
}
