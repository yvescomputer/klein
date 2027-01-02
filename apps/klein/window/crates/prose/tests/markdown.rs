//! Klein's tests of markdown.ts (markdown.test.ts) and of what it does while a reply streams (renderer-markdown-perf.test.ts).

use klein_prose::*;
use std::time::{Duration, Instant};

fn render(text: &str) -> String {
    markdown_blocks(text, false, None).concat()
}
fn streamed(text: &str, cache: &mut BlockCache) -> Vec<Html> {
    markdown_blocks(text, true, Some(cache))
}
/// What a reply ends as after it streamed, and what it is when it comes whole.
fn same_as_fresh(text: &str, cache: &mut BlockCache) {
    assert_eq!(markdown_blocks(text, false, Some(cache)), markdown_blocks(text, false, None));
}
/// A build without optimizations, next to others, takes longer.
fn soon(started: Instant, millis: u64) {
    let (took, most) = (started.elapsed(), Duration::from_millis(millis * if cfg!(debug_assertions) { 4 } else { 1 }));
    assert!(took < most, "{took:?}, more than {most:?}");
}

#[test]
fn raw_html_is_shown_and_never_run() {
    let html = render("Here:\n\n<style>.thread-inner{display:none}</style>\n\nand <button class=\"send\">x</button>");
    assert!(!html.contains("<style") && !html.contains("<button"));
    assert!(html.contains("&lt;style&gt;.thread-inner{display:none}&lt;/style&gt;"));
    assert!(html.contains("&lt;button class=&quot;send&quot;&gt;x&lt;/button&gt;"));
    assert_eq!(tame_html("a<br/>b <kbd class=\"x\">K</kbd> <details open><summary>s</summary></details>"), "a<br>b <kbd>K</kbd> <details><summary>s</summary></details>");
    assert!(render("| a |\n| - |\n| x<br>y |").contains("<td>x<br>y</td>"));
    assert_eq!(tame_html("<!-- note -->x"), "x");
    assert_eq!(
        render("<div class=\"x\">\n  <span>a</span>\n</div>"),
        "<p class=\"markdown-raw\">&lt;div class=&quot;x&quot;&gt;\n  &lt;span&gt;a&lt;/span&gt;\n&lt;/div&gt;</p>\n"
    );
    assert_eq!(render("One.\n\n<!-- note -->\n\nTwo."), "<p>One.</p>\n<p>Two.</p>\n");
}

#[test]
fn details_and_what_is_in_them_are_one_block() {
    let blocks = markdown_blocks("Intro.\n\n<details>\n<summary>Log</summary>\n\nbody **x**\n\n</details>\n\nAfter.", false, None);
    let blocks: Vec<&str> = blocks.iter().map(|html| &**html).collect();
    assert_eq!(blocks, ["<p>Intro.</p>\n", "<details>\n<summary>Log</summary>\n\n<p>body <strong>x</strong></p>\n</details>\n\n", "<p>After.</p>\n"]);
}

#[test]
fn links_and_images() {
    assert!(render("[spawn.ts:14](/repo/src/spawn.ts#L14)").contains("title=\"/repo/src/spawn.ts:14\""));
    assert!(render("[docs](https://example.com/a)").contains("<a href=\"https://example.com/a\" title=\"https://example.com/a\">"));
    assert!(render("[a](file:///C:/repo/a.ts)").contains("<a href=\"#\" data-file=\"C:/repo/a.ts\" title=\"C:/repo/a.ts\">a</a>"));
    assert!(render("[a](file.ts:42)").contains("data-file=\"file.ts:42\""));
    assert_eq!(
        render("![chart](https://example.com/c.png)"),
        "<p><a class=\"markdown-image-link\" href=\"https://example.com/c.png\" title=\"https://example.com/c.png\">chart</a></p>\n"
    );
    assert!(render("![dot](data:image/png;base64,AAAA)").contains("<img src=\"data:image/png;base64,AAAA\" alt=\"dot\""));
    assert!(render("![shot](blob:abc)").contains("class=\"markdown-image-link\""));
}

#[test]
fn reads_a_file_and_line_out_of_the_shapes_agents_link_with() {
    for (href, file) in [
        ("/repo/src/a%20b.ts#L42", "/repo/src/a b.ts:42"), ("/repo/src/a.ts#L42-L50", "/repo/src/a.ts:42"), ("src/a.ts#L3C7", "src/a.ts:3:7"),
        ("file:///C:/repo/a.ts", "C:/repo/a.ts"), ("file:///home/me/a.ts", "/home/me/a.ts"), ("src/a.ts:12", "src/a.ts:12"), ("file.ts:42", "file.ts:42"),
        ("package.json:12", "package.json:12"), ("C:\\repo\\a.ts", "C:\\repo\\a.ts"), ("./README.md#usage", "./README.md"),
    ] {
        assert_eq!(link_target(href).as_deref(), Some(file), "{href}");
    }
    for href in ["https://example.com", "mailto:a@b.c", "vscode://file/x", "#section"] {
        assert_eq!(link_target(href), None, "{href}");
    }
}

#[test]
fn the_language_is_guessed_when_the_reply_is_done() {
    let code = "```\nfunction a(b) { return b + 1; }\nconst x = () => 2;\n```";
    let html = render(code);
    assert!(html.contains("<span class=\"code-lang\">javascript</span>") && html.contains("hljs-keyword"));
    let html = markdown_blocks(code, true, None).concat();
    assert!(html.contains("<span class=\"code-lang\">text</span>") && !html.contains("hljs-keyword"));

    let text = "Intro paragraph.\n\n```ts\nconst a: number = 1;\n```\n\n```\nfunction foo(x) { return x + 1; }\nconst bar = () => 42;\n```\n\nOutro.";
    let mut cache = BlockCache::default();
    assert!(streamed(text, &mut cache)[2].contains("<span class=\"code-lang\">text</span>"));
    let done = markdown_blocks(text, false, Some(&mut cache));
    assert!(done[2].contains("<span class=\"code-lang\">javascript</span>") && done[2].contains("hljs-keyword"));
    assert_eq!(done, markdown_blocks(text, false, None));
}

#[test]
fn finished_blocks_are_not_read_again() {
    let mut cache = BlockCache::default();
    let before = streamed("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nSecond", &mut cache);
    let after = streamed("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nSecond paragraph, longer", &mut cache);
    assert!((0..2).all(|at| std::rc::Rc::ptr_eq(&before[at], &after[at])));
    assert_ne!(before[2], after[2]);

    let mut cache = BlockCache::default();
    assert_eq!(&*streamed("See [docs][1].", &mut cache)[0], "<p>See [docs][1].</p>\n");
    assert!(streamed("See [docs][1].\n\n[1]: https://example.com", &mut cache)[0].contains("<a href=\"https://example.com\""));
}

/// Each formula with whether it stands alone.
fn formulas(html: &str) -> Vec<(String, bool)> {
    html.split("<span class=\"math").skip(1).map(|part| {
        let (display, rest) = part.split_once("\" data-tex=\"").unwrap();
        (rest.split('"').next().unwrap().to_owned(), !display.is_empty())
    }).collect()
}

#[test]
fn formulas_in_the_delimiters_agents_write() {
    let one = |tex: &str, display| (tex.to_owned(), display);
    let html = render("A root is where \\(f(x)=0\\). We rearrange:\n\n\\[ x=F(x). \\]\n\nThen $x_0$ and\n\n$$\nx=\\frac{x^2+1}{4}\n$$\n");
    assert_eq!(formulas(&html), [one("f(x)=0", false), one("x=F(x).", true), one("x_0", false), one("x=\\frac{x^2+1}{4}", true)]);
    assert_eq!(html.matches("<p class=\"math-block\">").count(), 2);
    let html = render("\\[ x_1=F(x_0),\\qquad x_2=F(x_1),\\qquad \\ldots \\]");
    assert_eq!(formulas(&html), [one("x_1=F(x_0),\\qquad x_2=F(x_1),\\qquad \\ldots", true)]);
    assert!(!html.contains("<em>"));
}

#[test]
fn money_and_code_are_no_formulas() {
    assert_eq!(render("between $5 and $10, or $5-$10"), "<p>between $5 and $10, or $5-$10</p>\n");
    assert_eq!(render("costs \\$3 and \\$4"), "<p>costs $3 and $4</p>\n");
    assert!(formulas(&render("run `echo $HOME$` now")).is_empty());
    assert!(formulas(&render("```\n$$ a $$\n```")).is_empty());
    assert!(formulas(&markdown_blocks("so \\[ x = ", true, None).concat()).is_empty());
    assert_eq!(formulas(&markdown_blocks("so \\[ x = 1 \\]", true, None).concat()).len(), 1);
}

#[test]
fn codex_directives() {
    assert_eq!(
        without_codex_directives("Source: :codex-file-citation{path=\"/home/a/Math1 Sheet04.pdf\" purpose=\"source\"} :codex-annotation{index=\"1\"}"),
        "Source: [Math1 Sheet04.pdf](</home/a/Math1 Sheet04.pdf>)"
    );
    let html = render("Source: :codex-file-citation{path=\"/home/a/Math1_Sheet04.pdf\" purpose=\"source\"}");
    assert!(html.contains("data-file=\"/home/a/Math1_Sheet04.pdf\"") && html.contains(">Math1_Sheet04.pdf</a>"));
    assert_eq!(without_codex_directives("No directives."), "No directives.");
}

fn section(i: usize) -> String {
    format!(
        r#"## Section {i}: Architecture & Implementation

Here is a detailed explanation of component **{i}** with `inline_code_{i}`, a [file link](src/renderer/component-{i}.ts#L{line}), and inline math $f_{i}(x) = \frac{{x^2 + {i}}}{{2x + 1}}$.

```typescript
export function processBatch{i}(items: readonly string[], limit: number): Map<string, number> {{
  const counts = new Map<string, number>();
  for (let idx = 0; idx < items.length && idx < limit; idx += 1) {{
    const key = items[idx]!.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }}
  return counts;
}}
```

| Metric | Before | After | Delta |
| --- | --- | --- | --- |
| Throughput {i} | {line} ops/s | {more} ops/s | +1900% |

- First point about step {i} with *emphasis* and **bold text**
- Second point referencing [docs](https://example.com/section-{i})
- Third point with formula \(O(N \log N)\) complexity

$$
S_{i} = \sum_{{k=1}}^{{N}} \frac{{k^2 + {i}}}{{k + 1}}
$$

"#,
        line = i * 10,
        more = i * 200,
    )
}

#[test]
fn a_streamed_reply_ends_as_if_it_came_whole() {
    let text: String = (1..=12).map(section).collect();
    let mut cache = BlockCache::default();
    let step = text.len().div_ceil(120);
    for end in (step..text.len()).step_by(step) {
        streamed(&text[..text.floor_char_boundary(end)], &mut cache);
    }
    same_as_fresh(&text, &mut cache);

    let mut cache = BlockCache::default();
    streamed("Intro.\n\n- first item\n\n-", &mut cache);
    let whole = "Intro.\n\n- first item\n\n- second item\n\nAfter.";
    assert_eq!(streamed(whole, &mut cache), markdown_blocks(whole, true, None));

    let mut cache = BlockCache::default();
    let whole = "Intro.\n\n<details>\n<summary>Log</summary>\n\nFirst **item**\n\nSecond item\n\n</details>\n\nAfter.";
    for part in ["Intro.\n\n<details>\n<summary>Log</summary>\n\n", whole.split("</details>").next().unwrap(), whole] {
        streamed(part, &mut cache);
    }
    same_as_fresh(whole, &mut cache);
}

#[test]
fn comments_and_templates_over_many_lines_of_streamed_code() {
    let before: String = (0..15).map(|i| format!("const value{i} = {i} * 2;\n")).collect();
    let after: String = (0..15).map(|i| format!("export const result{i} = value{i} + 1;\n")).collect();
    let text = format!("Intro paragraph before code.\n\n```typescript\n{before}/*\n * Multiline comment line 1\n * Multiline comment line 2\n */\nconst template = `line one\nline two ${{value0}}\nline three`;\n{after}```\n\nClosing paragraph.");
    let mut cache = BlockCache::default();
    for (end, _) in text.match_indices('\n') {
        streamed(&text[..end], &mut cache);
    }
    same_as_fresh(&text, &mut cache);
}

#[test]
fn long_replies_stream_in_time() {
    let text: String = (1..=60).map(section).collect();
    let mut cache = BlockCache::default();
    let started = Instant::now();
    let step = text.len().div_ceil(600);
    for end in (step..text.len()).step_by(step) {
        streamed(&text[..end], &mut cache);
    }
    soon(started, 1500);
    let started = Instant::now();
    let done = markdown_blocks(&text, false, Some(&mut cache));
    soon(started, 50);
    assert!(done.len() > 200);

    let lines: Vec<String> = (0..250).map(|i| format!("export const computeMetric{i} = (input: Record<string, number>): number => (input[\"a_{i}\"] ?? 0) * 2 + {i};")).collect();
    let mut cache = BlockCache::default();
    let mut text = "Here is the implementation:\n\n```typescript".to_owned();
    let started = Instant::now();
    for line in lines {
        text.push('\n');
        text.push_str(&line);
        streamed(&text, &mut cache);
    }
    soon(started, 200);
    text.push_str("\n```\n");
    same_as_fresh(&text, &mut cache);
}
