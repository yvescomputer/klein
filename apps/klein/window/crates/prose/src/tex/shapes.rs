//! Shapes of KaTeX that are no letters: roots, tall brackets, arrows and braces.

use super::data::DATA;
use std::rc::Rc;

/// Lines and curves between points.
#[derive(Clone, Copy, Debug)]
pub enum Step {
    Move([f64; 2]),
    Line([f64; 2]),
    Curve([[f64; 2]; 3]),
    Close,
}
pub type Shape = Rc<Vec<Step>>;

/// A shape of `data/tex.json`; one that grows is as high as `height` says, in thousandths.
pub fn shape(name: &str, height: f64) -> Vec<Step> {
    let Some(text) = DATA.paths.get(name) else { return Vec::new() };
    if !text.contains('{') {
        return read(text);
    }
    let mut whole = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some((before, after)) = rest.split_once('{') {
        let (add, after) = after.split_once('}').expect("the tables are ours");
        whole.push_str(before);
        let value = height + add[1..].parse::<f64>().unwrap_or(0.0);
        // As a number of its own.
        whole.push_str(&format!(" {} ", if add.starts_with('-') { -value } else { value }));
        rest = after;
    }
    whole.push_str(rest);
    read(&whole)
}

pub fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<Step> {
    vec![Step::Move([x, y]), Step::Line([x + w, y]), Step::Line([x + w, y + h]), Step::Line([x, y + h]), Step::Close]
}

pub fn mapped(steps: &[Step], to: impl Fn([f64; 2]) -> [f64; 2]) -> Shape {
    Rc::new(steps.iter().map(|step| match step {
        Step::Move(p) => Step::Move(to(*p)),
        Step::Line(p) => Step::Line(to(*p)),
        Step::Curve(p) => Step::Curve(p.map(&to)),
        Step::Close => Step::Close,
    }).collect())
}

/// The data of an SVG path, as far as KaTeX uses it.
fn read(text: &str) -> Vec<Step> {
    let (bytes, mut at, mut steps) = (text.as_bytes(), 0, Vec::new());
    let (mut here, mut start, mut pull) = ([0.0; 2], [0.0; 2], [0.0; 2]);
    let mut command = b'M';
    let number = |at: &mut usize| -> Option<f64> {
        while matches!(bytes.get(*at), Some(b' ' | b',' | b'\n' | b'\r' | b'\t')) {
            *at += 1;
        }
        let from = *at;
        if matches!(bytes.get(*at), Some(b'-' | b'+')) {
            *at += 1;
        }
        let mut dot = false;
        while let Some(b) = bytes.get(*at).filter(|b| b.is_ascii_digit() || **b == b'.' && !dot) {
            dot |= *b == b'.';
            *at += 1;
        }
        text[from..*at].parse().ok()
    };
    loop {
        while matches!(bytes.get(at), Some(b' ' | b',' | b'\n' | b'\r' | b'\t')) {
            at += 1;
        }
        let Some(next) = bytes.get(at) else { return steps };
        if next.is_ascii_alphabetic() {
            command = *next;
            at += 1;
        }
        let relative = command.is_ascii_lowercase();
        let base = if relative { here } else { [0.0; 2] };
        let point = |at: &mut usize| Some([base[0] + number(at)?, base[1] + number(at)?]);
        let read = match command.to_ascii_uppercase() {
            b'Z' => {
                steps.push(Step::Close);
                here = start;
                // Nothing but a command can follow.
                if bytes.get(at).is_some_and(|b| !b.is_ascii_alphabetic() && !b.is_ascii_whitespace()) { None } else { Some(here) }
            }
            b'M' => point(&mut at).inspect(|p| {
                steps.push(Step::Move(*p));
                start = *p;
                command = if relative { b'l' } else { b'L' };
            }),
            b'L' => point(&mut at).inspect(|p| steps.push(Step::Line(*p))),
            b'H' => number(&mut at).map(|x| [base[0] + x, here[1]]).inspect(|p| steps.push(Step::Line(*p))),
            b'V' => number(&mut at).map(|y| [here[0], base[1] + y]).inspect(|p| steps.push(Step::Line(*p))),
            b'C' | b'S' => (|| {
                let first = if command.eq_ignore_ascii_case(&b'C') { point(&mut at)? } else { [2.0 * here[0] - pull[0], 2.0 * here[1] - pull[1]] };
                let (second, end) = (point(&mut at)?, point(&mut at)?);
                steps.push(Step::Curve([first, second, end]));
                pull = second;
                Some(end)
            })(),
            _ => None,
        };
        let Some(to) = read else { return steps };
        here = to;
        if !matches!(command.to_ascii_uppercase(), b'C' | b'S') {
            pull = here;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_shape_is_read_to_its_end() {
        for (name, text) in &DATA.paths {
            let steps = shape(name, 3000.0);
            // Each letter that closes a part is met.
            let ends = text.matches(['z', 'Z']).count();
            assert_eq!(steps.iter().filter(|step| matches!(step, Step::Close)).count(), ends, "{name}");
        }
    }

    #[test]
    fn what_grows_is_as_high_as_asked() {
        let low = |h: f64| shape("tall-vert", h).iter().fold(0.0f64, |low, step| match step { Step::Line(p) | Step::Move(p) => low.max(p[1]), _ => low });
        assert_eq!(low(1000.0), 15.0 + 585.0 + 1000.0 + 585.0);
    }
}
