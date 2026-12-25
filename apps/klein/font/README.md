# Outremer

> **Only for Klein.** You can read the source here, but the font may only be used in Klein's own surfaces.
> It is not an open source font. See [LICENSE.md](LICENSE.md).

Klein's typeface: text and mono, upright and italic, weights 100 to 900. Every letter, its spacing and its
kerning are drawn for Klein. No other font's outlines are in it.

A calm Swiss grotesque for reading all day, in the spirit of Söhne and Geist: round bodies, strokes that wrap round
to level ends, plain straight stems.

- **Eyes.** Every dot over a letter (`i j ä ö ü`) is an eye of Klein's mark: upright, with round ends. At the
  baseline (`. : ! ?`) it is stouter. The mono's `0` has one in the middle.
- **Feet.** `a l t` stand on a short flat foot, so `l`, `I` and `1` stay apart.
- The italic is drawn with the same pen on a slant, so strokes keep their width.

## How it is made

A letter is a list of pen strokes: points on a middle line, each with a direction and a width, given for Thin,
Regular and Black.

| File | What it does |
| --- | --- |
| `pen.py` | Turns strokes into outlines |
| `letters.py` | The drawings |
| `build.py` | Spacing, accents, kerning and features; builds the variable fonts |
| `characters.txt` | The characters in each web file |
| `pack.py` | Cuts the web files |
| `files/` | The result: `.woff2` for the desktop app, the extension and the website, `.ttf` for the iPhone app |

`./make.sh` runs all of it and needs [uv](https://docs.astral.sh/uv/). The build stops if a shape turns inside out
between two weights or a character is missing.

Keep the gap under the dot of `i` (`gap` in `letters.py`). Smaller, and `i` closes up into an `l` at 14 px on ordinary screens.
