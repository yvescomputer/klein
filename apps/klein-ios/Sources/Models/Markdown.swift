import Foundation

/// Block-level markdown — as much of it as coding agents write: headings,
/// lists, fenced code, quotes, tables and rules. Inline syntax stays in the
/// text and is rendered by `AttributedString(markdown:)` at display time.
enum MarkdownBlock: Equatable {
    enum ColumnAlignment { case leading, center, trailing }
    case paragraph(String)
    case heading(level: Int, text: String)
    case code(language: String?, text: String)
    case list([MarkdownListItem])
    case quote([MarkdownBlock])
    case table(header: [String], alignments: [ColumnAlignment], rows: [[String]])
    case rule
}

struct MarkdownListItem: Equatable {
    /// Nesting depth, 0 for top-level items.
    let level: Int
    /// "•" for bullets, the source's own "3." for numbered items — so a list
    /// split by a code block keeps counting.
    let marker: String
    /// Task-list state: nil for ordinary items.
    let checked: Bool?
    var text: String
}

enum Markdown {
    private final class BoxedBlocks {
        let blocks: [MarkdownBlock]
        init(_ blocks: [MarkdownBlock]) { self.blocks = blocks }
    }

    private struct StreamPrefix {
        let prefix: String
        let blocks: [MarkdownBlock]
    }

    private static let blockCache: NSCache<NSString, BoxedBlocks> = {
        let cache = NSCache<NSString, BoxedBlocks>()
        cache.countLimit = 256
        cache.totalCostLimit = 4 * 1024 * 1024
        return cache
    }()

    private static let streamLock = NSLock()
    private static var streamSlots: [StreamPrefix] = []
    private static let maxStreamSlots = 4

    /// Parses a (possibly still streaming) document, backed by a memory-bounded
    /// cache and an incremental prefix fast-path for monotonically growing
    /// streaming replies. Pass `cacheResult: false` for live streaming tails so
    /// intermediate chunks don't evict settled messages from `blockCache`.
    static func parseCached(_ source: String, cacheResult: Bool = true) -> [MarkdownBlock] {
        guard !source.isEmpty else { return [] }
        let key = source as NSString
        if let cached = blockCache.object(forKey: key) {
            return cached.blocks
        }

        let blocks: [MarkdownBlock]
        if source.utf8.contains(UInt8(ascii: "\r")) {
            blocks = parse(source)
        } else {
            let matchedSlot: StreamPrefix? = {
                guard source.utf8.count > 256 else { return nil }
                streamLock.lock()
                defer { streamLock.unlock() }
                for slot in streamSlots {
                    if source.utf8.count >= slot.prefix.utf8.count, source.utf8.starts(with: slot.prefix.utf8) {
                        return slot
                    }
                }
                return nil
            }()

            if let slot = matchedSlot {
                let splitIndex = source.utf8.index(source.startIndex, offsetBy: slot.prefix.utf8.count)
                let tail = source[splitIndex...]
                let parsedTail = parseTopLevel(tail)
                blocks = slot.blocks + parsedTail.blocks
                if let nextSafe = parsedTail.safePrefixEnd, parsedTail.safeBlockCount > 0 {
                    let nextPrefix = String(source[..<nextSafe])
                    let nextBlocks = slot.blocks + Array(parsedTail.blocks.prefix(parsedTail.safeBlockCount))
                    recordStreamPrefix(StreamPrefix(prefix: nextPrefix, blocks: nextBlocks))
                }
            } else {
                let parsed = parseTopLevel(source[...])
                blocks = parsed.blocks
                if let nextSafe = parsed.safePrefixEnd, parsed.safeBlockCount > 0 {
                    let nextPrefix = String(source[..<nextSafe])
                    let nextBlocks = Array(parsed.blocks.prefix(parsed.safeBlockCount))
                    recordStreamPrefix(StreamPrefix(prefix: nextPrefix, blocks: nextBlocks))
                }
            }
        }

        if cacheResult {
            blockCache.setObject(BoxedBlocks(blocks), forKey: key, cost: source.utf8.count)
        }
        return blocks
    }

    private static func recordStreamPrefix(_ entry: StreamPrefix) {
        streamLock.lock()
        defer {
            streamLock.unlock()
        }
        if let existing = streamSlots.firstIndex(where: { entry.prefix.utf8.starts(with: $0.prefix.utf8) }) {
            streamSlots[existing] = entry
        } else {
            streamSlots.insert(entry, at: 0)
            if streamSlots.count > maxStreamSlots {
                streamSlots.removeLast()
            }
        }
    }

    /// Parses a (possibly still streaming) document. Never fails: anything
    /// unrecognised is a paragraph, and an unclosed fence runs to the end.
    static func parse(_ source: String) -> [MarkdownBlock] {
        let normalized = source.utf8.contains(UInt8(ascii: "\r"))
            ? source.replacingOccurrences(of: "\r\n", with: "\n")
            : source
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        return parse(lines: lines, depth: 0)
    }

    private struct TopLevelParse {
        let blocks: [MarkdownBlock]
        /// UTF-8 safe boundary right after a blank line following a closed non-list
        /// top-level block: anything appended past this index cannot change earlier blocks.
        let safePrefixEnd: String.Index?
        let safeBlockCount: Int
    }

    private static func parseTopLevel(_ slice: Substring) -> TopLevelParse {
        let lines = slice.split(separator: "\n", omittingEmptySubsequences: false)
        var blocks: [MarkdownBlock] = []
        var index = 0
        var lastBlockWasList = false
        var lastBlockClosedFence = true
        var safePrefixEnd: String.Index?
        var safeBlockCount = 0

        while index < lines.count {
            let line = lines[index]
            let trimmed = trimSpaces(line)

            if trimmed.isEmpty {
                if !blocks.isEmpty && !lastBlockWasList && lastBlockClosedFence && index + 1 < lines.count {
                    safePrefixEnd = lines[index + 1].startIndex
                    safeBlockCount = blocks.count
                }
                index += 1
            } else if let fence = fenceMarker(trimmed) {
                let indent = leadingWidth(line)
                let tag = trimSpaces(trimmed.dropFirst(fence.count))
                var body: [Substring] = []
                var closed = false
                index += 1
                while index < lines.count {
                    let candidate = trimSpaces(lines[index])
                    if candidate.hasPrefix(fence), candidate.allSatisfy({ $0 == fence.first }) {
                        index += 1
                        closed = true
                        break
                    }
                    body.append(dropLeading(lines[index], upTo: indent))
                    index += 1
                }
                let language = tag.split(separator: " ").first.map(String.init)
                blocks.append(.code(language: language, text: body.joined(separator: "\n")))
                lastBlockWasList = false
                lastBlockClosedFence = closed
            } else if let heading = heading(trimmed) {
                blocks.append(heading)
                lastBlockWasList = false
                lastBlockClosedFence = true
                index += 1
            } else if isRule(trimmed) {
                blocks.append(.rule)
                lastBlockWasList = false
                lastBlockClosedFence = true
                index += 1
            } else if trimmed.hasPrefix(">") {
                var inner: [Substring] = []
                while index < lines.count {
                    let candidate = trimSpaces(lines[index])
                    guard candidate.hasPrefix(">") else { break }
                    var rest = candidate.dropFirst()
                    if rest.hasPrefix(" ") { rest = rest.dropFirst() }
                    inner.append(rest)
                    index += 1
                }
                blocks.append(.quote(parse(lines: inner, depth: 1)))
                lastBlockWasList = false
                lastBlockClosedFence = true
            } else if let columns = tableColumns(lines, at: index) {
                blocks.append(table(lines, index: &index, columns: columns))
                lastBlockWasList = false
                lastBlockClosedFence = true
            } else if listItem(line) != nil {
                let (items, next) = list(lines: lines, from: index)
                blocks.append(.list(items))
                lastBlockWasList = true
                lastBlockClosedFence = true
                index = next
            } else {
                var body: [Substring] = [trimmed]
                index += 1
                while index < lines.count, !startsBlock(lines, at: index) {
                    body.append(trimSpaces(lines[index]))
                    index += 1
                }
                blocks.append(.paragraph(body.joined(separator: "\n")))
                lastBlockWasList = false
                lastBlockClosedFence = true
            }
        }
        return TopLevelParse(blocks: blocks, safePrefixEnd: safePrefixEnd, safeBlockCount: safeBlockCount)
    }

    private static func parse(lines: [Substring], depth: Int) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        var index = 0
        while index < lines.count {
            let line = lines[index]
            let trimmed = trimSpaces(line)

            if trimmed.isEmpty {
                index += 1
            } else if let fence = fenceMarker(trimmed) {
                let indent = leadingWidth(line)
                let tag = trimSpaces(trimmed.dropFirst(fence.count))
                var body: [Substring] = []
                index += 1
                while index < lines.count {
                    let candidate = trimSpaces(lines[index])
                    if candidate.hasPrefix(fence), candidate.allSatisfy({ $0 == fence.first }) {
                        index += 1
                        break
                    }
                    body.append(dropLeading(lines[index], upTo: indent))
                    index += 1
                }
                let language = tag.split(separator: " ").first.map(String.init)
                blocks.append(.code(language: language, text: body.joined(separator: "\n")))
            } else if let heading = heading(trimmed) {
                blocks.append(heading)
                index += 1
            } else if isRule(trimmed) {
                blocks.append(.rule)
                index += 1
            } else if trimmed.hasPrefix(">"), depth < 4 {
                var inner: [Substring] = []
                while index < lines.count {
                    let candidate = trimSpaces(lines[index])
                    guard candidate.hasPrefix(">") else { break }
                    var rest = candidate.dropFirst()
                    if rest.hasPrefix(" ") { rest = rest.dropFirst() }
                    inner.append(rest)
                    index += 1
                }
                blocks.append(.quote(parse(lines: inner, depth: depth + 1)))
            } else if let columns = tableColumns(lines, at: index) {
                blocks.append(table(lines, index: &index, columns: columns))
            } else if listItem(line) != nil {
                let (items, next) = list(lines: lines, from: index)
                blocks.append(.list(items))
                index = next
            } else {
                var body: [Substring] = [trimmed]
                index += 1
                while index < lines.count, !startsBlock(lines, at: index) {
                    body.append(trimSpaces(lines[index]))
                    index += 1
                }
                blocks.append(.paragraph(body.joined(separator: "\n")))
            }
        }
        return blocks
    }

    // MARK: - lists

    private struct RawItem {
        let width: Int
        let ordered: Bool
        let marker: String
        let text: String
    }

    private static func listItem(_ line: Substring) -> RawItem? {
        let width = leadingWidth(line)
        let body = line.drop { $0 == " " || $0 == "\t" }
        guard let first = body.first else { return nil }
        if first == "-" || first == "*" || first == "+" {
            let rest = body.dropFirst()
            guard rest.first == " " || rest.first == "\t" else { return nil }
            return RawItem(
                width: width,
                ordered: false,
                marker: "•",
                text: String(trimSpaces(rest))
            )
        }
        let digits = body.prefix { $0.isASCII && $0.isNumber }
        guard !digits.isEmpty, digits.count <= 9 else { return nil }
        let afterDigits = body.dropFirst(digits.count)
        guard let delimiter = afterDigits.first, delimiter == "." || delimiter == ")" else { return nil }
        let rest = afterDigits.dropFirst()
        guard rest.first == " " || rest.first == "\t" else { return nil }
        return RawItem(
            width: width,
            ordered: true,
            marker: "\(digits).",
            text: String(trimSpaces(rest))
        )
    }

    private static func list(lines: [Substring], from start: Int) -> (items: [MarkdownListItem], next: Int) {
        var items: [MarkdownListItem] = []
        var widths: [Int] = []
        var index = start
        while index < lines.count {
            let line = lines[index]
            let trimmed = trimSpaces(line)
            if trimmed.isEmpty {
                // A blank line only stays inside the list when more of the
                // list follows it.
                var ahead = index + 1
                while ahead < lines.count, trimSpaces(lines[ahead]).isEmpty { ahead += 1 }
                guard ahead < lines.count, listItem(lines[ahead]) != nil else { break }
                index = ahead
                continue
            }
            if let raw = listItem(line), !isRule(trimmed) {
                while let last = widths.last, raw.width < last { widths.removeLast() }
                if widths.last.map({ raw.width > $0 }) ?? true { widths.append(raw.width) }
                var text = raw.text
                var checked: Bool?
                if !raw.ordered {
                    if text.hasPrefix("[ ] ") {
                        checked = false
                        text = String(text.dropFirst(4))
                    } else if text.hasPrefix("[x] ") || text.hasPrefix("[X] ") {
                        checked = true
                        text = String(text.dropFirst(4))
                    }
                }
                items.append(
                    MarkdownListItem(level: min(widths.count - 1, 4), marker: raw.marker, checked: checked, text: text)
                )
                index += 1
                continue
            }
            // Anything that opens its own block ends the list; plain text is
            // a continuation of the item above it.
            if fenceMarker(trimmed) != nil || heading(trimmed) != nil || isRule(trimmed) || trimmed.hasPrefix(">") {
                break
            }
            if index > start, !trimSpaces(lines[index - 1]).isEmpty, !items.isEmpty {
                items[items.count - 1].text.append("\n")
                items[items.count - 1].text.append(contentsOf: trimmed)
                index += 1
                continue
            }
            break
        }
        return (items, index)
    }

    // MARK: - line classification

    /// The fence a line opens with ("```", "~~~~"), if any.
    private static func fenceMarker(_ trimmed: Substring) -> Substring? {
        guard let first = trimmed.first, first == "`" || first == "~" else { return nil }
        let run = trimmed.prefix { $0 == first }
        return run.count >= 3 ? run : nil
    }

    private static func heading(_ trimmed: Substring) -> MarkdownBlock? {
        guard trimmed.first == "#" else { return nil }
        let hashes = trimmed.prefix { $0 == "#" }
        guard (1...6).contains(hashes.count) else { return nil }
        let rest = trimmed.dropFirst(hashes.count)
        guard rest.first == " " || rest.first == "\t" else { return nil }
        var text = trimSpaces(rest)
        // "## Title ##" closes with hashes too, but only a run set off by a
        // space: "## Using C#" keeps its hash.
        var closing = 0
        var cursor = text.endIndex
        while cursor > text.startIndex {
            let prev = text.index(before: cursor)
            if text[prev] == "#" {
                closing += 1
                cursor = prev
            } else {
                break
            }
        }
        if closing > 0 {
            let before = text[..<cursor]
            if before.isEmpty || before.last == " " || before.last == "\t" { text = before }
        }
        return .heading(level: hashes.count, text: String(trimSpaces(text)))
    }

    private static func isRule(_ trimmed: Substring) -> Bool {
        guard let first = trimmed.first, first == "-" || first == "*" || first == "_" else { return false }
        var count = 0
        for character in trimmed {
            if character == " " { continue }
            if character != first { return false }
            count += 1
        }
        return count >= 3
    }

    private struct TableColumns {
        let header: [String]
        let alignments: [MarkdownBlock.ColumnAlignment]
    }

    private static func tableColumns(_ lines: [Substring], at index: Int) -> TableColumns? {
        guard index + 1 < lines.count, lines[index].contains("|"), lines[index + 1].contains("-") else { return nil }
        let delimiters = cells(lines[index + 1])
        var alignments: [MarkdownBlock.ColumnAlignment] = []
        for delimiter in delimiters {
            let left = delimiter.hasPrefix(":")
            let right = delimiter.hasSuffix(":")
            let rule = delimiter.dropFirst(left ? 1 : 0).dropLast(right ? 1 : 0)
            guard !rule.isEmpty, rule.allSatisfy({ $0 == "-" }) else { return nil }
            alignments.append(right ? (left ? .center : .trailing) : .leading)
        }
        let header = cells(lines[index])
        guard header.count == delimiters.count else { return nil }
        return TableColumns(header: header, alignments: alignments)
    }

    private static func table(_ lines: [Substring], index: inout Int, columns: TableColumns) -> MarkdownBlock {
        index += 2
        var rows: [[String]] = []
        while index < lines.count, lines[index].contains("|") {
            rows.append(Array(cells(lines[index]).prefix(columns.header.count)))
            index += 1
        }
        return .table(header: columns.header, alignments: columns.alignments, rows: rows)
    }

    private static func cells(_ line: Substring) -> [String] {
        var row = trimSpaces(line)
        if row.hasPrefix("|") { row = row.dropFirst() }
        if row.hasSuffix("|"), !row.hasSuffix("\\|") { row = row.dropLast() }
        var result: [String] = []
        var current = ""
        var escaped = false
        var inCode = false
        for character in row {
            if escaped {
                current.append(character)
                escaped = false
            } else if character == "\\" {
                escaped = true
                current.append(character)
            } else if character == "`" {
                inCode.toggle()
                current.append(character)
            } else if character == "|", !inCode {
                result.append(String(trimSpaces(current[...])).replacingOccurrences(of: "\\|", with: "|"))
                current = ""
            } else {
                current.append(character)
            }
        }
        result.append(String(trimSpaces(current[...])).replacingOccurrences(of: "\\|", with: "|"))
        return result
    }

    /// True when the line at `index` can't be a continuation of a paragraph.
    private static func startsBlock(_ lines: [Substring], at index: Int) -> Bool {
        let line = lines[index]
        let trimmed = trimSpaces(line)
        if trimmed.isEmpty || fenceMarker(trimmed) != nil || heading(trimmed) != nil { return true }
        if isRule(trimmed) || trimmed.hasPrefix(">") { return true }
        if let item = listItem(line) {
            // A numbered list interrupts a paragraph only from "1." — a line
            // that merely starts with a year shouldn't.
            return !item.ordered || item.marker == "1."
        }
        return tableColumns(lines, at: index) != nil
    }

    private static func trimSpaces(_ s: Substring) -> Substring {
        var start = s.startIndex
        let end = s.endIndex
        while start < end && (s[start] == " " || s[start] == "\t") {
            s.formIndex(after: &start)
        }
        var last = end
        while last > start {
            let prev = s.index(before: last)
            if s[prev] == " " || s[prev] == "\t" {
                last = prev
            } else {
                break
            }
        }
        return s[start..<last]
    }

    private static func leadingWidth(_ line: Substring) -> Int {
        var width = 0
        for character in line {
            if character == " " { width += 1 } else if character == "\t" { width += 4 } else { break }
        }
        return width
    }

    private static func dropLeading(_ line: Substring, upTo width: Int) -> Substring {
        var remaining = width
        var rest = line
        while remaining > 0, let first = rest.first, first == " " || first == "\t" {
            remaining -= first == "\t" ? 4 : 1
            rest = rest.dropFirst()
        }
        return rest
    }
}

/// A light, language-agnostic tokenizer for code blocks: comments, strings,
/// numbers and keywords. Good enough to give code shape, cheap enough to run
/// on every streamed chunk.
enum SyntaxTokens {
    enum Kind: Equatable {
        case comment, string, number, keyword
        /// Diff lines.
        case added, removed, hunk
    }

    struct Token: Equatable {
        let range: Range<String.Index>
        let kind: Kind
    }

    private struct Grammar {
        let lineComment: String
        let lineCommentFirst: Character
        let blockComment: (open: String, close: String)?
        let quotes: Set<Character>
        let keywords: Set<String>
        let minKeywordLength: Int
        let maxKeywordLength: Int
        /// SQL shouts its keywords as often as not.
        var foldsCase = false
    }

    /// Past this, a block renders plain — nobody reads that much colour.
    private static let maxLength = 40_000

    static func tokenize(_ code: String, language: String?) -> [Token] {
        guard code.utf8.count <= maxLength, let language = language?.lowercased() else { return [] }
        if language == "diff" || language == "patch" { return diff(code) }
        guard let grammar = grammar(for: language) else { return [] }
        return scan(code, grammar: grammar)
    }

    private static let cKeywords: Set<String> = [
        "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "defer", "do",
        "else", "enum", "export", "extends", "extension", "false", "final", "finally", "fn", "for", "from", "func",
        "function", "guard", "if", "impl", "implements", "import", "in", "interface", "internal", "let", "match",
        "mut", "new", "nil", "null", "of", "override", "package", "private", "protocol", "public", "pub", "return",
        "self", "static", "struct", "super", "switch", "this", "throw", "throws", "trait", "true", "try", "type",
        "typeof", "undefined", "use", "var", "void", "where", "while", "yield",
    ]

    private static let hashKeywords: Set<String> = [
        "and", "as", "async", "await", "break", "case", "class", "continue", "def", "del", "do", "done", "elif",
        "else", "end", "esac", "except", "export", "false", "False", "fi", "finally", "for", "from", "function",
        "if", "import", "in", "is", "lambda", "local", "None", "not", "null", "or", "pass", "raise", "return",
        "self", "then", "true", "True", "try", "unless", "while", "with", "yield",
    ]

    private static let sqlKeywords: Set<String> = [
        "add", "alter", "and", "as", "by", "create", "delete", "desc", "distinct", "drop", "from", "group", "having",
        "in", "index", "insert", "into", "is", "join", "left", "limit", "not", "null", "on", "or", "order", "outer",
        "primary", "key", "right", "select", "set", "table", "update", "values", "where",
    ]

    private static let cGrammar = Grammar(
        lineComment: "//",
        lineCommentFirst: "/",
        blockComment: ("/*", "*/"),
        quotes: ["\"", "'", "`"],
        keywords: cKeywords,
        minKeywordLength: 2,
        maxKeywordLength: 10
    )

    private static let rustGrammar = Grammar(
        lineComment: "//",
        lineCommentFirst: "/",
        blockComment: ("/*", "*/"),
        // In Rust a lone ' is a lifetime, not a string.
        quotes: ["\""],
        keywords: cKeywords,
        minKeywordLength: 2,
        maxKeywordLength: 10
    )

    private static let hashGrammar = Grammar(
        lineComment: "#",
        lineCommentFirst: "#",
        blockComment: nil,
        quotes: ["\"", "'"],
        keywords: hashKeywords,
        minKeywordLength: 2,
        maxKeywordLength: 8
    )

    private static let sqlGrammar = Grammar(
        lineComment: "--",
        lineCommentFirst: "-",
        blockComment: ("/*", "*/"),
        quotes: ["'", "\""],
        keywords: sqlKeywords,
        minKeywordLength: 2,
        maxKeywordLength: 8,
        foldsCase: true
    )

    private static let dashGrammar = Grammar(
        lineComment: "--",
        lineCommentFirst: "-",
        blockComment: nil,
        quotes: ["\"", "'"],
        keywords: cKeywords,
        minKeywordLength: 2,
        maxKeywordLength: 10
    )

    private static func grammar(for language: String) -> Grammar? {
        switch language {
        case "rust", "rs":
            return rustGrammar
        case "swift", "js", "javascript", "jsx", "ts", "typescript", "tsx", "java", "kotlin", "kt", "go",
             "c", "cpp", "c++", "h", "hpp", "cs", "csharp", "php", "dart", "scala", "zig", "objc", "json",
             "jsonc", "json5", "css", "scss":
            return cGrammar
        case "python", "py", "ruby", "rb", "sh", "bash", "zsh", "shell", "console", "fish", "yaml", "yml", "toml",
             "dockerfile", "makefile", "make", "perl", "r", "ini", "conf", "nix":
            return hashGrammar
        case "sql", "sqlite", "postgres", "postgresql", "mysql":
            return sqlGrammar
        case "lua", "haskell", "hs":
            return dashGrammar
        default:
            return nil
        }
    }

    private static func diff(_ code: String) -> [Token] {
        var tokens: [Token] = []
        tokens.reserveCapacity(min(code.utf8.count / 24, 512))
        var lineStart = code.startIndex
        while lineStart < code.endIndex {
            let lineEnd = code[lineStart...].firstIndex(of: "\n") ?? code.endIndex
            let line = code[lineStart..<lineEnd]
            if line.hasPrefix("@@") {
                tokens.append(Token(range: lineStart..<lineEnd, kind: .hunk))
            } else if line.hasPrefix("+"), !line.hasPrefix("+++") {
                tokens.append(Token(range: lineStart..<lineEnd, kind: .added))
            } else if line.hasPrefix("-"), !line.hasPrefix("---") {
                tokens.append(Token(range: lineStart..<lineEnd, kind: .removed))
            }
            lineStart = lineEnd < code.endIndex ? code.index(after: lineEnd) : code.endIndex
        }
        return tokens
    }

    private static func scan(_ code: String, grammar: Grammar) -> [Token] {
        var tokens: [Token] = []
        tokens.reserveCapacity(min(code.utf8.count / 12, 1024))
        var index = code.startIndex
        var previous: Character = "\n"

        func isWord(_ character: Character) -> Bool {
            character.isLetter || character.isNumber || character == "_"
        }

        while index < code.endIndex {
            let character = code[index]

            // "#" only opens a comment at the start of a word: "$#" and
            // "a#b" are not comments.
            if character == grammar.lineCommentFirst {
                let rest = code[index...]
                if rest.hasPrefix(grammar.lineComment),
                   grammar.lineCommentFirst != "#" || previous == "\n" || previous == " " || previous == "\t" {
                    let end = rest.firstIndex(of: "\n") ?? code.endIndex
                    tokens.append(Token(range: index..<end, kind: .comment))
                    index = end
                    previous = " "
                    continue
                }
            }
            if character == "/", let block = grammar.blockComment {
                let rest = code[index...]
                if rest.hasPrefix(block.open) {
                    let bodyStart = code.index(index, offsetBy: block.open.count)
                    let end = code[bodyStart...].range(of: block.close)?.upperBound ?? code.endIndex
                    tokens.append(Token(range: index..<end, kind: .comment))
                    index = end
                    previous = " "
                    continue
                }
            }
            if grammar.quotes.contains(character) {
                // Strings close on their own line (backticks may span
                // several); a quote with no partner is just punctuation.
                var cursor = code.index(after: index)
                var closed: String.Index?
                while cursor < code.endIndex {
                    let current = code[cursor]
                    if current == "\\" {
                        cursor = code.index(after: cursor)
                        if cursor < code.endIndex { cursor = code.index(after: cursor) }
                        continue
                    }
                    if current == character {
                        closed = code.index(after: cursor)
                        break
                    }
                    if current == "\n", character != "`" { break }
                    cursor = code.index(after: cursor)
                }
                if let closed {
                    tokens.append(Token(range: index..<closed, kind: .string))
                    index = closed
                    previous = character
                    continue
                }
            }
            // Not the 0 of "$0", which is a name.
            if character.isASCII, character.isNumber, !isWord(previous), previous != "$" {
                var end = code.index(after: index)
                while end < code.endIndex {
                    if isWord(code[end]) {
                        end = code.index(after: end)
                        continue
                    }
                    // A decimal point, but not the dots of "1..<3".
                    let next = code.index(after: end)
                    guard code[end] == ".", next < code.endIndex, code[next].isNumber else { break }
                    end = next
                }
                tokens.append(Token(range: index..<end, kind: .number))
                previous = code[code.index(before: end)]
                index = end
                continue
            }
            if character.isLetter || character == "_" {
                var end = code.index(after: index)
                while end < code.endIndex, isWord(code[end]) { end = code.index(after: end) }
                // "for:" is an argument's label or a key, ".default" a member.
                let isName = previous == "." || (end < code.endIndex && code[end] == ":" && code[index..<end] != "default" && code[index..<end] != "else")
                if !isWord(previous), !isName {
                    let byteLen = code.utf8.distance(from: index, to: end)
                    if byteLen >= grammar.minKeywordLength && byteLen <= grammar.maxKeywordLength {
                        let word = String(code[index..<end])
                        if grammar.keywords.contains(grammar.foldsCase ? word.lowercased() : word) {
                            tokens.append(Token(range: index..<end, kind: .keyword))
                        }
                    }
                }
                previous = code[code.index(before: end)]
                index = end
                continue
            }
            previous = character
            index = code.index(after: index)
        }
        return tokens
    }
}
