# Klein marketing

![Klein. A home for your coding agents.](social/klein.jpg)

[Download the press kit](press-kit/klein.zip) · [Read the brand guide](brand/README.md) · [Browse the landing page source](site/)

| Asset | Format | Use |
| --- | --- | --- |
| [Folder illustration](art/hero.webp) | 1774 × 887 WebP | Wide banners. Keep text in the left third and both eyes in view. |
| [Keyboard illustration](art/keycap.webp) | 1254 × 1254 WebP | Square posts, close crops and keyboard shortcut features. |
| [Social preview](social/klein.jpg) | 1200 × 630 JPEG | Link unfurls and a closing frame for video. The headline is part of the artwork. |
| [Meet Klein](video/klein.mp4) | 1920 × 1080 MP4 | Silent 14-second animated teaser with [text alternative](video/transcript.md). Drawn by [`video/source`](video/source/): edit `film.html`, then run `node marketing/video/source/render.mjs`. |
| [Official marks](brand/) | SVG and PNG | Product bylines, directories and avatars. |

[Press copy and alternative text](press-kit/README.md) accompany the artwork. When the illustration is purely decorative and the headline is already on the page, give the image an empty alt attribute.

## Production notes

The campaign uses three art directions created with the built-in image generator. The first two reference [the desktop icon](../apps/klein/build/icon.png).

1. Place the blue resin mascot among folded ivory and pale blue project folders, lit by a soft window from the upper left. Leave the left side open for a headline.
2. Turn the mark into a blue keycap on a diagonal grid of blank ivory keys, with a macro view of the plastic texture.
3. Set “Klein” and “A home for your coding agents.” in the open space of the folder illustration for social previews.

Run `./marketing/press-kit/build.sh` from the repository root after changing assets or press copy. It uses `zip` and `unzip` to package and verify the public files. Refresh corresponding copies in `marketing/site/` before deploying. Publish only the site directory.

The [launch draft and demo brief](launches/1.0/README.md) are for release preparation. They are excluded from the archive.

## Landing page

The page is one tray of ultramarine pigment, after Yves Klein. Klein ploughs its own name, hops up to dot the i, then runs a single thread through all six agent logos and the rest of the page. Everything is drawn live in WebGL 2 without libraries or a build step.

| File | What it does |
| --- | --- |
| [`site/downloads.js`](site/downloads.js) | Looks up the latest stable release and published `-next.N` nightly on GitHub when the download picker opens. Only uploaded installers appear. |
| [`site/klein.js`](site/klein.js) | Scroll positions, cameras, pointer, Undo, the chat, and the screenshot laid flat in the tray |
| [`site/pigment/thread.js`](site/pigment/thread.js) | The lettering and the route, as hand-placed points on one tape |
| [`site/pigment/shaders.js`](site/pigment/shaders.js) | Ground relief, shadows, grains, fingerprints and the resin tile |
| [`site/pigment/bed.js`](site/pigment/bed.js) | WebGL plumbing and camera projection |
| [`site/pigment/marks.js`](site/pigment/marks.js) | Third-party logos as SVG paths. Agent marks come from LobeHub (MIT), the others from Simple Icons (CC0). |

- Serve the folder over HTTP to work on it (`python3 -m http.server -d marketing/site`). Modules don’t load from `file://`.
- Detail drops automatically when frames take too long, and drawing stops when nothing moves.
- With reduced motion the camera cuts between scenes instead of flying. Without WebGL 2, the `assets/still-*.webp` photographs of the same scenes take over. Retake them if a scene changes.
- [`assets/desktop.webp`](site/assets/desktop.webp) comes from the real Klein app in an isolated Electron session with a fictional calendar project. Use only synthetic examples when updating it.
- All text uses Outremer, Klein's own typeface, made in `apps/klein/font` and only for Klein (`assets/outremer-LICENSE.txt`). After `make.sh`, copy `outremer-latin.woff2` and `outremer-mono-latin.woff2` from its `files` to `assets/outremer.woff2` and `assets/outremer-mono.woff2`.

### Landing page analytics

[Tilly](https://tilly.samihindi.com/sites/9c0e0938ac2e6e0dfa55691a) counts page views and outbound links automatically. The tracker skips localhost and automated browsers. Keep the script and event URLs in sync in both `_headers` and `vercel.json`.

- `download_main` and `download_nightly` count clicks on the corresponding download links, including links that open GitHub directly.
- `installer_click` records the selected channel, platform, variant and version. It measures clicks, not completed transfers or installations.
- `github`, `press_kit` and `contact` count the corresponding footer links.

## License

Everything in this folder is excluded from Klein's MIT license, apart from the third-party logos, which keep their own terms. See [LICENSE](../LICENSE).
