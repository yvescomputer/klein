//! Text and icons next to what Chromium drew. The pictures in `tests/reference` are cut out of Electron's window at two
//! pixels per point, showing made-up chats; `take` cuts them anew from a full set of references.

use hayai::testing::{Picture, TestApp};
use hayai::*;
use klein_look::{Lab, icons, Type, Typed, install, set_scale};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

fn here() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/reference")
}
fn n(v: &Value) -> f32 {
    v.as_f64().unwrap() as f32
}
/// "12.5px"
fn px(v: &Value) -> Option<f32> {
    v.as_str()?.strip_suffix("px")?.parse().ok()
}
/// `rgb(1, 2, 3)` or `oklab(l a b / alpha)`, as computed styles have them.
fn css(s: &str) -> Color {
    let parts: Vec<f64> = s.split(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | 'e'))).filter_map(|p| p.parse().ok()).collect();
    let alpha = parts.get(3).copied().unwrap_or(1.0);
    if s.starts_with("oklab") { Lab { l: parts[0], a: parts[1], b: parts[2], alpha }.into() } else { rgb((parts[0] as u32) << 16 | (parts[1] as u32) << 8 | parts[2] as u32).a(alpha as f32) }
}

fn set(t: &Value) -> Type {
    let mut ty = Type::new(n(&t["size"]), n(&t["line"])).weight(n(&t["weight"])).tracking(n(&t["spacing"]) / n(&t["size"]));
    if t["mono"] == true {
        ty = ty.mono();
    }
    ty
}

/// How unlike two pictures are, in levels per pixel, with the second moved by so many pixels.
fn unlike(a: &Picture, b: &Picture, dx: i32, dy: i32) -> f32 {
    let (mut sum, mut count) = (0u64, 0u64);
    for y in 2..a.h as i32 - 2 {
        for x in 2..a.w as i32 - 2 {
            let (p, q) = (a.pixel(x as u32, y as u32), b.pixel((x + dx) as u32, (y + dy) as u32));
            sum += (0..3).map(|i| p[i].abs_diff(q[i]) as u64).sum::<u64>();
            count += 3;
        }
    }
    sum as f32 / count as f32
}

#[test]
fn texts_stand_where_chromium_puts_them() {
    let list: Vec<Value> = serde_json::from_slice(&std::fs::read(here().join("texts.json")).unwrap()).unwrap();
    let mut bad = vec![];
    for t in &list {
        let want = Picture::load(here().join(t["file"].as_str().unwrap())).unwrap();
        let back = want.pixel(0, 0);
        let (words, color, kind) = (t["text"].as_str().unwrap().to_string(), css(t["color"].as_str().unwrap()), set(t));
        let (mut x, y, wide) = (n(&t["x"]), n(&t["y"]), t["centred_in"].as_f64().map(|w| w as f32));
        if wide.is_some() {
            // Chromium counts the spacing after the last letter as part of the line and Hayai doesn't, so what is centred
            // stands half of it further left here. It only shows in the greeting, whose letters are close together.
            x -= n(&t["spacing"]) / 2.0;
        }
        let opts = WindowOptions { width: want.w.div_ceil(2), height: want.h.div_ceil(2), ..Default::default() };
        let mut app = TestApp::with(opts, 2.0, move || {
            install();
            set_scale(2.0);
            col().fill().bg(rgb((back[0] as u32) << 16 | (back[1] as u32) << 8 | back[2] as u32)).child(
                text(words).typed(kind).color(color).w(wide.unwrap_or(2000.0)).text_align(if wide.is_some() { 0.5 } else { 0.0 }).pin(Some(x), Some(y), None, None),
            )
        });
        app.settle();
        let got = app.picture().crop(0, 0, want.w, want.h);
        let d = got.difference(&want);
        let at = unlike(&got, &want, 0, 0);
        let moved = [(0, 1), (0, -1), (1, 0), (-1, 0)].map(|(x, y)| (unlike(&got, &want, x, y), x, y));
        let best = moved.iter().copied().min_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
        println!("{:32} {at:6.3} {best:?} {} {y} base {}", t["file"].as_str().unwrap(), d.max, { let (a, _) = kind.reach(2.0); a * 2.0 });
        if at > best.0 || at > 2.1 {
            _ = got.save(std::env::temp_dir().join(format!("look-{}", t["file"].as_str().unwrap())));
            bad.push(t["file"].clone());
        }
    }
    assert!(bad.is_empty() && list.len() > 20, "{bad:?}");
}

#[test]
fn icons_look_as_in_chromium() {
    let list: Vec<Value> = serde_json::from_slice(&std::fs::read(here().join("icons.json")).unwrap()).unwrap();
    let mut bad = vec![];
    for t in &list {
        let file = t["file"].as_str().unwrap();
        let want = Picture::load(here().join(file)).unwrap();
        let back = want.pixel(0, 0);
        let (size, shown, color) = (n(&t["size"]), n(&t["shown"]), css(t["color"].as_str().unwrap()));
        let found = icons::by_name(t["icon"].as_str().unwrap()).unwrap();
        let opts = WindowOptions { width: want.w.div_ceil(2), height: want.h.div_ceil(2), ..Default::default() };
        let mut app = TestApp::with(opts, 2.0, move || {
            col().fill().bg(rgb((back[0] as u32) << 16 | (back[1] as u32) << 8 | back[2] as u32))
                .child(icons::icon_shown(found, size, shown).color(color).pin(Some(2.0), Some(2.0), None, None))
        });
        app.settle();
        let got = app.picture().crop(0, 0, want.w, want.h);
        let at = unlike(&got, &want, 0, 0);
        let moved = [(0, 1), (0, -1), (1, 0), (-1, 0)].map(|(x, y)| unlike(&got, &want, x, y)).into_iter().fold(f32::MAX, f32::min);
        println!("{file:42} {at:6.3} {moved:6.3} {:?}", got.difference(&want).max);
        if at > moved || at > 3.0 {
            _ = got.save(std::env::temp_dir().join(format!("look-{file}")));
            bad.push(file);
        }
    }
    assert!(bad.is_empty() && list.len() > 20, "{bad:?}");
}

/// `cargo test -p klein-look --test reference take -- --ignored`, with the references in `~/.cache/klein-hayai/ref`.
#[test]
#[ignore = "cuts new pictures"]
fn take() {
    let all = PathBuf::from(std::env::var("HOME").unwrap()).join(".cache/klein-hayai/ref");
    let mut found: BTreeMap<String, Value> = BTreeMap::new();
    for theme in ["dark", "light"] {
        let mut files: Vec<PathBuf> = std::fs::read_dir(all.join(theme)).unwrap().flat_map(|d| std::fs::read_dir(d.unwrap().path()).unwrap()).map(|f| f.unwrap().path()).filter(|f| f.extension().is_some_and(|e| e == "json")).collect();
        files.sort();
        for f in files {
            let v: Value = serde_json::from_slice(&std::fs::read(&f).unwrap()).unwrap();
            let mut leaves = vec![];
            walk(&v["tree"], 1.0, &mut leaves);
            let mut picture: Option<Picture> = None;
            for leaf in &leaves {
                let (Some(svg), b) = (leaf["svg"].as_str(), &leaf["box"]) else { continue };
                let (x, y, w, h) = (n(&b[0]), n(&b[1]), n(&b[2]), n(&b[3]));
                // "ki ki-square-pen". A turned or renamed one shares its class, so the drawing has to be the same too.
                let Some(class) = leaf["class"].as_str().and_then(|c| c.split(' ').find_map(|c| c.strip_prefix("ki-"))) else { continue };
                let name = format!("{theme}-icon-{class}-{w}.png");
                let whole = (x * 2.0).fract() == 0.0 && (y * 2.0).fract() == 0.0 && w == h && x >= 2.0 && y >= 2.0 && x + w <= 1438.0 && y + h <= 898.0;
                let size: f32 = svg.split(" width=\"").nth(1).and_then(|s| s.split('"').next()).and_then(|s| s.parse().ok()).unwrap_or(w);
                let same = |i: &icons::Icon| {
                    let ours = i.svg(size, w, false);
                    let paths = |s: &str| s.split(" d=\"").skip(1).map(|p| p.split('"').next().unwrap().to_string()).collect::<Vec<_>>();
                    i.name == class && paths(&ours) == paths(svg) && ours.contains("transform=\"\"") && !svg.contains("transform=\"")
                };
                let Some((icon, _)) = icons::ALL.iter().find(|(_, i)| same(i)) else { continue };
                if !whole || found.contains_key(&name) || found.keys().filter(|k| k.starts_with(theme) && k.contains("-icon-")).count() >= 30 {
                    continue;
                }
                let p = picture.get_or_insert_with(|| Picture::load(f.with_extension("png")).unwrap());
                let side = (w as u32 + 4) * 2;
                let cut = p.crop((x * 2.0) as u32 - 4, (y * 2.0) as u32 - 4, side, side);
                if !(0..side).all(|i| [(i, 0), (i, 3), (0, i), (3, i), (side - 4, i), (i, side - 4), (i, side - 1), (side - 1, i)].iter().all(|&(x, y)| cut.pixel(x, y) == cut.pixel(0, 0))) || cut.rgba.chunks(4).all(|c| c[0].abs_diff(cut.rgba[0]) < 30) {
                    continue;
                }
                cut.save(here().join(&name)).unwrap();
                found.insert(name.clone(), json!({"file": name, "icon": icon, "size": size, "shown": w, "color": leaf["style"]["color"]}));
            }
            for leaf in leaves {
                let (style, b) = (&leaf["style"], &leaf["box"]);
                let (Some(size), Some(line), Some(words)) = (px(&style["fontSize"]), px(&style["lineHeight"]), leaf["text"].as_str()) else { continue };
                let (x, y, w, h) = (n(&b[0]), n(&b[1]), n(&b[2]), n(&b[3]));
                let mono = style["fontFamily"].as_str().is_some_and(|f| f.contains("Mono"));
                let weight = &style["fontWeight"];
                let name = format!("{theme}-{}-{size}-{}-{line}.png", if mono { "mono" } else { "sans" }, weight.as_str().unwrap());
                let long = words.chars().count();
                let plain = words.is_ascii() && !words.contains('\n') && words.trim() == words;
                let fits = (h - line).abs() < 0.1 && x >= 0.0 && y >= 0.0 && x + w <= 1440.0 && y + h <= 900.0 && (w > size * if mono { 0.62 } else { 0.6 } * long as f32 || style["display"] == "inline");
                if found.contains_key(&name) || size == 0.0 || !(4..60).contains(&long) || !plain || !fits || leaf["class"] == "tool-command" || leaf["tag"] == "button" || leaf["tag"] == "textarea" {
                    continue;
                }
                let p = picture.get_or_insert_with(|| Picture::load(f.with_extension("png")).unwrap());
                let (left, top) = ((x * 2.0).floor() as u32, (y * 2.0).floor() as u32);
                let (mut wide, h) = ((w * 2.0).ceil() as u32, (h * 2.0).ceil() as u32);
                if left + wide > p.w || top + h > p.h {
                    continue;
                }
                let mut cut = p.crop(left, top, wide, h);
                let inked = |x: &u32| (0..cut.h).any(|y| cut.pixel(*x, y)[0].abs_diff(cut.pixel(0, 0)[0]) > 20);
                let (Some(first), Some(last)) = ((0..cut.w).find(inked), (0..cut.w).rev().find(inked)) else { continue };
                // Either it begins at the edge or it is centred. Otherwise something else is in there as well.
                let centred = first as f32 > size;
                if centred && first.abs_diff(cut.w - last) > 6 {
                    continue;
                }
                if !centred {
                    wide = wide.min(last + 8);
                    cut = cut.crop(0, 0, wide, h);
                }
                // Nothing else in it: one colour around the words.
                let around = (0..cut.w).flat_map(|x| [(x, 0), (x, cut.h - 1)]).all(|(x, y)| cut.pixel(x, y) == cut.pixel(0, 0));
                let something = cut.rgba.chunks(4).any(|c| c[0].abs_diff(cut.rgba[0]) > 60);
                if !around || !something {
                    continue;
                }
                std::fs::create_dir_all(here()).unwrap();
                cut.save(here().join(&name)).unwrap();
                found.insert(name.clone(), json!({
                    "file": name, "text": words, "mono": mono, "size": size, "line": line, "weight": weight.as_str().unwrap().parse::<f32>().unwrap(),
                    "spacing": px(&style["letterSpacing"]).unwrap_or(0.0), "color": style["color"], "centred_in": centred.then_some(w), "x": x - left as f32 / 2.0, "y": y - top as f32 / 2.0,
                }));
            }
        }
    }
    for (file, icon) in [("texts.json", false), ("icons.json", true)] {
        let those: Vec<_> = found.values().filter(|v| v["icon"].is_string() == icon).collect();
        std::fs::write(here().join(file), serde_json::to_string_pretty(&those).unwrap() + "\n").unwrap();
    }
}

fn walk<'a>(v: &'a Value, opacity: f64, into: &mut Vec<&'a Value>) {
    // What is half there has no colour of its own to compare.
    let opacity = opacity * v["style"]["opacity"].as_str().and_then(|o| o.parse::<f64>().ok()).unwrap_or(1.0);
    match v["kids"].as_array() {
        Some(kids) if !kids.is_empty() => kids.iter().for_each(|k| walk(k, opacity, into)),
        _ if opacity == 1.0 && (v["text"].is_string() || v["svg"].is_string()) => into.push(v),
        _ => {}
    }
}
