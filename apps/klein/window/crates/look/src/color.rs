//! `color-mix(in oklab, ..)` as CSS works it out.

use hayai::{Color, rgb};

/// A colour that has not been rounded yet, with straight alpha. Mix in this, and turn it into a `Color` at the end.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Lab {
    pub l: f64,
    pub a: f64,
    pub b: f64,
    pub alpha: f64,
}

fn linear(c: f64) -> f64 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
fn encode(c: f64) -> f64 {
    if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

impl Lab {
    /// `transparent`. Mixed with a colour it takes nothing from it but alpha.
    pub const CLEAR: Lab = Lab { l: 0.0, a: 0.0, b: 0.0, alpha: 0.0 };

    /// From sRGB, 0 to 1.
    pub fn srgb(r: f64, g: f64, b: f64, alpha: f64) -> Lab {
        let [r, g, b] = [r, g, b].map(linear);
        let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
        let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
        let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
        Lab {
            l: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
            alpha,
        }
    }
    /// From a colour as it is written on the web: `0xFF8800`.
    pub fn hex(v: u32) -> Lab {
        rgb(v).into()
    }
    /// Another alpha, 0 to 1.
    pub fn alpha(self, alpha: f64) -> Lab {
        Lab { alpha, ..self }
    }
    /// `color-mix(in oklab, self part, other)`, with `part` from 0 to 1.
    pub fn mix(self, part: f64, other: Lab) -> Lab {
        let alpha = self.alpha * part + other.alpha * (1.0 - part);
        if alpha <= 0.0 {
            return Lab::CLEAR;
        }
        let m = |a: f64, b: f64| (a * self.alpha * part + b * other.alpha * (1.0 - part)) / alpha;
        Lab { l: m(self.l, other.l), a: m(self.a, other.a), b: m(self.b, other.b), alpha }
    }
    /// `color-mix(in oklab, self part, transparent)`.
    pub fn fade(self, part: f64) -> Lab {
        self.mix(part, Lab::CLEAR)
    }
}

impl From<Color> for Lab {
    fn from(c: Color) -> Lab {
        let v = |shift: u32| ((c.0 >> shift) & 0xFF) as f64 / 255.0;
        Lab::srgb(v(0), v(8), v(16), v(24))
    }
}

impl From<Lab> for Color {
    fn from(c: Lab) -> Color {
        let l = (c.l + 0.3963377774 * c.a + 0.2158037573 * c.b).powi(3);
        let m = (c.l - 0.1055613458 * c.a - 0.0638541728 * c.b).powi(3);
        let s = (c.l - 0.0894841775 * c.a - 1.2914855480 * c.b).powi(3);
        let byte = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u32;
        let r = byte(encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s));
        let g = byte(encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s));
        let b = byte(encode(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s));
        Color(r | g << 8 | b << 16 | byte(c.alpha) << 24)
    }
}

/// `color-mix(in oklab, a part, b)`. For a mix of mixes use `Lab`, which does not round in between.
pub fn mix(a: Color, part: f32, b: Color) -> Color {
    Lab::from(a).mix(part as f64, b.into()).into()
}

/// `color-mix(in oklab, c part, transparent)`: the same colour, weaker.
pub fn fade(c: Color, part: f32) -> Color {
    // A gradient that ends in it is mixed by its colour, which would be black.
    if part <= 0.0 {
        return c.a(0.0);
    }
    Lab::from(c).fade(part as f64).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_grey_and_many_colours_survive_the_way_there_and_back() {
        for v in (0..=255).map(|v| v * 0x010101).chain((0..0xFFFFFF).step_by(40_009)) {
            assert_eq!(Color::from(Lab::hex(v)), rgb(v), "{v:06x}");
        }
        assert_eq!(Color::from(Lab::hex(0x123456).fade(0.5)), rgb(0x123456).a(0.5));
    }

    /// What Chromium says these are, from the computed styles of the reference.
    #[test]
    fn mixes_as_chromium_does() {
        let (fg, muted, shade) = (Lab::hex(0xEDEDEE), Lab::hex(0x8F8F95), Lab::hex(0x0B0B0C));
        let (light, grey, paper) = (Lab::hex(0x1B1B1D), Lab::hex(0x6A6A70), Lab::hex(0xFBFBFA));
        for (got, want) in [
            (fg.mix(0.68, muted), [0.85216, 0.00107841, -0.00355966, 1.0]),
            (fg.mix(0.13, shade), [0.25356, 0.000573051, -0.00193247, 1.0]),
            (fg.mix(0.035, shade), [0.177907, 0.000589877, -0.00200588, 1.0]),
            (fg.mix(0.06, shade).fade(0.9), [0.197815, 0.000585449, -0.00198656, 0.9]),
            (fg.fade(0.09), [0.946382, 0.000418961, -0.00126016, 0.09]),
            (light.mix(0.68, grey), [0.320037, 0.00156239, -0.00536334, 1.0]),
            (light.mix(0.11, paper), [0.903671, -0.0001733, 0.000737129, 1.0]),
            (light.mix(0.025, paper), [0.968682, -0.000292476, 0.00115967, 1.0]),
            (light.fade(0.075), [0.222962, 0.00107455, -0.0036871, 0.075]),
            (Lab::hex(0x3462D8).mix(0.80, light), [0.471556, -0.0138318, -0.150772, 1.0]),
            (Lab::hex(0x3462D8).mix(0.88, light), [0.496416, -0.0153224, -0.16548, 1.0]),
            (Lab::hex(0x111112).fade(0.72), [0.178074, 0.000574, -0.00194527, 0.72]),
        ] {
            let got = [got.l, got.a, got.b, got.alpha];
            assert!(got.iter().zip(want).all(|(a, b): (&f64, f64)| (a - b).abs() < 1e-4), "{got:?} {want:?}");
        }
    }
}
