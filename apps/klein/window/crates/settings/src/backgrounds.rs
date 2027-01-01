//! The image behind the chat. Type to search wallhaven.cc, click to try one, star to keep it. Saved holds starred
//! images only; trying one leaves nothing behind. Every change applies at once.

use crate::ui::*;
use hayai::*;
use klein_app::{App, presets::backdrop_active};
use klein_kit::*;
use klein_look::{Type, icons::{self, Icon}, motion::{BASE, EASE, FAST, eased}, size, tokens, words};
use klein_model::js;
use klein_wire::{BackdropBlur, BackdropDensity, BackdropEntry, BackdropRendering, BackdropSetting, BackdropStyle, WallhavenSearch, WallhavenSorting, WallhavenWallpaper};
use std::{cell::{Cell, RefCell}, collections::HashSet, rc::Rc, time::Duration};

/// Wallhaven's page size; the library pages the same way so the grid never changes shape.
const PAGE_SIZE: usize = 24;
/// Wallhaven allows 45 requests a minute: search a beat after the last key.
const BEAT: Duration = Duration::from_millis(350);
/// The picture being added from disk, in `busy`.
const IMPORT: &str = "import";

#[derive(Clone, Copy, PartialEq, Eq)]
enum View {
    Search,
    Library,
}

#[derive(Clone, PartialEq)]
struct Tile {
    key: String,
    /// The background id this tile becomes when used.
    id: String,
    thumb: String,
    resolution: String,
    /// Present when the image is starred.
    entry: Option<BackdropEntry>,
    wallpaper: Option<WallhavenWallpaper>,
}

#[derive(Clone)]
struct Picking {
    app: App,
    view: Signal<View>,
    query: Signal<String>,
    random: Signal<bool>,
    page: Signal<usize>,
    found: Signal<(Vec<WallhavenWallpaper>, usize)>,
    loading: Signal<bool>,
    library: Signal<Vec<BackdropEntry>>,
    busy: Signal<Option<String>>,
    error: Signal<Option<String>>,
    /// Counts what was picked: a slow download applies only if nothing was picked since.
    token: Rc<Cell<u32>>,
    starring: Rc<RefCell<HashSet<String>>>,
    /// The last key was Tab.
    tabbed: Rc<Cell<bool>>,
    alive: Alive,
}

impl Picking {
    fn new(app: App) -> Picking {
        let me = Picking {
            app, view: signal(View::Search), query: signal(String::new()), random: signal(false), page: signal(1), found: signal((vec![], 1)), loading: signal(false), library: signal(vec![]), busy: signal(None),
            error: signal(None), token: Rc::default(), starring: Rc::default(), tabbed: Rc::default(), alive: Alive::here(),
        };
        // Closing also cancels what is on its way, which could otherwise switch the background back on later.
        let token = me.token.clone();
        on_cleanup(move || token.set(token.get() + 1));
        let (library, alive) = (me.library, me.alive.clone());
        app.list_backdrops().then(move |answer| if alive.is() && let Ok(all) = answer { library.set(all) });
        me.searches();
        me
    }

    fn searches(&self) {
        let (me, seed, asked) = (self.clone(), Rc::new(RefCell::new(None::<String>)), Rc::new(Cell::new(0u32)));
        effect(move || {
            let (view, query, random, page) = (me.view.get(), me.query.get(), me.random.get(), me.page.get());
            // An answer to what was asked before is no longer wanted.
            let now = asked.get() + 1;
            asked.set(now);
            untrack(|| me.loading.set(false));
            if view != View::Search {
                return;
            }
            let (me, seed, asked) = (me.clone(), seed.clone(), asked.clone());
            let ask = move || if me.alive.is() && asked.get() == now {
                me.loading.set(true);
                me.error.set(None);
                let query = query.trim().to_string();
                let sorting = if random { WallhavenSorting::Random } else if query.is_empty() { WallhavenSorting::Toplist } else { WallhavenSorting::Relevance };
                let request = WallhavenSearch { query, sorting, page: page as f64, seed: if page > 1 { seed.borrow().clone() } else { None }, landscape: true };
                me.app.search_wallhaven(&request).then(move |answer| if me.alive.is() && asked.get() == now {
                    match answer {
                        Ok(all) => {
                            *seed.borrow_mut() = all.seed;
                            me.found.set((all.wallpapers, all.last_page.max(1.0) as usize));
                        }
                        Err(e) => me.error.set(Some(e)),
                    }
                    me.loading.set(false);
                });
            };
            after(if page == 1 { BEAT } else { Duration::ZERO }, ask);
        });
    }

    fn last(&self) -> usize {
        match self.view.get() {
            View::Search => self.found.with(|f| f.1),
            // The last page also has the tile that adds one.
            View::Library => self.library.with(|l| (l.len() + 1).div_ceil(PAGE_SIZE)),
        }
    }
    fn adds(&self) -> bool {
        self.view.get() == View::Library && self.page.get() == self.last()
    }
    fn tiles(&self) -> Vec<Tile> {
        match self.view.get() {
            View::Search => self.library.with(|l| self.found.with(|f| f.0.iter().map(|w| Tile {
                key: w.id.clone(),
                id: format!("wh-{}", w.id.to_lowercase()),
                thumb: w.thumb.clone(),
                resolution: w.resolution.clone(),
                entry: l.iter().find(|e| e.wallhaven_id.as_ref() == Some(&w.id)).cloned(),
                wallpaper: Some(w.clone()),
            }).collect())),
            View::Library => {
                let mut all = self.library.get();
                all.sort_by(|a, b| b.saved_at.total_cmp(&a.saved_at));
                all.into_iter().skip((self.page.get() - 1) * PAGE_SIZE).take(PAGE_SIZE).map(|e| Tile { key: e.id.clone(), id: e.id.clone(), thumb: e.thumb.clone(), resolution: e.resolution.clone(), entry: Some(e), wallpaper: None }).collect()
            }
        }
    }
    fn go(&self, to: usize) {
        self.page.set(to.clamp(1, untrack(|| self.last())));
    }
    fn switch(&self, to: View) {
        self.view.set(to);
        self.page.set(1);
        self.error.set(None);
    }

    fn change(&self, f: impl FnOnce(&mut BackdropSetting)) {
        let mut b = self.app.settings.peek().backdrop.clone();
        f(&mut b);
        self.app.change_backdrop(&b);
    }
    /// Apply an image, unless another was picked while it loaded.
    fn pick(&self) -> impl FnOnce(String) + 'static {
        let mine = self.token.get() + 1;
        self.token.set(mine);
        let me = self.clone();
        move |image| if me.token.get() == mine {
            me.change(|b| {
                b.image = image;
                b.enabled = true;
            });
        }
    }
    fn begin(&self, key: &str) {
        self.busy.set(Some(key.into()));
        self.error.set(None);
    }
    fn end<T>(&self, key: &str, answer: Result<T, String>) -> Option<T> {
        // A later click owns the spinner now.
        if untrack(|| self.busy.with(|b| b.as_deref() == Some(key))) {
            self.busy.set(None);
        }
        answer.map_err(|e| self.error.set(Some(e))).ok()
    }

    fn use_it(&self, t: &Tile) {
        let apply = self.pick();
        self.begin(&t.key);
        match (&t.entry, &t.wallpaper) {
            (Some(e), _) => {
                apply(e.id.clone());
                self.end(&t.key, Ok(()));
            }
            (None, Some(w)) => {
                let (me, key) = (self.clone(), t.key.clone());
                self.app.preview_wallhaven(w).then(move |answer| if me.alive.is() && let Some(id) = me.end(&key, answer) { apply(id) });
            }
            _ => (),
        }
    }
    fn star(&self, t: &Tile) {
        // A second click while the first is saving would star it twice.
        if !self.starring.borrow_mut().insert(t.key.clone()) {
            return;
        }
        self.begin(&t.key);
        let (me, key) = (self.clone(), t.key.clone());
        let over = move |me: &Picking| _ = me.starring.borrow_mut().remove(&key);
        let key = t.key.clone();
        match (&t.entry, &t.wallpaper) {
            (Some(e), _) => {
                let id = e.id.clone();
                // The background in use stays on screen; anything else is gone from disk.
                self.app.remove_backdrop(&id).then(move |answer| if me.alive.is() {
                    if me.end(&key, answer).is_some() {
                        me.library.update(|l| l.retain(|e| e.id != id));
                        let last = untrack(|| me.last());
                        if me.view.peek() == View::Library && me.page.peek() > last {
                            me.page.set(last);
                        }
                    }
                    over(&me);
                });
            }
            (None, Some(w)) => self.app.star_wallhaven(w).then(move |answer| if me.alive.is() {
                if let Some(e) = me.end(&key, answer) {
                    me.remember(e);
                }
                over(&me);
            }),
            _ => over(&me),
        }
    }
    fn remember(&self, e: BackdropEntry) {
        self.library.update(|l| {
            l.retain(|o| o.id != e.id);
            l.insert(0, e);
        });
    }
    fn add(&self) {
        let apply = self.pick();
        self.begin(IMPORT);
        let me = self.clone();
        self.app.import_backdrop().then(move |answer| if me.alive.is() && let Some(Some(e)) = me.end(IMPORT, answer) {
            let id = e.id.clone();
            me.remember(e);
            apply(id);
            me.page.set(1);
        });
    }

    fn backdrop<T: PartialEq + Clone + 'static>(&self, read: impl Fn(&BackdropSetting) -> T + 'static) -> Signal<T> {
        setting(self.app, move |s| read(&s.backdrop))
    }
}

/// A button over the grid that stays down.
fn tab(i: Icon, label: &'static str, count: Option<Signal<usize>>, on: Signal<bool>, act: impl Fn() + 'static) -> El {
    let (e, off) = (row(), signal(false));
    let feel = Feel::of(e, off);
    let ink = fading(move || if on.get() || feel.hover() { tokens().foreground } else { tokens().muted });
    e.align(Align::Center).gap(6.0).h(28.0).pad(10.0, 0.0).radius(size::RADIUS_SM).shrink(0.0).on_click(act).role(Role::Toggle).checked(on);
    e.bg(fading(move || if on.get() { tokens().selected } else if feel.hover() { tokens().hover } else { Color::CLEAR }));
    let text = Type::new(size::TEXT_META, 20.0);
    e.children([klein_look::icon(i, 14.0).color(ink.clone()).shrink(0.0), words(label, text).color(ink)]);
    if let Some(n) = count {
        e.child(words(move || js::number(n.get() as f64), text.tabular()).color(|| tokens().muted).visible(memo(move || n.get() > 0)));
    }
    e.child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).radius(size::RADIUS_SM).border(size::FOCUS_RING, move || if feel.key() { tokens().focus_ring } else { Color::CLEAR }))
}

fn tile(p: &Picking, key: &str, t: Signal<Tile>) -> El {
    let first = t.peek();
    let image_now = p.backdrop(|b| if backdrop_active(b) { Some(b.image.clone()) } else { None });
    let selected = memo(move || t.with(|t| image_now.with(|i| i.as_ref() == Some(&t.id))));
    let starred = memo(move || t.with(|t| t.entry.is_some()));
    let whole = col().radius(size::RADIUS_MD).bg(|| tokens().well).min_w(0.0).min_h(0.0);
    let (use_it, off) = (row().fill().radius(size::RADIUS_MD).clip(), signal(false));
    let feel = Feel::of(use_it, off);
    let over = whole.hovered();
    let star = {
        let (me, k) = (p.clone(), t);
        IconButton::painted(move || if starred.get() { "Unstar" } else { "Star" }.to_string(), move |ink| {
            let ink2 = ink.clone();
            row().swap(starred, move |on| if on { icons::icon_filled(icons::STAR, 12.0).color(|| tokens().amber) } else { klein_look::icon(icons::STAR, 12.0).color(ink2.clone()) })
        }).over_image().size(Size::Xs).tip(move || if starred.get() { "Remove from Saved" } else { "Save" }.to_string()).on_click(move || me.star(&k.peek())).el()
    };
    let keyed = star.focused_by_key();
    let lit = move || over.get() || feel.key() || keyed.get();
    let (me, name) = (p.clone(), if first.resolution.is_empty() { "Image".into() } else { format!("Image, {}", first.resolution) });
    use_it.on_click(move || me.use_it(&t.peek())).role(Role::Toggle).checked(selected).label(name);
    if !first.resolution.is_empty() {
        titled(use_it, first.resolution.clone());
    }
    let dim = eased(move || if lit() { 0.85 } else { 1.0 }, BASE, EASE);
    let cover = move |source: Picture| image(source).fit(Fit::Cover).fill().opacity(dim).semantics(|s| s.hidden = true);
    if let Some(small) = klein_prose::data_picture(&first.thumb) {
        use_it.child(cover(small));
    } else if let Some(e) = &first.entry {
        // Images the service can't make a small one of (WebP, GIF) are shown from the file itself.
        let (bytes, alive) = (signal(None::<Picture>), Alive::here());
        p.app.read_backdrop(&e.id).then(move |answer| if alive.is() && let Ok(Some(b)) = answer { bytes.set(Some(picture(b.to_vec()))) });
        use_it.child_if(memo(move || bytes.with(Option::is_some)), move || bytes.peek().map_or_else(col, cover));
    }
    let (busy, key) = (p.busy, key.to_string());
    let works = memo(move || busy.with(|b| b.as_deref() == Some(&key)));
    let ring = |gap: f32, wide: f32, ink: Box<dyn Fn() -> Color>| {
        let out = gap + wide;
        col().click_through().pin(Some(-out), Some(-out), Some(-out), Some(-out)).radius(size::RADIUS_MD + out).border(wide, move || ink())
    };
    whole.children([
        use_it,
        col().click_through().fill().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).center().child_if(works, || spinner(16.0).color(|| rgb(0xFFFFFF))),
        ring(0.0, 2.0, Box::new(move || if selected.get() || feel.key() { tokens().popover } else { Color::CLEAR })),
        ring(2.0, 1.5, Box::new(move || if selected.get() && !feel.key() { tokens().foreground } else { Color::CLEAR })),
        ring(2.0, 2.0, Box::new(move || if feel.key() { tokens().focus_ring } else { Color::CLEAR })),
        star.pin(None, Some(5.0), Some(5.0), None).opacity(eased(move || if lit() || starred.get() { 1.0 } else { 0.0 }, FAST, EASE)),
    ])
}

fn add_tile(p: &Picking) -> El {
    let (busy, me) = (p.busy, p.clone());
    let (e, off) = (col(), memo(move || busy.with(|b| b.as_deref() == Some(IMPORT))));
    let feel = Feel::of(e, off);
    let ink = fading(move || if feel.hover() { tokens().foreground } else { tokens().muted });
    e.center().gap(4.0).radius(size::RADIUS_MD).bg(|| tokens().well).min_w(0.0).min_h(0.0).on_click(move || me.add()).disabled(off).role(Role::Button);
    e.opacity(move || if off.get() { size::DISABLED_OPACITY } else { 1.0 });
    e.children([
        klein_look::icon(icons::PLUS, 16.0).color(ink.clone()),
        words("From disk", Type::new(size::TEXT_META, 20.0)).color(ink),
        col().click_through().pin(Some(-3.0), Some(-3.0), Some(-3.0), Some(-3.0)).radius(size::RADIUS_MD + 3.0).border(2.0, move || if feel.key() { tokens().focus_ring } else { Color::CLEAR }),
    ])
}

fn head(p: &Picking, close: Close) -> El {
    let (view, random, page, library) = (p.view, p.random, p.page, p.library);
    let typed = p.clone();
    let field = TextField::new(p.query).inline().typed(Type::new(size::TEXT_TITLE, 20.0)).hint("Search wallhaven").autofocus().on_change(move |_| {
        typed.page.set(1);
        typed.view.set(View::Search);
    }).el().grow().min_w(0.0);
    let (me, turn) = (p.clone(), p.clone());
    let whole = row();
    let over = whole.hovered();
    // Not when it only got the keyboard because what had it is gone, such as a tile.
    field.on_focus(move |on| if on && me.view.peek() != View::Search && (over.peek() || me.tabbed.get()) { me.switch(View::Search) });
    // The arrows belong to the text once there is some.
    field.on_key(move |k| untrack(|| turn.query.with(String::is_empty)) && turn.arrow(k));
    field.color(fading(move || if view.get() == View::Search { tokens().foreground } else { tokens().muted }));
    let loading = p.loading;
    let (saves, none) = (p.clone(), p.clone());
    let active = p.backdrop(backdrop_active);
    row().align(Align::Center).gap(4.0).shrink(0.0).children([
        whole.align(Align::Center).gap(8.0).h(32.0).grow().min_w(0.0).color(|| tokens().muted).on_event(move |e| matches!(e, Event::Down(_)) && { field.focus(); true }).children([
            klein_look::icon(icons::SEARCH, 14.0).color(|| tokens().muted).shrink(0.0),
            field,
            when(move || loading.get(), || turning(icons::LOADER_CIRCLE, || true, fading(|| tokens().muted))),
        ]),
        when(move || view.get() == View::Search, move || IconButton::painted("Shuffle", |ink| klein_look::icon(icons::SHUFFLE, 14.0).color(ink)).on(random).pressed(random).tip(move || if random.get() { "Back to best matches" } else { "Shuffle" }.to_string()).on_click(move || {
            random.update(|r| *r = !*r);
            page.set(1);
        }).el()),
        tab(icons::STAR, "Saved", Some(memo(move || library.with(Vec::len))), memo(move || view.get() == View::Library), move || saves.switch(if saves.view.peek() == View::Library { View::Search } else { View::Library })),
        tab(icons::IMAGE_OFF, "No background", None, memo(move || !active.get()), move || {
            none.token.set(none.token.get() + 1);
            if active.peek() {
                none.change(|b| b.enabled = false);
            }
        }),
        col().w(22.0).shrink(0.0).child(IconButton::new("Close", icons::X).on_click(close.act()).el()),
    ])
}

fn wall(p: &Picking) -> El {
    let (loading, error, view) = (p.loading, p.error, p.view);
    let g = grid(Columns::Tracks(vec![Track::MinFr(0.0, 1.0); 6])).gap(8.0).pin(Some(0.0), Some(0.0), Some(0.0), None);
    // Four rows, also when there is less in them: shares would only go to the rows that are used.
    let whole = col().aspect(2.22).shrink(1.0).min_h(0.0);
    let room = whole.measured();
    effect(move || _ = g.auto_rows(Track::Px(((room.get().1 - 3.0 * 8.0) / 4.0).max(0.0))));
    g.opacity(eased(move || if loading.get() { 0.45 } else { 1.0 }, BASE, EASE));
    let (all, build) = (p.clone(), p.clone());
    let tiles = memo(move || all.tiles());
    let key = |t: &Tile| (t.key.clone(), t.thumb.clone(), t.resolution.clone());
    g.each(tiles, key, move |t| {
        let k = t.peek().key;
        tile(&build, &k, t)
    });
    let (adds, builds, none) = (p.clone(), p.clone(), p.clone());
    let adds = memo(move || adds.adds());
    g.child_if(adds, move || add_tile(&builds));
    let empty = memo(move || !none.loading.get() && tiles.with(Vec::is_empty) && !adds.get());
    whole.child(g).child_if(empty, move || {
        words(move || error.get().unwrap_or_else(|| if view.get() == View::Library { "Nothing saved yet." } else { "Nothing found." }.into()), Type::UI).color(|| tokens().muted).align_self(Align::Start)
    })
}

fn foot(p: &Picking) -> El {
    let meta = Type::new(size::TEXT_META, 20.0);
    let (page, error) = (p.page, p.error);
    let (a, b, c, d, e) = (p.clone(), p.clone(), p.clone(), p.clone(), p.clone());
    let (last, shown) = (memo(move || a.last()), memo(move || e.error.with(Option::is_some) && (e.loading.get() || e.adds() || !e.tiles().is_empty())));
    let pager = row().align(Align::Center).gap(2.0).w(118.0).children([row().align(Align::Center).gap(2.0).w(124.0).shrink(0.0).offset((-6.0, 0.0)).children([
        IconButton::new("Previous page", icons::CHEVRON_LEFT).disabled(move || page.get() <= 1).on_click(move || b.go(b.page.peek().saturating_sub(1))).el(),
        row().justify(Justify::Center).min_w(64.0).child(words(move || format!("{} / {}", page.get(), js::grouped(last.get() as f64)), meta.tabular()).color(|| tokens().muted)),
        IconButton::new("Next page", icons::CHEVRON_RIGHT).disabled(move || page.get() >= last.get()).on_click(move || c.go(c.page.peek() + 1)).el(),
    ])]);
    let set = |f: fn(&mut BackdropSetting, f32)| {
        let p = d.clone();
        move |v: f32| p.change(|b| f(b, v))
    };
    let (r, s, n, u, x) = (d.clone(), d.clone(), d.clone(), d.clone(), d.clone());
    let (rendering, style, density, blur) = (d.backdrop(|b| b.rendering.clone()), d.backdrop(|b| b.style.clone()), d.backdrop(|b| b.density.clone()), d.backdrop(|b| b.blur.clone()));
    let strength = d.backdrop(|b| js::round(b.strength * 100.0) as f32);
    let dim = d.backdrop(|b| js::round(b.dim * 100.0) as f32);
    let bare = d.backdrop(|b| b.image.is_empty());
    let quiet = |s: &'static str| words(s, meta).color(|| tokens().muted).shrink(0.0);
    let ascii = move || rendering.get() == BackdropRendering::Ascii;
    let look = row().wrap().align(Align::Center).gap(8.0).children([
        segmented([Segment::new(BackdropRendering::Ascii, "ASCII"), Segment::new(BackdropRendering::Image, "Image")], move || rendering.get(), false, move |v| r.change(|b| b.rendering = v)).label("Background rendering"),
        when(ascii, move || {
            let s = s.clone();
            segmented([Segment::new(BackdropStyle::Color, "Color"), Segment::new(BackdropStyle::Mono, "Mono")], move || style.get(), false, move |v| s.change(|b| b.style = v)).label("Character color")
        }),
        when(ascii, move || {
            let n = n.clone();
            segmented([Segment::new(BackdropDensity::Fine, "Fine"), Segment::new(BackdropDensity::Medium, "Medium"), Segment::new(BackdropDensity::Coarse, "Coarse")], move || density.get(), false, move |v| n.change(|b| b.density = v)).label("Character size")
        }),
        row().align(Align::Center).gap(8.0).children([
            quiet("Blur"),
            segmented([Segment::new(BackdropBlur::Content, "Behind content"), Segment::new(BackdropBlur::Full, "Entire background")], move || blur.get(), false, move |v| u.change(|b| b.blur = v)).label("Background blur"),
        ]),
        titled(row().align(Align::Center).gap(8.0).pad(4.0, 0.0).children([
            klein_look::icon(icons::CONTRAST, 14.0).color(|| tokens().muted).shrink(0.0),
            slider(strength, 5.0..=100.0, 1.0, false, set(|b, v| b.strength = f64::from(v) / 100.0)).w(84.0).label("Strength"),
        ]), "Strength"),
        titled(row().align(Align::Center).gap(8.0).pad(4.0, 0.0).children([
            quiet("Dim"),
            slider(dim, 0.0..=100.0, 1.0, false, set(|b, v| b.dim = f64::from(v) / 100.0)).w(84.0).label("Dim background"),
        ]), move || format!("Dim: {}%", dim.get())),
        // Out to where its words end at the edge of the others.
        row().grow().justify(Justify::End).pad_each(0.0, 0.0, -8.0, 0.0).child(Button::new("Clear image").size(Size::Sm).variant(Variant::Ghost).disabled(bare).on_click(move || x.pick()(String::new())).el()),
    ]);
    let failed = when(move || shown.get(), move || titled(words(move || error.get().unwrap_or_default(), meta).color(|| tokens().rose).selectable().role(Role::Alert), move || error.get().unwrap_or_default()));
    col().gap(8.0).shrink(0.0).children([pager, look, failed])
}

impl Picking {
    fn arrow(&self, k: &KeyEvent) -> bool {
        let plain = !(k.mods.ctrl || k.mods.alt || k.mods.shift || k.mods.meta);
        let to = match k.key {
            Key::Right if plain => self.page.peek() + 1,
            Key::Left if plain => self.page.peek().saturating_sub(1),
            _ => return false,
        };
        if k.down {
            self.go(to);
        }
        true
    }
}

pub fn backgrounds(app: App) -> Overlay {
    // 32 stay free at both sides.
    let all = window_size(this_window()).peek().0;
    Dialog::new("Background").width(1112f32.min(all - 64.0)).bare().on_close(move || app.backgrounds_open.set(false)).open(move |close| {
        let p = Picking::new(app);
        let e = col().pad_each(INSET, 16.0, INSET, INSET).gap(16.0).children([head(&p, close), wall(&p), foot(&p)]);
        // To the sliders and the choices first, which use the arrows themselves.
        e.on_key(move |k| {
            if k.down {
                p.tabbed.set(k.key == Key::Tab);
            }
            p.arrow(k)
        })
    })
}
