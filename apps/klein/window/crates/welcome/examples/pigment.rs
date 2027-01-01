//! Holds the pigment against pictures and a recording of Electron's: `pigment <plan.json> <their folder> <mine> [software]`.
//! The plan says what happens when; both run it sixty times a second, with the same chance.

use hayai::testing::Picture;
use klein_welcome::living::*;
use serde_json::Value;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (theirs, mine) = (Path::new(&args[1]), Path::new(&args[2]));
    std::fs::create_dir_all(mine).unwrap();
    let plan: Value = serde_json::from_str(&std::fs::read_to_string(&args[0]).unwrap()).unwrap();
    for part in plan.as_array().unwrap() {
        if part["cues"].is_array() { sound(part, theirs, mine) } else { pictures(part, theirs, mine, args.len() > 3) }
    }
}

/// Theirs, mine, and eight times what is different.
fn beside(theirs: &Picture, mine: &Picture) -> Picture {
    let row = |p: &Picture, y: u32| p.rgba[(y * p.w * 4) as usize..][..(p.w * 4) as usize].to_vec();
    let rgba = (0..mine.h).flat_map(|y| {
        let (a, b) = (row(theirs, y), row(mine, y));
        let apart: Vec<u8> = a.iter().zip(&b).enumerate().map(|(i, (a, b))| if i % 4 == 3 { 255 } else { a.abs_diff(*b).saturating_mul(8) }).collect();
        [a, b, apart].concat()
    });
    Picture { w: mine.w * 3, h: mine.h, rgba: rgba.collect() }
}

fn step(name: &str) -> Step {
    match name {
        "Welcome" => Step::Welcome,
        "Account" => Step::Account,
        "Extras" => Step::Extras,
        _ => Step::Opening,
    }
}

fn pictures(part: &Value, theirs: &Path, mine: &Path, software: bool) {
    let side = |name: &str| part[name].as_u64().unwrap() as u32;
    let size = (side("w"), side("h"));
    let real = (f64::from(size.0), f64::from(size.1));
    let mut scene = Scene::new(part["calm"] == true, Chance(7), |_| ());
    let mut bed = Bed::new(&Tape::klein().segments, size, software).expect("a graphics card");
    let (mut now, mut awake, mut nap) = (1000.0, true, f64::MAX);
    let mut last = vec![];
    for act in part["acts"].as_array().unwrap() {
        let (until, what, with) = (act[0].as_f64().unwrap(), act[1].as_str().unwrap(), &act[2]);
        while now - 1000.0 < until * 1000.0 - 1e-6 {
            now += 1000.0 / 60.0;
            if !awake && now < nap {
                continue;
            }
            let (shot, moving) = scene.draw(1.0 / 60.0, now, real);
            last = bed.draw(&shot).expect("a picture");
            (awake, nap) = (moving, scene.blink_at());
        }
        match what {
            "shot" => {
                let name = format!("{}.png", with.as_str().unwrap());
                let picture = Picture { w: size.0, h: size.1, rgba: last.clone() };
                picture.save(mine.join(&name)).unwrap();
                let Ok(their) = Picture::load(theirs.join(&name)) else { continue };
                let d = picture.difference(&their);
                beside(&their, &picture).save(mine.join(format!("both-{name}"))).unwrap();
                println!("{name:16} max {:3} mean {:.3} visible {:.2} %", d.max, d.mean, d.visible * 100.0);
            }
            "go" => scene.go(step(with.as_str().unwrap())),
            "agents" => scene.agents([true; 6]),
            _ => {
                let at = |i: usize| with[i].as_f64().unwrap();
                scene.point(Some((at(0) / real.0 * 2.0 - 1.0, 1.0 - at(1) / real.1 * 2.0)), true, real);
            }
        }
        awake = true;
    }
}

fn sound(part: &Value, theirs: &Path, mine: &Path) {
    let rate = part["rate"].as_f64().unwrap();
    let name = format!("{}.f32", part["name"].as_str().unwrap());
    let theirs: Vec<f32> = std::fs::read(theirs.join(&name)).unwrap().as_chunks().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
    let mut score = Score::new(rate, false, Chance(7));
    let mut samples = vec![];
    let mut to = |score: &mut Score, seconds: f64| {
        let frames = (seconds * rate / 128.0).round() as usize * 128;
        let from = samples.len();
        samples.resize((frames * 2).max(from), 0.0);
        score.play(&mut samples[from..]);
    };
    for cue in part["cues"].as_array().unwrap() {
        to(&mut score, cue[0].as_f64().unwrap());
        let with = |i: usize| cue[2][i].as_f64().unwrap();
        score.cue(match cue[1].as_str().unwrap() {
            "rise" => Cue::Rise(with(0)),
            "reveal" => Cue::Reveal,
            "land" => Cue::Land,
            "plough" => Cue::Plough(with(0), with(1)),
            _ => Cue::Settle,
        });
    }
    to(&mut score, part["seconds"].as_f64().unwrap());
    std::fs::write(mine.join(&name), samples.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>()).unwrap();
    println!("second   theirs    mine  apart  (dB, and how much of it is the same)");
    let half = rate as usize;
    for (i, (a, b)) in theirs.chunks(half).zip(samples.chunks(half)).enumerate() {
        let sum = |x: &[f32], y: &[f32]| x.iter().zip(y).map(|(x, y)| f64::from(*x) * f64::from(*y)).sum::<f64>();
        let (aa, bb, ab) = (sum(a, a), sum(b, b), sum(a, b));
        let db = |v: f64| 10.0 * (v / a.len() as f64).max(1e-12).log10();
        println!("{:5.1}  {:7.2} {:7.2} {:6.2}   {:.3}", i as f64 / 2.0, db(aa), db(bb), db(bb) - db(aa), ab / (aa * bb).sqrt().max(1e-12));
    }
}
