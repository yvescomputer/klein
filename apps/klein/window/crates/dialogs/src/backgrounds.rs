//! Picks the image behind the chat. Typing searches wallhaven.cc, a click tries one, and the star keeps it. Saved has only what was
//! starred: trying one leaves nothing behind. Every change applies at once.

use crate::common::*;
use hayai::*;
use klein_app::{App, Ask, presets::backdrop_active};
use klein_kit::{Button, Dialog, Feel, IconButton, Segment, Size, TextField, Tip, Variant, ring, segmented, slider, spinner};
use klein_look::{Type, icons, motion, size, tokens, words};
use klein_model::js::grouped;
use klein_wire::*;
use std::{cell::{Cell, RefCell}, collections::{HashMap, HashSet}, rc::Rc, time::Duration};

/// As many as on a page of Wallhaven's. Saved has the same, so that the grid keeps its shape.
const PAGE: usize = 24;
/// From the last key to the search: Wallhaven takes 45 a minute.
const REST: Duration = Duration::from_millis(350);
/// What an image from disk is called while it comes in.
const FROM_DISK: &str = "import";

pub fn watch(app: App) {
    follow(app, move || app.backgrounds_open.get().then_some(()), move || app.backgrounds_open.set(false), move |(), done| backgrounds(app, move || done()));
}

#[derive(Clone, PartialEq)]
struct Tile {
    key: String,
    /// The background it becomes.
    id: String,
    entry: Option<BackdropEntry>,
    wallpaper: Option<WallhavenWallpaper>,
}
impl Tile {
    fn resolution(&self) -> String {
        self.wallpaper.as_ref().map(|w| &w.resolution).or(self.entry.as_ref().map(|e| &e.resolution)).cloned().unwrap_or_default()
    }
}

#[derive(Clone, PartialEq)]
struct Found {
    wallpapers: Vec<WallhavenWallpaper>,
    last: usize,
}

#[derive(Clone)]
struct Work {
    app: App,
    /// Showing what is saved, and not what was found.
    saved: Signal<bool>,
    query: Signal<String>,
    random: Signal<bool>,
    page: Signal<usize>,
    found: Signal<Found>,
    loading: Signal<bool>,
    library: Signal<Vec<BackdropEntry>>,
    busy: Signal<Option<String>>,
    error: Signal<Option<String>>,
    /// Keeps a shuffle in its order from page to page.
    seed: Rc<RefCell<Option<String>>>,
    /// Counts what was chosen: a download that took long applies only if nothing else was chosen since.
    turn: Rc<Cell<u32>>,
    starring: Rc<RefCell<HashSet<String>>>,
    pictures: Rc<RefCell<HashMap<String, (Signal<Option<Picture>>, Scope)>>>,
    /// Images that a small picture was asked of here, once each.
    drawn: Rc<RefCell<HashSet<String>>>,
    /// The last key was Tab.
    tabbed: Rc<Cell<bool>>,
    there: Rc<dyn Fn() -> bool>,
}

impl Work {
    fn backdrop(&self) -> BackdropSetting {
        self.app.settings.with(|s| s.backdrop.clone())
    }
    fn change(&self, f: impl FnOnce(&mut BackdropSetting)) {
        let mut b = self.app.settings.peek().backdrop.clone();
        f(&mut b);
        self.app.change_backdrop(&b);
    }
    fn active(&self) -> bool {
        self.app.settings.with(|s| backdrop_active(&s.backdrop))
    }
    fn pick(&self) -> impl Fn(&str) + use<> {
        self.turn.set(self.turn.get() + 1);
        let (me, mine) = (self.clone(), self.turn.get());
        move |image| if me.turn.get() == mine {
            me.change(|b| (b.image, b.enabled) = (image.to_string(), true));
        }
    }
    /// One thing after which a wheel turns on `key`. A later click has the wheel then.
    fn run<T: 'static>(&self, key: &str, ask: Ask<T>, then: impl FnOnce(Option<T>) + 'static) {
        self.busy.set(Some(key.to_string()));
        self.error.set(None);
        let (me, key) = (self.clone(), key.to_string());
        ask.then(move |r| {
            if !(me.there)() {
                return;
            }
            let r = r.map_err(|e| me.error.set(Some(e))).ok();
            then(r);
            if me.busy.with(|b| b.as_ref() == Some(&key)) {
                me.busy.set(None);
            }
        });
    }
    fn remember(&self, e: BackdropEntry) {
        self.library.update(|l| {
            l.retain(|x| x.id != e.id);
            l.insert(0, e);
        });
    }
    fn take(&self, t: &Tile) {
        let apply = self.pick();
        match (&t.entry, &t.wallpaper) {
            (Some(e), _) => {
                self.error.set(None);
                apply(&e.id);
            }
            (_, Some(w)) => self.run(&t.key, self.app.preview_wallhaven(w), move |id| if let Some(id) = id { apply(&id) }),
            _ => {}
        }
    }
    fn star(&self, t: &Tile) {
        // A second click while the first is at it would star it twice.
        if !self.starring.borrow_mut().insert(t.key.clone()) {
            return;
        }
        let (me, key) = (self.clone(), t.key.clone());
        let over = move || _ = me.starring.borrow_mut().remove(&key);
        let me = self.clone();
        match (&t.entry, &t.wallpaper) {
            (Some(e), _) => {
                let id = e.id.clone();
                self.run(&t.key, self.app.remove_backdrop(&e.id), move |r| {
                    if r.is_some() {
                        me.library.update(|l| l.retain(|x| x.id != id));
                    }
                    over();
                });
            }
            (_, Some(w)) => self.run(&t.key, self.app.star_wallhaven(w), move |e| {
                if let Some(e) = e {
                    me.remember(e);
                }
                over();
            }),
            _ => over(),
        }
    }
    fn add(&self) {
        let (me, apply) = (self.clone(), self.pick());
        self.run(FROM_DISK, self.app.import_backdrop(), move |e| if let Some(e) = e.flatten() {
            let id = e.id.clone();
            me.remember(e);
            apply(&id);
            me.page.set(1);
        });
    }
    fn last(&self) -> usize {
        if self.saved.get() { (self.library.with(Vec::len) + 1).div_ceil(PAGE).max(1) } else { self.found.with(|f| f.last) }
    }
    fn go(&self, to: i64) {
        self.page.set((to.max(1) as usize).min(untrack(|| self.last())));
    }
    fn turn_to(&self, saved: bool) {
        self.saved.set(saved);
        self.page.set(1);
        self.error.set(None);
    }
    fn tiles(&self) -> Vec<Tile> {
        self.library.with(|l| {
            if !self.saved.get() {
                return self.found.with(|f| f.wallpapers.iter().map(|w| Tile {
                    key: w.id.clone(),
                    id: format!("wh-{}", w.id.to_lowercase()),
                    entry: l.iter().find(|e| e.wallhaven_id.as_ref() == Some(&w.id)).cloned(),
                    wallpaper: Some(w.clone()),
                }).collect());
            }
            let mut all: Vec<&BackdropEntry> = l.iter().collect();
            all.sort_by(|a, b| b.saved_at.total_cmp(&a.saved_at));
            all.into_iter().skip((self.page.get() - 1) * PAGE).take(PAGE).map(|e| Tile { key: e.id.clone(), id: e.id.clone(), entry: Some(e.clone()), wallpaper: None }).collect()
        })
    }
    /// Its picture, which is asked for once.
    fn picture(&self, t: &Tile) -> Signal<Option<Picture>> {
        if let Some(p) = self.pictures.borrow().get(&t.key) {
            return p.0;
        }
        // It is not the first tile's own: that goes as the page is turned, and the next one asks here.
        let (p, keep) = scope(|| signal(None));
        self.pictures.borrow_mut().insert(t.key.clone(), (p, keep));
        let there = self.there.clone();
        let show = move |b: Result<Bytes, String>| if let Ok(b) = b && there() {
            p.set(Some(picture(b.to_vec())));
        };
        let inline = |s: &str| data_picture(s).map(|d| p.set(Some(d))).is_some();
        match (&t.wallpaper, &t.entry) {
            (Some(w), _) => if !inline(&w.thumb) && !w.thumb.is_empty() { self.app.wallhaven_thumb(w).then(show) },
            (_, Some(e)) => _ = inline(&e.thumb),
            _ => {}
        }
        p
    }
    /// Images the service can't read (WebP) come without a small picture. It is made here, one after the other, and kept.
    fn draw_missing(&self) {
        let me = self.clone();
        effect(move || {
            let all: Vec<String> = me.library.with(|l| l.iter().filter(|e| e.thumb.is_empty() && !me.drawn.borrow().contains(&e.id)).map(|e| e.id.clone()).collect());
            me.drawn.borrow_mut().extend(all.iter().cloned());
            untrack(|| me.clone().draw(all.into_iter()));
        });
    }
    fn draw(self, mut ids: std::vec::IntoIter<String>) {
        let Some(id) = ids.next() else { return };
        let app = self.app;
        klein_welcome::backdrop_thumbnail(app, &id.clone(), move |made| {
            if !(self.there)() {
                return;
            }
            let Some((jpeg, resolution)) = made else { return self.draw(ids) };
            app.save_backdrop_thumb(&id, &jpeg, &resolution).then(move |saved| {
                if !(self.there)() {
                    return;
                }
                if let Ok(Some(saved)) = saved {
                    if let Some((p, _)) = self.pictures.borrow().get(&saved.id) {
                        p.set(data_picture(&saved.thumb));
                    }
                    self.library.update(|l| if let Some(e) = l.iter_mut().find(|e| e.id == saved.id) { *e = saved });
                }
                self.draw(ids);
            });
        });
    }
    fn search(&self) {
        let me = self.clone();
        let wait = Rc::new(Cell::new(None::<Timer>));
        let turn = Rc::new(Cell::new(0));
        let w = wait.clone();
        on_cleanup(move || if let Some(t) = w.take() { t.stop() });
        effect(move || {
            let (saved, query, random, page) = (me.saved.get(), me.query.get(), me.random.get(), me.page.get());
            if let Some(t) = wait.take() {
                t.stop();
            }
            turn.set(turn.get() + 1);
            me.loading.set(false);
            if saved {
                return;
            }
            let (me, turn, mine) = (me.clone(), turn.clone(), turn.get());
            wait.set(Some(after(if page == 1 { REST } else { Duration::ZERO }, move || {
                me.loading.set(true);
                me.error.set(None);
                let query = query.trim().to_string();
                let ask = WallhavenSearch {
                    sorting: if random { WallhavenSorting::Random } else if query.is_empty() { WallhavenSorting::Toplist } else { WallhavenSorting::Relevance },
                    query, page: page as f64, landscape: true, seed: me.seed.borrow().clone().filter(|_| page > 1),
                };
                let app = me.app;
                app.search_wallhaven(&ask).then(move |r| {
                    if !(me.there)() || turn.get() != mine {
                        return;
                    }
                    match r {
                        Ok(f) => {
                            *me.seed.borrow_mut() = f.seed;
                            me.found.set(Found { wallpapers: f.wallpapers, last: (f.last_page as usize).max(1) });
                        }
                        Err(e) => me.error.set(Some(e)),
                    }
                    me.loading.set(false);
                });
            })));
        });
    }
}

fn backgrounds(app: App, done: impl Fn() + 'static) -> Overlay {
    Dialog::new("Background").width(1112.0).bare().on_close(done).open(move |close| {
        let w = Work {
            app, saved: signal(false), query: signal(String::new()), random: signal(false), page: signal(1), found: signal(Found { wallpapers: vec![], last: 1 }), loading: signal(false), library: signal(vec![]),
            busy: signal(None), error: signal(None), seed: Rc::default(), turn: Rc::default(), starring: Rc::default(), pictures: Rc::default(), drawn: Rc::default(), tabbed: Rc::default(), there: Rc::new(here()),
        };
        // Closing takes back what is still loading. It could otherwise switch the background on again that was just switched off.
        let turn = w.turn.clone();
        on_cleanup(move || turn.set(turn.get() + 1));
        let me = w.clone();
        app.list_backdrops().then(move |l| if let Ok(l) = l && (me.there)() { me.library.set(l) });
        w.draw_missing();
        w.search();

        let me = w.clone();
        let tiles = memo(move || me.tiles());
        let me = w.clone();
        let add = memo(move || me.saved.get() && me.page.get() == me.last());
        let loading = w.loading;
        let empty = memo(move || !loading.get() && tiles.with(Vec::is_empty) && !add.get());
        let (me, me2, me3) = (w.clone(), w.clone(), w.clone());
        let (error, saved) = (w.error, w.saved);
        let none = move || error.get().unwrap_or_else(|| if saved.get() { "Nothing saved yet.".into() } else { "Nothing found.".into() });
        // Two to three, four rows of six.
        let grid = grid(6).rows(vec![Track::Fr(1.0); 4]).gap(8.0).w(Len::Part(1.0)).aspect(2.22).shrink(1.0).min_h(0.0).opacity(motion::eased(move || if loading.get() { 0.45 } else { 1.0 }, motion::BASE, motion::EASE_CSS))
            .each(tiles, |t| t.key.clone(), move |t| tile(&me, t))
            .child_if(add, move || from_disk(&me2))
            // A row with nothing in it would not count, and the others would grow. The last cell keeps all four.
            .child_if(memo(move || tiles.with(Vec::len) + usize::from(add.get()) < PAGE), || col().cell(5, 3))
            .child(col().pin(Some(0.0), Some(0.0), None, None).child_if(empty, move || words(none, Type::UI).color(|| tokens().muted)));
        let body = col().shrink(1.0).min_h(0.0).gap(16.0).pad_each(0.0, 16.0, 0.0, 20.0).children([
            col().shrink(0.0).pad(20.0, 0.0).child(head(&w, close.act())),
            col().shrink(1.0).min_h(0.0).pad(20.0, 0.0).child(grid),
            col().shrink(0.0).child(foot(&w, empty)),
        ]);
        // The arrows turn the pages. The words being typed, the sliders and the choices take theirs first.
        body.on_key(move |k| {
            if k.down {
                me3.tabbed.set(k.key == Key::Tab);
            }
            k.down && turns(&me3, k)
        })
    })
}

fn turns(w: &Work, k: &KeyEvent) -> bool {
    let by = match k.key {
        Key::Right => 1,
        Key::Left => -1,
        _ => return false,
    };
    w.go(w.page.peek() as i64 + by);
    true
}

fn head(w: &Work, close: impl Fn() + 'static) -> El {
    let (query, saved, page, random, loading, library) = (w.query, w.saved, w.page, w.random, w.loading, w.library);
    let me = w.clone();
    let input = TextField::new(query).typed(Type::new(size::TEXT_TITLE, 20.0)).inline().label("Search wallhaven").hint("Search wallhaven").autofocus().on_change(move |_| {
        page.set(1);
        saved.set(false);
    }).el().grow().min_w(0.0);
    input.on_key(move |k| k.down && query.with(String::is_empty) && turns(&me, k));
    let (me, on) = (w.clone(), input.focused());
    input.color(move || if saved.get() { tokens().muted } else { tokens().foreground });
    let search = row();
    let over = search.hovered();
    // Not when it only has the keyboard because what had it is gone, such as a tile.
    effect(move || if on.get() && saved.peek() && (over.peek() || me.tabbed.get()) { untrack(|| me.turn_to(false)) });
    search.align(Align::Center).h(32.0).grow().min_w(0.0).cursor(Cursor::Text).children([
        row().shrink(0.0).pad_each(0.0, 0.0, 8.0, 0.0).child(row_icon(icons::SEARCH, 14.0)), input,
        row().shrink(0.0).child_if(loading, || row().pad_each(8.0, 0.0, 0.0, 0.0).child(spinner(14.0).color(|| tokens().muted))),
    ]);
    let (me, me2) = (w.clone(), w.clone());
    row().align(Align::Center).shrink(0.0).children([
        search,
        row().shrink(0.0).child_if(memo(move || !saved.get()), move || row().pad_each(4.0, 0.0, 0.0, 0.0).child(
            IconButton::painted("Shuffle", |ink| klein_look::icon(icons::SHUFFLE, 14.0).color(ink)).pressed(random).tip(move || if random.get() { "Back to best matches".to_string() } else { "Shuffle".into() }).on_click(move || {
                random.update(|r| *r = !*r);
                page.set(1);
            }).el(),
        )),
        gap(tab(icons::STAR, "Saved", move || match library.with(Vec::len) { 0 => String::new(), n => n.to_string() }, move || saved.get(), move || me.turn_to(!saved.peek()))),
        gap(tab(icons::IMAGE_OFF, "No background", String::new, { let me = w.clone(); move || !me.active() }, move || {
            me2.turn.set(me2.turn.get() + 1);
            if untrack(|| me2.active()) {
                me2.change(|b| b.enabled = false);
            }
        })),
        // The cross itself is at the edge, and not the room around it.
        row().w(26.0).shrink(0.0).pad_each(4.0, 0.0, 0.0, 0.0).child(IconButton::new("Close", icons::X).on_click(close).el()),
    ])
}
fn gap(e: El) -> El {
    row().shrink(0.0).pad_each(4.0, 0.0, 0.0, 0.0).child(e)
}

fn tab(i: icons::Icon, label: &'static str, count: impl Fn() -> String + 'static, on: impl Fn() -> bool + 'static, act: impl Fn() + 'static) -> El {
    let (on, count) = (memo(on), memo(count));
    let e = row().align(Align::Center).h(28.0).pad(10.0, 0.0).radius(size::RADIUS_SM).shrink(0.0);
    let feel = Feel::of(e, signal(false));
    e.bg(motion::eased(move || if on.get() { tokens().selected } else if feel.hover() { tokens().hover } else { Color::CLEAR }, motion::FAST, motion::EASE_CSS));
    let ink = motion::eased(move || if on.get() || feel.hover() { tokens().foreground } else { tokens().muted }, motion::FAST, motion::EASE_CSS);
    let ty = Type::new(size::TEXT_META, 20.0);
    e.children([
        row().shrink(0.0).pad_each(0.0, 0.0, 6.0, 0.0).child(klein_look::icon(i, 14.0).color(ink)),
        words(label, ty).color(ink).one_line(),
        row().shrink(0.0).child_if(memo(move || count.with(|c| !c.is_empty())), move || row().pad_each(6.0, 0.0, 0.0, 0.0).child(words(count, ty).color(|| tokens().muted).tabular())),
    ]);
    ring(e.role(Role::Toggle).label(move || format!("{label} {}", count.get()).trim().to_string()).checked(on).on_click(act), size::RADIUS_SM, 1.0, move || feel.key())
}

fn tile(w: &Work, t: Signal<Tile>) -> El {
    let (app, first) = (w.app, t.peek());
    let chosen = memo(move || app.settings.with(|s| backdrop_active(&s.backdrop) && s.backdrop.image == t.with(|t| t.id.clone())));
    let starred = memo(move || t.with(|t| t.entry.is_some()));
    let (resolution, shown) = (first.resolution(), w.picture(&first));
    let e = col().radius(size::RADIUS_MD).bg(|| tokens().well).min_h(0.0).min_w(0.0);
    let over = e.hovered();

    let me = w.clone();
    let take = col().fill().radius(size::RADIUS_MD).clip();
    let feel = Feel::of(take, signal(false));
    let me2 = w.clone();
    let star = IconButton::painted(move || if starred.get() { "Unstar".to_string() } else { "Star".into() }, move |ink| {
        row().swap(starred, move |on: bool| if on { icons::icon_filled(icons::STAR, 12.0).color(ink) } else { klein_look::icon(icons::STAR, 12.0).color(ink) })
    }).over_image().size(Size::Xs).tip(move || if starred.get() { "Remove from Saved".to_string() } else { "Save".into() }).on_click(move || me2.star(&t.peek())).el();
    let key = star.focused_by_key();
    let lit = memo(move || over.get() || feel.key() || key.get());
    take.child_if(memo(move || shown.with(Option::is_some)), move || {
        image(shown.peek().unwrap()).fill().fit(Fit::Cover).semantics(|s| s.hidden = true).opacity(motion::eased(move || if lit.get() { 0.85 } else { 1.0 }, motion::BASE, motion::EASE_CSS))
    });
    take.role(Role::Toggle).label(if resolution.is_empty() { "Image".to_string() } else { format!("Image, {resolution}") }).checked(chosen).title(resolution).on_click(move || me.take(&t.peek()));
    let (busy, k) = (w.busy, first.key);
    let around = |color: Color, spread: f32| Shadow { color, x: 0.0, y: 0.0, blur: 0.0, spread };
    e.shadows(move || {
        let t = tokens();
        if feel.key() { vec![around(t.popover, 2.0), around(t.focus_ring, 4.0)] } else if chosen.get() { vec![around(t.popover, 2.0), around(t.foreground, 3.5)] } else { vec![] }
    });
    e.children([
        take,
        col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).center().child_if(memo(move || busy.with(|b| b.as_ref() == Some(&k))), || spinner(16.0).color(|| rgb(0xFFFFFF))),
        col().pin(None, Some(5.0), Some(5.0), None).opacity(motion::eased(move || if lit.get() || starred.get() { 1.0 } else { 0.0 }, motion::FAST, motion::EASE_CSS)).child(star),
    ])
}

fn from_disk(w: &Work) -> El {
    let (me, busy) = (w.clone(), w.busy);
    let off = memo(move || busy.with(|b| b.as_deref() == Some(FROM_DISK)));
    let e = col().center().gap(4.0).radius(size::RADIUS_MD).bg(|| tokens().well).min_h(0.0).min_w(0.0);
    let feel = Feel::of(e, off);
    let ink = motion::eased(move || if feel.hover() { tokens().foreground } else { tokens().muted }, motion::FAST, motion::EASE_CSS);
    e.opacity(move || if off.get() { size::DISABLED_OPACITY } else { 1.0 }).children([klein_look::icon(icons::PLUS, 16.0).color(ink), words("From disk", Type::META).color(ink)]);
    ring(e.role(Role::Button).label("From disk").disabled(off).on_click(move || me.add()), size::RADIUS_MD, 1.0, move || feel.key())
}

fn foot(w: &Work, empty: Signal<bool>) -> El {
    let (page, error) = (w.page, w.error);
    let small = Type::new(size::TEXT_META, 20.0);
    let quiet = move |s: &'static str| words(s, small).color(|| tokens().muted).shrink(0.0);
    let (me, me2, me3) = (w.clone(), w.clone(), w.clone());
    let last = memo(move || me.last());
    let pager = row().align(Align::Center).gap(2.0).pad_each(14.0, 0.0, 0.0, 0.0).children([
        IconButton::new("Previous page", icons::CHEVRON_LEFT).disabled(move || page.get() <= 1).on_click(move || me2.go(page.peek() as i64 - 1)).el(),
        words(move || format!("{} / {}", page.get(), grouped(last.get() as f64)), small).color(|| tokens().muted).tabular().min_w(64.0).text_align(0.5),
        IconButton::new("Next page", icons::CHEVRON_RIGHT).disabled(move || page.get() >= last.get()).on_click(move || me3.go(page.peek() as i64 + 1)).el(),
    ]);

    macro_rules! choose {
        ($name:literal, $field:ident, [$($v:expr => $l:literal),+]) => {{
            let (a, b) = (w.clone(), w.clone());
            segmented([$(Segment::new($v, $l)),+], move || a.backdrop().$field, false, move |v| b.change(|s| s.$field = v)).label($name)
        }};
    }
    let app = w.app;
    let ascii = memo(move || app.settings.with(|s| s.backdrop.rendering == BackdropRendering::Ascii));
    let strength = memo(move || app.settings.with(|s| (s.backdrop.strength * 100.0).round() as f32));
    let dim = memo(move || app.settings.with(|s| (s.backdrop.dim * 100.0).round() as f32));
    let me = w.clone();
    let clear = Button::new("Clear image").size(Size::Sm).variant(Variant::Ghost).disabled(move || app.settings.with(|s| s.backdrop.image.is_empty())).on_click(move || me.pick()("")).el();
    let rendering = choose!("Background rendering", rendering, [BackdropRendering::Ascii => "ASCII", BackdropRendering::Image => "Image"]);
    let blur = choose!("Background blur", blur, [BackdropBlur::Content => "Behind content", BackdropBlur::Full => "Entire background"]);
    let colors = choose!("Character color", style, [BackdropStyle::Color => "Color", BackdropStyle::Mono => "Mono"]).visible(ascii);
    let sizes = choose!("Character size", density, [BackdropDensity::Fine => "Fine", BackdropDensity::Medium => "Medium", BackdropDensity::Coarse => "Coarse"]).visible(ascii);
    let level = |value: Signal<f32>, least: f32, name: &str, set: fn(&mut BackdropSetting, f64)| {
        let me = w.clone();
        slider(value, least..=100.0, 1.0, false, move |v| me.change(|b| set(b, f64::from(v) / 100.0))).w(84.0).label(name)
    };
    // It ends 8 after the others, as its last button has that much room around its words.
    let look = row().wrap().align(Align::Center).gap(8.0).pad_each(20.0, 0.0, 12.0, 0.0).children([
        rendering, colors, sizes,
        row().align(Align::Center).gap(8.0).shrink(0.0).children([quiet("Blur"), blur]),
        row().align(Align::Center).gap(8.0).shrink(0.0).pad(4.0, 0.0).title("Strength").children([row_icon(icons::CONTRAST, 14.0), level(strength, 5.0, "Strength", |b, v| b.strength = v)]),
        row().align(Align::Center).gap(8.0).shrink(0.0).pad(4.0, 0.0).title(move || format!("Dim: {}%", dim.get())).children([quiet("Dim"), level(dim, 0.0, "Dim background", |b, v| b.dim = v)]),
        row().grow().shrink(0.0).justify(Justify::End).child(clear),
    ]);
    col().children([
        pager,
        col().pad_each(0.0, 8.0, 0.0, 0.0).child(look),
        col().child_if(memo(move || error.with(Option::is_some) && !empty.get()), move || inset(words(move || error.get().unwrap_or_default(), small).color(|| tokens().rose).selectable().one_line().title(move || error.get().unwrap_or_default()).role(Role::Alert)).pad_each(20.0, 8.0, 20.0, 0.0)),
    ])
}
