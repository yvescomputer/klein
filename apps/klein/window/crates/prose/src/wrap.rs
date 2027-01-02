//! Where Chromium ends lines. Hayai ends them by Unicode's rules, which also break after a slash; Chromium has rules of its
//! own for ASCII. And `text-wrap`: pretty breaks the last four lines anew when only one short word is left for the last, as evenly
//! as can be with two words there; balance finds the narrowest block with the same number of lines.

use crate::inline::Wrap;

/// A place where a line can end: where the next begins, and where its ink ends.
#[derive(Clone, Copy)]
struct Stop {
    at: usize,
    next: f32,
    end: f32,
    /// In a word that is too long for a line of its own.
    torn: bool,
}

pub(crate) struct Breaks {
    /// From the start of the text to its end, which are both in it.
    stops: Vec<Stop>,
    room: f32,
}

const LINES: usize = 4;

fn wide(char: char) -> bool {
    matches!(char, '\u{2e80}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ff00}'..='\u{ff60}' | '\u{20000}'..='\u{3ffff}')
}
/// Whether a line may end between the two, neither of them a space.
fn parts(before: Option<char>, left: char, right: char) -> bool {
    match (left, right) {
        ('-', _) => before.is_some_and(char::is_alphanumeric) && right.is_alphanumeric() || before.is_some_and(char::is_alphabetic) && !right.is_ascii_punctuation(),
        ('?', _) => right.is_ascii_alphanumeric(),
        ('\u{2010}' | '\u{2013}' | '\u{200b}', _) => right.is_alphanumeric(),
        ('\u{2014}', _) | (_, '\u{2014}') => left != right,
        ('\u{fffc}', _) => right.is_alphanumeric() || right == '\u{fffc}',
        (_, '\u{fffc}') => left.is_alphanumeric(),
        // Small marks stay with the letter they follow.
        _ => wide(left) && !matches!(right, '、' | '。' | '，' | '．' | '！' | '？' | '）' | '」' | '』' | '：' | '；') && !right.is_ascii_punctuation() && !matches!(left, '（' | '「' | '『')
            || wide(right) && !matches!(right, '\u{3000}'..='\u{303f}' | '\u{ff00}'..='\u{ff60}') && left.is_alphanumeric(),
    }
}

impl Breaks {
    /// `x`: how far a byte is from the start when nothing breaks.
    pub fn new(text: &str, room: f32, x: impl Fn(usize) -> f32) -> Breaks {
        let mut stops = vec![Stop { at: 0, next: 0.0, end: 0.0, torn: false }];
        let (mut before, mut last, mut ink) = (None, ' ', 0);
        for (at, char) in text.char_indices() {
            let may = if char == ' ' { false } else if last == ' ' { at > 0 } else { parts(before, last, char) };
            if may {
                stops.push(Stop { at, next: x(at), end: x(ink), torn: false });
            }
            (before, last) = (Some(last), char);
            if char != ' ' {
                ink = at + char.len_utf8();
            }
        }
        stops.push(Stop { at: text.len(), next: x(text.len()), end: x(ink), torn: false });
        // Words that do not fit are torn.
        let mut at = 1;
        while at < stops.len() {
            let (from, to) = (stops[at - 1], stops[at]);
            if to.end - from.next > room {
                let inside = text[from.at..to.at].char_indices().skip(1).map(|(byte, _)| from.at + byte);
                if let Some(byte) = inside.take_while(|byte| x(*byte) - from.next <= room + 0.01).last() {
                    let x = x(byte);
                    stops.insert(at, Stop { at: byte, next: x, end: x, torn: true });
                }
            }
            at += 1;
        }
        Breaks { stops, room }
    }

    fn width(&self, from: usize, to: usize) -> f32 {
        self.stops[to].end - self.stops[from].next
    }

    fn greedy(&self, room: f32) -> Vec<usize> {
        let (mut ends, mut from) = (Vec::new(), 0);
        for to in 1..self.stops.len() {
            if self.width(from, to) > room + 0.01 && to - 1 > from {
                ends.push(to - 1);
                from = to - 1;
            }
        }
        ends.push(self.stops.len() - 1);
        ends
    }

    fn pretty(&self, plain: Vec<usize>) -> Vec<usize> {
        let (last, lines, room) = (self.stops.len() - 1, plain.len(), self.room);
        if lines < 2 || last - plain[lines - 2] > 1 || self.width(last - 1, last) >= room / 3.0 {
            return plain;
        }
        let kept = lines.saturating_sub(LINES);
        let start = if kept > 0 { plain[kept - 1] } else { 0 };
        // For each stop, the best way to it: the squares of the room left over, and the stop before.
        let mut best = vec![(0.0_f32, start)];
        let mut first = start;
        for to in start + 1..=last {
            let mut found = (f32::INFINITY, to - 1);
            for from in first..to {
                let left = room - self.width(from, to);
                if left < -0.01 {
                    first = from + 1;
                    continue;
                }
                let score = match to == last {
                    true if last - from < 2 => continue,
                    true => 0.0,
                    // Another line is worse than any room.
                    false => left * left + room * room * 4.0,
                };
                let score = best[from - start].0 + score;
                if score <= found.0 {
                    found = (score, from);
                }
            }
            best.push(found);
        }
        if best[last - start].0.is_infinite() {
            return plain;
        }
        let (mut ends, mut at) = (Vec::new(), last);
        while at > start {
            ends.push(at);
            at = best[at - start].1;
        }
        ends.extend(plain[..kept].iter().rev());
        ends.reverse();
        ends
    }

    fn balance(&self, plain: Vec<usize>) -> Vec<usize> {
        if plain.len() > LINES {
            return plain;
        }
        let widest = (1..self.stops.len()).map(|at| self.width(at - 1, at)).fold(0.0, f32::max);
        let (mut low, mut high, mut ends) = (widest, self.room, plain);
        while high - low > 0.5 {
            let middle = (low + high) / 2.0;
            let found = self.greedy(middle);
            if found.len() <= ends.len() { (high, ends) = (middle, found) } else { low = middle }
        }
        ends
    }

    /// Where lines have to be made to end, when left alone they would end at `natural`.
    pub fn forced(&self, how: Wrap, natural: &[usize]) -> Vec<usize> {
        let plain = self.greedy(self.room);
        let ends = match how {
            Wrap::Plain => plain,
            Wrap::Pretty => self.pretty(plain),
            Wrap::Balance => self.balance(plain),
        };
        let (mut out, mut same) = (Vec::new(), true);
        for end in &ends[..ends.len() - 1] {
            let stop = self.stops[*end];
            let was = std::mem::replace(&mut same, natural.contains(&stop.at));
            if !(was && same) && !stop.torn {
                out.push(stop.at);
            }
        }
        out
    }
}
