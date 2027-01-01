//! Pets in the window, `pets.tsx`: the sprite itself, the one perched on the composer acting out its chat, the small ones
//! in the chat list, and the frames notifications show. Which pet a chat gets and what it is doing come from
//! `klein_app::pets`; this is the drawing and the timing.

use hayai::*;
use klein_app::App;
use klein_app::pets::{CELL_HEIGHT, CELL_WIDTH, ChatActivity, PetState, look_angle, look_cell, pet_height};
use klein_kit::{Feel, Tip, ring};
use klein_look::motion::{BASE, Curve, EASE, eased};
use klein_look::size;
use klein_model::attention::{Attention, last_turn_end};
use klein_model::tab::Tab;
use klein_model::timeline::TurnEnd;
use klein_wire::{PetInfo, TabStatus};
use std::{cell::{Cell, RefCell}, collections::HashMap, rc::Rc, sync::Arc, time::Duration};

use crate::parts::{forever, hidden, peek};
use crate::pixels::Bitmap;

// ---- Sheets ----

/// A pet's sheet, read, and the cells of it that were drawn: by row, column and size on the screen.
struct Sheet {
    all: Arc<Bitmap>,
    cells: RefCell<HashMap<(u32, u32, u32, u32), Picture>>,
}

thread_local! {
    /// By pet and version: read once, and shared by every sprite of that pet.
    static SHEETS: RefCell<HashMap<String, Signal<Option<Rc<Sheet>>>>> = RefCell::default();
}

fn sheet(app: App, pet: &PetInfo) -> Signal<Option<Rc<Sheet>>> {
    let own = format!("{}@", pet.id);
    let key = format!("{own}{}", pet.updated_at);
    if let Some(known) = SHEETS.with_borrow(|all| all.get(&key).copied()) {
        return known;
    }
    let read = forever(None);
    SHEETS.with_borrow_mut(|all| {
        // The older version of a redrawn sheet isn't drawn again.
        all.retain(|other, _| !other.starts_with(&own));
        all.insert(key.clone(), read);
    });
    let gone = move || {
        // Another sprite may have better luck.
        SHEETS.with_borrow_mut(|all| all.retain(|other, _| *other != key));
    };
    app.pet_sheet(pet).then(move |bytes| match bytes {
        Ok(Some(bytes)) => background(
            move || Bitmap::read(&bytes),
            move |all| match all {
                Some(all) => read.update(|read| *read = Some(Rc::new(Sheet { all: Arc::new(all), cells: RefCell::default() }))),
                None => gone(),
            },
        ),
        _ => gone(),
    });
    read
}

/// One cell, on its own: a neighbour never shows at its edges.
fn cell(all: &Bitmap, row: u32, column: u32) -> Bitmap {
    let (w, h) = (CELL_WIDTH as usize, CELL_HEIGHT as usize);
    let (left, top) = (column as usize * w, row as usize * h);
    let mut out = Bitmap::new(w, h);
    for (y, line) in out.data.chunks_exact_mut(w * 4).enumerate() {
        if let Some(from) = all.data.get(((top + y) * all.w + left) * 4..).and_then(|rest| rest.get(..w * 4))
            && left + w <= all.w
            && top + y < all.h
        {
            line.copy_from_slice(from);
        }
    }
    out
}

/// What [`App::draw_pet_icons`] wants: a cell of a sheet as a PNG, for a notification's icon.
pub fn pet_icon(sheet: &[u8], row: u32, column: u32) -> Option<Vec<u8>> {
    cell(&Bitmap::read(sheet)?, row, column).to_png()
}

/// Notifications show a chat's pet from now on.
pub fn draw_pet_icons(app: App) {
    app.draw_pet_icons(Rc::new(pet_icon));
}

// ---- The sprite ----

/// How a sprite is shown.
pub struct Sprite {
    /// In logical pixels; the width follows the cell's 192 to 208.
    pub height: f32,
    /// Play the state once and hold its last frame, instead of looping.
    pub once: Signal<bool>,
    /// Only pets of version 2: look this way, in degrees clockwise from up, instead of moving.
    pub look: Signal<Option<f64>>,
    /// Frames only change while what the sprite is in is in front.
    pub active: Signal<bool>,
}

impl Sprite {
    /// One that goes on and on.
    pub fn looping(height: f32) -> Sprite {
        Sprite { height, once: signal(false), look: signal(None), active: signal(true) }
    }
}

/// A pet doing something. `done` is called each time a state played `once` is over.
pub fn pet_sprite(app: App, pet: &PetInfo, state: Signal<PetState>, how: Sprite, done: impl Fn() + 'static) -> El {
    let Sprite { height, once, look, active } = how;
    let by = height / CELL_HEIGHT as f32;
    let width = (CELL_WIDTH as f32 * by).round();
    let (sheet, looks) = (sheet(app, pet), pet.version >= 2.0);
    let looking = memo(move || if looks { look.get() } else { None });
    let frame = signal(0u32);
    let done = Rc::new(done);
    let timer: Rc<RefCell<Option<Timer>>> = Rc::default();
    let still = reduced_motion();
    let (at_rest, step) = (memo(move || looking.get().is_some() || !active.get()), timer.clone());
    effect(move || {
        let (state, once, at_rest) = (state.get(), once.get(), at_rest.get());
        frame.set(0);
        if let Some(timer) = step.take() {
            timer.stop();
        }
        if at_rest {
            return;
        }
        if still {
            // Still told when a one-off is over, so that whatever waits for it moves on.
            if once {
                let done = done.clone();
                *step.borrow_mut() = Some(after(Duration::from_millis(state.length() as u64), move || done()));
            }
            return;
        }
        play(state, 0, once, frame, step.clone(), done.clone());
    });
    on_cleanup(move || {
        if let Some(timer) = timer.take() {
            timer.stop();
        }
    });
    let scale = klein_look::scale();
    let shown = memo(move || {
        let (row, column) = looking.get().map_or_else(|| (state.get().row(), frame.get()), look_cell);
        (row, column)
    });
    let there = memo(move || sheet.with(Option::is_some));
    hidden(row().size(width, height).shrink(0.0).clip()).child_if(there, move || {
        image(move || {
            let (row, column) = shown.get();
            let to = |side: f32| ((side * scale.get()).round() as u32).max(1);
            let (w, h) = (to(width), to(height));
            sheet.with(|sheet| {
                let sheet = sheet.as_ref().expect("it is there");
                let mut cells = sheet.cells.borrow_mut();
                let drawn = cells.entry((row, column, w, h)).or_insert_with(|| {
                    let part = [0.0, 0.0, f64::from(width / by), f64::from(CELL_HEIGHT)];
                    let small = cell(&sheet.all, row, column).drawn(part, w as usize, h as usize);
                    picture(ImageSource::rgba(w, h, small.data))
                });
                ImageSource::from(drawn.clone())
            })
        })
        .fit(Fit::Fill)
        .placeholder(Color::CLEAR)
        .size(width, height)
    })
}

type Slot = Rc<RefCell<Option<Timer>>>;

/// Shows one frame after the other for as long as each of them takes.
fn play(state: PetState, at: u32, once: bool, frame: Signal<u32>, slot: Slot, done: Rc<dyn Fn()>) {
    let durations = state.durations();
    let wait = Duration::from_millis(durations[at as usize] as u64);
    let own = slot.clone();
    let timer = after(wait, move || {
        let last = at as usize + 1 >= durations.len();
        if last && once {
            return done();
        }
        let next = if last { 0 } else { at + 1 };
        frame.set(next);
        play(state, next, once, frame, own, done);
    });
    *slot.borrow_mut() = Some(timer);
}

/// A chat's pet, small, in its tab or its row of the list. `klein_app::pets::list_pet_state` tells which state, if any.
pub fn list_pet(app: App, pet: &PetInfo, state: Signal<PetState>) -> El {
    // It reaches one point past its place on every side.
    const HIGH: f32 = 20.0;
    let wide = (CELL_WIDTH as f32 * HIGH / CELL_HEIGHT as f32).round();
    let sprite = pet_sprite(app, pet, state, Sprite::looping(HIGH), || ());
    row().size(wide - 2.0, HIGH - 2.0).shrink(0.0).child(sprite.pin(Some(-1.0), Some(-1.0), None, None))
}

// ---- On the composer ----

/// A one-off the pet acts out before going back to what the chat is doing.
#[derive(Clone, Copy, PartialEq)]
enum Burst {
    Jumping,
    Failed,
    Waving,
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Left,
    Right,
}

/// Beyond this, the pointer is too far away to be looked at.
const LOOK_RANGE: f32 = 640.0;
const WALK: f32 = 1.1;
/// From either side of the composer: the gutter of the column and a bit.
const INSET: f32 = 24.0 + 16.0;

/// Where the pet of a composer stands.
pub struct Perch {
    /// On the page of a new chat, where it greets and isn't called off to other chats.
    pub hero: bool,
    /// Its chat is in front. One in the back waits at home, so that the walk is seen once it is there.
    pub active: Signal<bool>,
    /// How much further in it stands at the right, beside a stashed draft: 80, or 96 when there is a tray or a dock too.
    pub beside: Signal<f32>,
    /// How far below the top of what it is in the edge is that it stands on: 28 beside a stash in a chat, else 0.
    pub down: Signal<f32>,
    /// Where the pointer is in the window, from [`pointer_in`].
    pub pointer: Signal<Option<(f32, f32)>>,
}

/// Follows the pointer over the whole window, for what looks at it. `root` is the window's own element.
pub fn pointer_in(root: El) -> Signal<Option<(f32, f32)>> {
    let at = signal(None);
    root.on_event(move |event| {
        if let Event::Move(pointer) = event {
            at.set(Some((pointer.wx, pointer.wy)));
        }
        false
    });
    root.on_hover(move |over| {
        if !over {
            at.set(None);
        }
    });
    at
}

/// The pet on the composer's top edge. It does what the chat is doing: works while a turn runs, asks while an approval
/// waits, jumps when a turn finishes and slumps when one fails. When another chat waits for the user, it walks to the side
/// of the composer nearest that chat and asks there; a click goes to that chat. Pets of version 2 watch the pointer.
///
/// It goes into an element as wide as the composer, whose top is the edge it stands on, and takes no room in it. `head` is
/// the chat without its timeline (`TabSignals::head`) and `tab` all of it, which is only looked at as a turn ends.
pub fn composer_pet(app: App, head: Signal<Arc<Tab>>, tab: Signal<Arc<Tab>>, perch: Perch) -> El {
    let Perch { hero, active, beside, down, pointer } = perch;
    let pet = memo(move || head.with(|tab| app.pet_for(tab)));
    let activity = memo(move || head.with(|tab| ChatActivity::of(tab)));
    let elsewhere = memo(move || {
        if hero {
            return None;
        }
        let other = head.with(|tab| app.waiting_elsewhere(Some(&tab.id)));
        other.map(|(tab, attention)| (tab.id.clone(), tab.title.clone(), attention))
    });
    let called = memo(move || elsewhere.with(Option::is_some) && !activity.get().waiting);

    // A turn that ends while the chat is in front: a jump for done, a slump for failed.
    let burst = signal(hero.then_some(Burst::Waving));
    let was_running = Cell::new(activity.peek().running);
    let running = memo(move || activity.get().running);
    effect(move || {
        let runs = running.get();
        let ran = was_running.replace(runs);
        if runs {
            return burst.set(None);
        }
        // Only that the turn ends matters; the chat changes all the time.
        let ended = peek(tab, |tab| (tab.status != TabStatus::Draft).then(|| last_turn_end(tab)));
        if let (true, Some(ended)) = (ran, ended) {
            burst.set(match ended {
                TurnEnd::Failed => Some(Burst::Failed),
                TurnEnd::Done => Some(Burst::Jumping),
                _ => None,
            });
        }
    });

    // Off to the side of the chat that waits, or home on the right.
    let target = memo(move || if active.get() && called.get() { Side::Left } else { Side::Right });
    let walking = signal(None::<Side>);
    let (side, ends) = (Cell::new(Side::Right), Rc::new(RefCell::new(None::<Timer>)));
    let stop = ends.clone();
    effect(move || {
        let to = target.get();
        if side.replace(to) == to {
            return;
        }
        walking.set(Some(to));
        if let Some(timer) = ends.take() {
            timer.stop();
        }
        let takes = if reduced_motion() { 1.6 } else { WALK };
        *ends.borrow_mut() = Some(after(Duration::from_secs_f32(takes), move || walking.set(None)));
    });
    on_cleanup(move || {
        if let Some(timer) = stop.take() {
            timer.stop();
        }
    });

    let visible = memo(move || {
        let wanted = app.settings.with(|settings| activity.get().shows_pet(&settings.pet.visibility));
        pet.with(Option::is_some) && (wanted || elsewhere.with(Option::is_some) || burst.get().is_some())
    });
    // Its size changes with the settings, and then it is another sprite.
    let drawn = memo(move || {
        let height = app.settings.with(|settings| pet_height(&settings.pet.size));
        pet.get().filter(|_| visible.get()).map(|pet| One(pet, height))
    });
    let ground = col().pin(Some(0.0), Some(0.0), Some(0.0), None).h(0.0);
    let wide = ground.measured();
    let home = eased(move || if target.get() == Side::Left { 0.0 } else { 1.0 }, WALK, Curve(0.45, 0.0, 0.4, 1.0));
    let beside = eased(move || beside.get(), WALK, Curve(0.45, 0.0, 0.4, 1.0));
    ground.swap(drawn, move |one: Option<One>| {
        let Some(One(pet, height)) = one else { return row() };
        let width = height * CELL_WIDTH as f32 / CELL_HEIGHT as f32;
        let perch = col().size(width, height);
        effect(move || {
            let right = wide.get().0 - 2.0 * INSET - beside.get() - width;
            // Its feet, a few pixels above the end of the cell, just touch the edge.
            perch.pin(Some(INSET + right * home.get()), Some(down.get() - height * 0.95), None, None);
        });
        let state = memo(move || match (walking.get(), burst.get()) {
            (Some(Side::Left), _) => PetState::RunningLeft,
            (Some(Side::Right), _) => PetState::RunningRight,
            (_, Some(Burst::Jumping)) => PetState::Jumping,
            (_, Some(Burst::Failed)) => PetState::Failed,
            (_, Some(Burst::Waving)) => PetState::Waving,
            _ if called.get() => PetState::Waiting,
            _ => activity.get().state(),
        });
        let watches = pet.version >= 2.0;
        let free = memo(move || {
            let now = activity.get();
            watches
                && active.get()
                && burst.get().is_none()
                && walking.get().is_none()
                && !now.running
                && !now.waiting
                && elsewhere.with(Option::is_none)
        });
        let look = memo(move || {
            if !free.get() {
                return None;
            }
            let (x, y) = pointer.get()?;
            let place = perch.bounds();
            let (dx, dy) = (x - (place.x + place.w / 2.0), y - (place.y + place.h * 0.4));
            let away = dx.hypot(dy);
            // On the pet itself, or far off: it just idles.
            (away >= height * 0.6 && away <= LOOK_RANGE).then(|| look_angle(f64::from(dx), f64::from(dy)))
        });
        let name = pet.name.clone();
        let label = memo(move || {
            let now = activity.get();
            match elsewhere.get().filter(|_| !now.waiting) {
                Some((_, title, kind)) => {
                    let why = if kind == Attention::Question { "asking you something" } else { "waiting on your approval" };
                    format!("{name}: {title} is {why}. Click to go there.")
                }
                None if now.waiting => format!("{name}: waiting on you"),
                None if now.running => format!("{name}: working"),
                None => name.clone(),
            }
        });
        let sprite = pet_sprite(
            app,
            &pet,
            state,
            Sprite { height, once: memo(move || burst.get().is_some() && walking.get().is_none()), look, active },
            move || burst.set(None),
        );
        let button = col().fill().radius(size::RADIUS_MD);
        let feel = Feel::of(button, signal(false));
        let lift = eased(move || if feel.hover() && !button.pressed().get() { -2.0 } else { 0.0 }, BASE, EASE);
        button
            .role(Role::Button)
            .label(label)
            .title(label)
            .cursor(Cursor::Hand)
            .offset(move || (0.0, lift.get()))
            .on_click(move || match elsewhere.peek().filter(|_| !activity.peek().waiting) {
                Some((id, ..)) => app.activate(&id),
                None => burst.set(Some(Burst::Waving)),
            })
            .child(sprite);
        perch.child(ring(button, size::RADIUS_MD, 2.0, move || feel.key()))
    })
}

/// A pet and how high it is. For telling whether to draw another.
#[derive(Clone)]
struct One(PetInfo, f32);

impl One {
    fn key(&self) -> (&str, u64, u32) {
        (&self.0.id, self.0.updated_at.to_bits(), self.1.to_bits())
    }
}
impl PartialEq for One {
    fn eq(&self, other: &Self) -> bool {
        self.key() == other.key() && self.0.name == other.0.name
    }
}
impl Eq for One {}
impl std::hash::Hash for One {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.key().hash(state);
    }
}
