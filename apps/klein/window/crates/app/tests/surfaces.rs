//! Pages and documents the service draws.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use common::World;
use klein_app::{SurfaceEvent, SurfaceKind, SurfaceSize};
use klein_wire::{Bytes, FakeBridge, Payload};
use serde_json::{Value, json};

const SIZE: SurfaceSize = SurfaceSize {
    width: 120.0,
    height: 80.0,
    scale: 2.0,
};

fn frame(service: &FakeBridge, id: &str) {
    let args = klein_wire::Args::new().object(|o| {
        o.put("id", id)
            .put("width", 2)
            .put("height", 1)
            .put("dirty", [1, 0, 1, 1])
            .put("pixels", Bytes::from(vec![1, 2, 3, 255]))
    });
    service.emit_payload(
        "klein:surface-frame",
        Payload {
            value: args.values[0].clone(),
            blobs: args.blobs,
        },
    );
}

#[test]
fn a_surface_hears_only_what_is_about_it_and_only_while_it_is_there() {
    let mut world = World::new();
    let app = world.app;
    let heard = Rc::new(RefCell::new(Vec::new()));
    let to = heard.clone();
    let ((), scope) = hayai::scope(|| {
        app.on_surface("one", move |event| {
            to.borrow_mut().push(match event {
                SurfaceEvent::Frame(frame) => format!("{:?} {:?}", frame.dirty, &frame.pixels[..]),
                other => format!("{other:?}"),
            });
        });
    });
    frame(&world.service, "two");
    frame(&world.service, "one");
    world.emit(
        "klein:surface-cursor",
        &json!({ "id": "one", "cursor": "pointer" }),
    );
    world.emit("klein:surface-closed", &json!({ "id": "one" }));
    world.emit("klein:surface-closed", &json!({ "id": "two" }));
    assert_eq!(
        *heard.borrow(),
        [
            "[1, 0, 1, 1] [1, 2, 3, 255]",
            "Cursor(\"pointer\")",
            "Closed"
        ]
    );
    drop(scope);
    frame(&world.service, "one");
    world.turn();
    assert_eq!(heard.borrow().len(), 3);
}

#[test]
fn a_surface_is_opened_and_driven() {
    let mut world = World::new();
    world.service.answer(
        "surface:open",
        &json!({ "id": "one", "url": "klein-viz://v/x", "title": "", "loading": true, "canGoBack": false, "canGoForward": false }),
    );
    let kind = SurfaceKind::Visualization("klein-viz://v/x".to_owned());
    world.app.surface_open("one", &kind, SIZE).then(|state| {
        assert!(state.unwrap().loading);
    });
    world.turn();
    let asked = &world.service.heard_on("surface:open")[0][0];
    assert_eq!(
        asked,
        &json!({ "id": "one", "kind": "viz", "url": "klein-viz://v/x", "width": 120, "height": 80, "scale": 2 })
    );
    world
        .app
        .surface_input("one", json!({ "type": "focus", "focused": true }));
    assert_eq!(
        world.service.heard_on("surface:input")[0][0],
        json!({ "id": "one", "event": { "type": "focus", "focused": true } })
    );
}

#[test]
fn a_document_is_opened_read_and_closed() {
    let mut world = World::new();
    world
        .service
        .answer("pdf:open", &json!({ "pages": [{ "width": 10.5, "height": 20 }] }))
        .answer(
            "pdf:text",
            &json!({
                "transform": [1, 0, 0, -1, 0, 20],
                "items": [
                    { "type": "beginMarkedContent" },
                    { "str": "Hi", "transform": [1, 0, 0, 1, 2, 3], "width": 4, "height": 5, "fontName": "f", "hasEOL": true },
                ],
                "styles": { "f": { "fontFamily": "serif", "ascent": 0.9, "descent": null } },
            }),
        )
        .answer("pdf:close", &Value::Null);
    let app = world.app;
    let seen = Rc::new(RefCell::new(None));
    let to = seen.clone();
    app.pdf_open("d", Bytes::from(vec![1]))
        .then(move |pages| *to.borrow_mut() = Some(pages.unwrap()[0].width));
    let said = Rc::new(RefCell::new(None));
    let to = said.clone();
    app.pdf_text("d", 1)
        .then(move |text| *to.borrow_mut() = Some(text.unwrap()));
    world.turn();
    assert_eq!(*seen.borrow(), Some(10.5));
    let text = said.take().unwrap();
    assert_eq!(
        (text.items[0].str.as_str(), text.items[1].str.as_str()),
        ("", "Hi")
    );
    assert!(text.items[1].has_eol);
    assert_eq!(text.styles["f"].ascent, Some(0.9));
    app.pdf_close("d");
    assert_eq!(
        world.service.heard_on("pdf:close")[0][0],
        json!({ "id": "d" })
    );
}
