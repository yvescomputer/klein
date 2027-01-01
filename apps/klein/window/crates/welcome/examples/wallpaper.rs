//! The wallpaper beside Electron's, drawing by drawing: `cargo run -p klein-welcome --example wallpaper -- <folder> <picture>`.
//! In the folder are, for each theme, what its canvas showed (`<name>.png`) and the settings that was of (`settings-<name>.json`).

use hayai::testing::Picture;
use hayai::*;
use klein_app::{App, Keep};
use klein_wire::{Bytes, FakeBridge, Klein, Payload};
use std::{cell::Cell, path::PathBuf, rc::Rc};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (dir, picture) = (PathBuf::from(&args[0]), std::fs::read(&args[1]).unwrap());
    for dark in [true, false] {
        let theme = if dark { "dark" } else { "light" };
        for name in ["image", "full", "color", "mono", "ascii-full"] {
            let dir = dir.join(theme);
            let Ok(want) = Picture::load(dir.join(format!("{name}.png"))) else { continue };
            let look: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join(format!("settings-{name}.json"))).unwrap()).unwrap();
            let bridge = FakeBridge::new();
            let file = Bytes::from(picture.clone());
            bridge.answer_with("backdrops:read", move |_| Ok(Payload::of(&Some(file.clone()))));
            let scale = 2.0;
            klein_look::set_scale(scale);
            klein_look::choose(|c| *c = klein_look::Choice::klein(dark));
            let size = (want.w / 2, want.h / 2);
            let options = WindowOptions { width: size.0, height: size.1, background: klein_look::tokens().background, ..Default::default() };
            let app = Rc::new(Cell::new(None));
            let slot = app.clone();
            let mut window = testing::TestApp::with(options, scale, move || {
                klein_look::install();
                let app = App::new(Klein::new(bridge), Keep::in_memory());
                slot.set(Some(app));
                col().fill().child(klein_welcome::backdrop(app))
            });
            let app: App = app.get().unwrap();
            app.settings.update(|all| {
                let mut new = (**all).clone();
                new.backdrop = serde_json::from_value(look.clone()).unwrap();
                *all = new.into();
            });
            for _ in 0..12 {
                window.update();
                window.wait_background();
                window.advance_ms(100);
            }
            let got = window.picture();
            let out = dir.join("hayai");
            std::fs::create_dir_all(&out).unwrap();
            got.save(out.join(format!("{name}.png"))).unwrap();
            let apart = got.difference(&want);
            println!("{theme} {name} {}x{}: {apart:?}", want.w, want.h);
        }
    }
}
