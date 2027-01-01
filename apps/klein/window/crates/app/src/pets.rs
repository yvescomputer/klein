//! `shared/pets.ts`: the animated characters on the composer. Which pet a chat gets, what it is doing and which cell of
//! its sheet that is; the drawing is the surfaces'.

use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use klein_model::attention::{Attention, attention_of, awaiting_approval};
use klein_model::binding::latest_local_project;
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::tab::Tab;
use klein_wire::*;

use crate::App;
use crate::ask::{Answer, Ask};

pub const CELL_WIDTH: u32 = 192;
pub const CELL_HEIGHT: u32 = 208;
pub const SHEET_COLUMNS: u32 = 8;

/// What a pet can be doing: one row of the sheet each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PetState {
    Idle,
    RunningRight,
    RunningLeft,
    Waving,
    Jumping,
    Failed,
    Waiting,
    Running,
    Review,
}

impl PetState {
    /// The states Settings shows, in the order worth seeing them.
    pub const PREVIEW: [Self; 7] = [
        Self::Idle,
        Self::Running,
        Self::Waiting,
        Self::Review,
        Self::Jumping,
        Self::Failed,
        Self::Waving,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::RunningRight => "running-right",
            Self::RunningLeft => "running-left",
            Self::Waving => "waving",
            Self::Jumping => "jumping",
            Self::Failed => "failed",
            Self::Waiting => "waiting",
            Self::Running => "running",
            Self::Review => "review",
        }
    }

    pub fn row(self) -> u32 {
        self as u32
    }

    /// How long each frame shows, in milliseconds.
    pub fn durations(self) -> Vec<f64> {
        let each = |count: usize, ms: f64, last: f64| {
            let mut all = vec![ms; count];
            all[count - 1] = last;
            all
        };
        match self {
            Self::Idle => vec![280.0, 110.0, 110.0, 140.0, 140.0, 320.0],
            Self::RunningRight | Self::RunningLeft => each(8, 120.0, 220.0),
            Self::Waving => each(4, 140.0, 280.0),
            Self::Jumping => each(5, 140.0, 280.0),
            Self::Failed => each(8, 140.0, 240.0),
            Self::Waiting => each(6, 150.0, 260.0),
            Self::Running => each(6, 120.0, 220.0),
            Self::Review => each(6, 150.0, 280.0),
        }
    }

    /// One loop, in milliseconds.
    pub fn length(self) -> f64 {
        self.durations().iter().sum()
    }

    /// The frame showing this long into the state. A looping state wraps; one played once holds its last frame.
    pub fn frame_at(self, elapsed: f64, looping: bool) -> u32 {
        let durations = self.durations();
        let last = durations.len() as u32 - 1;
        let mut left = elapsed.max(0.0);
        if looping {
            left %= self.length();
        }
        for (at, ms) in (0..).zip(&durations) {
            left -= ms;
            if left < 0.0 {
                return at;
            }
        }
        last
    }
}

/// Rows of a sheet: version 2 has two more, with sixteen directions to look in.
pub fn sheet_rows(pet: &PetInfo) -> u32 {
    if pet.version >= 2.0 { 11 } else { 9 }
}

/// The cell for a direction in degrees clockwise from straight up, as row and column.
pub fn look_cell(degrees: f64) -> (u32, u32) {
    let step = ((degrees.rem_euclid(360.0) / 22.5) + 0.5).floor() as u32 % 16;
    (9 + step / 8, step % 8)
}

/// Degrees clockwise from up, from the pet to a point; y grows down.
pub fn look_angle(dx: f64, dy: f64) -> f64 {
    (dx.atan2(-dy).to_degrees() + 360.0) % 360.0
}

/// The pet's height on the composer, in logical pixels.
pub fn pet_height(size: &PetSize) -> f32 {
    match size {
        PetSize::Small => 48.0,
        PetSize::Large => 88.0,
        _ => 64.0,
    }
}

/// What a chat is doing, as far as its pet cares.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ChatActivity {
    pub running: bool,
    /// Blocked on an approval or a question.
    pub waiting: bool,
    /// How its last turn ended, while that's news.
    pub ended: Option<Attention>,
}

impl ChatActivity {
    pub fn of(tab: &Tab) -> Self {
        Self {
            running: tab.running || tab.status == TabStatus::Starting,
            waiting: awaiting_approval(tab),
            ended: attention_of(tab).filter(|attention| !attention.is_waiting()),
        }
    }

    pub fn state(self) -> PetState {
        match self.ended {
            _ if self.waiting => PetState::Waiting,
            _ if self.running => PetState::Running,
            Some(Attention::Failed) => PetState::Failed,
            Some(Attention::Done) => PetState::Review,
            _ => PetState::Idle,
        }
    }

    pub fn shows_pet(self, visibility: &PetVisibility) -> bool {
        *visibility == PetVisibility::Always || self.running || self.waiting || self.ended.is_some()
    }
}

/// What a chat's pet shows beside it in the list, if anything: only chats working or needing the user.
pub fn list_pet_state(running: bool, attention: Option<Attention>) -> Option<PetState> {
    match attention {
        Some(Attention::Approval | Attention::Question) => Some(PetState::Waiting),
        _ if running => Some(PetState::Running),
        Some(Attention::Failed) => Some(PetState::Failed),
        Some(Attention::Done) => Some(PetState::Review),
        _ => None,
    }
}

/// The pet a chat gets: its project's, else its agent's, else the default. An id that names no usable pet falls through
/// to the next, and an empty one is none on purpose.
pub fn pet_for<'a>(
    settings: &PetSettings,
    pets: &'a [PetInfo],
    provider: Option<&ProviderId>,
    project_pet: Option<&str>,
) -> Option<&'a PetInfo> {
    let usable = |id: &str| pets.iter().find(|pet| pet.id == id && pet.error.is_none());
    let by_provider = provider.and_then(|provider| settings.by_provider.get(provider.as_str()));
    for id in [project_pet, by_provider.map(String::as_str)]
        .into_iter()
        .flatten()
    {
        if id.is_empty() {
            return None;
        }
        if let Some(pet) = usable(id) {
            return Some(pet);
        }
    }
    usable(&settings.id).filter(|_| !settings.id.is_empty())
}

/// Cuts a cell out of a sheet and gives it as a PNG: the sheet's bytes, its row and its column.
pub type DrawIcon = Rc<dyn Fn(&[u8], u32, u32) -> Option<Vec<u8>>>;

#[derive(Default)]
pub(crate) struct Sheets {
    sheets: HashMap<String, Option<Bytes>>,
    icons: HashMap<String, Option<Bytes>>,
}

fn sheet_key(pet: &PetInfo) -> String {
    format!("{}@{}", pet.id, pet.updated_at)
}

const SKILL_ELSEWHERE: &str = "Use Codex's hatch-pet skill from github.com/openai/skills (skills/.curated/hatch-pet): fetch its SKILL.md, references and scripts into the drafts folder, read SKILL.md and follow it.";

fn hatch_prompt(hatch: &PetHatch, name: &str, description: &str) -> String {
    let skill = match &hatch.skill_path {
        Some(path) => format!(
            "Use the hatch-pet skill: read {path}/SKILL.md first and follow it, running its scripts from that folder."
        ),
        None => SKILL_ELSEWHERE.to_owned(),
    };
    let called = if name.is_empty() {
        String::new()
    } else {
        format!(" called {name}")
    };
    let about = if description.is_empty() {
        "Base it on what you know about me."
    } else {
        description
    };
    [
        format!("Hatch a new pet for Klein{called}."),
        String::new(),
        about.to_owned(),
        String::new(),
        skill,
        "Where the skill uses $imagegen, use the image generation you have; if you have none, tell me before drawing the frames another way.".to_owned(),
        // The skill only asks these rows to "face and travel right", which image models draw still turned to the viewer;
        // on the composer that reads as running at you.
        "The running-right and running-left rows run sideways: draw them in strict side view, the pet in profile seen from the side, its whole body turned toward the direction it runs, like a side-scrolling game's run cycle. Not three-quarter or front view: its face and chest don't turn toward the viewer. Add this to those rows' prompts, and fail either row in QA if the pet looks toward the viewer.".to_owned(),
        "Package it for Klein instead of Codex:".to_owned(),
        format!("- Keep drafts, frames, previews and QA files in {}", hatch.work_path),
        format!(
            "- Write the finished spritesheet.webp, then pet.json, to {} (not ~/.codex/pets). Klein shows the pet once pet.json is there.",
            hatch.path
        ),
        "- If the skill's load_workspace_dependencies tool isn't available, use any Python 3 with Pillow (make a venv in the drafts folder if you need one).".to_owned(),
    ]
    .join("\n")
}

impl App {
    /// The pet of a chat.
    pub fn pet_for(self, tab: &Tab) -> Option<PetInfo> {
        let settings = self.settings.get();
        let project = self.projects.with(|projects| {
            projects
                .iter()
                .find(|project| project.id == tab.project_id)
                .and_then(|project| project.pet.clone())
        });
        self.pets.with(|pets| {
            pet_for(
                &settings.pet,
                pets,
                tab.provider.as_ref(),
                project.as_deref(),
            )
            .cloned()
        })
    }

    /// Another chat that waits for the user, which a pet calls them off to.
    pub fn waiting_elsewhere(self, tab_id: Option<&str>) -> Option<(Arc<Tab>, Attention)> {
        self.pet_waiting_tabs.with(|tabs| {
            let tab = tabs.iter().find(|tab| Some(tab.id.as_str()) != tab_id)?;
            Some((tab.clone(), attention_of(tab)?))
        })
    }

    /// A pet's sheet, read once for each drawing of it. `None` when it can't be used.
    pub fn pet_sheet(self, pet: &PetInfo) -> Ask<Option<Bytes>> {
        let key = sheet_key(pet);
        if let Some(sheet) = self.sheets.borrow().sheets.get(&key) {
            return Ask::ready(Ok(sheet.clone()));
        }
        let asked = self.ask(self.klein.read_pet_sheet(&pet.id));
        let own = format!("{}@", pet.id);
        self.run_for(async move {
            let sheet = asked.await.ok().flatten();
            let mut kept = self.sheets.borrow_mut();
            // The older version of a redrawn sheet isn't drawn again.
            kept.sheets.retain(|other, _| !other.starts_with(&own));
            kept.icons
                .retain(|other, _| !other.starts_with(&own) || other.starts_with(&key));
            kept.sheets.insert(key, sheet.clone());
            Ok(sheet)
        })
    }

    /// How to draw a notification's icon. Without it notifications have none.
    pub fn draw_pet_icons(self, draw: DrawIcon) {
        *self.pet_icon.borrow_mut() = Some(draw);
    }

    /// One frame of a pet, from the middle of the state, where the pose says the most.
    pub(crate) fn pet_icon(self, pet: &PetInfo, state: PetState) -> Ask<Option<Bytes>> {
        let Some(draw) = self.pet_icon.borrow().clone() else {
            return Ask::ready(Ok(None));
        };
        let key = format!("{}:{}", sheet_key(pet), state.as_str());
        if let Some(icon) = self.sheets.borrow().icons.get(&key) {
            return Ask::ready(Ok(icon.clone()));
        }
        let sheet = self.pet_sheet(pet);
        self.run_for(async move {
            let column = state.durations().len() as u32 / 2;
            let icon = sheet
                .await?
                .and_then(|sheet| draw(&sheet, state.row(), column))
                .map(Bytes::from);
            self.sheets.borrow_mut().icons.insert(key, icon.clone());
            Ok(icon)
        })
    }

    /// A new chat asked to draw a pet, in a folder Klein made for it.
    pub fn hatch_pet(self, name: &str, description: &str) -> Ask<()> {
        let called = if name.is_empty() {
            let words: Vec<&str> = description.split_whitespace().take(3).collect();
            if words.is_empty() {
                "pet".to_owned()
            } else {
                words.join(" ")
            }
        } else {
            name.to_owned()
        };
        let asked = self.ask(self.klein.prepare_pet_hatch(&called));
        let (name, description) = (name.to_owned(), description.to_owned());
        self.run_for(async move {
            let hatch: PetHatch = asked.await?;
            let active = self
                .active_now()
                .filter(|tab| tab.connection_id == LOCAL_CONNECTION_ID);
            let project = match active {
                Some(tab) => Some(tab.project_id.clone()),
                None => {
                    latest_local_project(&self.projects.peek()).map(|project| project.id.clone())
                }
            };
            self.settings_open.set(false);
            let prompt = hatch_prompt(&hatch, &name, &description);
            self.new_tab_with(
                project.as_deref(),
                Some(&ProviderId::Claude),
                Some(&prompt),
                Some(&hatch.folder),
            );
            Answer::Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pet(id: &str, error: Option<&str>) -> PetInfo {
        PetInfo {
            id: id.to_owned(),
            error: error.map(str::to_owned),
            ..PetInfo::default()
        }
    }

    #[test]
    fn a_chat_gets_the_closest_pet_that_works() {
        let pets = [
            pet("klein:a", None),
            pet("klein:b", None),
            pet("klein:c", Some("no sheet")),
        ];
        let mut settings = PetSettings {
            id: "klein:a".to_owned(),
            ..PetSettings::default()
        };
        settings
            .by_provider
            .insert("codex".into(), "klein:b".to_owned());
        settings.by_provider.insert("cursor".into(), String::new());
        let of = |provider: ProviderId, project: Option<&str>| {
            pet_for(&settings, &pets, Some(&provider), project).map(|pet| pet.id.as_str())
        };
        assert_eq!(of(ProviderId::Claude, None), Some("klein:a"));
        assert_eq!(of(ProviderId::Codex, None), Some("klein:b"));
        assert_eq!(of(ProviderId::Cursor, None), None);
        assert_eq!(of(ProviderId::Codex, Some("klein:c")), Some("klein:b"));
        assert_eq!(of(ProviderId::Codex, Some("")), None);
    }

    #[test]
    fn frames_follow_the_sheet() {
        assert_eq!(PetState::Idle.frame_at(0.0, true), 0);
        assert_eq!(PetState::Idle.frame_at(280.0, true), 1);
        assert_eq!(PetState::Idle.frame_at(PetState::Idle.length(), true), 0);
        assert_eq!(PetState::Jumping.frame_at(10_000.0, false), 4);
        assert_eq!(look_cell(0.0), (9, 0));
        assert_eq!(look_cell(180.0), (10, 0));
        assert_eq!(look_cell(359.0), (9, 0));
        assert!((look_angle(1.0, 0.0) - 90.0).abs() < 1e-9);
    }

    #[test]
    fn a_pet_acts_out_what_the_chat_is_doing() {
        let doing = |running, waiting, ended| ChatActivity {
            running,
            waiting,
            ended,
        };
        assert_eq!(doing(true, true, None).state(), PetState::Waiting);
        assert_eq!(doing(true, false, None).state(), PetState::Running);
        assert_eq!(
            doing(false, false, Some(Attention::Failed)).state(),
            PetState::Failed
        );
        assert_eq!(
            doing(false, false, Some(Attention::Done)).state(),
            PetState::Review
        );
        assert_eq!(doing(false, false, None).state(), PetState::Idle);
        assert!(!doing(false, false, None).shows_pet(&PetVisibility::Busy));
        assert!(doing(true, false, None).shows_pet(&PetVisibility::Busy));
        assert!(doing(false, false, None).shows_pet(&PetVisibility::Always));
    }

    #[test]
    fn a_pet_looks_where_the_pointer_is() {
        assert_eq!(
            [90.0, 270.0, 350.0].map(look_cell),
            [(9, 4), (10, 4), (9, 0)]
        );
        assert_eq!(PetState::Waving.frame_at(10_000.0, false), 3);
        for ((dx, dy), angle) in [
            ((0.0, -10.0), 0.0),
            ((0.0, 10.0), 180.0),
            ((-10.0, 0.0), 270.0),
        ] {
            assert!((look_angle(dx, dy) - angle).abs() < 1e-9);
        }
    }
}
