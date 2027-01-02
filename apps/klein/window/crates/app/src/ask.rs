//! Answers and the code that waits for them. Everything from the wire, answers and events alike, comes through one
//! inbox, so both are handled in the order they arrived. What waits is run here and not by `hayai::spawn`, which could
//! go on with an answer only after the events that came behind it.

use std::any::Any;
use std::cell::RefCell;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll, Wake, Waker};

use hayai::Mailbox;
use klein_wire::{Reply, WireError};

use crate::App;

pub(crate) enum Job {
    /// An event, with what to do about it.
    Do(Box<dyn FnOnce(App) + Send>),
    Answer(u64, Box<dyn Any + Send>),
    /// Something that waits can go on.
    Poll,
}

/// What went wrong, in words for the user.
pub type Answer<T> = Result<T, String>;

enum State<T> {
    Waiting(Option<Waker>),
    Then(Box<dyn FnOnce(Answer<T>)>),
    Here(Answer<T>),
    Taken,
}

/// The answer to something asked, on its way. Dropping it doesn't take the question back.
pub struct Ask<T>(Rc<RefCell<State<T>>>);

/// Where the answer to an `Ask` goes.
pub(crate) struct Tell<T>(Rc<RefCell<State<T>>>);

impl<T: 'static> Ask<T> {
    pub(crate) fn pair() -> (Tell<T>, Self) {
        let state = Rc::new(RefCell::new(State::Waiting(None)));
        (Tell(state.clone()), Self(state))
    }

    pub(crate) fn ready(answer: Answer<T>) -> Self {
        Self(Rc::new(RefCell::new(State::Here(answer))))
    }

    /// The answer, if it is there already.
    pub(crate) fn now(self) -> Option<Answer<T>> {
        match self.0.replace(State::Taken) {
            State::Here(answer) => Some(answer),
            _ => None,
        }
    }

    /// Calls back with the answer on the window's own thread.
    pub fn then(self, then: impl FnOnce(Answer<T>) + 'static) {
        let before = self.0.replace(State::Taken);
        match before {
            State::Here(answer) => then(answer),
            _ => *self.0.borrow_mut() = State::Then(Box::new(then)),
        }
    }
}

impl<T> Tell<T> {
    pub fn tell(self, answer: Answer<T>) {
        let before = self.0.replace(State::Taken);
        match before {
            State::Then(then) => then(answer),
            State::Waiting(waker) => {
                *self.0.borrow_mut() = State::Here(answer);
                if let Some(waker) = waker {
                    waker.wake();
                }
            }
            State::Here(_) | State::Taken => {}
        }
    }
}

impl<T> Future for Ask<T> {
    type Output = Answer<T>;

    fn poll(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = self.0.borrow_mut();
        match std::mem::replace(&mut *state, State::Taken) {
            State::Here(answer) => Poll::Ready(answer),
            _ => {
                *state = State::Waiting(Some(context.waker().clone()));
                Poll::Pending
            }
        }
    }
}

#[derive(Default)]
struct Ready {
    ids: Mutex<Vec<u64>>,
}

struct Task {
    id: u64,
    ready: Arc<Ready>,
    inbox: Mailbox<Job>,
}

impl Wake for Task {
    fn wake(self: Arc<Self>) {
        let mut ids = self
            .ready
            .ids
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let first = ids.is_empty();
        ids.push(self.id);
        drop(ids);
        if first {
            self.inbox.send(Job::Poll);
        }
    }
}

type Waiting = Box<dyn FnOnce(Box<dyn Any + Send>)>;

/// What is waiting: for the wire by the number of the question, and code by its own.
pub(crate) struct Waits {
    inbox: Mailbox<Job>,
    next: RefCell<u64>,
    answers: RefCell<HashMap<u64, Waiting>>,
    tasks: RefCell<HashMap<u64, Pin<Box<dyn Future<Output = ()>>>>>,
    ready: Arc<Ready>,
}

impl Waits {
    pub fn new(inbox: Mailbox<Job>) -> Self {
        Self {
            inbox,
            next: RefCell::new(0),
            answers: RefCell::default(),
            tasks: RefCell::default(),
            ready: Arc::default(),
        }
    }

    fn number(&self) -> u64 {
        let mut next = self.next.borrow_mut();
        *next += 1;
        *next
    }

    fn ask<T: Send + 'static>(&self, reply: Reply<T>) -> Ask<T> {
        let (tell, ask) = Ask::pair();
        let id = self.number();
        self.answers.borrow_mut().insert(
            id,
            Box::new(move |answer| {
                if let Ok(answer) = answer.downcast::<Result<T, WireError>>() {
                    tell.tell(answer.map_err(|error| error.to_string()));
                }
            }),
        );
        let inbox = self.inbox.clone();
        reply.then(move |answer| inbox.send(Job::Answer(id, Box::new(answer))));
        ask
    }

    fn poll(&self, id: u64) {
        let Some(mut task) = self.tasks.borrow_mut().remove(&id) else {
            return;
        };
        let waker = Waker::from(Arc::new(Task {
            id,
            ready: self.ready.clone(),
            inbox: self.inbox.clone(),
        }));
        if task
            .as_mut()
            .poll(&mut Context::from_waker(&waker))
            .is_pending()
        {
            self.tasks.borrow_mut().insert(id, task);
        }
    }

    fn poll_ready(&self) {
        loop {
            let ids = {
                let mut ids = self
                    .ready
                    .ids
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                std::mem::take(&mut *ids)
            };
            if ids.is_empty() {
                return;
            }
            for id in ids {
                self.poll(id);
            }
        }
    }
}

impl App {
    /// What the wire answers, on this thread and in turn with the events.
    pub(crate) fn ask<T: Send + 'static>(self, reply: Reply<T>) -> Ask<T> {
        self.waits.ask(reply)
    }

    /// Runs code that waits for answers. It starts at once.
    pub(crate) fn run(self, work: impl Future<Output = ()> + 'static) {
        let id = self.waits.number();
        self.waits.tasks.borrow_mut().insert(id, Box::pin(work));
        hayai::untrack(|| self.waits.poll(id));
    }

    /// As `run`, with what it comes to.
    pub(crate) fn run_for<T: 'static>(
        self,
        work: impl Future<Output = Answer<T>> + 'static,
    ) -> Ask<T> {
        let (tell, ask) = Ask::pair();
        self.run(async move { tell.tell(work.await) });
        ask
    }

    /// Done after this many milliseconds.
    pub(crate) fn sleep(self, ms: f64) -> Ask<()> {
        let (tell, ask) = Ask::pair();
        self.after(ms, move |_| tell.tell(Ok(())));
        ask
    }

    pub(crate) fn handle(self, job: Job) {
        if !self.open.get() {
            return;
        }
        hayai::untrack(|| {
            match job {
                Job::Do(act) => act(self),
                Job::Answer(id, answer) => {
                    let waiting = self.waits.answers.borrow_mut().remove(&id);
                    if let Some(waiting) = waiting {
                        waiting(answer);
                    }
                }
                Job::Poll => {}
            }
            self.waits.poll_ready();
        });
    }
}
