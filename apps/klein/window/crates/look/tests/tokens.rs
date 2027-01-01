//! Every variable Electron's window has, next to what this crate makes of it. `vars-*.json` are its custom properties as
//! the page reports them, with the ones they refer to put in.

use hayai::testing::TestApp;
use hayai::*;
use klein_look::{Choice, Lab, apply_theme, choice, kept_theme, motion, restore_theme, size, surface, themes, tokens};
use std::collections::BTreeMap;

fn number(s: &str) -> f32 {
    s.trim().trim_end_matches(|c: char| !c.is_ascii_digit()).parse().unwrap_or_else(|_| panic!("{s}"))
}

/// A colour as the sheet writes it.
fn color(s: &str) -> Lab {
    let s = s.trim();
    if let Some(hex) = s.strip_prefix('#') {
        return Lab::hex(u32::from_str_radix(hex, 16).unwrap());
    }
    if let Some(mix) = s.strip_prefix("color-mix(in oklab, ").and_then(|m| m.strip_suffix(')')) {
        let (a, b) = mix.rsplit_once(", ").unwrap();
        let (a, part) = a.rsplit_once(' ').unwrap();
        let other = if b == "transparent" { Lab::CLEAR } else { color(b) };
        return color(a).mix(number(part) as f64 / 100.0, other);
    }
    let rgb: Vec<f32> = s.strip_prefix("rgb(").unwrap_or_else(|| panic!("{s}")).trim_end_matches(')').split([' ', '/']).filter(|p| !p.is_empty()).map(number).collect();
    Lab::srgb(rgb[0] as f64 / 255.0, rgb[1] as f64 / 255.0, rgb[2] as f64 / 255.0, rgb.get(3).map_or(1.0, |a| *a as f64 / 100.0))
}

fn shadows(s: &str) -> Vec<Shadow> {
    // Each starts with lengths; commas within a colour are not followed by one and a space.
    s.split(", 0 ").enumerate().map(|(i, s)| {
        let s = if i == 0 { s.to_string() } else { format!("0 {s}") };
        let at = s.find(['r', 'c']).unwrap();
        // "px" has neither letter.
        let l: Vec<f32> = s[..at].split_whitespace().map(number).collect();
        Shadow { x: l[0], y: l[1], blur: l[2], spread: l.get(3).copied().unwrap_or(0.0), color: color(&s[at..]).into() }
    }).collect()
}

#[track_caller]
fn same(name: &str, a: Lab, b: Lab) {
    let d = [a.l - b.l, a.a - b.a, a.b - b.b, a.alpha - b.alpha];
    assert!(d.iter().all(|d| d.abs() < 1e-6), "{name}: {a:?} {b:?}");
}

#[test]
fn every_variable_has_the_value_it_has_in_the_page() {
    for (dark, file) in [(true, include_str!("vars-dark.json")), (false, include_str!("vars-light.json"))] {
        let vars: BTreeMap<String, String> = serde_json::from_str(file).unwrap();
        let t = Choice::klein(dark).tokens();
        let colors: BTreeMap<_, _> = t.exact.each().into_iter().collect();
        let sizes: BTreeMap<_, _> = size::ALL.iter().copied().collect();
        let ease = |s: &str| {
            let p: Vec<f32> = s["cubic-bezier(".len()..s.len() - 1].split(", ").map(number).collect();
            motion::Curve(p[0], p[1], p[2], p[3])
        };
        for (name, v) in &vars {
            let name = name.as_str();
            match name {
                "--elevation-1" => assert_eq!(t.elevation_1.to_vec(), shadows(v)),
                "--elevation-2" => assert_eq!(t.elevation_2.to_vec(), shadows(v)),
                "--elevation-3" => assert_eq!(t.elevation_3.to_vec(), shadows(v)),
                "--elevation-4" => assert_eq!(t.elevation_4.to_vec(), shadows(v)),
                "--popover-shadow" => assert_eq!(t.popover_shadow.to_vec(), shadows(v)),
                "--frost" => assert_eq!(v, &format!("blur({}px) saturate({}%)", surface::FROST.blur, surface::FROST.saturation * 100.0)),
                "--ease" | "--ease-out" | "--ease-swift" => assert_eq!(ease(v), motion::EASE),
                "--dur-fast" => assert_eq!(number(v), (motion::FAST * 1000.0).round()),
                "--dur-base" => assert_eq!(number(v), (motion::BASE * 1000.0).round()),
                "--dur-slow" => assert_eq!(number(v), (motion::SLOW * 1000.0).round()),
                "--dur-drawer" => assert_eq!(number(v), (motion::DRAWER * 1000.0).round()),
                "--focus-ring" => {
                    let (width, c) = v.split_once(" solid ").unwrap();
                    assert_eq!(number(width), size::FOCUS_RING);
                    same(name, colors[name], color(c));
                }
                _ if colors.contains_key(name) => same(name, colors[name], color(v)),
                _ => {
                    let want = match v.strip_prefix("calc(") {
                        Some(sum) => sum.trim_end_matches(')').split(" - ").map(number).reduce(|a, b| a - b).unwrap(),
                        None => number(v),
                    };
                    assert_eq!(sizes.get(name), Some(&want), "{name}: {v}");
                }
            }
        }
        assert!(vars.len() > 80);
    }
}

#[test]
fn a_change_of_theme_repaints() {
    let mut app = TestApp::new(40.0, 40.0, || {
        klein_look::choose(|c| *c = Choice::klein(true));
        col().fill().bg(|| tokens().background)
    });
    let now = |app: &mut TestApp| app.picture().pixel(20, 20);
    assert_eq!(now(&mut app), [0, 0, 0, 255]);
    klein_look::choose(|c| c.dark = false);
    app.update();
    assert_eq!(now(&mut app), [0xFB, 0xFB, 0xFA, 255]);

    let all = themes::builtin_themes();
    let other = all.iter().find(|t| t.forced_mode() == Some(themes::Mode::Dark)).unwrap();
    apply_theme(other, true);
    app.update();
    let c = tokens().background.0;
    assert_eq!(now(&mut app), [c as u8, (c >> 8) as u8, (c >> 16) as u8, 255]);
    assert!(tokens().themed);

    // Kept over a restart.
    let (kept, before) = (kept_theme().unwrap(), choice());
    klein_look::choose(|c| c.theme.clear());
    assert_eq!(kept_theme(), None);
    restore_theme(&kept);
    assert_eq!(choice(), before);
    restore_theme("nonsense");
    restore_theme(r##"{"--accent": "url(x)", "color": "#ffffff"}"##);
    assert!(choice().theme.is_empty());

    apply_theme(&all[0], false);
    app.update();
    assert_eq!(now(&mut app), [0xFB, 0xFB, 0xFA, 255]);
}
