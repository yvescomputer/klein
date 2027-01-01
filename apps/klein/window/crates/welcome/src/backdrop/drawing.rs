//! What `backdrop.tsx` draws on its canvas: the picture or its letters, and then that over the ground of the window.

use klein_wire::{BackdropBlur, BackdropDensity, BackdropRendering, BackdropSetting, BackdropStyle};
use skrifa::{MetadataProvider, outline::DrawSettings, prelude::*};
use std::collections::HashMap;
use zeno::{Command, Mask, Origin, Vector};

use crate::pixels::{Bitmap, in_rows, pixels};

pub type Rgb = [u8; 3];

/// Sparse to dense: how bright a cell is picks how much ink it gets.
const RAMP: &[u8] = b" .,:;-~=+*ox%#@";
/// Keeps pictures sharp on a 4K screen, and what one takes in memory within bounds.
const MAX_SIDE: usize = 4096;
/// On each side, so that the picture sinks into the frame of the window.
const EDGE_FADE: f32 = 0.14;
const BLUR: f32 = 5.0;

fn font_size(density: &BackdropDensity) -> f64 {
    match density {
        BackdropDensity::Fine => 8.0,
        BackdropDensity::Coarse => 15.0,
        _ => 11.0,
    }
}

/// A picture of the library, no larger than it is ever needed.
pub fn read(bytes: &[u8]) -> Option<Bitmap> {
    let full = Bitmap::read(bytes)?;
    let scale = MAX_SIDE as f64 / full.w.max(full.h) as f64;
    if scale >= 1.0 {
        return Some(full);
    }
    let to = |side: usize| ((side as f64 * scale).round() as usize).max(1);
    Some(full.drawn([0.0, 0.0, full.w as f64, full.h as f64], to(full.w), to(full.h)))
}

/// The middle of a picture in the shape of `w` by `h`, as `background-size: cover` shows it.
fn cover(image: &Bitmap, w: f64, h: f64) -> [f64; 4] {
    let (wide, high) = (image.w as f64, image.h as f64);
    let scale = (w / wide).max(h / high);
    let (w, h) = (w / scale, h / scale);
    [(wide - w) / 2.0, (high - h) / 2.0, w, h]
}

/// What the picture comes to in an area of `w` by `h` logical pixels, before it lies on the ground.
pub fn render(image: &Bitmap, (w, h): (u32, u32), look: &BackdropSetting, ink: Rgb, dark: bool, ratio: f32) -> Bitmap {
    let (w, h) = (f64::from(w), f64::from(h));
    let to = |side: f64| ((side * f64::from(ratio)).round() as usize).max(1);
    let (wide, high) = (to(w), to(h));
    let image_itself = look.rendering == BackdropRendering::Image;
    let drawn = if image_itself { image.drawn(cover(image, w, h), wide, high) } else { letters(image, (w, h), (wide, high), look, ink, dark, ratio) };
    if look.blur == BackdropBlur::Full { drawn.blurred(BLUR * ratio, image_itself) } else { drawn }
}

/// Where `share` of the cells are darker.
fn percentile(histogram: &[u32; 256], total: usize, share: f64) -> f32 {
    let target = total as f64 * share;
    let mut seen = 0.0;
    for (value, count) in histogram.iter().enumerate() {
        seen += f64::from(*count);
        if seen >= target {
            return value as f32;
        }
    }
    255.0
}

fn letters(image: &Bitmap, (w, h): (f64, f64), (wide, high): (usize, usize), look: &BackdropSetting, own_ink: Rgb, dark: bool, ratio: f32) -> Bitmap {
    let size = font_size(&look.density);
    let (cell_w, cell_h) = (size * 0.62, size * 1.18);
    let (cols, rows) = ((w / cell_w).ceil().max(1.0) as usize, (h / cell_h).ceil().max(1.0) as usize);
    // One pixel for each cell.
    let cells = image.drawn(cover(image, cols as f64 * cell_w, rows as f64 * cell_h), cols, rows);
    let luma: Vec<f32> = cells.data.chunks_exact(4).map(|p| 0.2126 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.0722 * f32::from(p[2])).collect();
    let mut histogram = [0u32; 256];
    luma.iter().for_each(|value| histogram[(*value as usize).min(255)] += 1);
    // Between the 2nd and the 98th percentile, so that a dim picture still reads.
    let low = percentile(&histogram, luma.len(), 0.02);
    let span = (percentile(&histogram, luma.len(), 0.98) - low).max(1.0);

    let mut out = Bitmap::new(wide, high);
    let mut glyphs = Glyphs::new(size as f32 * ratio);
    let mono = look.style == BackdropStyle::Mono;
    for (at, (luma, cell)) in luma.iter().zip(cells.data.chunks_exact(4)).enumerate() {
        let level = ((luma - low) / span).clamp(0.0, 1.0);
        // Ink follows light on a dark ground, and shadow on a light one.
        let ink = if dark { level } else { 1.0 - level };
        let letter = RAMP[(ink * (RAMP.len() - 1) as f32).round() as usize];
        if letter == b' ' {
            continue;
        }
        let color = if mono {
            own_ink
        } else if dark {
            // Halfway to full brightness, so that the hue survives the dimming.
            let peak = f32::from(cell[0].max(cell[1]).max(cell[2]).max(1));
            let lift = 0.5 + 0.5 * 255.0 / peak;
            [cell[0], cell[1], cell[2]].map(|v| (f32::from(v) * lift) as u8)
        } else {
            [cell[0], cell[1], cell[2]].map(|v| (f32::from(v) * 0.6) as u8)
        };
        let (x, y) = ((at % cols) as f64 * cell_w, (at / cols) as f64 * cell_h);
        glyphs.draw(&mut out, letter, x as f32 * ratio, y as f32 * ratio, color, 0.3 + 0.7 * ink);
    }
    out
}

/// A letter's coverage, and where its first pixel is from the start of its foot.
struct Glyph {
    left: i32,
    top: i32,
    w: usize,
    h: usize,
    cover: Vec<u8>,
}

/// The letters of the ramp, drawn once for each quarter of a pixel they may start at.
struct Glyphs {
    font: FontRef<'static>,
    size: f32,
    ready: HashMap<(u8, u8), Glyph>,
}

/// Moves a letter a part of a pixel to the right.
struct Pen(Vec<Command>, f32);

impl skrifa::outline::OutlinePen for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.push(Command::MoveTo(Vector::new(x + self.1, -y)));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.push(Command::LineTo(Vector::new(x + self.1, -y)));
    }
    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        self.0.push(Command::QuadTo(Vector::new(cx + self.1, -cy), Vector::new(x + self.1, -y)));
    }
    fn curve_to(&mut self, ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32) {
        self.0.push(Command::CurveTo(Vector::new(ax + self.1, -ay), Vector::new(bx + self.1, -by), Vector::new(x + self.1, -y)));
    }
    fn close(&mut self) {
        self.0.push(Command::Close);
    }
}

impl Glyphs {
    fn new(size: f32) -> Glyphs {
        let font = FontRef::new(klein_look::Face::Mono.files()[0]).expect("Klein's own font");
        Glyphs { font, size, ready: HashMap::new() }
    }

    fn glyph(&mut self, letter: u8, quarter: u8) -> &Glyph {
        self.ready.entry((letter, quarter)).or_insert_with(|| {
            let mut pen = Pen(vec![], f32::from(quarter) / 4.0);
            let outline = self.font.charmap().map(char::from(letter)).and_then(|id| self.font.outline_glyphs().get(id));
            if let Some(outline) = outline {
                // A letter that can't be drawn stays empty.
                _ = outline.draw(DrawSettings::unhinted(Size::new(self.size), LocationRef::default()), &mut pen);
            }
            let (cover, place) = Mask::new(&pen.0).origin(Origin::TopLeft).render();
            Glyph { left: place.left, top: place.top, w: place.width as usize, h: place.height as usize, cover }
        })
    }

    /// `x` and `y` are its top left, as of `textBaseline = "top"`.
    fn draw(&mut self, out: &mut Bitmap, letter: u8, x: f32, y: f32, color: Rgb, alpha: f32) {
        // The part of the size above the foot, with the font's ascent of 1 and descent of 0.3.
        let foot = (y + self.size / 1.3).round() as i32;
        let quarters = (x * 4.0).round() as i32;
        let (wide, high) = (out.w as i32, out.h as i32);
        let glyph = self.glyph(letter, quarters.rem_euclid(4) as u8);
        let (left, top) = (quarters.div_euclid(4) + glyph.left, foot + glyph.top);
        for (row, line) in glyph.cover.chunks_exact(glyph.w.max(1)).enumerate() {
            let y = top + row as i32;
            if y < 0 || y >= high {
                continue;
            }
            for (col, cover) in line.iter().enumerate() {
                let x = left + col as i32;
                if *cover == 0 || x < 0 || x >= wide {
                    continue;
                }
                let pixel = &mut out.data[((y * wide + x) * 4) as usize..][..4];
                let alpha = (f32::from(*cover) * alpha + 0.5) as u8;
                // Neighbours hardly touch: where they do, the stronger one stays.
                if alpha > pixel[3] {
                    pixel.copy_from_slice(&[color[0], color[1], color[2], alpha]);
                }
            }
        }
        debug_assert!(glyph.h * glyph.w == glyph.cover.len());
    }
}

/// Lays the drawing on the ground of the window, faded at all four sides. A little noise goes in before the colours are
/// rounded, so that dark, soft ones never show lines.
pub fn composite(source: &Bitmap, (out_w, out_h): (usize, usize), ground: Rgb, strength: f32, dim: f32) -> Bitmap {
    let (w, h) = (source.w.min(out_w).max(1), source.h.min(out_h).max(1));
    let light = (1.0 - dim).clamp(0.0, 1.0);
    let strength = strength.clamp(0.0, 1.0);
    let faded = |at: usize, of: usize| {
        let (near, over) = (at.min(of - 1 - at) as f32, of as f32 * EDGE_FADE);
        if over <= 0.0 || near >= over {
            return 1.0;
        }
        let t = near / over;
        t * t * (3.0 - 2.0 * t)
    };
    let across: Vec<f32> = (0..w).map(|x| faded(x, w)).collect();
    let ground_f = ground.map(f32::from);
    let mut out = Bitmap::new(w, h);
    in_rows(pixels(&mut out.data), w, |y, line| {
        let down = strength * faded(y, h);
        // The same for a row each time: nothing flickers while a slider moves.
        let mut seed = (y as i32 + 1).wrapping_mul(0x9e37_79b1_u32 as i32) ^ 0x85eb_ca6b_u32 as i32;
        if seed == 0 {
            seed = 0x6d2b_79f5;
        }
        let row = &source.data[y * source.w * 4..][..w * 4];
        for ((out, from), across) in line.iter_mut().zip(row.chunks_exact(4)).zip(&across) {
            let alpha = down * across * (f32::from(from[3]) / 255.0);
            if alpha <= 0.0 {
                *out = [ground[0], ground[1], ground[2], 255];
                continue;
            }
            seed ^= seed << 13;
            seed ^= (seed as u32 >> 17) as i32;
            seed ^= seed << 5;
            let noise = seed as u32 as f32 / 4_294_967_296.0;
            let mixed = |i: usize| (ground_f[i] + (f32::from(from[i]) * light - ground_f[i]) * alpha + noise) as u8;
            *out = [mixed(0), mixed(1), mixed(2), 255];
        }
    });
    out
}

/// A small JPEG of a picture of the library, big enough for a tile of 3 to 2 on a screen of twice the pixels, and the
/// picture's size: for those the service can't read. `None` when it isn't a picture.
pub fn thumbnail(bytes: &[u8]) -> Option<(Vec<u8>, String)> {
    let image = Bitmap::read(bytes)?;
    let scale = (450.0 / image.w as f64).max(300.0 / image.h as f64).min(1.0);
    let to = |side: usize| ((side as f64 * scale).round() as usize).max(1);
    let mut small = image.drawn([0.0, 0.0, image.w as f64, image.h as f64], to(image.w), to(image.h));
    // A JPEG has no alpha: what can be seen through is black in Chromium's.
    for pixel in pixels(&mut small.data) {
        let alpha = u32::from(pixel[3]);
        for value in &mut pixel[..3] {
            *value = ((u32::from(*value) * alpha + 127) / 255) as u8;
        }
    }
    let mut jpeg = vec![];
    jpeg_encoder::Encoder::new(&mut jpeg, 80)
        .encode(&small.data, u16::try_from(small.w).ok()?, u16::try_from(small.h).ok()?, jpeg_encoder::ColorType::Rgba)
        .ok()?;
    Some((jpeg, format!("{}x{}", image.w, image.h)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(w: usize, h: usize, pixel: impl Fn(usize, usize) -> [u8; 4]) -> Bitmap {
        let data = (0..w * h).flat_map(|at| pixel(at % w, at / w)).collect();
        Bitmap { w, h, data }
    }
    fn at(of: &Bitmap, x: usize, y: usize) -> [u8; 4] {
        of.data[(y * of.w + x) * 4..][..4].try_into().unwrap()
    }
    fn look(rendering: BackdropRendering, style: BackdropStyle, blur: BackdropBlur) -> BackdropSetting {
        BackdropSetting { rendering, style, blur, density: BackdropDensity::Medium, ..Default::default() }
    }

    #[test]
    fn fades_into_the_ground_without_lines_standing_out() {
        let (w, h) = (400, 160);
        let out = composite(&of(w, h, |_, _| [16, 14, 28, 255]), (w, h), [30, 30, 46], 0.35, 0.5);
        for (x, y) in [(0, 80), (w - 1, 80), (200, 0), (200, h - 1)] {
            assert_eq!(at(&out, x, y), [30, 30, 46, 255]);
        }
        let step = (1..70).map(|x| {
            let all: i32 = (40..120).map(|y| i32::from(at(&out, x, y)[0]) - i32::from(at(&out, x - 1, y)[0])).sum();
            (all as f32 / 80.0).abs()
        });
        let most = step.fold(0.0, f32::max);
        assert!(most < 0.35, "{most}");
    }

    #[test]
    fn a_narrower_view_moves_nothing_and_gaps_show_the_ground() {
        let source = of(200, 100, |x, y| [if x < 60 { 200 } else { 40 }, 80, 120, if (x, y) == (50, 50) { 0 } else { 255 }]);
        let out = composite(&source, (120, 100), [20, 20, 30], 1.0, 0.0);
        assert_eq!(at(&out, 50, 50)[..3], [20, 20, 30]);
        assert_eq!(at(&out, 119, 50)[..3], [20, 20, 30]);
        assert!(at(&out, 59, 50)[0] > 180);
        assert!(at(&out, 60, 50)[0] < 60);
    }

    #[test]
    fn a_picture_covers_the_whole_area() {
        let image = of(300, 100, |x, _| if (100..200).contains(&x) { [255, 0, 0, 255] } else { [0, 0, 255, 255] });
        let out = render(&image, (50, 50), &look(BackdropRendering::Image, BackdropStyle::Color, BackdropBlur::Content), [0; 3], true, 2.0);
        assert_eq!((out.w, out.h), (100, 100));
        assert_eq!(at(&out, 2, 50), [255, 0, 0, 255]);
        assert_eq!(at(&out, 97, 50), [255, 0, 0, 255]);
    }

    #[test]
    fn letters_take_their_ink_from_the_light() {
        let image = of(200, 100, |x, _| if x < 100 { [0, 0, 0, 255] } else { [90, 30, 30, 255] });
        let ascii = |style, dark| render(&image, (200, 100), &look(BackdropRendering::Ascii, style, BackdropBlur::Content), [1, 2, 3], dark, 1.0);
        let inked = |of: &Bitmap, from: usize| (0..of.h).flat_map(|y| (from..from + 80).map(move |x| (x, y))).filter(|(x, y)| at(of, *x, *y)[3] > 0).count();
        let dark = ascii(BackdropStyle::Mono, true);
        assert_eq!(inked(&dark, 0), 0);
        assert!(inked(&dark, 110) > 500);
        let inky = dark.data.chunks_exact(4).find(|p| p[3] > 0).unwrap();
        assert_eq!(inky[..3], [1, 2, 3]);
        let light = ascii(BackdropStyle::Mono, false);
        assert!(inked(&light, 0) > 500);
        // In the picture's own colours, lifted halfway to full.
        let own = ascii(BackdropStyle::Color, true);
        let inky = own.data.chunks_exact(4).filter(|p| p[3] > 0).max_by_key(|p| p[0]).unwrap();
        assert_eq!(inky[0], (90.0 * (0.5 + 0.5 * 255.0 / 90.0)) as u8);
    }

    #[test]
    fn a_thumbnail_covers_a_tile_and_tells_the_size() {
        let (jpeg, size) = thumbnail(&of(1200, 600, |_, _| [10, 200, 90, 255]).to_png().unwrap()).unwrap();
        assert_eq!(size, "1200x600");
        assert_eq!(jpeg[..2], [0xFF, 0xD8]);
        let small = Bitmap::read(&jpeg).unwrap();
        assert_eq!((small.w, small.h), (600, 300));
        assert!(at(&small, 300, 150)[1].abs_diff(200) < 6);
        assert!(thumbnail(b"no picture").is_none());
    }
}
