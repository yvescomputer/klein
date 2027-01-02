//! The picture of a page, cut into squares: Hayai replaces textures as a whole, so what changes on a page costs the squares
//! it is in and no more.

use hayai::{ImageSource, Painter, Picture, picture};
use klein_app::SurfaceFrame;

const SIDE: u32 = 256;

#[derive(Default)]
pub struct Tiles {
    width: u32,
    height: u32,
    /// Red, green, blue and alpha, the colours not multiplied by it.
    pixels: Vec<u8>,
    squares: Vec<Option<Picture>>,
}

impl Tiles {
    pub fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn across(&self) -> u32 {
        self.width.div_ceil(SIDE)
    }

    /// Takes the changed part in. False for one that doesn't fit what it says of itself.
    pub fn take(&mut self, frame: &SurfaceFrame) -> bool {
        let [x, y, width, height] = frame.dirty;
        let (Some(right), Some(bottom)) = (x.checked_add(width), y.checked_add(height)) else {
            return false;
        };
        let fits = right <= frame.width && bottom <= frame.height && frame.width.max(frame.height) <= 16_384;
        if !fits || width == 0 || height == 0 || frame.pixels.len() as u64 != u64::from(width) * u64::from(height) * 4 {
            return false;
        }
        if (self.width, self.height) != (frame.width, frame.height) {
            (self.width, self.height) = (frame.width, frame.height);
            self.pixels = vec![0; frame.width as usize * frame.height as usize * 4];
            self.squares = vec![None; (self.across() * self.height.div_ceil(SIDE)) as usize];
        }
        let row = width as usize * 4;
        for (line, from) in frame.pixels.chunks_exact(row).enumerate() {
            let at = ((y as usize + line) * self.width as usize + x as usize) * 4;
            straighten(from, &mut self.pixels[at..at + row]);
        }
        for down in y / SIDE..bottom.div_ceil(SIDE) {
            for along in x / SIDE..right.div_ceil(SIDE) {
                let square = self.cut(along, down);
                let at = (down * self.across() + along) as usize;
                self.squares[at] = square;
            }
        }
        true
    }

    /// Nothing for a square one can't see.
    fn cut(&self, along: u32, down: u32) -> Option<Picture> {
        let (x, y) = (along * SIDE, down * SIDE);
        let (wide, high) = (SIDE.min(self.width - x), SIDE.min(self.height - y));
        let mut pixels = Vec::with_capacity((wide * high * 4) as usize);
        for line in y..y + high {
            let at = (line as usize * self.width as usize + x as usize) * 4;
            pixels.extend_from_slice(&self.pixels[at..at + wide as usize * 4]);
        }
        let seen = pixels.as_chunks::<4>().0.iter().any(|pixel| pixel[3] > 0);
        seen.then(|| picture(ImageSource::rgba(wide, high, pixels)))
    }

    /// Embedded pages can arrive at a different device scale from the host. Map adjacent
    /// tiles by their common edges so the whole frame fills its logical viewport.
    pub fn draw(&self, to: &mut Painter, scale: f32, fit: bool) {
        if self.width == 0 || self.height == 0 {
            return;
        }
        let (sx, sy) = if fit {
            (to.w() / self.width as f32, to.h() / self.height as f32)
        } else {
            (1.0 / scale, 1.0 / scale)
        };
        for (at, square) in self.squares.iter().enumerate() {
            let Some(square) = square else { continue };
            let (along, down) = (at as u32 % self.across(), at as u32 / self.across());
            let (x, y) = (along * SIDE, down * SIDE);
            let (wide, high) = (SIDE.min(self.width - x), SIDE.min(self.height - y));
            let (left, top) = (x as f32 * sx, y as f32 * sy);
            to.picture(square, left, top, (x + wide) as f32 * sx - left, (y + high) as f32 * sy - top, 0.0);
        }
    }

    /// One pixel, for tests.
    #[doc(hidden)]
    pub fn pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        let at = (y as usize * self.width as usize + x as usize) * 4;
        self.pixels.get(at..at + 4)?.try_into().ok()
    }
}

/// From blue, green, red and alpha, multiplied, to what Hayai takes.
fn straighten(from: &[u8], to: &mut [u8]) {
    for (from, to) in from.as_chunks::<4>().0.iter().zip(to.as_chunks_mut::<4>().0) {
        let [blue, green, red, alpha] = [from[0], from[1], from[2], from[3]];
        let whole = |v: u8| match alpha {
            255 => v,
            0 => 0,
            _ => ((u32::from(v) * 255 + u32::from(alpha) / 2) / u32::from(alpha)).min(255) as u8,
        };
        to.copy_from_slice(&[whole(red), whole(green), whole(blue), alpha]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(size: (u32, u32), dirty: [u32; 4], pixel: [u8; 4]) -> SurfaceFrame {
        let pixels = pixel.repeat((dirty[2] * dirty[3]) as usize).into();
        SurfaceFrame { width: size.0, height: size.1, dirty, pixels }
    }

    #[test]
    fn only_the_squares_that_changed_are_new() {
        let mut tiles = Tiles::default();
        assert!(tiles.take(&frame((600, 300), [0, 0, 600, 300], [30, 20, 10, 255])));
        assert_eq!((tiles.squares.len(), tiles.pixel(599, 299)), (6, Some([10, 20, 30, 255])));
        let before = tiles.squares.clone();
        assert!(tiles.take(&frame((600, 300), [250, 10, 10, 5], [0, 0, 128, 128])));
        let same: Vec<bool> = before.iter().zip(&tiles.squares).map(|(a, b)| a == b).collect();
        assert_eq!(same, [false, false, true, true, true, true]);
        assert_eq!(tiles.pixel(250, 10), Some([255, 0, 0, 128]));
        assert_eq!(tiles.pixel(249, 10), Some([10, 20, 30, 255]));
    }

    #[test]
    fn what_cannot_be_right_is_left_out() {
        let mut tiles = Tiles::default();
        assert!(!tiles.take(&frame((10, 10), [5, 0, 6, 1], [0; 4])));
        assert!(!tiles.take(&frame((10, 10), [u32::MAX, 0, 6, 0], [0; 4])));
        let mut short = frame((10, 10), [0, 0, 10, 10], [0; 4]);
        short.pixels = vec![0; 12].into();
        assert!(!tiles.take(&short));
        assert_eq!(tiles.size(), (0, 0));
    }

    #[test]
    fn a_square_without_a_picture_takes_no_texture() {
        let mut tiles = Tiles::default();
        assert!(tiles.take(&frame((300, 10), [0, 0, 300, 10], [0; 4])));
        assert!(tiles.squares.iter().all(Option::is_none));
    }
}
