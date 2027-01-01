//! `dictation.ts`: speaking a message. The service turns the recording into words; the microphone belongs to the
//! window, which hands it in with `set_microphone`.

use std::cell::RefCell;
use std::rc::Rc;

use klein_model::js;

use crate::App;

/// The recording the service takes: one channel at this rate.
pub const DICTATION_RATE: usize = 16_000;
pub const DICTATION_SECONDS: usize = 90;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DictationPhase {
    #[default]
    Idle,
    Preparing,
    Permission,
    Recording,
    Transcribing,
}

/// What the composer's microphone button says and does.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Dictation {
    pub phase: DictationPhase,
    /// The chat it is for.
    pub tab_id: Option<String>,
    pub error: Option<String>,
}

impl Dictation {
    pub fn active(&self) -> bool {
        self.phase != DictationPhase::Idle
    }

    pub fn status(&self) -> String {
        match self.phase {
            DictationPhase::Idle => String::new(),
            DictationPhase::Preparing => "Preparing local dictation\u{2026}".to_owned(),
            DictationPhase::Permission => "Waiting for microphone access\u{2026}".to_owned(),
            DictationPhase::Recording => format!(
                "Listening\u{2026} Stop when finished or press Esc to discard. Limit {DICTATION_SECONDS} seconds."
            ),
            DictationPhase::Transcribing => "Transcribing on this computer\u{2026}".to_owned(),
        }
    }

    pub fn label(&self) -> &'static str {
        match self.phase {
            DictationPhase::Recording => "Stop dictation",
            DictationPhase::Idle => "Dictate message",
            _ => "Cancel dictation",
        }
    }
}

/// A recording under way.
pub trait Recording {
    /// Stops, and gives what was said: one channel at `DICTATION_RATE`.
    fn finish(self: Box<Self>) -> Result<Vec<f32>, String>;
    /// How loud it is now, from 0 to 1, for the meter.
    fn level(&self) -> f32;
}

/// A way to record. `open` may take as long as the user takes to allow it.
pub trait Microphone {
    fn open(&self, opened: Box<dyn FnOnce(Result<Box<dyn Recording>, String>)>);
}

type Insert = Rc<dyn Fn(App, String)>;

thread_local! {
    static DEVICE: RefCell<Option<Rc<dyn Microphone>>> = const { RefCell::new(None) };
    static RUN: RefCell<Option<Run>> = const { RefCell::new(None) };
}

struct Run {
    id: u64,
    insert: Insert,
    recording: Option<Box<dyn Recording>>,
}

/// Whether this is still the dictation that was started.
fn goes_on(id: u64) -> bool {
    RUN.with_borrow(|run| run.as_ref().is_some_and(|run| run.id == id))
}

impl App {
    pub fn set_microphone(self, device: Rc<dyn Microphone>) {
        DEVICE.set(Some(device));
    }

    fn set_phase(self, phase: DictationPhase) {
        let before = self.dictation.peek().phase;
        // Other sound is turned down only while it listens: getting ready and transcribing can take much longer.
        if (before == DictationPhase::Recording) != (phase == DictationPhase::Recording) {
            self.klein
                .set_dictation_recording(phase == DictationPhase::Recording);
        }
        self.dictation.update(|state| {
            state.phase = phase;
            if phase == DictationPhase::Idle {
                state.tab_id = None;
            }
        });
    }

    /// Starts listening for a chat. `insert` gets the words, into whatever the draft is by then.
    pub fn start_dictation(self, tab_id: &str, insert: impl Fn(App, String) + 'static) {
        if RUN.with_borrow(Option::is_some) {
            return;
        }
        let id = self.next_nonce();
        RUN.set(Some(Run {
            id,
            insert: Rc::new(insert),
            recording: None,
        }));
        self.dictation.set(Dictation {
            phase: DictationPhase::Idle,
            tab_id: Some(tab_id.to_owned()),
            error: None,
        });
        self.set_phase(DictationPhase::Preparing);
        self.ask(self.klein.prepare_dictation()).then(move |ready| {
            if !goes_on(id) {
                return;
            }
            if ready.is_err() {
                return self.end_dictation(Some(
                    "Couldn't prepare dictation. Check your connection and available disk space.",
                ));
            }
            self.set_phase(DictationPhase::Permission);
            const NO_MICROPHONE: &str =
                "Couldn't access the microphone. Check your input device and microphone permissions.";
            let Some(device) = DEVICE.with_borrow(Clone::clone) else {
                return self.end_dictation(Some(NO_MICROPHONE));
            };
            device.open(Box::new(move |opened| {
                if !goes_on(id) {
                    return;
                }
                let Ok(recording) = opened else {
                    return self.end_dictation(Some(NO_MICROPHONE));
                };
                RUN.with_borrow_mut(|run| {
                    if let Some(run) = run {
                        run.recording = Some(recording);
                    }
                });
                self.set_phase(DictationPhase::Recording);
                self.later("dictation", DICTATION_SECONDS as f64 * 1000.0, |app| {
                    app.finish_dictation();
                });
            }));
        });
    }

    fn end_dictation(self, error: Option<&str>) {
        self.cancel("dictation");
        drop(RUN.take());
        self.set_phase(DictationPhase::Idle);
        self.dictation
            .update(|state| state.error = error.map(str::to_owned));
    }

    /// Ends the recording and keeps it; nothing before or after one.
    pub fn finish_dictation(self) {
        let Some((id, recording)) = RUN.with_borrow_mut(|run| {
            let run = run.as_mut()?;
            Some((run.id, run.recording.take()?))
        }) else {
            return;
        };
        self.cancel("dictation");
        let samples = recording.finish();
        self.set_phase(DictationPhase::Transcribing);
        let Ok(mut samples) = samples else {
            return self.end_dictation(Some(
                "Couldn't record audio. Check your microphone and try again.",
            ));
        };
        samples.truncate(DICTATION_RATE * DICTATION_SECONDS);
        self.ask(self.klein.transcribe(&samples)).then(move |text| {
            if !goes_on(id) {
                return;
            }
            let insert = RUN.with_borrow(|run| run.as_ref().map(|run| run.insert.clone()));
            match text.as_deref().map(js::trim) {
                Ok("") => self.end_dictation(Some("No speech detected. Try again.")),
                Ok(text) => {
                    if let Some(insert) = insert {
                        insert(self, text.to_owned());
                    }
                    self.end_dictation(None);
                }
                Err(_) => {
                    self.end_dictation(Some("Couldn't transcribe the recording. Try again."));
                }
            }
        });
    }

    /// Throws it away: Esc, or the chat went out of sight. A late result never reaches another chat.
    pub fn cancel_dictation(self) {
        if RUN.with_borrow(Option::is_some) {
            self.klein.cancel_dictation();
        }
        self.end_dictation(None);
    }

    /// How loud it is, for the meter.
    pub fn dictation_level(self) -> f32 {
        RUN.with_borrow(|run| {
            run.as_ref()
                .and_then(|run| run.recording.as_ref())
                .map_or(0.0, |recording| recording.level())
        })
    }

    pub fn dismiss_dictation_error(self) {
        self.dictation.update(|state| state.error = None);
    }
}
