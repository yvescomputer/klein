//! Reads the layout that `dump.js` took of Klein's page.

use crate::seen::*;
use hayai::{Rect, testing::Picture};
use serde_json::Value;

pub fn shot(layout: &Value, picture: Picture) -> Result<Shot, String> {
    let size = layout["size"].as_array().and_then(|s| Some((s.first()?.as_f64()? as f32, s.get(1)?.as_f64()? as f32))).ok_or("the layout has no size")?;
    let mut items = vec![];
    let window = Rect { x: 0.0, y: 0.0, w: size.0, h: size.1 };
    let mut covers = vec![];
    walk(&layout["tree"], &Around { clip: window, window, opacity: 1.0, moving: false, in_text: false, z: vec![] }, &mut items, &mut covers);
    for c in covers {
        for (n, (i, z)) in items.iter_mut().enumerate() {
            // What is in it is not under it.
            if n >= c.from && n < c.to || above(z, &c.z).then(n.cmp(&c.from)).is_gt() {
                continue;
            }
            let share = area(cut(i.seen, c.rect)) / area(i.seen).max(0.01);
            i.covered |= if i.kind == Kind::Text { share > 0.05 } else { share > 0.5 };
        }
    }
    Ok(Shot { size, items: items.into_iter().map(|i| i.0).collect(), picture })
}

/// Which of two is painted over the other, by the `z-index` of everything they are in.
fn above(a: &[i32], b: &[i32]) -> std::cmp::Ordering {
    let at = |v: &[i32], i: usize| v.get(i).copied().unwrap_or(0);
    (0..a.len().max(b.len())).map(|i| at(a, i).cmp(&at(b, i))).find(|o| o.is_ne()).unwrap_or(std::cmp::Ordering::Equal)
}

/// Something that lies over everything before it: a menu, a dialog, a popover.
struct Cover {
    /// The items in it.
    from: usize,
    to: usize,
    z: Vec<i32>,
    rect: Rect,
}
/// Only what floats has something under it.
fn covers(style: &Value, role: &str) -> bool {
    let filled = style["backgroundColor"].as_str().and_then(color).is_some_and(|c| c[3] > 0.3) || style["backdropFilter"].is_string() || style["backgroundImage"].is_string();
    let floats = matches!(style["position"].as_str(), Some("fixed" | "absolute" | "sticky"));
    filled && (floats || matches!(role, "dialog" | "menu" | "listbox"))
}

/// What an element gets from those it is in.
struct Around {
    clip: Rect,
    window: Rect,
    opacity: f32,
    moving: bool,
    in_text: bool,
    z: Vec<i32>,
}

pub fn kids(n: &Value) -> impl Iterator<Item = &Value> {
    n["kids"].as_array().into_iter().flatten()
}
pub fn each<'a>(n: &'a Value, f: &mut impl FnMut(&'a Value)) {
    f(n);
    kids(n).for_each(|k| each(k, f));
}
fn rect(v: &Value) -> Option<Rect> {
    let n: Vec<f32> = v.as_array()?.iter().filter_map(|v| v.as_f64()).map(|v| v as f32).collect();
    let [x, y, w, h] = n[..] else { return None };
    Some(Rect { x, y, w, h })
}
fn px(v: &Value) -> f32 {
    v.as_str().and_then(|s| s.split("px").next()?.parse().ok()).unwrap_or(0.0)
}
fn string(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// A computed colour: red, green and blue from 0 to 255 and alpha from 0 to 1.
pub fn color(s: &str) -> Option<[f32; 4]> {
    let (kind, rest) = s.split_once('(')?;
    let n: Vec<f32> = rest.split([' ', ',', '/', ')']).filter_map(|p| p.parse().ok()).collect();
    let alpha = n.get(3).copied().unwrap_or(1.0);
    let [a, b, c] = *n.get(..3)? else { return None };
    match kind {
        "rgb" | "rgba" => Some([a, b, c, alpha]),
        "color" => Some([a * 255.0, b * 255.0, c * 255.0, alpha]),
        "oklab" => {
            let cone = |x: f32, y: f32| (a + x * b + y * c).powi(3);
            let (l, m, s) = (cone(0.396_337_78, 0.215_803_76), cone(-0.105_561_346, -0.063_854_17), cone(-0.089_484_18, -1.291_485_5));
            let out = |v: f32| (if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }).clamp(0.0, 1.0) * 255.0;
            Some([
                out(4.076_741_7 * l - 3.307_711_6 * m + 0.230_969_94 * s), out(-1.268_438 * l + 2.609_757_4 * m - 0.341_319_4 * s),
                out(-0.004_196_086_3 * l - 0.703_418_6 * m + 1.707_614_7 * s), alpha,
            ])
        }
        _ => None,
    }
}

/// All the text in it, as `textContent`. In a block with something in the middle of its own words this leaves holes, unless the
/// layout has `words`.
fn content(n: &Value) -> String {
    if let Some(w) = n["words"].as_str() {
        return w.into();
    }
    let mut s = string(&n["text"]);
    kids(n).for_each(|k| s += &content(k));
    s
}
/// What a control is called by what is in it: pictures and short words with a name of their own say that, and what is hidden from
/// people who listen says nothing.
fn heard(n: &Value) -> String {
    fn plain(n: &Value) -> bool {
        n["aria-hidden"] != "true" && n["aria-label"].is_null() && kids(n).all(plain)
    }
    if kids(n).all(plain) {
        return content(n);
    }
    let mut s = string(&n["text"]);
    for k in kids(n).filter(|k| k["aria-hidden"] != "true") {
        s += &k["aria-label"].as_str().map_or_else(|| heard(k), String::from);
    }
    s
}
/// What `tour.cjs` finds a control by.
pub fn spoken(n: &Value) -> String {
    n["aria-label"].as_str().map_or_else(|| content(n).trim().to_string(), String::from)
}
pub fn role(n: &Value) -> &str {
    n["role"].as_str().unwrap_or(match n["tag"].as_str().unwrap_or_default() {
        "button" | "summary" => "button",
        "a" => "link",
        // The layouts don't say what kind of an input it is. Text is written only where the pointer says so.
        "input" if n["style"]["cursor"] == "pointer" && n["value"].is_string() => if n["value"] == "on" { "checkbox" } else { "slider" },
        "input" | "textarea" => "textbox",
        "select" => "combobox",
        "dialog" => "dialog",
        "nav" => "navigation",
        "iframe" => "frame",
        _ => "",
    })
}
pub fn is_control(role: &str) -> bool {
    matches!(role, "button" | "link" | "textbox" | "searchbox" | "combobox" | "tab" | "menuitem" | "menuitemradio" | "menuitemcheckbox" | "radio" | "checkbox" | "switch" | "option" | "slider" | "spinbutton" | "row" | "treeitem")
}

fn inline(n: &Value) -> bool {
    n["style"]["display"] == "inline" && !matches!(n["tag"].as_str(), Some("svg" | "img" | "canvas" | "input" | "textarea" | "button"))
}
/// Only words all the way down, one after the other on the same lines.
fn running(n: &Value) -> bool {
    inline(n) && kids(n).all(running)
}

fn walk(n: &Value, up: &Around, out: &mut Vec<(Item, Vec<i32>)>, over: &mut Vec<Cover>) {
    let Some(r) = rect(&n["box"]) else { return };
    let style = &n["style"];
    let (class, tag) = (string(&n["class"]), n["tag"].as_str().unwrap_or_default());
    let opacity = up.opacity * style["opacity"].as_str().and_then(|o| o.parse().ok()).unwrap_or(1.0);
    let moving = up.moving || n["endless"] == true || tag == "canvas" || class.contains("shimmer");
    let from = if style["position"] == "fixed" { up.window } else { up.clip };
    let seen = cut(r, from);
    let cuts = ["overflowX", "overflowY"].iter().any(|o| style[*o].as_str().is_some_and(|o| o != "visible"));
    let clip = if cuts { seen } else { from };
    // For screen readers only.
    let tiny = r.w <= 1.0 || r.h <= 1.0;
    // Only there once it has the keyboard.
    let skip = style["clipPath"] == "inset(50%)" || class.contains("skip-workspace") && r.w < 30.0;
    let hidden = skip || opacity < 0.02 || tiny || area(seen) < 1.0;
    if tiny && cuts {
        return;
    }
    let mut z = up.z.clone();
    z.extend(style["zIndex"].as_str().and_then(|z| z.parse::<i32>().ok()));
    let item = |kind, role: &str, name: String| Item {
        kind, role: role.into(), name, holes: vec![], rect: r, seen, ink: seen, others: vec![], class: if class.is_empty() { tag.into() } else { class.clone() }, hidden, covered: false, field: false, moving, css: None, labelled: false,
    };

    let role = role(n);
    let cover = (!hidden && opacity > 0.5 && covers(style, role)).then(|| {
        over.push(Cover { from: out.len(), to: usize::MAX, z: z.clone(), rect: seen });
        over.len() - 1
    });
    if is_control(role) {
        let name = [n["aria-label"].as_str().map(String::from), (tag != "textarea").then(|| heard(n)), n["placeholder"].as_str().map(String::from), n["title"].as_str().map(String::from)];
        let mut faint = vec![];
        each(n, &mut |k| if k["style"]["opacity"] == "0" { faint.push(content(k)) });
        faint.retain(|s| !s.trim().is_empty());
        out.push((Item { holes: faint, labelled: n["aria-label"].is_null() && matches!(role, "textbox" | "searchbox" | "combobox" | "switch" | "checkbox" | "slider"), ..item(Kind::Control, role, name.into_iter().flatten().find(|s| !s.trim().is_empty()).unwrap_or_default()) }, z.clone()));
    } else if let Some(name) = n["aria-label"].as_str().filter(|_| !role.is_empty() && !matches!(role, "img" | "presentation" | "none")) {
        out.push((item(Kind::Group, role, name.into()), z.clone()));
    }

    let fill = |k: &str| style[k].as_str().and_then(color).is_some_and(|c| c[3] > 0.0);
    let edged = ["borderTopWidth", "borderBottomWidth", "borderLeftWidth", "borderRightWidth"].iter().any(|k| px(&style[*k]) > 0.0);
    if (fill("backgroundColor") || edged || style["boxShadow"].is_string() || style["backgroundImage"].is_string()) && r.w >= 6.0 && r.h >= 6.0 && !up.in_text {
        out.push((item(Kind::Box, role, String::new()), z.clone()));
    }

    if tag == "svg" {
        let name = class.split(' ').find_map(|c| c.strip_prefix("ki-")).unwrap_or("svg").to_string();
        out.push((Item { css: css(style, opacity), ..item(Kind::Icon, "", name) }, z.clone()));
        return;
    }

    // Words of its own, or a line put together from several pieces.
    let typed = n["value"].as_str().filter(|_| !matches!(role, "slider" | "checkbox")).or(n["placeholder"].as_str().filter(|_| n["text"].is_null())).filter(|s| !s.is_empty());
    let own = n["text"].as_str().filter(|_| !matches!(tag, "textarea" | "input"));
    let parts: Vec<&Value> = kids(n).filter(|k| running(k) && !content(k).trim().is_empty()).collect();
    let starts = !up.in_text && (own.is_some() || !parts.is_empty());
    if starts || typed.is_some() {
        let pad = |k: &str, b: &str| px(&style[k]) + px(&style[b]);
        let (l, t) = (pad("paddingLeft", "borderLeftWidth"), pad("paddingTop", "borderTopWidth"));
        let inner = Rect { x: r.x + l, y: r.y + t, w: (r.w - l - pad("paddingRight", "borderRightWidth")).max(0.0), h: (r.h - t - pad("paddingBottom", "borderBottomWidth")).max(0.0) };
        let mut lines: Vec<Rect> = vec![];
        let mut whole = true;
        let mut add = |n: &Value| {
            let found = n["lines"].as_array();
            whole &= found.is_some() || n["text"].is_null();
            lines.extend(found.into_iter().flatten().filter_map(rect));
        };
        add(n);
        parts.iter().for_each(|p| each(p, &mut add));
        let place = if whole && typed.is_none() { lines.into_iter().reduce(around).unwrap_or(inner) } else { inner };
        let mut others = vec![];
        kids(n).filter(|k| !running(k)).for_each(|k| others.extend(rect(&k["box"]).filter(|o| area(cut(*o, place)) > 0.0)));
        // Something with its own place in the middle, such as a shortcut in a button, is not part of the words.
        let whole = kids(n).all(|k| running(k) || content(k).trim().is_empty());
        let (name, holes) = match (typed, own) {
            (Some(t), _) => (t.to_string(), vec![]),
            (_, None) => (parts.iter().map(|p| content(p)).collect(), vec![]),
            (_, Some(_)) if whole && n["words"].is_string() => (content(n), vec![]),
            (_, Some(t)) => (t.to_string(), kids(n).map(content).filter(|s| !s.trim().is_empty()).collect()),
        };
        if typed.is_some() && n["value"].is_null() {
            // The caret, which Hayai stands on the edge and Chromium beside it.
            others.push(Rect { x: place.x - 1.0, w: 2.5, ..place });
        }
        let first = if own.is_some() || typed.is_some() { n } else { parts[0] };
        out.push((Item { holes, rect: place, seen: cut(place, clip), ink: cut(place, clip), others, field: typed.is_some(), css: css(&first["style"], opacity).filter(|_| typed.is_none() || n["value"].is_string()), ..item(Kind::Text, "", name) }, z.clone()));
    }
    for k in kids(n) {
        let opacity = if skip { 0.0 } else { opacity };
        let in_text = up.in_text || starts && running(k);
        walk(k, &Around { clip, window: up.window, opacity, moving, in_text, z: z.clone() }, out, over);
    }
    if let Some(c) = cover {
        over[c].to = out.len();
    }
}

fn css(style: &Value, opacity: f32) -> Option<Css> {
    let mut color = color(style["color"].as_str()?)?;
    color[3] *= opacity;
    let size = px(&style["fontSize"]);
    Some(Css { color, size, weight: style["fontWeight"].as_str().and_then(|w| w.parse().ok()).unwrap_or(400.0), line: Some(px(&style["lineHeight"])).filter(|l| *l > 0.0).unwrap_or(size * 1.2) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn colours_are_read_as_chromium_writes_them() {
        assert_eq!(color("rgba(1, 2, 3, 0.5)"), Some([1.0, 2.0, 3.0, 0.5]));
        let white = color("oklab(1 0 0 / 0.25)").unwrap();
        assert!(white[..3].iter().all(|c| (c - 255.0).abs() < 0.5) && white[3] == 0.25, "{white:?}");
        let red = color("oklab(0.627955 0.224863 0.125846)").unwrap();
        assert!((red[0] - 255.0).abs() < 0.5 && red[1] < 1.0 && red[2] < 1.0, "{red:?}");
    }

    #[test]
    fn a_line_with_code_in_it_is_one_text() {
        let layout = json!({"size": [100, 50], "tree": {"tag": "div", "box": [0, 0, 100, 50], "style": {"display": "block"}, "kids": [
            {"tag": "p", "box": [0, 0, 100, 20], "text": "Added  in time.", "style": {"display": "block", "color": "rgb(0, 0, 0)", "fontSize": "14px"}, "kids": [
                {"tag": "code", "box": [30, 0, 20, 20], "text": "backoff()", "style": {"display": "inline", "backgroundColor": "rgb(9, 9, 9)"}}]},
            {"tag": "button", "box": [0, 20, 100, 20], "text": "Save", "style": {"display": "flex"}, "kids": [
                {"tag": "span", "box": [60, 20, 40, 20], "text": "Ctrl+S", "aria-hidden": "true", "style": {"display": "block"}},
                {"tag": "span", "box": [30, 20, 20, 20], "text": "Done", "aria-label": "as a copy", "style": {"display": "block"}}]},
            {"tag": "div", "box": [0, 45, 100, 20], "text": "cut off", "style": {"display": "block", "overflowY": "hidden"}},
        ]}});
        let shot = shot(&layout, Picture { w: 1, h: 1, rgba: vec![0; 4] }).unwrap();
        let texts: Vec<_> = shot.items.iter().filter(|i| i.kind == Kind::Text).map(|i| i.name.as_str()).collect();
        assert_eq!(texts, ["Added  in time.", "Save", "Ctrl+S", "Done", "cut off"]);
        assert_eq!(shot.items.iter().find(|i| i.name.starts_with("Added")).unwrap().holes, ["backoff()"]);
        let save = shot.items.iter().find(|i| i.kind == Kind::Control).unwrap();
        assert_eq!((save.role.as_str(), save.name.as_str()), ("button", "Saveas a copy"));
        assert_eq!(shot.items.iter().find(|i| i.name == "cut off").unwrap().seen.h, 5.0);
    }
}
