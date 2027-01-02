//! The Terminal tab: the shell of the chat, and under it what a command prints that was started beside the shell, as a
//! worktree's setup or `/run` are. Such a command runs on while the panel is shut.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, Button, Size, scrollbar, spinner};
use klein_look::icons;
use klein_look::{Type, tokens, words};
use klein_model::js;
use klein_prose::{AnsiSegment, AnsiStyle, ansi_text, parse_ansi};
use klein_wire::{DirTarget, RunEnd};

use crate::parts::*;

/// The most of a run's output that is kept, in UTF-16 units as the service counts.
const MAX_OUTPUT: usize = 400_000;
/// Lines that are one element: more output sets only the last one again.
const BLOCK_LINES: usize = 200;
/// This close to the end counts as following along.
const PINNED: f32 = 24.0;

/// A run's output, in blocks of lines.
#[derive(Default)]
struct Output {
    blocks: VecDeque<Block>,
    /// In UTF-16 units.
    long: usize,
}
#[derive(Clone)]
struct Block {
    /// Counted from the first line of the run, so that cutting the front renames nothing.
    index: usize,
    text: String,
    lines: usize,
    /// The style that what came before left in effect, and what it leaves itself.
    start: AnsiStyle,
    end: AnsiStyle,
    parts: Rc<Vec<AnsiSegment>>,
}
impl PartialEq for Block {
    fn eq(&self, other: &Self) -> bool {
        self.index == other.index && Rc::ptr_eq(&self.parts, &other.parts)
    }
}

impl Output {
    fn add(&mut self, chunk: &str) {
        self.long += js::length(chunk);
        for line in chunk.split_inclusive('\n') {
            if self.blocks.back().is_none_or(|last| last.lines == BLOCK_LINES) {
                // What was in the last block is settled before the next one goes on with its style.
                let start = self.settle().unwrap_or_default();
                let index = self.blocks.back().map_or(0, |last| last.index + 1);
                self.blocks.push_back(Block { index, text: String::new(), lines: 0, start, end: start, parts: Rc::default() });
            }
            let last = self.blocks.back_mut().expect("there is one now");
            last.text.push_str(line);
            last.lines += usize::from(line.ends_with('\n'));
        }
        self.settle();
        self.cut();
    }
    fn settle(&mut self) -> Option<AnsiStyle> {
        let last = self.blocks.back_mut()?;
        let (parts, end) = parse_ansi(&last.text, last.start);
        last.parts = Rc::new(parts);
        last.end = end;
        Some(end)
    }
    /// Drops whole lines from the front until it is short enough.
    fn cut(&mut self) {
        while self.long > MAX_OUTPUT {
            let (over, more) = (self.long - MAX_OUTPUT, self.blocks.len() > 1);
            let Some(first) = self.blocks.front_mut() else { return };
            let units = js::length(&first.text);
            if units <= over && more {
                self.long -= units;
                self.blocks.pop_front();
                continue;
            }
            let (mut gone, mut at) = (0, 0);
            for line in first.text.split_inclusive('\n') {
                if gone >= over {
                    break;
                }
                gone += js::length(line);
                at += line.len();
            }
            if at >= first.text.len() && first.lines == 0 {
                // One line longer than all that is kept: its end stays.
                at = first.text.char_indices().scan(0, |units, (at, letter)| {
                    let before = *units;
                    *units += letter.len_utf16();
                    Some((at, before))
                }).find(|(_, units)| *units >= over).map_or(at, |(at, _)| at);
                gone = js::length(&first.text[..at]);
            }
            let (_, style) = parse_ansi(&first.text[..at], first.start);
            first.text.drain(..at);
            first.start = style;
            let (parts, end) = parse_ansi(&first.text, style);
            (first.parts, first.end) = (Rc::new(parts), end);
            self.long -= gone;
            return;
        }
    }
}

/// The closing line of a run, and how it reads: a plain exit, a stop, or a failure.
fn end_line(end: &RunEnd) -> (String, fn() -> Color) {
    if end.failed == Some(true) {
        return ("[failed to start]".to_owned(), || tokens().rose);
    }
    if end.stopped == Some(true) {
        return ("[stopped]".to_owned(), || tokens().muted);
    }
    match end.exit_code {
        None => (format!("[killed by {}]", end.signal.clone().flatten().unwrap_or("a signal".to_owned())), || tokens().rose),
        Some(0.0) => ("[exited with 0]".to_owned(), || tokens().green),
        Some(code) => (format!("[exited with {}]", js::number(code)), || tokens().rose),
    }
}

thread_local! {
    /// How many of these tabs have a run on screen. Escape leaves those in view.
    static IN_VIEW: Cell<usize> = const { Cell::new(0) };
}
/// Whether a command's output is on screen.
pub fn in_view() -> bool {
    IN_VIEW.get() > 0
}

pub fn run(app: App, target: DirTarget, tab_id: String) -> El {
    let output = Rc::new(RefCell::new(Output::default()));
    // What it shows of it, which is as many blocks as there are.
    let blocks = signal(Vec::<Block>::new());
    let (run, end, stopping) = (signal(None::<String>), signal(None::<RunEnd>), signal(false));
    let (error, starting) = (signal(None::<String>), signal(false));
    let (here, target) = (here(), Rc::new(target));
    let show = {
        let output = output.clone();
        move || blocks.set(output.borrow().blocks.iter().cloned().collect())
    };

    let (own, showing) = (output.clone(), show.clone());
    app.on_run_output(move |event| {
        if run.with_peek(|run| run.as_ref() != Some(&event.run_id)) {
            return;
        }
        if let Some(chunk) = &event.chunk {
            own.borrow_mut().add(chunk);
            showing();
        }
        if let Some(exit_code) = event.exit_code {
            end.set(Some(RunEnd { exit_code, signal: event.signal.clone(), stopped: event.stopped, failed: event.failed }));
            stopping.set(false);
        }
    });

    // Picks up what runs here already or ran last, and what Klein starts by itself, if nothing is on screen.
    let (own, showing, there, folder) = (output.clone(), show.clone(), here.clone(), target.clone());
    effect(move || {
        app.runs_started.get();
        let (own, showing, there) = (own.clone(), showing.clone(), there.clone());
        untrack(|| app.current_run(&folder)).then(move |state| {
            let Ok(Some(state)) = state else { return };
            if !there.get() || run.peek().is_some() || starting.peek() {
                return;
            }
            let mut fresh = Output::default();
            fresh.add(&format!("$ {}\n{}", state.command, state.output));
            *own.borrow_mut() = fresh;
            run.set(Some(state.run_id));
            end.set(state.end);
            stopping.set(state.stopping);
            showing();
        });
    });

    let (own, showing, there) = (output.clone(), show.clone(), here);
    let pinned = signal(true);
    let start = move |line: &str| {
        let line = line.trim().to_owned();
        if line.is_empty() || starting.peek() {
            return;
        }
        if run.peek().is_some() && end.peek().is_none() {
            return error.set(Some("A command is already running. Stop it first.".to_owned()));
        }
        starting.set(true);
        pinned.set(true);
        let mut fresh = Output::default();
        fresh.add(&format!("$ {line}\n"));
        *own.borrow_mut() = fresh;
        showing();
        end.set(None);
        error.set(None);
        run.set(None);
        let (own, showing, there) = (own.clone(), showing.clone(), there.clone());
        app.run_command(&target, &line).then(move |started| {
            if !there.get() {
                return;
            }
            match started {
                Ok(id) => run.set(Some(id)),
                Err(why) => {
                    *own.borrow_mut() = Output::default();
                    showing();
                    error.set(Some(why));
                }
            }
            starting.set(false);
        });
    };
    // Apart from the shell: that may be waiting for a password, or be in another folder.
    effect(move || {
        let Some(seed) = app.run_seed.get().filter(|seed| seed.tab_id == tab_id) else { return };
        untrack(|| {
            app.run_seed_used();
            start(&seed.command);
        });
    });

    // Something to look at keeps Escape from shutting the panel.
    let counted = Cell::new(false);
    let count = Rc::new(move |on: bool| {
        if counted.replace(on) != on {
            // The thread may be ending, and this be gone before the tab.
            _ = IN_VIEW.try_with(|count| count.set(if on { count.get() + 1 } else { count.get() - 1 }));
        }
    });
    let leave = count.clone();
    effect(move || count(run.with(Option::is_some)));
    on_cleanup(move || leave(false));

    let clear = move || {
        if let Some(id) = run.peek() {
            _ = app.clear_run(&id);
        }
        *output.borrow_mut() = Output::default();
        show();
        run.set(None);
        end.set(None);
        error.set(None);
    };

    let some = memo(move || blocks.with(|blocks| !blocks.is_empty()));
    let errors = col().shrink(0.0).each(move || error.get().into_iter().collect::<Vec<_>>(), Clone::clone, move |text| error_row(&text.peek(), move || error.set(None)));
    let e = col().grow().min_h(0.0);
    let room = e.measured();
    e.child(klein_panes::surface(app, "run").grow().min_h(0.0)).child(errors).child_if(some, move || {
        let text = col().pad_each(EDGE, 13.0, EDGE, 16.0).each(
            move || blocks.get(),
            |block| block.index,
            |block| ansi_text(move || {
                // The line break at its end is the next block's place.
                let mut parts = block.with(|block| block.parts.to_vec());
                if let Some(last) = parts.last_mut()
                    && last.text.ends_with('\n')
                {
                    last.text.pop();
                }
                parts
            }),
        );
        text.child(col().each(move || end.with(|end| end.as_ref().map(|end| end_line(end).0)).into_iter().collect::<Vec<_>>(), Clone::clone, move |said| {
            let ink = end.with_peek(|end| end.as_ref().map(|end| end_line(end).1)).unwrap_or(muted);
            words(said.peek(), Type::CODE).color(ink)
        }));
        let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).role(Role::ScrollArea).label("Output").selectable().child(text);
        let (at, size, all) = (view.scrolled(), view.measured(), view.content_size());
        let way = move || (all.get().1 - size.get().1).max(0.0);
        // Whether it follows is known from before the new lines came.
        effect(move || {
            let at = at.get().1;
            untrack(|| pinned.set(way() - at < PINNED));
        });
        effect(move || {
            let way = way();
            if pinned.peek() && way > 0.0 {
                view.scroll_to(None, Some(way), false);
            }
        });
        // It takes 38 hundredths of the tab at most.
        effect(move || _ = view.max_h(room.get().1 * 0.38));
        col().shrink(0.0).children([
            view,
            col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(|| tokens().border),
            scrollbar(view, Bar::PAGE),
        ])
    })
    .child_if(some, move || {
        let state = memo(move || if run.with(Option::is_none) { 0 } else if end.with(Option::is_none) { 1 } else { 2 });
        let clear = clear.clone();
        row().shrink(0.0).min_h(44.0).align(Align::Start).justify(Justify::End).pad(EDGE, 8.0).each(move || vec![state.get()], |state| *state, move |state| match state.peek() {
            0 => spinner(12.0).color(foreground),
            1 => Button::new(move || if stopping.get() { "Force stop".to_owned() } else { "Stop".to_owned() })
                .size(Size::Sm)
                .icon(icons::SQUARE, 12.0)
                .on_click(move || {
                    let Some(id) = run.peek() else { return };
                    stopping.set(true);
                    _ = app.kill_run(&id);
                })
                .el(),
            _ => quiet_button("Clear output", foreground, signal(false), clear.clone()).min_h(klein_look::size::CONTROL_COMPACT),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(output: &Output) -> String {
        output.blocks.iter().map(|block| block.text.as_str()).collect()
    }

    #[test]
    fn output_is_kept_in_blocks_that_stay() {
        let mut output = Output::default();
        for line in 0..450 {
            output.add(&format!("line {line}\n"));
        }
        let lines: Vec<_> = output.blocks.iter().map(|block| (block.index, block.lines)).collect();
        assert_eq!(lines, [(0, 200), (1, 200), (2, 50)]);
        let first = output.blocks[0].clone();
        output.add("more\n");
        assert!(output.blocks[0] == first);
    }

    #[test]
    fn a_colour_goes_on_in_the_next_block() {
        let mut output = Output::default();
        output.add("\u{1b}[31m");
        output.add(&"red\n".repeat(201));
        assert_eq!(output.blocks.len(), 2);
        assert!(output.blocks[1].parts[0].style.color.is_some());
    }

    #[test]
    fn only_the_end_of_long_output_is_kept() {
        let mut output = Output::default();
        let line = format!("{}\n", "x".repeat(999));
        for _ in 0..450 {
            output.add(&line);
        }
        assert!(output.long <= MAX_OUTPUT && output.long > MAX_OUTPUT - 1000);
        assert_eq!(js::length(&text(&output)), output.long);
        assert!(text(&output).starts_with('x') && text(&output).ends_with("x\n"));
        let mut one = Output::default();
        one.add(&"y".repeat(MAX_OUTPUT + 10));
        assert_eq!(one.long, MAX_OUTPUT);
    }

    #[test]
    fn an_end_says_how_it_came() {
        let end = |exit_code, stopped, failed| RunEnd { exit_code, signal: Some(Some("SIGKILL".to_owned())), stopped, failed };
        assert_eq!(end_line(&end(Some(0.0), None, None)).0, "[exited with 0]");
        assert_eq!(end_line(&end(Some(2.0), None, None)).0, "[exited with 2]");
        assert_eq!(end_line(&end(None, None, None)).0, "[killed by SIGKILL]");
        assert_eq!(end_line(&end(None, Some(true), None)).0, "[stopped]");
        assert_eq!(end_line(&end(None, None, Some(true))).0, "[failed to start]");
    }
}
