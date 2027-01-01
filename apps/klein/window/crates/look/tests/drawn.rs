//! Surfaces, marks and motion, as they come out on screen.

use hayai::testing::{Picture, TestApp};
use hayai::*;
use klein_look::{Choice, Type, Typed, choose, icons, install, marks, motion::Moves, scale, size, surface::{self, Surfaces}, tokens, watch_scale, words};

fn shown(w: u32, h: u32, scale: f32, build: impl FnOnce() -> El) -> (TestApp, Picture) {
    let mut app = TestApp::with(WindowOptions { width: w, height: h, ..Default::default() }, scale, || {
        install();
        choose(|c| *c = Choice::klein(true));
        build()
    });
    app.settle();
    app.wait_background();
    app.settle();
    let p = app.picture();
    (app, p)
}
fn apart(a: [u8; 4], b: [u8; 4]) -> u8 {
    (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap()
}

#[test]
fn a_menu_is_frosted_and_has_an_edge() {
    let build = || {
        // Stripes behind it, far finer than the blur.
        let stripes = (0..50).map(|i| col().w(4.0).h(200.0).shrink(0.0).bg(if i % 2 == 0 { rgb(0xFF0000) } else { rgb(0x000000) }));
        col().fill().children([
            row().pin(Some(0.0), Some(0.0), None, None).children(stripes),
            surface::menu_surface().pin(Some(50.0), Some(50.0), None, None).size(100.0, 100.0),
        ])
    };
    let (mut app, p) = shown(200, 200, 2.0, build);
    let (a, b) = (p.pixel(200, 200), p.pixel(208, 200));
    assert!(apart(a, b) <= 2, "{a:?} {b:?}");
    // 72 % of the menu's colour, over red and black mixed and made stronger.
    assert!(a[0] > 30 && a[0] < 90 && a[1] < 20, "{a:?}");
    // The line around it is outside, over what is there.
    assert!(apart(p.pixel(99, 200), p.pixel(103, 200)) > 8);

    choose(|c| c.solid = true);
    app.settle();
    assert_eq!(app.picture().pixel(200, 200), [0x11, 0x11, 0x12, 255]);
}

#[test]
fn shadows_are_stacked_as_in_css() {
    let s = |x: f32| Shadow { color: rgb(0), x, y: 0.0, blur: 0.0, spread: 0.0 };
    assert_eq!(surface::stack(&[s(1.0), s(2.0), s(3.0)]).iter().map(|s| s.x).collect::<Vec<_>>(), [1.0, 3.0, 2.0]);
    // The first is on top, then the second.
    let solid = |x: f32, c: u32| Shadow { color: rgb(c), x, y: 0.0, blur: 0.0, spread: 0.0 };
    let (_, p) = shown(100, 40, 1.0, || {
        col().fill().bg(rgb(0)).child(
            col().pin(Some(10.0), Some(10.0), None, None).size(20.0, 20.0).bg(rgb(0xFFFFFF)).cast(move |_| [solid(10.0, 0xFF0000), solid(20.0, 0x00FF00), solid(30.0, 0x0000FF)]),
        )
    });
    assert_eq!([35, 45, 55].map(|x| p.pixel(x, 20)), [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
}

#[test]
fn what_has_the_keyboard_has_a_ring_around_it() {
    let (_, p) = shown(60, 60, 1.0, || {
        col().fill().bg(rgb(0)).child(col().pin(Some(20.0), Some(20.0), None, None).size(20.0, 20.0).outline(size::ITEM_RADIUS, 2.0, || true))
    });
    let c = tokens().focus_ring.0;
    assert!(apart(p.pixel(30, 17), [c as u8, (c >> 8) as u8, (c >> 16) as u8, 255]) < 2);
    assert_eq!((p.pixel(30, 19), p.pixel(30, 15)), ([0, 0, 0, 255], [0, 0, 0, 255]));
}

#[test]
fn every_icon_and_logo_draws_something() {
    let mut names: Vec<String> = icons::ALL.iter().map(|i| i.0.to_string()).collect();
    let mut els: Vec<Box<dyn FnOnce() -> El>> = icons::ALL.iter().map(|i| Box::new(|| icons::icon(i.1, 24.0)) as Box<dyn FnOnce() -> El>).collect();
    for b in ["claude", "claude-code", "codex", "openai", "gemini", "cursor", "opencode", "pi", "antigravity"] {
        names.push(b.into());
        els.push(Box::new(move || marks::brand_icon(b, 24.0).unwrap_or_else(|| panic!("{b}"))));
        names.push(format!("{b} in colour"));
        els.push(Box::new(move || marks::brand_icon_in_color(b, 24.0).unwrap()));
    }
    for e in ["VS Code", "Cursor", "Zed", "Neovim"] {
        names.push(e.into());
        els.push(Box::new(move || marks::editor_icon(e, 24.0).unwrap_or_else(|| panic!("{e}"))));
    }
    names.extend(["mark", "mono mark", "sad mark"].map(String::from));
    els.extend([Box::new(|| marks::klein_mark(24.0)) as Box<dyn FnOnce() -> El>, Box::new(|| marks::mono_klein_mark(24.0)), Box::new(|| marks::sad_klein_mark(24.0))]);
    let (across, n) = (20, els.len());
    let (_, p) = shown(20 * 30, (n as u32).div_ceil(across) * 30, 2.0, || {
        col().fill().bg(rgb(0x404040)).color(rgb(0xFFFFFF)).children(els.into_iter().enumerate().map(|(i, e)| {
            e().color(rgb(0xFFFFFF)).pin(Some((i as u32 % across * 30) as f32 + 3.0), Some((i as u32 / across * 30) as f32 + 3.0), None, None)
        }))
    });
    if let Ok(to) = std::env::var("LOOK_SHEET") {
        p.save(to).unwrap();
    }
    for (i, name) in names.iter().enumerate() {
        let part = p.crop(i as u32 % across * 60, i as u32 / across * 60, 60, 60);
        let inked = part.rgba.chunks(4).filter(|c| c[..3] != [0x40; 3]).count();
        assert!(inked > 40, "{name}: {inked}");
    }
}

#[test]
fn klein_blinks() {
    let (mut app, p) = shown(36, 36, 2.0, || col().fill().child(marks::klein_mark(36.0)));
    let white = |p: &Picture| p.rgba.chunks(4).filter(|c| c[..3] == [255; 3]).count();
    let open = white(&p);
    let mut least = open;
    for _ in 0..70 {
        app.advance_ms(100);
        least = least.min(white(&app.picture()));
    }
    assert!(open > 180 && least < open / 2, "{open} {least}");
}

#[test]
fn what_breathes_goes_down_to_its_lowest_and_back() {
    let mut app = TestApp::new(40.0, 40.0, || col().fill().bg(rgb(0)).child(col().size(40.0, 40.0).bg(rgb(0xFFFFFF)).breathe(1.2)));
    let mut seen = vec![];
    for _ in 0..24 {
        seen.push(app.picture().pixel(20, 20)[0]);
        app.advance_ms(50);
    }
    let (low, high) = (*seen.iter().min().unwrap(), *seen.iter().max().unwrap());
    assert!(low.abs_diff(115) <= 4 && high >= 252, "{seen:?}");
}

#[test]
fn text_follows_the_scale_of_its_window() {
    let mut app = TestApp::with(WindowOptions { width: 200, height: 60, ..Default::default() }, 2.0, || {
        install();
        col().fill().children([watch_scale(), words("Hamburg", Type::UI).color(rgb(0xFFFFFF))])
    });
    app.settle();
    assert_eq!(scale().peek(), 2.0);
    // The feet of the letters, which is where Chromium has them: 28 pixels down at two per point, 14 at one.
    let feet = |p: &Picture| (0..p.h).rev().find(|y| (0..18).any(|x| apart(p.pixel(x, *y), p.pixel(p.w - 1, 0)) > 60)).unwrap() + 1;
    assert_eq!(feet(&app.picture()), 28);
    app.resize(200.0, 60.0, 1.0);
    app.settle();
    assert_eq!(scale().peek(), 1.0);
}

#[test]
fn a_type_can_change() {
    let big = std::cell::Cell::new(None);
    let mut app = TestApp::new(200.0, 60.0, || {
        install();
        let b = signal(false);
        big.set(Some(b));
        row().align(Align::Start).child(text("Hamburg").label("it").typed(move || if b.get() { Type::new(22.0, 32.0).weight(500.0) } else { Type::UI }))
    });
    let height = |app: &TestApp| app.on_screen(app.get("it")).h;
    assert_eq!(height(&app), 20.0);
    big.get().unwrap().set(true);
    app.settle();
    assert_eq!(height(&app), 32.0);
}

#[test]
fn the_quiet_grey_is_stronger_only_while_there_is_a_picture() {
    let seen = std::rc::Rc::new(std::cell::Cell::new((Color::CLEAR, Color::CLEAR)));
    let out = seen.clone();
    let mut picture = None;
    let (mut app, _) = shown(40, 40, 1.0, || {
        let on = signal(false);
        picture = Some(on);
        effect(move || out.set((out.get().0, tokens().muted)));
        let out = seen.clone();
        klein_look::on_glass_while(move || on.get(), move || {
            effect(move || out.set((tokens().muted, out.get().1)));
            col()
        })
    });
    let t = tokens();
    assert_ne!(t.muted, t.secondary);
    assert_eq!(seen.get(), (t.muted, t.muted));
    picture.unwrap().set(true);
    app.settle();
    assert_eq!(seen.get(), (t.secondary, t.muted));
}
