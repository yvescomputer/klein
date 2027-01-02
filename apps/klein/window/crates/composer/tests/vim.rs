//! `composer-vim.test.tsx`: Vim's keys in the message, pressed as a hand would.

mod common;

use common::*;
use hayai::{Input, Role};
use serde_json::json;

/// Vim over these words, in Normal mode, with the cursor at the start.
fn over(text: &str) -> World {
    let mut w = vim();
    w.keys("i");
    for (at, line) in text.split('\n').enumerate() {
        if at > 0 {
            w.keys("shift+enter");
        }
        w.types(line);
    }
    w.keys("escape");
    for c in ["g", "g", "0"] {
        w.types(c);
    }
    assert_eq!(w.text(), text);
    w
}
fn mode(w: &World) -> String {
    w.window.elements().into_iter().find(|f| f.name.starts_with("Vim: ")).map(|f| f.name).unwrap_or_default()
}
/// What is left of `text` after these keys; `<esc>`, `<cr>` and `<c-r>` are keys too.
fn after(text: &str, keys: &str) -> String {
    let mut w = over(text);
    press(&mut w, keys);
    w.text()
}
fn press(w: &mut World, keys: &str) {
    let mut rest = keys;
    while let Some(c) = rest.chars().next() {
        if c == '<' && let Some(end) = rest.find('>') {
            w.keys(match &rest[1..end] {
                "esc" => "escape",
                "cr" => "enter",
                "c-r" => "ctrl+r",
                "c-v" => "ctrl+v",
                other => other,
            });
            rest = &rest[end + 1..];
        } else {
            w.types(&c.to_string());
            rest = &rest[c.len_utf8()..];
        }
    }
}

#[test]
fn moves_and_deletes_as_vim_does() {
    for (text, keys, left) in [
        ("one two", "dw", "two"),
        ("one two", "dwu", "one two"),
        ("one two", "dwu<c-r>", "two"),
        ("one two three", "d2w", "three"),
        ("one two three", "2dw", "three"),
        ("one two", "wD", "one "),
        ("one two", "x", "ne two"),
        ("one two", "3x", " two"),
        ("one two", "$x", "one tw"),
        ("one two", "$daw", "one"),
        ("one two", "ciwsix<esc>", "six two"),
        ("one two", "wcwsix<esc>", "one six"),
        ("one two", "A!<esc>", "one two!"),
        ("one two", "I<esc>", "one two"),
        ("one two", "ea-<esc>", "one- two"),
        ("one two", "rX", "Xne two"),
        ("one two", "~", "One two"),
        ("one two", "ftx", "one wo"),
        ("one two", "dtw", "wo"),
        ("one two", "fodl;x", "one t"),
        ("one (two) three", "fwdi(", "one () three"),
        ("one \"two\" three", "fwci\"x<esc>", "one \"x\" three"),
        ("one two", "yiwP", "oneone two"),
        ("one two", "s1<esc>", "1ne two"),
        ("one two", "gUiw", "ONE two"),
        ("one two", "xp", "noe two"),
        ("one two", "vey$p", "one twoone"),
        ("one two", "ved", " two"),
        ("one two", "x.", "e two"),
        ("one two three", "dw.", "three"),
    ] {
        assert_eq!(after(text, keys), left, "{keys} in {text:?}");
    }
}

#[test]
fn works_on_lines() {
    for (text, keys, left) in [
        ("a\nb\nc", "dd", "b\nc"),
        ("a\nb\nc", "jdd", "a\nc"),
        ("a\nb\nc", "2dd", "c"),
        ("a\nb\nc", "yyp", "a\na\nb\nc"),
        ("a\nb\nc", "ddp", "b\na\nc"),
        ("a\nb\nc", "Vjd", "c"),
        ("a\nb\nc", "dG", ""),
        ("a\nb\nc", "GP", "a\nb\nc"),
        ("a\nb", "J", "a b"),
        ("a\nb", "onew<esc>", "a\nnew\nb"),
        ("a\nb", "Onew<esc>", "new\na\nb"),
        ("a\nb", "ccx<esc>", "x\nb"),
        ("a\nb", ":2d<cr>", "a"),
        ("a\nb\nc\nd", ":2,3d<cr>", "a\nd"),
        ("a\nb\nc", ":.,$d<cr>", ""),
        ("one\none", ":2s/one/two/<cr>", "one\ntwo"),
        ("one\none", ":%s/one/two/g<cr>", "two\ntwo"),
    ] {
        assert_eq!(after(text, keys), left, "{keys} in {text:?}");
    }
}

#[test]
fn finds_what_is_looked_for() {
    assert_eq!(after("one two one two", "/two<cr>x"), "one wo one two");
    assert_eq!(after("one two one two", "/two<cr>nx"), "one two one wo");
    assert_eq!(after("one two one two", "$?one<cr>x"), "one two ne two");
}

#[test]
fn says_which_mode_it_is_in() {
    let mut w = over("one two");
    assert_eq!(mode(&w), "Vim: Normal mode");
    w.types("v");
    assert_eq!(mode(&w), "Vim: Visual mode");
    w.keys("escape");
    assert_eq!(mode(&w), "Vim: Normal mode");
    w.types("i");
    assert_eq!(mode(&w), "Vim: Insert mode");
    w.window.assert_accessible();
}

#[test]
fn sends_with_enter_in_both_modes_and_forgets_undo_after() {
    let mut w = over("one two");
    w.keys("enter");
    w.go(100);
    assert_eq!(w.sent(), ["one two"]);
    w.types("u");
    assert_eq!(w.text(), "");
    w.types("i");
    w.types("Go");
    w.keys("enter");
    w.go(100);
    assert_eq!(w.sent(), ["one two", "Go"]);
}

#[test]
fn keeps_escape_for_itself_while_a_turn_runs() {
    let mut w = vim();
    w.busy();
    w.types("i");
    w.types("x");
    w.keys("escape escape");
    assert!(w.service.heard_on("session:interrupt").is_empty());
    assert_eq!(w.text(), "x");
}

#[test]
fn lets_its_line_handle_enter_without_sending() {
    let mut w = over("one two");
    w.types(":");
    assert!(w.says(":"));
    w.keys("enter");
    w.go(100);
    assert!(w.sent().is_empty());
}

#[test]
fn opens_the_commands_in_insert_mode_only() {
    let mut w = over("/rev");
    w.service.answer("commands:list", &json!([]));
    w.go(300);
    assert!(w.names(Role::ListItem).is_empty());
    w.types("A");
    w.go(300);
    assert!(w.names(Role::ListItem).iter().any(|n| n.starts_with("/review")), "{:?}", w.names(Role::ListItem));
    w.keys("escape");
    w.go(300);
    assert!(w.names(Role::ListItem).is_empty());
    assert_eq!(mode(&w), "Vim: Normal mode");
}

#[test]
fn stashes_in_normal_and_in_insert_mode() {
    let mut w = over("one two");
    w.keys("ctrl+shift+s");
    assert_eq!(w.text(), "one two");
    w.keys("ctrl+s");
    assert_eq!(w.text(), "");
    w.types("i");
    w.keys("ctrl+s");
    w.go(200);
    assert_eq!(w.text(), "one two");
}

/// A message with one file chip in it: `See @src/lib/fetch.ts please`.
fn with_chip() -> World {
    let mut w = vim();
    w.service.answer("files:list", &json!([{ "path": "src/lib/fetch.ts", "directory": false }]));
    w.types("i");
    w.types("See @fet");
    w.go(400);
    w.keys("enter");
    w.go(100);
    w.types("please");
    w.keys("escape");
    press(&mut w, "0");
    assert_eq!(w.text(), "See @src/lib/fetch.ts please");
    w
}

#[test]
fn deletes_around_a_mention_and_keeps_it() {
    let mut w = with_chip();
    press(&mut w, "dw");
    assert_eq!(w.text(), "@src/lib/fetch.ts please");
    press(&mut w, "dd");
    assert_eq!(w.text(), "");
}

#[test]
fn walks_sent_prompts_in_insert_mode() {
    let mut w = vim();
    for text in ["first prompt", "second prompt"] {
        w.types("i");
        w.types(text);
        w.keys("enter");
        w.go(100);
        let turn = w.last_turn();
        w.events("s-c1", [json!({ "type": "turn.started", "turnId": turn }), ended(&turn)]);
        w.keys("escape");
    }
    w.types("i");
    w.keys("up");
    assert_eq!(w.text(), "second prompt");
    w.keys("up");
    assert_eq!(w.text(), "first prompt");
    w.keys("down");
    assert_eq!(w.text(), "second prompt");
}

#[test]
fn pastes_into_normal_mode_without_reading_it_as_keys() {
    let mut w = over("ab");
    w.window.input(Input::Paste("dd x".into()));
    w.go(40);
    assert!(w.text().contains("dd x"), "{}", w.text());
}

#[test]
fn keeps_the_draft_when_it_is_turned_off_and_on() {
    let mut w = over("one two");
    w.app.settings.update(|s| std::sync::Arc::make_mut(s).composer_vim_mode = false);
    w.go(100);
    assert_eq!(w.text(), "one two");
    assert_eq!(mode(&w), "");
    w.types("x");
    assert!(w.text().contains('x'));
    w.app.settings.update(|s| std::sync::Arc::make_mut(s).composer_vim_mode = true);
    w.go(100);
    assert_eq!(mode(&w), "Vim: Normal mode");
}
