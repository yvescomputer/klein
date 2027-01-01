//! Pictures as pixels: read, made smaller or larger, and blurred. For what is drawn from a picture, where Hayai's own
//! `image` shows it as it is.

use std::{io::Cursor, ops::Range};

/// Colours not multiplied by alpha: red, green, blue and alpha.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Bitmap {
    pub w: usize,
    pub h: usize,
    pub data: Vec<u8>,
}

/// No picture needs more, and a small file can claim to be huge.
const MOST_PIXELS: u64 = 200_000_000;

impl Bitmap {
    pub fn new(w: usize, h: usize) -> Bitmap {
        Bitmap { w, h, data: vec![0; w * h * 4] }
    }

    /// A PNG, JPEG or WebP.
    pub fn read(bytes: &[u8]) -> Option<Bitmap> {
        if bytes.starts_with(b"\x89PNG") {
            read_png(bytes)
        } else if bytes.starts_with(&[0xFF, 0xD8]) {
            read_jpeg(bytes)
        } else if bytes.starts_with(b"RIFF") {
            read_webp(bytes)
        } else {
            None
        }
    }

    pub fn to_png(&self) -> Option<Vec<u8>> {
        let mut out = vec![];
        let mut all = png::Encoder::new(&mut out, self.w as u32, self.h as u32);
        all.set_color(png::ColorType::Rgba);
        all.set_depth(png::BitDepth::Eight);
        all.write_header().ok()?.write_image_data(&self.data).ok()?;
        Some(out)
    }

    /// The part at `x` and `y`, in `w` by `h` of its pixels, drawn in `to_w` by `to_h`.
    pub fn drawn(&self, [x, y, w, h]: [f64; 4], to_w: usize, to_h: usize) -> Bitmap {
        if [x, y] == [0.0, 0.0] && (w, h) == (to_w as f64, to_h as f64) && (to_w, to_h) == (self.w, self.h) {
            return self.clone();
        }
        // Smaller, Chromium takes the nearest of the copies that are halved again and again, and what lies between its pixels.
        let step = (w / to_w as f64).min(h / to_h as f64);
        let halvings = if step > 1.0 { level(step) } else { 0 };
        if halvings > 0 {
            let mut small = self.halved();
            for _ in 1..halvings {
                small = small.halved();
            }
            let (by_x, by_y) = (small.w as f64 / self.w as f64, small.h as f64 / self.h as f64);
            return small.sampled([x * by_x, y * by_y, w * by_x, h * by_y], to_w, to_h, step > 1.0);
        }
        self.sampled([x, y, w, h], to_w, to_h, step > 1.0)
    }

    fn sampled(&self, [x, y, w, h]: [f64; 4], to_w: usize, to_h: usize, smaller: bool) -> Bitmap {
        let (across, down) = (reach(x, w, self.w, to_w, smaller), reach(y, h, self.h, to_h, smaller));
        // Only the rows that are looked at.
        let first = down.iter().map(|r| r.from).min().unwrap_or(0);
        let last = down.iter().map(|r| r.from + r.parts.len()).max().unwrap_or(0);
        let mut middle = vec![[0f32; 4]; to_w * (last - first)];
        in_rows(&mut middle, to_w, |row, line| {
            let source = &self.data[(row + first) * self.w * 4..][..self.w * 4];
            for (out, reach) in line.iter_mut().zip(&across) {
                let mut sum = [0f32; 4];
                for (part, pixel) in reach.parts.iter().zip(source[reach.from * 4..].chunks_exact(4)) {
                    let alpha = f32::from(pixel[3]) / 255.0;
                    for (sum, value) in sum.iter_mut().zip(pixel.iter().take(3)) {
                        *sum += part * f32::from(*value) * alpha;
                    }
                    sum[3] += part * f32::from(pixel[3]);
                }
                *out = sum;
            }
        });
        let mut out = Bitmap::new(to_w, to_h);
        in_rows(pixels(&mut out.data), to_w, |row, line| {
            let reach = &down[row];
            for (at, out) in line.iter_mut().enumerate() {
                let mut sum = [0f32; 4];
                for (step, part) in reach.parts.iter().enumerate() {
                    let pixel = middle[(reach.from - first + step) * to_w + at];
                    for (sum, value) in sum.iter_mut().zip(pixel) {
                        *sum += part * value;
                    }
                }
                *out = unmultiplied(sum);
            }
        });
        out
    }

    /// Half as wide and high.
    fn halved(&self) -> Bitmap {
        let (w, h) = ((self.w / 2).max(1), (self.h / 2).max(1));
        // An odd side has three pixels in each of the new ones, which share the outer two.
        let parts = |side: usize| match side {
            1 => &[1.0f32][..],
            side if side % 2 == 1 => &[0.25, 0.5, 0.25],
            _ => &[0.5, 0.5],
        };
        let (across, down) = (parts(self.w), parts(self.h));
        let mut out = Bitmap::new(w, h);
        in_rows(pixels(&mut out.data), w, |y, line| {
            for (x, out) in line.iter_mut().enumerate() {
                let mut sum = [0f32; 4];
                for (row, by) in down.iter().enumerate() {
                    for (col, part) in across.iter().enumerate() {
                        let pixel = multiplied(&self.data[((y * 2 + row) * self.w + x * 2 + col) * 4..][..4]);
                        for (sum, value) in sum.iter_mut().zip(pixel) {
                            *sum += part * by * value;
                        }
                    }
                }
                *out = unmultiplied(sum);
            }
        });
        out
    }

    /// A Gaussian blur, as of CSS. Past its edges the picture either goes on as it ends, or there is nothing.
    pub fn blurred(&self, sigma: f32, goes_on: bool) -> Bitmap {
        if sigma <= 0.0 || self.w == 0 || self.h == 0 {
            return self.clone();
        }
        let reach = (sigma * 3.0).ceil() as usize;
        let mut parts: Vec<f32> = (0..=2 * reach).map(|i| (-(i as f32 - reach as f32).powi(2) / (2.0 * sigma * sigma)).exp()).collect();
        let sum: f32 = parts.iter().sum();
        parts.iter_mut().for_each(|part| *part /= sum);
        let (w, h) = (self.w, self.h);
        let mut middle = vec![[0f32; 4]; w * h];
        in_rows(&mut middle, w, |row, line| {
            let source: Vec<[f32; 4]> = self.data[row * w * 4..][..w * 4].chunks_exact(4).map(multiplied).collect();
            let edge = |pixel: [f32; 4]| if goes_on { pixel } else { [0.0; 4] };
            let wide: Vec<[f32; 4]> = std::iter::repeat_n(edge(source[0]), reach)
                .chain(source.iter().copied())
                .chain(std::iter::repeat_n(edge(source[w - 1]), reach))
                .collect();
            for (at, out) in line.iter_mut().enumerate() {
                let mut sum = [0f32; 4];
                for (part, pixel) in parts.iter().zip(&wide[at..]) {
                    for (sum, value) in sum.iter_mut().zip(pixel) {
                        *sum += part * value;
                    }
                }
                *out = sum;
            }
        });
        let mut out = Bitmap::new(w, h);
        in_rows(pixels(&mut out.data), w, |row, line| {
            let mut sums = vec![[0f32; 4]; w];
            for (step, part) in parts.iter().enumerate() {
                let y = (row + step) as isize - reach as isize;
                if !goes_on && (y < 0 || y >= h as isize) {
                    continue;
                }
                let y = y.clamp(0, h as isize - 1) as usize;
                for (sum, pixel) in sums.iter_mut().zip(&middle[y * w..][..w]) {
                    for (sum, value) in sum.iter_mut().zip(pixel) {
                        *sum += part * value;
                    }
                }
            }
            for (out, sum) in line.iter_mut().zip(sums) {
                *out = unmultiplied(sum);
            }
        });
        out
    }
}

fn multiplied(pixel: &[u8]) -> [f32; 4] {
    let alpha = f32::from(pixel[3]) / 255.0;
    [f32::from(pixel[0]) * alpha, f32::from(pixel[1]) * alpha, f32::from(pixel[2]) * alpha, f32::from(pixel[3])]
}

fn unmultiplied(sum: [f32; 4]) -> [u8; 4] {
    let by = if sum[3] > 0.0 { 255.0 / sum[3] } else { 0.0 };
    // A cast stops at 0 and 255.
    [(sum[0] * by + 0.5) as u8, (sum[1] * by + 0.5) as u8, (sum[2] * by + 0.5) as u8, (sum[3] + 0.5) as u8]
}

/// Which pixels one of the new ones is made of, and how much of each.
struct Reach {
    from: usize,
    parts: Vec<f32>,
}

/// How often a picture drawn with every `step`th of its pixels is halved first.
fn level(step: f64) -> u32 {
    step.log2().round() as u32
}

fn reach(from: f64, long: f64, have: usize, to: usize, smaller: bool) -> Vec<Reach> {
    let step = long / to as f64;
    let wide = if smaller { 1.0 } else { 2.0 };
    (0..to)
        .map(|at| {
            let center = from + (at as f64 + 0.5) * step;
            let first = (center - wide - 0.5).ceil();
            let last = (center + wide - 0.5).floor();
            let mut parts = vec![0f32; 0];
            let start = first.clamp(0.0, have as f64 - 1.0) as usize;
            let mut pixel = first;
            while pixel <= last {
                let away = (pixel + 0.5 - center).abs();
                let part = if smaller { (1.0 - away).max(0.0) } else { mitchell(away) } as f32;
                let to = pixel.clamp(0.0, have as f64 - 1.0) as usize - start;
                if parts.len() <= to {
                    parts.resize(to + 1, 0.0);
                }
                parts[to] += part;
                pixel += 1.0;
            }
            let sum: f32 = parts.iter().sum();
            parts.iter_mut().for_each(|part| *part /= sum);
            Reach { from: start, parts }
        })
        .collect()
}

/// The curve Chromium enlarges pictures with.
fn mitchell(x: f64) -> f64 {
    if x < 1.0 {
        ((7.0 * x - 12.0) * x * x + 16.0 / 3.0) / 6.0
    } else if x < 2.0 {
        (((-7.0 / 3.0 * x + 12.0) * x - 20.0) * x + 32.0 / 3.0) / 6.0
    } else {
        0.0
    }
}

pub(crate) fn pixels(data: &mut [u8]) -> &mut [[u8; 4]] {
    data.as_chunks_mut().0
}

/// Works on all rows, on as many threads as there are.
pub(crate) fn in_rows<T: Send>(all: &mut [T], wide: usize, work: impl Fn(usize, &mut [T]) + Sync) {
    let wide = wide.max(1);
    let rows = all.len() / wide;
    let threads = if all.len() < 20_000 { 1 } else { std::thread::available_parallelism().map_or(1, |n| n.get()).min(16) };
    let each = rows.div_ceil(threads).max(1);
    let run = |range: Range<usize>, some: &mut [T]| {
        for (row, line) in range.zip(some.chunks_exact_mut(wide)) {
            work(row, line);
        }
    };
    if threads == 1 {
        return run(0..rows, all);
    }
    std::thread::scope(|scope| {
        for (part, some) in all.chunks_mut(each * wide).enumerate() {
            scope.spawn(move || run(part * each..(part + 1) * each, some));
        }
    });
}

fn of_a_sane_size(w: u32, h: u32) -> Option<()> {
    (w > 0 && h > 0 && u64::from(w) * u64::from(h) <= MOST_PIXELS).then_some(())
}

fn read_png(bytes: &[u8]) -> Option<Bitmap> {
    let mut reader = png::Decoder::new(Cursor::new(bytes));
    reader.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = reader.read_info().ok()?;
    of_a_sane_size(reader.info().width, reader.info().height)?;
    let mut data = vec![0; reader.output_buffer_size()?];
    let frame = reader.next_frame(&mut data).ok()?;
    data.truncate(frame.buffer_size());
    let data = match frame.color_type {
        png::ColorType::Rgba => data,
        png::ColorType::GrayscaleAlpha => data.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        _ => return None,
    };
    Some(Bitmap { w: frame.width as usize, h: frame.height as usize, data })
}

fn read_webp(bytes: &[u8]) -> Option<Bitmap> {
    let mut reader = image_webp::WebPDecoder::new(Cursor::new(bytes)).ok()?;
    let (w, h) = reader.dimensions();
    of_a_sane_size(w, h)?;
    let mut data = vec![0; reader.output_buffer_size()?];
    reader.read_image(&mut data).ok()?;
    if !reader.has_alpha() {
        data = data.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect();
    }
    Some(Bitmap { w: w as usize, h: h as usize, data })
}

fn read_jpeg(bytes: &[u8]) -> Option<Bitmap> {
    use zune_jpeg::zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions};
    let options = DecoderOptions::default()
        .jpeg_set_out_colorspace(ColorSpace::RGBA)
        .set_max_width(65_535)
        .set_max_height(65_535);
    let mut reader = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    reader.decode_headers().ok()?;
    let info = reader.info()?;
    let (w, h) = (usize::from(info.width), usize::from(info.height));
    of_a_sane_size(w as u32, h as u32)?;
    let turned = reader.exif().map_or(1, |exif| orientation(exif));
    let data = reader.decode().ok()?;
    let data = if data.len() == w * h * 3 { data.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect() } else { data };
    (data.len() == w * h * 4).then(|| upright(Bitmap { w, h, data }, turned))
}

/// How a camera was held, from Exif data: 1 to 8, where 1 is upright.
fn orientation(tiff: &[u8]) -> u16 {
    let little = tiff.starts_with(b"II");
    let short = |at: usize| {
        let bytes: [u8; 2] = tiff.get(at..at + 2)?.try_into().ok()?;
        Some(if little { u16::from_le_bytes(bytes) } else { u16::from_be_bytes(bytes) })
    };
    let long = |at: usize| {
        let bytes: [u8; 4] = tiff.get(at..at + 4)?.try_into().ok()?;
        Some(if little { u32::from_le_bytes(bytes) } else { u32::from_be_bytes(bytes) } as usize)
    };
    let find = || {
        let list = long(4)?;
        (0..usize::from(short(list)?)).find_map(|i| {
            let entry = list + 2 + i * 12;
            (short(entry)? == 0x0112).then(|| short(entry + 8))?
        })
    };
    find().filter(|turned| (1..=8).contains(turned)).unwrap_or(1)
}

fn upright(from: Bitmap, turned: u16) -> Bitmap {
    if turned <= 1 {
        return from;
    }
    let (w, h) = if turned >= 5 { (from.h, from.w) } else { (from.w, from.h) };
    let mut out = Bitmap::new(w, h);
    for (y, line) in pixels(&mut out.data).chunks_exact_mut(w).enumerate() {
        for (x, pixel) in line.iter_mut().enumerate() {
            let (right, down) = (w - 1 - x, h - 1 - y);
            let (from_x, from_y) = match turned {
                2 => (right, y),
                3 => (right, down),
                4 => (x, down),
                5 => (y, x),
                6 => (y, right),
                7 => (down, right),
                _ => (down, x),
            };
            pixel.copy_from_slice(&from.data[(from_y * from.w + from_x) * 4..][..4]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(w: usize, h: usize, pixel: impl Fn(usize, usize) -> [u8; 4]) -> Bitmap {
        let data = (0..w * h).flat_map(|at| pixel(at % w, at / w)).collect();
        Bitmap { w, h, data }
    }

    #[test]
    fn what_is_written_is_read_again() {
        let picture = of(7, 5, |x, y| [x as u8 * 30, y as u8 * 50, 7, 255 - x as u8]);
        assert_eq!(Bitmap::read(&picture.to_png().unwrap()), Some(picture));
        assert_eq!(Bitmap::read(b"not a picture"), None);
        assert_eq!(Bitmap::read(b"\x89PNG\r\n\x1a\nbroken"), None);
    }

    #[test]
    fn one_colour_stays_that_colour_at_any_size() {
        let picture = of(40, 30, |_, _| [200, 100, 50, 255]);
        for (w, h) in [(13, 9), (80, 61), (40, 30)] {
            let other = picture.drawn([3.0, 2.0, 30.0, 20.0], w, h);
            assert!(other.data.chunks_exact(4).all(|p| p == [200, 100, 50, 255]), "{w} x {h}");
        }
        assert_eq!(picture.blurred(4.0, true), picture);
    }

    #[test]
    fn an_edge_of_nothing_takes_from_alpha_and_not_from_the_colour() {
        let picture = of(40, 40, |_, _| [200, 100, 50, 255]).blurred(3.0, false);
        let corner = &picture.data[..4];
        assert!((75..90).contains(&corner[3]), "{corner:?}");
        assert!(corner[0].abs_diff(200) <= 2 && corner[2].abs_diff(50) <= 2, "{corner:?}");
    }

    #[test]
    fn a_photo_taken_sideways_stands_up() {
        let picture = of(3, 2, |x, y| [x as u8, y as u8, 0, 255]);
        let turned = upright(picture.clone(), 6);
        assert_eq!((turned.w, turned.h), (2, 3));
        // Its top left is the bottom left of what the camera saw.
        assert_eq!(turned.data[..2], [0, 1]);
        assert_eq!(upright(picture.clone(), 1), picture);
    }
}
