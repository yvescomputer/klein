//! The document pane, with a service that is made up.

mod common;

use common::World;
use hayai::*;
use klein_panes::surface;
use klein_wire::{Args, Bytes, Payload, WireError};
use serde_json::{Value, json};

const PATH: &str = "/home/you/atlas/paper.pdf";

fn tab() -> Value {
    json!({ "connectionId": "local", "items": [] })
}

/// A page of 600 by 800 with three lines of text, 20 high and 400 wide, and a picture in one colour.
fn with_pdf(size: (f32, f32), pages: usize) -> World {
    let world = World::new(size, tab(), |app| surface(app, "document"));
    let service = &world.service;
    service.answer("documents:list", &json!(["paper.pdf", "notes/deep/report.html"]));
    service.answer_with("documents:read", |args| {
        let path = args.values[0]["path"].as_str().unwrap_or_default().to_owned();
        if path.ends_with("gone.pdf") {
            return Err(WireError::Service("gone.pdf isn't there any more.".to_owned()));
        }
        if path.ends_with(".html") {
            return Ok(Payload::of(&json!({ "path": path, "name": "report.html", "src": "klein-viz://document/1" })));
        }
        let file = Args::new().object(|o| o.put("path", PATH).put("name", "paper.pdf").put("bytes", Bytes::from(vec![1, 2, 3])).put("modified", 5.0));
        Ok(Payload { value: file.values[0].clone(), blobs: file.blobs })
    });
    service.answer("pdf:open", &json!({ "pages": vec![json!({ "width": 600, "height": 800 }); pages] }));
    service.answer_with("pdf:render", |args| {
        let (wide, high) = (6u32, 8u32);
        let pixels = Bytes::from([200u8, 100, 50, 255].repeat((wide * high) as usize));
        let drawn = Args::new().object(|o| o.put("width", wide).put("height", high).put("pixels", pixels));
        _ = args;
        Ok(Payload { value: drawn.values[0].clone(), blobs: drawn.blobs })
    });
    service.answer_with("pdf:text", |args| {
        let page = args.values[0]["page"].as_u64().unwrap();
        let line = |words: &str, y: f64| json!({ "str": words, "dir": "ltr", "transform": [20, 0, 0, 20, 100, y], "width": 400, "height": 20, "fontName": "f1", "hasEOL": true });
        Ok(Payload::of(&json!({
            "transform": [1, 0, 0, -1, 0, 800],
            "items": [line("Gradient descent", 700.0), line(&format!("is on page {page}"), 660.0), line("and ends here", 620.0)],
            "styles": { "f1": { "fontFamily": "sans-serif", "ascent": 0.9, "descent": -0.2, "vertical": false } },
        })))
    });
    world
}

fn opened(size: (f32, f32), pages: usize) -> World {
    let mut world = with_pdf(size, pages);
    world.app.open_document("paper.pdf", None, None);
    world.go(600);
    world.window.wait_background();
    world.go(100);
    world
}

const PANE: (f32, f32) = (719.0, 852.0);

/// Presses what has this name, by its middle.
fn press(world: &mut World, name: &str) {
    let el = world.window.get(name);
    world.window.click(el);
    world.go(400);
    world.window.wait_background();
    world.go(200);
}

fn page_is(world: &World, page: usize) -> bool {
    let field = world.window.find_role(Role::TextInput, "Page").expect("the page field");
    world.window.semantics(field).text.is_some_and(|held| held.text == page.to_string())
}

#[test]
fn a_pdf_opens_and_says_what_it_is() {
    let mut world = opened(PANE, 5);
    world.window.assert_accessible();
    assert!(page_is(&world, 1) && world.window.find("/ 5").is_some());
    // Only what is near is drawn.
    let drawn: Vec<u64> = world.service.heard_on("pdf:render").iter().map(|args| args[0]["page"].as_u64().unwrap()).collect();
    assert!(drawn.contains(&1) && drawn.contains(&2) && !drawn.contains(&5), "{drawn:?}");

    press(&mut world, "Show pages");
    assert!(world.window.find("Hide pages").is_some());
    let third = world.window.get_role(Role::Button, "Page 3");
    world.window.click(third);
    world.go(300);
    assert!(page_is(&world, 3));
    world.window.key(Key::Down);
    world.go(300);
    assert!(page_is(&world, 4), "the arrows walk the strip");
    world.window.assert_accessible();

    press(&mut world, "paper.pdf");
    press(&mut world, "Close document");
    assert!(world.window.find("Open a PDF or HTML file").is_some());
    assert_eq!(world.service.heard_on("pdf:close").len(), 1, "the service lets go of it");
}

#[test]
fn keys_turn_pages_and_zoom() {
    let mut world = opened(PANE, 5);
    world.window.click_at(300.0, 700.0);
    for (key, page) in [(Key::PageDown, 2), (Key::PageDown, 3), (Key::PageUp, 2), (Key::End, 5), (Key::Home, 1)] {
        world.window.key(key);
        world.go(200);
        assert!(page_is(&world, page), "{key:?} should lead to page {page}");
    }
    world.window.keys("ctrl+=");
    world.go(300);
    let scale = |world: &World| world.service.heard_on("pdf:render").last().unwrap()[0]["scale"].as_f64().unwrap();
    let larger = scale(&world);
    world.window.keys("ctrl+-");
    world.window.wait_background();
    world.go(300);
    assert!(scale(&world) < larger);
    world.window.keys("ctrl+0");
    world.window.wait_background();
    world.go(700);
    let place = world.app.document_place(PATH).unwrap();
    assert!(place.page == 1 && place.zoom == klein_model::document_links::Zoom::Fit, "{place:?}");

    // A number typed over the page's.
    let field = world.window.get("Page");
    world.window.click(field);
    world.window.type_text("x4");
    world.window.key(Key::Enter);
    world.go(300);
    assert!(page_is(&world, 4));
    world.window.key(Key::PageUp);
    world.go(300);
    assert!(page_is(&world, 3), "the pages have the keyboard again");
}

#[test]
fn selected_text_goes_to_the_message() {
    let mut world = opened(PANE, 2);
    // The first line begins at 100 of 600, a seventh down; the pane shows the page 677 wide.
    let line = world.window.get("Page 1").bounds();
    let at = |x: f32, y: f32| (line.x + x / 600.0 * line.w, line.y + y / 800.0 * line.h);
    world.window.drag(at(101.0, 94.0), at(520.0, 134.0));
    world.go(300);
    assert!(world.window.find("Ask about this").is_some());
    world.window.assert_accessible();
    world.window.keys("ctrl+c");
    assert_eq!(world.window.clipboard, "Gradient descent\nis on page 1");
    press(&mut world, "Ask about this");
    assert!(world.window.find("Ask about this").is_none());
    let quoted = format!("{:?}", world.app.active_tab.peek().unwrap().prefill);
    assert!(quoted.contains("Gradient descent") && quoted.contains("paper.pdf"), "{quoted}");

    // Escape lets go of a selection, and a click takes none.
    world.window.drag(at(101.0, 94.0), at(300.0, 94.0));
    world.go(200);
    world.window.key(Key::Escape);
    world.go(200);
    assert!(world.window.find("Ask about this").is_none());
    let (x, y) = at(150.0, 94.0);
    world.window.click_at(x, y);
    world.go(200);
    assert!(world.window.find("Ask about this").is_none());
}

#[test]
fn a_box_is_cut_out_of_the_page() {
    let mut world = opened(PANE, 2);
    press(&mut world, "Select a region");
    assert!(world.window.find("Drag a box over a formula or figure to ask about it.").is_some());
    let page = world.window.get("Page 1").bounds();
    let at = |x: f32, y: f32| (page.x + x * page.w, page.y + y * page.h);
    // A click is no box.
    world.window.drag(at(0.3, 0.3), at(0.302, 0.302));
    world.go(200);
    assert!(world.window.find("Ask about this").is_none());
    world.window.drag(at(0.5, 0.5), at(0.25, 0.25));
    world.go(300);
    world.window.assert_accessible();
    press(&mut world, "Ask about this");
    let asked = world.service.heard_on("pdf:render").into_iter().find(|args| args[0]["region"].is_object()).expect("a part of the page");
    for (side, want) in [("x", 0.25), ("y", 0.25), ("width", 0.25), ("height", 0.25)] {
        assert!((asked[0]["region"][side].as_f64().unwrap() - want).abs() < 0.01, "{asked:?}");
    }
    // The made-up service takes no files, and that is said where it was asked.
    assert!(world.window.elements().iter().any(|found| found.role == Role::Alert));
    world.window.key(Key::Escape);
    world.go(200);
    assert!(world.window.find("Ask about this").is_none() && world.window.find("Done").is_some());
    world.window.key(Key::Escape);
    world.go(200);
    assert!(world.window.find("Done").is_none());
}

#[test]
fn finding_steps_through_every_hit() {
    let mut world = opened(PANE, 5);
    // What Ctrl+F does while the pane has the keyboard.
    world.app.document_find_nudge.update(|n| *n += 1);
    world.go(200);
    world.window.type_text("on page");
    world.go(600);
    assert!(world.window.find("1 of 5").is_some(), "{}", world.window.tree());
    world.window.assert_accessible();
    world.window.key(Key::Enter);
    world.go(300);
    assert!(world.window.find("2 of 5").is_some());
    world.window.key_with(Key::Enter, Mods { shift: true, ..Mods::default() });
    world.window.key_with(Key::Enter, Mods { shift: true, ..Mods::default() });
    world.go(300);
    assert!(world.window.find("5 of 5").is_some() && page_is(&world, 5), "{}", world.window.tree());
    world.window.type_text("zz");
    world.go(600);
    assert!(world.window.find("No matches").is_some());
    world.window.key(Key::Escape);
    world.go(200);
    assert!(world.window.find("Close find").is_none());
}

#[test]
fn the_list_opens_filters_and_says_what_went_wrong() {
    let mut world = with_pdf(PANE, 2);
    // Too few for a filter.
    assert!(world.window.find("Filter documents").is_none());
    world.app.open_document("gone.pdf", None, None);
    world.go(400);
    assert!(world.window.find("gone.pdf isn't there any more.").is_some());
    world.window.assert_accessible();
    world.window.key(Key::Tab);

    let mut world = with_pdf((719.0, 500.0), 2);
    let names: Vec<String> = (1..=12).map(|n| format!("papers/number-{n}.pdf")).collect();
    world.service.answer("documents:list", &json!(names));
    world.app.open_document("gone.pdf", None, None);
    world.go(400);
    world.window.assert_accessible();
    let field = world.window.get("Filter documents");
    world.window.click(field);
    world.window.type_text("number-1 pap");
    world.go(200);
    assert!(world.window.find("papers/number-12.pdf").is_some() || world.window.tree().contains("number-12.pdf"));
    assert!(!world.window.tree().contains("number-2.pdf"));
    world.window.type_text("zzz");
    world.go(200);
    press(&mut world, "Clear filter");
    assert!(world.window.tree().contains("number-2.pdf"));
}

#[test]
fn a_report_is_a_page_of_the_service() {
    let mut world = with_pdf(PANE, 2);
    world.app.open_document("notes/deep/report.html", None, None);
    world.go(400);
    let opened = world.service.heard_on("surface:open");
    assert_eq!((opened[0][0]["kind"].as_str(), opened[0][0]["url"].as_str()), (Some("document"), Some("klein-viz://document/1")), "{opened:?}");
    let id = opened[0][0]["id"].clone();
    world.window.assert_accessible();
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "missing" } }));
    let all = world.window.tree();
    assert!(all.contains("load report.html. Reload to try again."), "{all}");
    press(&mut world, "Close document");
    assert!(world.window.find("Open a PDF or HTML file").is_some());
}

#[test]
fn it_fits_a_narrow_pane() {
    let mut world = opened((300.0, 520.0), 3);
    world.window.assert_accessible();
    press(&mut world, "Select a region");
    press(&mut world, "Find in document");
    world.window.assert_accessible();
    let over: Vec<String> = world.window.elements().iter().filter(|found| found.role == Role::Button && found.bounds.x + found.bounds.w > 300.5).map(|found| found.name.clone()).collect();
    assert!(over.is_empty(), "past the edge: {over:?}");
}
