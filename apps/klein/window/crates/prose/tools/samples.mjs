// The texts the tests are about: made up, and what Electron makes of them is in ../tests/reference.
const TS = `for (let attempt = 0; attempt <= retries; attempt++) {
  try {
    return await fetchJson(url, init);
  } catch (error) {
    if (attempt === retries) throw error;
  }
}`;
export const samples = [
  ["words", "Retries are in. The helper now backs off exponentially with jitter, and every request that passes through the shared client gets the same treatment without a change at the place that calls it."],
  ["marks", "Found **7 call sites** across 3 files: `src/lib/fetch.ts` (the definition), `src/api/users.ts` (4 calls), and *also* `src/api/posts.ts`. ~~None~~ **All of `them`** pass through ***the shared*** helper, so the change covers every request.\n\nA second paragraph that is short."],
  ["links", "See [the docs](https://example.com/a), [spawn.ts:14](/repo/src/spawn.ts#L14) and `notes/slides.pdf#page=3`, or write to <mail@example.com>. Visit https://example.com/path?q=1, too. ![chart](https://example.com/c.png) is a picture on the web."],
  ["headings", "# A large title\n\nText below.\n\n## A section with `code`\n\n### Third\n\nMore text.\n\n#### Fourth\n##### Fifth\n###### Sixth\n\nEnd.\n\n---\n\nAfter a rule.\n\nSetext\n======\n\nlast"],
  ["lists", "Key changes:\n\n- `retries` defaults to **3**, configurable per call\n- Aborts are *never* retried, because whoever aborted does not want an answer any more, and a second request would only keep the server busy\n- All 8 tests pass\n  - one level down\n    - and two\n      - and three\n  - still one\n\nSteps:\n\n3. Third first\n4. Fourth\n   1. inner\n   2. numbers\n10. Tenth\n\nloose:\n\n- one\n\n  with a second paragraph\n\n- two\n\n  ```ts\n  const a = 1;\n  ```\n"],
  ["tasks", "- [x] Write the helper\n- [ ] Use it in `users.ts`\n- [ ] A longer task whose text goes on and on so that it has to be broken into a second line, which starts below the first one\n\n1. [x] numbered\n2. [ ] not done\n"],
  ["quotes", "> A quotation that runs over more than one line, since it has many words in it, and every one of them is needed to fill up the whole width of the column here.\n>\n> Second paragraph with `code`.\n>\n> > Nested\n>\n> - a list\n> - inside\n\nAfter it."],
  ["table", "Before.\n\n| File | Calls | Note |\n| --- | ---: | :---: |\n| `src/api/users.ts` | 4 | every call, **bold** |\n| `src/api/posts.ts` | 12 | |\n| README | 1 | see [docs](https://example.com) |\n\nAfter."],
  ["wide-table", "| One column | Another column with a long name | A third | Fourth |\n| --- | --- | --- | --- |\n| A cell with so many words in it that it has to wrap onto another line, as the table may only be as wide as its column | Another cell that has many words in it and that also wants to be wide, competing for the room | small | 1234567 |\n| x | y | z | 1 |"],
  ["code", `Before:\n\n\`\`\`ts\n${TS}\n\`\`\`\n\nbetween\n\n\`\`\`\nplain text, and a line that is so long that it does not fit into the box it is in and has to be scrolled sideways or wrapped by hand\n\tindented by a tab\n\`\`\`\n\n    indented code\n    of two lines\n\n\`\`\`diff\n-old\n+new\n context\n\`\`\`\n`],
  ["html", "Press <kbd>Ctrl</kbd>+<kbd>K</kbd>, H<sub>2</sub>O and x<sup>2</sup>, <mark>marked</mark> and <small>small</small>, <u>under</u>.\n\n<details>\n<summary>Log of the run</summary>\n\nbody **x**\n\n- a\n- b\n\n</details>\n\n<div class=\"x\">\n  <span>a</span>\n</div>\n\nline one<br>line two"],
  ["math", "A root is where \\(f(x)=0\\), so $x_0 = \\frac{1}{2}$ and $\\sqrt{2}$ in the line. We rearrange:\n\n\\[ x=F(x)=\\frac{x^2+1}{4}. \\]\n\nThen\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}, \\qquad \\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$\n\nafter it."],
  ["image", "A dot:\n\n![dot](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)\n\nafter."],
  ["unicode", "Größe — naïve café, “quoted” words… and an arrow → with ✓ checks. Emoji 🎉 in text, 漢字 and more. A very_long_identifier_that_cannot_be_broken_nicely_because_it_has_no_spaces_in_it_at_all_and_goes_on_for_more_than_the_whole_width_of_the_column a/b/c-d path/to/some/file-name.test.ts"],
].map(([name, md]) => ({ name, md }));

const WORDS = "the a retry helper request passes through shared client without change place that calls it server busy answer keeps small window of time before next attempt and every one them counts toward limit which is set in configuration file by default three times so nobody waits longer than needed when something breaks far away jitter spreads load evenly across machines".split(" ");
/** Paragraphs of chance words, for where \`text-wrap: pretty\` breaks them. */
export const wraps = Array.from({ length: 60 }, (_, i) => {
  let seed = i * 7919 + 17;
  const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648, Math.floor(seed / 65536) % n);
  const text = Array.from({ length: 12 + (i * 5) % 70 }, () => WORDS[next(WORDS.length)]).join(" ") + ".";
  return { text, width: [736, 712, 520, 360, 300][i % 5] };
});
export const formulas = [
  "x", "x^2+y^2=z^2", "x_0", "x_1^2", "\\frac{1}{2}", "\\frac{x^2+1}{4}", "\\dfrac{a}{b}+\\tfrac{c}{d}", "\\sqrt{2}", "\\sqrt[3]{x^2+1}", "\\sqrt{\\frac{a}{b}}",
  "\\sum_{i=1}^{n} i", "\\int_0^\\infty e^{-x^2}\\,dx", "\\prod_{k} a_k", "\\lim_{x\\to 0} \\frac{\\sin x}{x}=1", "\\alpha\\beta\\gamma\\Gamma\\Delta\\Omega\\varepsilon\\phi",
  "\\left(\\frac{a}{b}\\right)", "\\left[\\sum_i x_i\\right]^2", "\\left\\{\\begin{matrix}a\\\\b\\end{matrix}\\right.", "\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}", "\\begin{bmatrix}a&b&c\\\\d&e&f\\\\g&h&i\\end{bmatrix}",
  "f(x)=\\begin{cases}x^2 & x>0\\\\ 0 & \\text{otherwise}\\end{cases}", "\\begin{aligned}a&=b+c\\\\ &=d\\end{aligned}", "\\hat{x}+\\bar{y}+\\vec{v}+\\dot{a}+\\tilde{n}", "\\widehat{abc}", "\\overline{AB}", "\\underline{x+y}", "\\overbrace{a+b}^{n}", "\\underbrace{a+b}_{n}",
  "\\mathbb{R}^n \\to \\mathcal{L}", "\\mathbf{v}\\cdot\\mathbf{w}", "\\mathrm{d}x", "\\operatorname{rank}(A)", "a \\le b \\ge c \\ne d \\approx e \\equiv f", "x \\in A \\cup B \\cap C \\subseteq D", "\\forall x \\exists y", "A \\Rightarrow B \\iff C", "\\binom{n}{k}",
  "\\text{if } x > 0", "a\\quad b\\qquad c\\;d\\,e\\!f", "\\partial f/\\partial x", "\\nabla\\times\\mathbf{E}", "\\iint_D f", "\\oint", "|x|", "\\lVert x\\rVert", "\\lfloor x \\rfloor", "\\langle a,b\\rangle", "x'", "x''_1", "\\cdots\\ldots\\vdots\\ddots",
  "e^{i\\pi}+1=0", "\\color{red}{x}+y", "\\boxed{E=mc^2}", "\\overrightarrow{AB}", "\\xrightarrow{f}", "\\mathfrak{g}\\mathscr{F}\\mathsf{S}\\mathtt{t}", "\\bigl(\\bigr)\\Bigl(\\Biggr)", "\\not=", "\\pm\\mp\\times\\div\\ast\\star\\circ\\bullet", "\\max_{x\\in S} f(x)", "\\sin^2\\theta+\\cos^2\\theta=1", "\\begin{vmatrix}a&b\\\\c&d\\end{vmatrix}",
  "\\left.\\frac{d}{dx}\\right|_{x=0}", "\\left\\langle\\frac{a}{b}\\right\\rangle", "\\sqrt{1+\\sqrt{1+\\sqrt{1+x}}}", "\\frac{1}{1+\\frac{1}{1+x}}", "\\begin{array}{c|c}a&b\\\\\\hline c&d\\end{array}", "\\substack{a\\\\b}", "{n\\choose k}", "a\\bmod b \\pmod n", "\\frac{1}{", "\\unknown x", "\\mathbf{x}^{\\top}\\hbar\\ell\\Re\\Im\\aleph", "1{,}000.5", "\\overset{!}{=}\\underset{x}{y}", "\\cancel{x}", "\\tag{1} x",
  "\\left(\\begin{array}{cc}a&b\\\\c&d\\\\e&f\\\\g&h\\end{array}\\right)", "\\int\\limits_a^b", "\\bigcup_{i\\in I} A_i\\bigoplus", "\\log_2 n\\ \\ln x\\ \\exp", "x\\mapsto x^2 \\colon A\\to B", "\\ket{\\psi}\\bra{\\phi}",
];
