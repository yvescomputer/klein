---
name: klein-report
description: Create a standalone HTML report, audit or review for Klein’s Document panel using the active theme.
---

# HTML reports in Klein

Start with [the report template](assets/report.html) in this skill’s directory. Copy it to the requested output location or the chat folder. Edit the copy and give it a descriptive filename.

- Lead with the main finding and its implications. Adapt or remove the example sections, badges and table to fit the report. Replace all sample text, including the page title.
- For a review, link summary rows to section IDs. Pair each finding with evidence and a suggested fix. Use `<details>` for longer reproduction steps and `<figure>` with alt text and a caption for screenshots.
- Keep the template’s CSS variables. Klein supplies live colors and fonts through the frame. Use `--foreground`, `--background`, `--muted-foreground`, `--border` and `--viz-series-1` (the active accent) with browser fallbacks. Check the layout at a narrow panel width.
- Keep the file self-contained and within 32 MB. Inline CSS and scripts work in the sandbox. Embed images as data URLs or inline SVG because the panel cannot load neighboring files. Compress large screenshots while preserving readable text.
- Check that images load and internal links resolve. Link the saved file in your reply, for example `[View the full report](./review.html)`. A local HTML link opens beside the chat.
