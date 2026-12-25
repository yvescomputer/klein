/**
 * The start and end of a long tool output, and how many lines fell between
 * them: the end is where test summaries and errors are. Cuts snap to line
 * breaks when one is near. Undefined when the text fits.
 */
export function splitMiddle(
  text: string,
  head: number,
  tail: number,
): { head: string; tail: string; hiddenLines: number } | undefined {
  if (text.length <= head + tail) return undefined;
  let cut = text.lastIndexOf("\n", head);
  if (cut < head / 2) cut = head;
  let resume = text.indexOf("\n", text.length - tail);
  resume = resume < 0 || resume > text.length - tail / 2 ? text.length - tail : resume + 1;
  const middle = text.slice(cut, resume).replace(/^\n/, "").replace(/\n$/, "");
  return {
    head: text.slice(0, cut),
    tail: text.slice(resume),
    hiddenLines: middle === "" ? 0 : middle.split("\n").length,
  };
}

/** `splitMiddle` as one string, with a marker where the middle was. */
export function clipMiddle(text: string, head: number, tail: number): string {
  const split = splitMiddle(text, head, tail);
  if (split === undefined) return text;
  const lines = split.hiddenLines === 1 ? "1 line" : `${split.hiddenLines} lines`;
  return `${split.head}\n… ${lines} hidden …\n${split.tail}`;
}
