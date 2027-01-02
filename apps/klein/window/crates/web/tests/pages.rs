//! Pages the service draws, with a service that is made up.

mod common;

use common::World;
use hayai::*;
use klein_app::SurfaceKind;
use klein_web::{Page, viz_board, visualization};
use klein_model::shared::visualizations::{ShownMedia, ShownViz};
use serde_json::{Value, json};

const VIZ: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

fn tab(items: Value) -> Value {
    json!({ "connectionId": "local", "items": items })
}

fn tool() -> Value {
    json!({ "kind": "tool", "id": "call", "name": "mcp__klein-visualize__show_visualization", "status": "success",
        "input": { "title": "Requests per day" }, "output": format!("Shown to the user under your reply.\nklein-visualization: {VIZ}") })
}

/// The colour in the middle of what the window shows.
fn seen(world: &mut World, x: u32, y: u32) -> [u8; 4] {
    world.window.picture().pixel(x, y)
}

fn browser() -> World {
    World::new((400.0, 300.0), tab(json!([])), |app| {
        let page = Page::new(app, "b1", SurfaceKind::Browser("https://example.com".to_owned()));
        page.view("Example".to_owned(), signal(true), || true)
    })
}

#[test]
fn a_page_is_opened_at_its_size_and_shows_what_changes() {
    let mut world = browser();
    let opened = world.service.heard_on("surface:open");
    assert_eq!(opened.len(), 1);
    assert_eq!(opened[0][0], json!({ "id": "b1", "kind": "browser", "url": "https://example.com", "width": 400, "height": 300, "scale": 1 }));
    world.paint("b1", (400, 300), [0, 0, 400, 300], [255, 0, 0, 255]);
    assert_eq!(seen(&mut world, 390, 290), [0, 0, 255, 255]);
    world.paint("b1", (400, 300), [10, 10, 20, 20], [0, 0, 255, 255]);
    assert_eq!((seen(&mut world, 15, 15), seen(&mut world, 9, 15)), ([255, 0, 0, 255], [0, 0, 255, 255]));
    world.window.resize(300.0, 200.0, 1.0);
    world.go(40);
    let sized = world.service.heard_on("surface:resize");
    assert_eq!(sized.last().unwrap()[0], json!({ "id": "b1", "width": 300, "height": 200, "scale": 1 }));
    world.window.assert_accessible();
}

#[test]
fn pointer_keys_and_text_go_to_the_page() {
    let mut world = browser();
    world.window.move_to(30.0, 40.0);
    world.window.press();
    world.window.move_to(35.0, 41.0);
    world.window.release();
    let kinds = |world: &World| world.inputs().iter().map(|event| event["type"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert!(kinds(&world).ends_with(&["move".into(), "down".into(), "focus".into(), "move".into(), "up".into()]) || kinds(&world).ends_with(&["move".into(), "focus".into(), "down".into(), "move".into(), "up".into()]), "{:?}", kinds(&world));
    let inputs = world.inputs();
    let down = inputs.iter().find(|event| event["type"] == "down").unwrap();
    assert_eq!((&down["x"], &down["y"], &down["button"], &down["clicks"]), (&json!(30), &json!(40), &json!("left"), &json!(1)));

    world.service.forget_heard();
    world.window.type_text("A!");
    world.window.key(Key::Enter);
    world.window.keys("ctrl+c");
    let keys: Vec<Value> = world.inputs().into_iter().filter(|event| event["down"] == true).collect();
    let said: Vec<_> = keys.iter().map(|event| (event["key"].as_str().unwrap(), event["code"].as_str().unwrap(), event["text"].as_str())).collect();
    assert_eq!(said, [("A", "KeyA", Some("A")), ("!", "", Some("!")), ("Enter", "Enter", Some("\r")), ("c", "KeyC", None)]);

    world.service.forget_heard();
    world.window.input(Input::Ime(Ime::Preedit { text: "你好".to_owned(), cursor: Some((3, 3)) }));
    world.window.input(Input::Ime(Ime::Commit("你好".to_owned())));
    world.window.wheel(0.0, 90.0);
    world.window.input(Input::Button { button: PointerButton::Back, down: true });
    assert_eq!(world.inputs()[0], json!({ "type": "compose", "text": "你好", "start": 1, "end": 1 }));
    assert_eq!(world.inputs()[1], json!({ "type": "text", "text": "你好" }));
    assert_eq!(world.inputs()[2], json!({ "type": "wheel", "x": 35, "y": 41, "dx": 0, "dy": 90 }));
    assert_eq!(world.service.heard_on("surface:navigate")[0][0], json!({ "id": "b1", "action": "back" }));
}

#[test]
fn a_press_that_is_taken_away_is_let_go_in_the_page_too() {
    let mut world = browser();
    world.window.move_to(30.0, 40.0);
    world.window.press();
    world.window.input(Input::Pointer(None));
    world.window.input(Input::Button { button: PointerButton::Left, down: false });
    assert_eq!(world.inputs().iter().filter(|event| event["type"] == "up").count(), 1);
}

#[test]
fn a_page_the_service_let_go_of_is_made_again_and_hides_with_its_view() {
    let shown = std::rc::Rc::new(std::cell::Cell::new(None));
    let to = shown.clone();
    let mut world = World::new((400.0, 300.0), tab(json!([])), move |app| {
        let on = signal(true);
        to.set(Some(on));
        let page = Page::new(app, "b1", SurfaceKind::Browser(String::new()));
        page.view("Example".to_owned(), on, || true)
    });
    let on = shown.get().unwrap();
    on.set(false);
    world.go(40);
    assert_eq!(world.service.heard_on("surface:show").last().unwrap()[0], json!({ "id": "b1", "visible": false }));
    world.emit("klein:surface-closed", &json!({ "id": "b1" }));
    assert_eq!(world.service.heard_on("surface:open").len(), 1);
    on.set(true);
    world.go(40);
    assert_eq!(world.service.heard_on("surface:open").len(), 2);
    world.emit("klein:surface-closed", &json!({ "id": "b1" }));
    assert_eq!(world.service.heard_on("surface:open").len(), 3);
}

#[test]
fn the_right_click_menu_acts_on_the_page() {
    let mut world = browser();
    world.emit("klein:surface-context", &json!({ "id": "b1", "x": 20, "y": 30, "editable": true, "selection": "", "link": "https://example.com/a",
        "can": { "cut": false, "copy": false, "paste": true, "selectAll": true } }));
    world.window.assert_accessible();
    let paste = world.window.get("Paste");
    world.window.click(paste);
    world.go(40);
    assert!(world.inputs().contains(&json!({ "type": "edit", "command": "paste" })));
    assert!(world.window.find("Copy Link").is_none());
    world.emit("klein:surface-context", &json!({ "id": "b1", "x": 20, "y": 30, "editable": false, "selection": "", "link": "https://example.com/a" }));
    let copy = world.window.get("Copy Link");
    world.window.click(copy);
    assert_eq!(world.window.clipboard, "https://example.com/a");
}

fn surface(world: &World) -> String {
    world.service.heard_on("surface:open").last().unwrap()[0]["id"].as_str().unwrap().to_owned()
}

#[test]
fn a_visualization_says_how_high_it_is_and_gets_its_theme_and_state() {
    let mut world = World::new((800.0, 600.0), tab(json!([tool()])), |app| col().child(visualization(app, "t1", VIZ)));
    let id = surface(&world);
    let opened = &world.service.heard_on("surface:open")[0][0];
    assert_eq!((&opened["kind"], &opened["url"], &opened["height"]), (&json!("viz"), &json!(format!("klein-viz://v/{VIZ}")), &json!(160)));
    world.service.answer("viz:state", &json!({ "range": 7 }));
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "ready" } }));
    let told = world.service.heard_on("surface:message")[0][0]["message"].clone();
    assert_eq!((&told["type"], &told["state"]), (&json!("init"), &json!({ "range": 7 })));
    assert!(told["theme"]["vars"]["viz-series-1"].is_string());
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "height": 311.2 } }));
    assert_eq!(world.service.heard_on("surface:resize").last().unwrap()[0]["height"], 312);
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "state", "state": [1] } }));
    assert_eq!(world.service.heard_on("viz:set-state")[0][0]["state"], json!([1]));
    let dark = klein_look::choice().dark;
    klein_look::choose(|choice| choice.dark = !dark);
    world.go(40);
    assert_eq!(world.service.heard_on("surface:message").last().unwrap()[0]["message"]["theme"]["dark"], !dark);
    klein_look::choose(|choice| choice.dark = dark);

    // A question it asks waits with the message box, as a passage of a reply does, for the user to send.
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "followup", "prompt": " Why the dip? " } }));
    let tab = world.app.tab_now("t1").unwrap();
    assert!(format!("{:?}", tab.draft_context).contains("\"Why the dip?\""), "{:?}", tab.draft_context);
    world.window.assert_accessible();
}

#[test]
fn a_visualization_opens_over_the_window_and_comes_back() {
    let mut world = World::new((720.0, 520.0), tab(json!([tool()])), |app| col().child(visualization(app, "t1", VIZ)));
    let open = world.window.get_role(Role::Button, "Open Requests per day full size");
    // It comes into view with the pointer on the frame.
    world.window.move_to(100.0, 50.0);
    world.go(200);
    world.window.click(open);
    world.go(60);
    let size = world.service.heard_on("surface:resize").last().unwrap()[0].clone();
    assert_eq!((&size["width"], &size["height"]), (&json!(720 - 64 - 32), &json!(160)));
    let id = surface(&world);
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "height": 900 } }));
    assert_eq!(world.service.heard_on("surface:resize").last().unwrap()[0]["height"], 520 - 64 - 32);
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "height": 160 } }));
    world.window.assert_accessible();
    let close = world.window.get_role(Role::Button, "Close Requests per day");
    world.window.click(close);
    world.go(60);
    assert_eq!(world.service.heard_on("surface:resize").last().unwrap()[0]["height"], 160);
    assert_eq!(world.window.focused(), Some(open));
    world.window.key(Key::Enter);
    world.go(60);
    world.window.key(Key::Escape);
    world.go(60);
    assert!(world.window.find_role(Role::Button, "Close Requests per day").is_none());
    // Opened once, whatever it was shown in.
    assert_eq!(world.service.heard_on("surface:open").len(), 1);
}

#[test]
fn a_visualization_that_is_gone_leaves_a_note() {
    let mut world = World::new((800.0, 600.0), tab(json!([tool()])), |app| col().child(visualization(app, "t1", VIZ)));
    let id = surface(&world);
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "missing" } }));
    world.window.get("Requests per day isn't available any more.");
}

#[test]
fn a_remote_chats_visualization_is_fetched_first() {
    let far = json!({ "connectionId": "far", "items": [tool()] });
    let mut world = World::new((800.0, 600.0), far, |app| col().child(visualization(app, "t1", VIZ)));
    world.window.get("Requests per day couldn\u{2019}t be loaded from the computer this chat runs on.");
    world.service.answer("media:load-remote", &true);
    let again = world.window.get("Try again");
    world.window.click(again);
    world.go(60);
    assert_eq!(world.service.heard_on("surface:open").len(), 1);
}

/// A PNG of 40 by 20, blue.
fn image_bytes() -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, 40, 20);
    encoder.set_color(png::ColorType::Rgb);
    encoder.write_header().unwrap().write_image_data(&[0, 0, 255].repeat(800)).unwrap();
    out
}

fn media(video: bool) -> ShownViz {
    let media = ShownMedia { video, source: format!("klein-media://files/{VIZ}"), caption: "From the log".to_owned() };
    ShownViz { id: VIZ.to_owned(), title: "Traffic".to_owned(), media: Some(media), ..ShownViz::default() }
}

#[test]
fn an_image_is_shown_enlarged_and_put_away() {
    let world = World::new((800.0, 600.0), tab(json!([])), |app| viz_board(app, "t1", &[media(false)]));
    world.window.get("This media could not be loaded. The source may be unavailable or its format unsupported.");
    drop(world);
    let bytes = klein_wire::Bytes::from(image_bytes());
    let ready = std::rc::Rc::new(std::cell::Cell::new(None));
    let to = ready.clone();
    let mut world = World::new((800.0, 600.0), tab(json!([])), move |app| {
        let on = signal(false);
        to.set(Some(on));
        col().child_if(on, move || viz_board(app, "t1", &[media(false)]))
    });
    world.service.answer_with("media:read", move |_| {
        let args = klein_wire::Args::new().with(&bytes);
        Ok(klein_wire::Payload { value: args.values[0].clone(), blobs: args.blobs })
    });
    ready.get().unwrap().set(true);
    for _ in 0..50 {
        world.window.wait_background();
        world.go(20);
    }
    let enlarge = world.window.get_role(Role::Button, "Enlarge Traffic");
    assert_eq!((enlarge.bounds().w, enlarge.bounds().h), (40.0, 20.0));
    world.window.assert_accessible();
    world.window.click(enlarge);
    world.go(300);
    assert_eq!(world.app.modals.peek(), 1);
    world.window.assert_accessible();
    world.window.key(Key::Escape);
    world.go(60);
    assert_eq!((world.app.modals.peek(), world.window.focused()), (0, Some(enlarge)));
}

#[test]
fn video_controls_fit_the_picture_in_portrait_landscape_and_narrow_windows() {
    let mut world = World::new((800.0, 600.0), tab(json!([])), |app| viz_board(app, "t1", &[media(true)]));
    let id = surface(&world);
    assert_eq!(world.service.heard_on("surface:open")[0][0]["kind"], "video");
    let size = |world: &World| {
        let sent = world.service.heard_on("surface:resize");
        let last = &sent.last().unwrap()[0];
        (last["width"].as_u64().unwrap(), last["height"].as_u64().unwrap())
    };
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "width": 1600, "height": 800 } }));
    assert_eq!(size(&world), (800, 400));
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "width": 900, "height": 1800 } }));
    assert_eq!(size(&world), (210, 420));
    world.window.resize(360.0, 720.0, 1.0);
    world.go(100);
    assert_eq!(size(&world), (252, 504));
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "width": 1920, "height": 1080 } }));
    assert_eq!(size(&world), (360, 203));
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "missing" } }));
    world.window.get("This media could not be loaded. The source may be unavailable or its format unsupported.");
}

#[test]
fn inline_chart_fills_its_bounds_when_the_backing_frame_uses_a_different_scale() {
    let mut world = World::new((600.0, 400.0), tab(json!([tool()])), |app| col().child(visualization(app, "t1", VIZ)));
    let id = surface(&world);
    world.emit("klein:surface-message", &json!({ "id": id, "message": { "type": "size", "height": 300 } }));
    world.paint(&id, (400, 200), [0, 0, 400, 200], [255, 0, 0, 255]);
    world.paint(&id, (400, 200), [350, 150, 50, 50], [0, 255, 0, 255]);
    assert_eq!(seen(&mut world, 575, 280), [0, 255, 0, 255]);
    assert_eq!(seen(&mut world, 384, 200), [0, 0, 255, 255]);
}
