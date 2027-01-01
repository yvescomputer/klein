//! The wallpaper: when it is there, and what it follows.

mod common;

use common::{service, workspace};
use hayai::{testing::Picture, *};
use klein_app::{App, Keep};
use klein_wire::{Bytes, FakeBridge, Klein, Payload};
use std::{cell::Cell, rc::Rc};

/// Red on the left, blue on the right.
fn file() -> Bytes {
    let rgba = (0..60 * 40).flat_map(|at| if at % 60 < 30 { [220, 20, 20, 255] } else { [20, 20, 220, 255] }).collect();
    Picture { w: 60, h: 40, rgba }.png().into()
}

struct World {
    service: FakeBridge,
    app: App,
    window: testing::TestApp,
}

fn world() -> World {
    let service = service(&workspace(true));
    service.answer_with("backdrops:read", |args| Ok(Payload::of(&(args.values[0]["id"] != "gone").then(file))));
    let (slot, from) = (Rc::new(Cell::new(None)), service.clone());
    let to = slot.clone();
    let window = testing::TestApp::new(600.0, 400.0, move || {
        klein_look::install();
        let app = App::new(Klein::new(from), Keep::in_memory());
        to.set(Some(app));
        col().fill().bg(rgb(0)).child(klein_welcome::backdrop(app))
    });
    World { service, app: slot.get().unwrap(), window }
}

impl World {
    fn set(&mut self, change: impl Fn(&mut klein_wire::BackdropSetting)) {
        self.app.settings.update(|all| {
            let mut new = (**all).clone();
            change(&mut new.backdrop);
            *all = new.into();
        });
        self.rest();
    }
    fn rest(&mut self) {
        for _ in 0..12 {
            self.window.update();
            self.window.wait_background();
            self.window.advance_ms(100);
        }
    }
    fn at(&mut self, x: u32) -> [u8; 4] {
        self.window.picture().pixel(x, 200)
    }
}

#[test]
fn it_is_there_only_when_chosen_and_switched_on() {
    let mut w = world();
    w.rest();
    assert_eq!(w.at(200), [0, 0, 0, 255]);
    assert!(w.service.heard_on("backdrops:read").is_empty());
    w.set(|look| {
        look.enabled = true;
        look.image = "local-1".into();
        look.rendering = klein_wire::BackdropRendering::Image;
        look.blur = klein_wire::BackdropBlur::Content;
        look.strength = 1.0;
        look.dim = 0.0;
    });
    let (left, right) = (w.at(200), w.at(400));
    assert!(left[0] > 200 && left[2] < 40, "{left:?}");
    assert!(right[2] > 200 && right[0] < 40, "{right:?}");
    // It sinks into the frame.
    assert!(w.at(1)[0] < 10);

    w.set(|look| look.dim = 0.5);
    let dimmed = w.at(200);
    assert!((100..120).contains(&dimmed[0]), "{dimmed:?}");
    // Neither read nor drawn again for that.
    assert_eq!(w.service.heard_on("backdrops:read").len(), 1);

    w.window.resize(300.0, 400.0, 1.0);
    w.rest();
    assert!(w.at(100)[0] > 100 && w.at(200)[2] > 100);

    w.set(|look| look.enabled = false);
    assert_eq!(w.at(200), [0, 0, 0, 255]);
}

#[test]
fn one_that_cannot_be_read_leaves_the_ground() {
    let mut w = world();
    w.set(|look| {
        look.enabled = true;
        look.image = "gone".into();
    });
    assert_eq!(w.at(200), [0, 0, 0, 255]);
    w.set(|look| look.image = "local-1".into());
    assert_ne!(w.at(200), [0, 0, 0, 255]);
}

#[test]
fn a_thumbnail_is_made_for_what_the_service_cannot_read() {
    let mut w = world();
    let made = Rc::new(Cell::new(None));
    let to = made.clone();
    klein_welcome::backdrop_thumbnail(w.app, "local-1", move |thumb| to.set(thumb));
    w.rest();
    let (jpeg, size) = made.take().unwrap();
    assert_eq!(size, "60x40");
    assert_eq!(jpeg[..2], [0xFF, 0xD8]);
}
