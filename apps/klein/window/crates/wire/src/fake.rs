//! A service that isn't there, for tests and for drawing the demo workspace.

use crate::bridge::{
    Args, Bridge, Done, Listener, Listeners, Payload, Subscription, WireError, lock,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

type Answer = Arc<dyn Fn(&Args) -> Result<Payload, WireError> + Send + Sync>;

/// A call or a send the window made.
#[derive(Debug, Clone, PartialEq)]
pub struct Heard {
    pub channel: String,
    pub args: Args,
    /// False for one that wanted no answer.
    pub call: bool,
}

#[derive(Default)]
struct Script {
    answers: HashMap<String, Answer>,
    once: HashMap<String, VecDeque<Answer>>,
    held: HashMap<String, VecDeque<(Args, Done)>>,
    heard: Vec<Heard>,
}

/// Answers as it is told to, on the calling thread. Clones share everything, so a test keeps one and gives the other
/// to [`crate::Klein`]. A call nothing was said about fails with the channel's name.
#[derive(Clone, Default)]
pub struct FakeBridge {
    script: Arc<Mutex<Script>>,
    listeners: Arc<Listeners>,
}

impl FakeBridge {
    pub fn new() -> Self {
        Self::default()
    }

    /// Always answers `channel` with this.
    pub fn answer<T: Serialize + ?Sized>(&self, channel: &str, value: &T) -> &Self {
        let payload = Payload::of(value);
        self.answer_with(channel, move |_| Ok(payload.clone()))
    }

    /// Answers `channel` from its arguments.
    pub fn answer_with(
        &self,
        channel: &str,
        answer: impl Fn(&Args) -> Result<Payload, WireError> + Send + Sync + 'static,
    ) -> &Self {
        lock(&self.script)
            .answers
            .insert(channel.to_owned(), Arc::new(answer));
        self
    }

    /// Answers the next call of `channel` with this, before what it always answers. More than one are used in order.
    pub fn answer_once<T: Serialize + ?Sized>(&self, channel: &str, value: &T) -> &Self {
        let payload = Payload::of(value);
        self.once(channel, Arc::new(move |_| Ok(payload.clone())))
    }

    /// The next call of `channel` fails with these words.
    pub fn fail_once(&self, channel: &str, message: &str) -> &Self {
        let error = WireError::Service(message.to_owned());
        self.once(channel, Arc::new(move |_| Err(error.clone())))
    }

    fn once(&self, channel: &str, answer: Answer) -> &Self {
        lock(&self.script)
            .once
            .entry(channel.to_owned())
            .or_default()
            .push_back(answer);
        self
    }

    /// Keeps calls of `channel` waiting until [`release`](Self::release).
    pub fn hold(&self, channel: &str) -> &Self {
        lock(&self.script)
            .held
            .entry(channel.to_owned())
            .or_default();
        self
    }

    /// Answers the call of `channel` that has waited longest. False when none waits.
    pub fn release(&self, channel: &str, answer: Result<Payload, WireError>) -> bool {
        let waiting = lock(&self.script)
            .held
            .get_mut(channel)
            .and_then(VecDeque::pop_front);
        let Some((_, done)) = waiting else {
            return false;
        };
        done(answer);
        true
    }

    /// An event from the service.
    pub fn emit<T: Serialize + ?Sized>(&self, channel: &str, event: &T) {
        self.emit_payload(channel, Payload::of(event));
    }

    pub fn emit_payload(&self, channel: &str, event: Payload) {
        self.listeners.emit(channel, event);
    }

    /// Everything the window asked and sent, the first one first.
    pub fn heard(&self) -> Vec<Heard> {
        lock(&self.script).heard.clone()
    }

    /// The arguments of every call or send on `channel`.
    pub fn heard_on(&self, channel: &str) -> Vec<Vec<Value>> {
        let script = lock(&self.script);
        script
            .heard
            .iter()
            .filter(|heard| heard.channel == channel)
            .map(|heard| heard.args.values.clone())
            .collect()
    }

    pub fn forget_heard(&self) {
        lock(&self.script).heard.clear();
    }
}

impl Bridge for FakeBridge {
    fn call(&self, channel: &str, args: Args, done: Done) {
        let answer = {
            let mut script = lock(&self.script);
            script.heard.push(Heard {
                channel: channel.to_owned(),
                args: args.clone(),
                call: true,
            });
            if let Some(waiting) = script.held.get_mut(channel) {
                waiting.push_back((args, done));
                return;
            }
            let once = script.once.get_mut(channel).and_then(VecDeque::pop_front);
            once.or_else(|| script.answers.get(channel).cloned())
        };
        // Without the lock: an answer may ask for more.
        done(match answer {
            Some(answer) => answer(&args),
            None => Err(WireError::Service(format!("Nothing answers {channel}."))),
        });
    }

    fn send(&self, channel: &str, args: Args) {
        lock(&self.script).heard.push(Heard {
            channel: channel.to_owned(),
            args,
            call: false,
        });
    }

    fn on(&self, channel: &str, listener: Listener) -> Subscription {
        self.listeners.add(channel, listener)
    }
}
