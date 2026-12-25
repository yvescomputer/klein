/**
 * A byte-level BPE encoder for Hugging Face `tokenizer.json` files of the
 * GPT-2 / Qwen2 family (NFC normalizer, regex Split + ByteLevel
 * pre-tokenizer, BPE model). It encodes exactly as `tokenizers` does for
 * those files and refuses (throws) on any component it doesn't implement,
 * so a different tokenizer fails closed instead of encoding differently.
 */

export interface TextTokenizer {
  /** Token ids for `text`, with whatever special tokens the file's post-processor adds. */
  encode(text: string): number[];
}

interface AddedToken {
  id: number;
  content: string;
}

interface TokenizerJson {
  added_tokens?: AddedToken[];
  normalizer?: { type: string; normalizers?: { type: string }[] } | null;
  pre_tokenizer?: PreTokenizerJson | null;
  post_processor?: PostProcessorJson | null;
  model: {
    type: string;
    vocab: Record<string, number>;
    merges: (string | [string, string])[];
    ignore_merges?: boolean;
    byte_fallback?: boolean;
    continuing_subword_prefix?: string | null;
    end_of_word_suffix?: string | null;
  };
}

type PreTokenizerJson =
  | { type: "Sequence"; pretokenizers: PreTokenizerJson[] }
  | { type: "Split"; pattern: { Regex?: string; String?: string }; behavior: string; invert?: boolean }
  | { type: "ByteLevel"; add_prefix_space?: boolean; use_regex?: boolean }
  | { type: string };

type PostProcessorJson =
  | { type: "ByteLevel" }
  | {
      type: "TemplateProcessing";
      single: ({ SpecialToken: { id: string } } | { Sequence: { id: string } })[];
      special_tokens: Record<string, { ids: number[] }>;
    }
  | { type: "Sequence"; processors: PostProcessorJson[] }
  | { type: string };

const GPT2_PATTERN = "'s|'t|'re|'ve|'m|'ll|'d| ?\\p{L}+| ?\\p{N}+| ?[^\\s\\p{L}\\p{N}]+|\\s+(?!\\S)|\\s+";

/** GPT-2's reversible byte → printable character map. */
function byteEncoder(): string[] {
  const printable: number[] = [];
  for (let b = 33; b <= 126; b++) printable.push(b);
  for (let b = 161; b <= 172; b++) printable.push(b);
  for (let b = 174; b <= 255; b++) printable.push(b);
  const table: string[] = new Array<string>(256);
  let extra = 0;
  for (let b = 0; b < 256; b++) {
    table[b] = printable.includes(b) ? String.fromCharCode(b) : String.fromCharCode(256 + extra++);
  }
  return table;
}

/**
 * Oniguruma/Rust regex → JavaScript. Only what tokenizer files use: inline
 * case-insensitive groups `(?i:...)` become explicit character classes.
 */
export function toJsRegex(pattern: string): RegExp {
  const converted = pattern.replace(/\(\?i:((?:[^()\\]|\\.)*)\)/g, (_m, body: string) => {
    const expanded = body.replace(/\\.|[A-Za-z]/g, (ch) => (ch.length === 1 ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : ch));
    return `(?:${expanded})`;
  });
  return new RegExp(converted, "gu");
}

type Splitter = (piece: string) => string[];

function isolatedSplit(regex: RegExp): Splitter {
  return (piece) => {
    const parts: string[] = [];
    let last = 0;
    regex.lastIndex = 0;
    for (const match of piece.matchAll(regex)) {
      const start = match.index;
      if (match[0] === "") continue;
      if (start > last) parts.push(piece.slice(last, start));
      parts.push(match[0]);
      last = start + match[0].length;
    }
    if (last < piece.length) parts.push(piece.slice(last));
    return parts;
  };
}

export class BpeTokenizer implements TextTokenizer {
  readonly #vocab: Map<string, number>;
  readonly #ranks: Map<string, number>;
  readonly #ignoreMerges: boolean;
  readonly #normalize: (text: string) => string;
  readonly #splitters: Splitter[] = [];
  #byteLevel = false;
  #addPrefixSpace = false;
  readonly #added: AddedToken[];
  readonly #addedRegex: RegExp | undefined;
  readonly #prefix: number[] = [];
  readonly #suffix: number[] = [];
  readonly #bytes = byteEncoder();
  readonly #cache = new Map<string, number[]>();

  constructor(json: TokenizerJson) {
    const { model } = json;
    if (model.type !== "BPE") throw new Error(`Unsupported tokenizer model: ${model.type}`);
    if (model.byte_fallback) throw new Error("Unsupported tokenizer: byte_fallback BPE");
    if (model.continuing_subword_prefix || model.end_of_word_suffix) throw new Error("Unsupported tokenizer: subword affixes");
    this.#vocab = new Map(Object.entries(model.vocab));
    this.#ranks = new Map();
    model.merges.forEach((merge, rank) => {
      const [a, b] = typeof merge === "string" ? merge.split(" ") : merge;
      this.#ranks.set(`${a}\u0000${b}`, rank);
    });
    this.#ignoreMerges = model.ignore_merges === true;

    const norm = json.normalizer;
    const forms = !norm ? [] : norm.type === "Sequence" ? (norm.normalizers ?? []).map((n) => n.type) : [norm.type];
    for (const form of forms) if (form !== "NFC" && form !== "NFKC") throw new Error(`Unsupported normalizer: ${form}`);
    this.#normalize = (text) => forms.reduce((t, form) => t.normalize(form as "NFC" | "NFKC"), text);

    if (json.pre_tokenizer) this.#addPreTokenizer(json.pre_tokenizer);
    if (!this.#byteLevel) throw new Error("Unsupported tokenizer: not byte-level");
    if (json.post_processor) this.#addPostProcessor(json.post_processor);

    this.#added = [...(json.added_tokens ?? [])].sort((a, b) => b.content.length - a.content.length);
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.#addedRegex = this.#added.length > 0 ? new RegExp(this.#added.map((t) => escape(t.content)).join("|"), "g") : undefined;
  }

  static fromJSON(text: string): BpeTokenizer {
    return new BpeTokenizer(JSON.parse(text) as TokenizerJson);
  }

  #addPreTokenizer(pre: PreTokenizerJson): void {
    if (pre.type === "Sequence") {
      for (const inner of (pre as { pretokenizers: PreTokenizerJson[] }).pretokenizers) this.#addPreTokenizer(inner);
    } else if (pre.type === "Split") {
      const split = pre as { pattern: { Regex?: string; String?: string }; behavior: string; invert?: boolean };
      if (split.behavior !== "Isolated" || split.invert) throw new Error(`Unsupported Split behavior: ${split.behavior}`);
      const source = split.pattern.Regex ?? split.pattern.String?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (source === undefined) throw new Error("Split without a pattern");
      this.#splitters.push(isolatedSplit(toJsRegex(source)));
    } else if (pre.type === "ByteLevel") {
      const bl = pre as { add_prefix_space?: boolean; use_regex?: boolean };
      this.#byteLevel = true;
      this.#addPrefixSpace = bl.add_prefix_space === true;
      if (bl.use_regex !== false) this.#splitters.push(isolatedSplit(toJsRegex(GPT2_PATTERN)));
    } else throw new Error(`Unsupported pre-tokenizer: ${pre.type}`);
  }

  #addPostProcessor(post: PostProcessorJson): void {
    if (post.type === "ByteLevel") return;
    if (post.type === "Sequence") {
      for (const inner of (post as { processors: PostProcessorJson[] }).processors) this.#addPostProcessor(inner);
      return;
    }
    if (post.type !== "TemplateProcessing") throw new Error(`Unsupported post-processor: ${post.type}`);
    const template = post as Extract<PostProcessorJson, { type: "TemplateProcessing" }>;
    let seenSequence = false;
    for (const part of template.single) {
      if ("Sequence" in part) seenSequence = true;
      else (seenSequence ? this.#suffix : this.#prefix).push(...(template.special_tokens[part.SpecialToken.id]?.ids ?? []));
    }
  }

  encode(text: string): number[] {
    const ids: number[] = [...this.#prefix];
    // Added tokens are matched on the raw text, before normalization.
    let last = 0;
    if (this.#addedRegex) {
      this.#addedRegex.lastIndex = 0;
      for (const match of text.matchAll(this.#addedRegex)) {
        if (match.index > last) this.#encodeSpan(text.slice(last, match.index), ids);
        ids.push(this.#added.find((t) => t.content === match[0])!.id);
        last = match.index + match[0].length;
      }
    }
    if (last < text.length) this.#encodeSpan(text.slice(last), ids);
    ids.push(...this.#suffix);
    return ids;
  }

  #encodeSpan(span: string, ids: number[]): void {
    let pieces = [this.#normalize(span)];
    if (this.#addPrefixSpace && pieces[0] && !pieces[0].startsWith(" ")) pieces[0] = " " + pieces[0];
    for (const split of this.#splitters) pieces = pieces.flatMap(split);
    const encoder = new TextEncoder();
    for (const piece of pieces) {
      if (piece === "") continue;
      let word = "";
      for (const byte of encoder.encode(piece)) word += this.#bytes[byte];
      ids.push(...this.#bpe(word));
    }
  }

  #bpe(word: string): number[] {
    const cached = this.#cache.get(word);
    if (cached) return cached;
    const direct = this.#vocab.get(word);
    let result: number[];
    if (this.#ignoreMerges && direct !== undefined) result = [direct];
    else {
      let parts = Array.from(word);
      while (parts.length > 1) {
        let best = -1;
        let bestRank = Infinity;
        for (let i = 0; i < parts.length - 1; i++) {
          const rank = this.#ranks.get(`${parts[i]}\u0000${parts[i + 1]}`);
          if (rank !== undefined && rank < bestRank) {
            bestRank = rank;
            best = i;
          }
        }
        if (best < 0) break;
        const merged = parts[best]! + parts[best + 1]!;
        const next: string[] = [];
        for (let i = 0; i < parts.length; i++) {
          if (i < parts.length - 1 && parts[i] === parts[best] && parts[i + 1] === parts[best + 1] && this.#ranks.get(`${parts[i]}\u0000${parts[i + 1]}`) === bestRank) {
            next.push(merged);
            i++;
          } else next.push(parts[i]!);
        }
        parts = next;
      }
      result = parts.map((part) => {
        const id = this.#vocab.get(part);
        if (id === undefined) throw new Error(`Token not in vocabulary: ${JSON.stringify(part)}`);
        return id;
      });
    }
    if (this.#cache.size > 50_000) this.#cache.clear();
    this.#cache.set(word, result);
    return result;
  }
}
