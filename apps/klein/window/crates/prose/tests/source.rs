//! Against what Klein's TypeScript makes of the same texts (`tests/expected`, from `tools/oracle.mjs`).

use klein_prose::{BlockCache, highlight, highlight_auto, markdown_blocks};
use serde_json::Value;
use std::path::Path;

fn expected(name: &str) -> Vec<Value> {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/expected/{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
}
fn strings(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(|html| html.as_str().unwrap().to_owned()).collect()
}

/// Fails with the first few differences, and how many there are.
fn same(what: &str, cases: impl Iterator<Item = (String, String, String)>) {
    let (mut wrong, mut all) = (Vec::new(), 0);
    for (name, ours, theirs) in cases {
        all += 1;
        if ours != theirs {
            let at = ours.bytes().zip(theirs.bytes()).take_while(|(a, b)| a == b).count().saturating_sub(40);
            let part = |text: &str| text.chars().skip(at).take(200).collect::<String>();
            wrong.push(format!("{name:?}\n    ours   {:?}\n    theirs {:?}", part(&ours), part(&theirs)));
        }
    }
    assert!(wrong.is_empty(), "{what}: {} of {all} differ\n{}", wrong.len(), wrong.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn colours_every_language_as_highlight_js() {
    let cases = expected("highlight");
    assert_eq!(cases.len(), 36);
    same(
        "code",
        cases.iter().map(|case| {
            let ours = highlight(case["language"].as_str().unwrap(), case["text"].as_str().unwrap()).unwrap();
            (case["language"].to_string(), format!("{} {}", ours.relevance, ours.html), format!("{} {}", case["relevance"].as_f64().unwrap(), case["html"].as_str().unwrap()))
        }),
    );
}

#[test]
fn guesses_the_same_language() {
    let of = |language: Option<&str>, relevance: f64, html: &str| format!("{language:?} {relevance} {html}");
    same(
        "guesses",
        expected("guess").iter().map(|case| {
            let ours = highlight_auto(case["text"].as_str().unwrap());
            (case["text"].to_string(), of(ours.language.as_deref(), ours.relevance, &ours.html), of(case["language"].as_str(), case["relevance"].as_f64().unwrap(), case["html"].as_str().unwrap()))
        }),
    );
}

#[test]
fn reads_markdown_as_marked() {
    for (key, streaming) in [("blocks", false), ("live", true)] {
        same(
            key,
            expected("markdown").iter().map(|case| {
                let ours = markdown_blocks(case["text"].as_str().unwrap(), streaming, None);
                (case["text"].to_string(), ours.join("\u{1}"), strings(&case[key]).join("\u{1}"))
            }),
        );
    }
}

#[test]
fn streams_step_by_step_as_klein() {
    for case in expected("streams") {
        let text = case["text"].as_str().unwrap();
        // The steps are cut by UTF-16 units; these texts are plain ASCII.
        assert!(text.is_ascii());
        let (mut cache, mut before) = (BlockCache::default(), Vec::<String>::new());
        let steps = case["steps"].as_array().unwrap().iter().enumerate().map(|(i, step)| {
            before.truncate(step[0].as_u64().unwrap() as usize);
            before.extend(strings(&step[1]));
            (format!("step {i}: …{}", &text[(i * 7).saturating_sub(30)..i * 7]), markdown_blocks(&text[..i * 7], true, Some(&mut cache)).join("\u{1}"), before.join("\u{1}"))
        });
        same("stream", steps);
        same("end", [(text.to_owned(), markdown_blocks(text, false, Some(&mut cache)).join("\u{1}"), strings(&case["end"]).join("\u{1}"))].into_iter());
    }
}

/// More texts of any size: `KLEIN_MORE=<file>.out`, which `oracle.mjs <file>` wrote.
#[test]
fn colours_more_texts() {
    let Ok(file) = std::env::var("KLEIN_MORE") else { return };
    let cases: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    same(
        "more",
        cases.iter().enumerate().map(|(i, case)| {
            let start = std::time::Instant::now();
            let text = case["text"].as_str().unwrap();
            let ours = match case["language"].as_str() {
                Some("=") => klein_prose::Highlighted { language: None, html: markdown_blocks(text, false, None).join("\u{1}"), relevance: 0.0 },
                Some(language) => highlight(language, text).unwrap(),
                None => highlight_auto(text),
            };
            eprintln!("{} {} bytes {:?}", case["language"], text.len(), start.elapsed());
            (format!("{i} {}", case["language"]), ours.html, case["html"].as_str().unwrap().to_owned())
        }),
    );
}
