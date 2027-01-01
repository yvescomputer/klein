mod common;
use common::*;
use hayai::*;
use klein_dialogs::image::{view_image, view_image_later};

const PICTURE: &[u8] = b"<svg xmlns='http://www.w3.org/2000/svg' width='640' height='360' viewBox='0 0 640 360'><rect width='640' height='360' fill='#161920'/><path d='M70 250L180 190L285 215L390 120L545 80' fill='none' stroke='#6ca8ff' stroke-width='8' stroke-linecap='round'/><circle cx='180' cy='190' r='12' fill='#f1b765'/><circle cx='390' cy='120' r='12' fill='#f1b765'/></svg>";

fn open(name: &str) -> World {
    let mut w = World::new();
    let shown = picture(PICTURE);
    view_image(w.app, name, shown);
    w.window.wait_background();
    w.go(400);
    w
}

#[test]
fn it_fills_the_window_until_it_is_clicked() {
    let mut w = open("retry-waterfall.png");
    w.check("image");
    assert_eq!(w.app.modals.peek(), 1);
    assert_eq!(w.focused(), "Close image");
    let all = w.window.get_role(Role::Image, "retry-waterfall.png");
    w.window.assert_rect(all, 320.0, 202.0, 640.0, 360.0);
    w.window.click_at(20.0, 20.0);
    w.go(400);
    assert!(!w.sees("Close image"));
    assert_eq!(w.app.modals.peek(), 0);
}

#[test]
fn escape_enter_and_the_picture_close_it() {
    for how in 0..3 {
        let mut w = open("chart.png");
        match how {
            0 => w.key(Key::Escape),
            1 => w.key(Key::Enter),
            _ => w.window.click_at(640.0, 380.0),
        }
        w.go(400);
        assert!(!w.sees("Close image"), "{how}");
        assert_eq!(w.app.modals.peek(), 0);
    }
}

#[test]
fn it_shrinks_with_the_window() {
    let name = "a very long name ".repeat(20);
    let mut w = open(name.trim());
    w.window.resize(520.0, 300.0, 1.0);
    w.go(100);
    w.check("image-narrow");
    let e = w.window.get_role(Role::Image, name.trim());
    let at = w.window.on_screen(e);
    assert!((at.h - 204.0).abs() < 1.0 && (at.w / at.h - 640.0 / 360.0).abs() < 0.01, "{at:?}");
    let close = w.window.get("Close image");
    let at = w.window.on_screen(close);
    assert!(at.x + at.w <= 496.5, "{at:?}");
}

#[test]
fn one_that_is_still_on_its_way() {
    let mut w = World::new();
    let later = signal(None::<Picture>);
    view_image_later(w.app, "later.png", move || later.get());
    w.go(200);
    assert!(w.sees("Close image") && w.window.find_role(Role::Image, "later.png").is_none());
    later.set(Some(picture(PICTURE)));
    w.go(200);
    assert!(w.window.find_role(Role::Image, "later.png").is_some());
}
