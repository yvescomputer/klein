# Klein's icons

One idea runs through the set: what is in front is sharp, what is behind it is quiet. Each drawing
in `index.ts` is up to six paths on a 24 grid.

- `tint`: the body, filled at 16%.
- `quiet`: a line further back, at 55%. Use it for the part you would notice second.
- `fine`, `rich`: quiet detail that only appears from 14px and from 18px.
- `line`: the thing itself. It has to read on its own at 12px.
- `dot`: solid points, such as lights, eyes and full stops.

Rules for a new one:

- Fill the box from about 2.6 to 21.4, and keep lines at least 4 units apart, or they close up at 14px.
- Use `box()` for anything rectangular. Its corners ease into the sides like Klein's tile.
- Arrowheads curve inwards and end in a rounded tip. Copy one from an existing arrow.
- Everything is `currentColor`. The line keeps its pixel width at any size, so never scale a stroke.
- Import from `icons/index.js`. For markup outside React, use `iconMarkup(Icon, size)`.
