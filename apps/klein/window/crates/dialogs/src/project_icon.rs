//! What stands for a project: its symbol, its picture, the avatar of its repository's owner, or a folder.

use crate::common::{data_picture, here, project_color};
use hayai::*;
use klein_app::App;
use klein_look::{fade, icon, icons::{self, Icon}, mix, size, tokens};
use klein_wire::{ProjectColor, ProjectIcon, ProjectSymbol};
use std::{cell::RefCell, collections::HashMap, time::{Duration, Instant}};

/// Every symbol a project can have, in the order they are offered.
pub const SYMBOLS: [ProjectSymbol; 34] = {
    use ProjectSymbol::*;
    [
        Folder, CodeXml, Terminal, Globe, Smartphone, Server, Database, Cloud, Box, Package, Layers, Rocket, FlaskConical, Bot, Brain, Cpu, Zap, Sparkles, Wrench, Shield, BookOpen, PenTool, Palette, Camera,
        Music, Gamepad2, ChartLine, Briefcase, GraduationCap, House, Heart, Star, Leaf, Flame,
    ]
};

/// "book-open" is BookOpen among the icons.
pub fn symbol_icon(s: &ProjectSymbol) -> Icon {
    let name: String = s.as_str().split('-').flat_map(|w| {
        let mut c = w.chars();
        c.next().map(|f| f.to_ascii_uppercase()).into_iter().chain(c)
    }).collect();
    icons::by_name(&name).unwrap_or(icons::FOLDER)
}

/// Avatars are asked for once. Where there is none, again after this long.
const RETRY: Duration = Duration::from_secs(5 * 60);
thread_local!(static SEEN: RefCell<HashMap<String, (Option<Picture>, Instant)>> = RefCell::default());

/// `symbol` is how big its symbol is; the box around it has 2.5 more on each side. `preview` is a picture that is not saved yet,
/// as a data address. All it is given is followed.
pub fn project_icon(app: App, id: &str, color: impl Fn() -> ProjectColor + Copy + 'static, choice: impl Fn() -> Option<ProjectIcon> + 'static, preview: impl Fn() -> Option<String> + 'static, symbol: f32) -> El {
    let (id, there) = (id.to_string(), here());
    let avatar = signal(None::<Picture>);
    let choice = memo(choice);
    let preview = memo(preview);
    effect(move || {
        let file = match choice.get() {
            Some(ProjectIcon::Symbol(_)) => return,
            Some(ProjectIcon::Image(i)) => Some(i.file),
            _ => None,
        };
        if preview.with(Option::is_some) {
            return;
        }
        let key = format!("{id}:{}", file.as_deref().unwrap_or_default());
        let known = SEEN.with_borrow(|s| s.get(&key).filter(|(p, at)| p.is_some() || at.elapsed() < RETRY).map(|(p, _)| p.clone()));
        if let Some(p) = known {
            return avatar.set(p);
        }
        avatar.set(None);
        let (there, asked) = (there.clone(), file.clone());
        app.project_avatar(&id, file.as_deref()).then(move |url| {
            let p = url.ok().flatten().and_then(|u| data_picture(&u));
            SEEN.with_borrow_mut(|s| _ = s.insert(key, (p.clone(), Instant::now())));
            let still = || match choice.peek() {
                Some(ProjectIcon::Image(i)) => Some(i.file) == asked,
                Some(_) => false,
                None => asked.is_none(),
            };
            if there() && still() {
                avatar.set(p);
            }
        });
    });
    let ink = move || mix(project_color(&color()), 0.70, tokens().muted);
    row().center().size(symbol + 5.0, symbol + 5.0).shrink(0.0).dynamic(move || {
        let own = preview.get().and_then(|u| data_picture(&u));
        let glyph = match choice.get() {
            Some(ProjectIcon::Symbol(s)) => Some(symbol_icon(&s.name)),
            _ => None,
        };
        let picture = own.or_else(|| if glyph.is_none() { avatar.get() } else { None });
        vec![match picture {
            Some(p) => {
                let around = || fade(tokens().foreground, 0.10);
                col().size(symbol + 3.0, symbol + 3.0).radius(size::RADIUS_SM).shadows(move || vec![Shadow { color: around(), x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 }])
                    .child(image(p).fill().fit(Fit::Cover).radius(size::RADIUS_SM).semantics(|s| s.hidden = true))
            }
            None => icon(glyph.unwrap_or(icons::FOLDER), symbol).color(ink),
        }]
    })
}
