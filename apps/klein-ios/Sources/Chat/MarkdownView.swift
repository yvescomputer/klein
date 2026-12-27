import SwiftUI
import UIKit

/// An answer, set: headings, lists, quotes, tables and code from the block
/// parser, with emphasis, links and `code` inside them.
struct MarkdownView: View, Equatable {
    let text: String
    var isStreaming = false

    @Environment(FileOpener.self) private var opener: FileOpener?

    static func == (lhs: MarkdownView, rhs: MarkdownView) -> Bool {
        lhs.text == rhs.text && lhs.isStreaming == rhs.isStreaming
    }

    var body: some View {
        Blocks(blocks: Markdown.parseCached(FileLink.plain(text), cacheResult: !isStreaming), isStreaming: isStreaming)
            .environment(\.openURL, Self.opens(opener))
    }

    /// Web links open in the browser and files in their viewer; anything else
    /// goes nowhere rather than to a system that can't open it.
    fileprivate static func opens(_ opener: FileOpener?) -> OpenURLAction {
        OpenURLAction { url in
            if MarkdownInline.isWebLink(url) { return .systemAction }
            if let opener, let file = FileLink(url: url) { opener.open(file) }
            return .handled
        }
    }
}

/// A whole document of it, however long: only what is on the screen is set.
struct MarkdownDocument: View {
    let blocks: [MarkdownBlock]

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 14) {
            ForEach(blocks.indices, id: \.self) { BlockView(block: blocks[$0], isStreaming: false).equatable() }
        }
        .environment(\.openURL, MarkdownView.opens(nil))
    }
}

private struct Blocks: View, Equatable {
    let blocks: [MarkdownBlock]
    let isStreaming: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(blocks.indices, id: \.self) { index in
                BlockView(block: blocks[index], isStreaming: isStreaming && index == blocks.count - 1)
                    .equatable()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct BlockView: View, Equatable {
    let block: MarkdownBlock
    let isStreaming: Bool

    static func == (lhs: BlockView, rhs: BlockView) -> Bool { lhs.block == rhs.block && lhs.isStreaming == rhs.isStreaming }

    var body: some View {
        switch block {
        case .paragraph(let text):
            Prose(text: text, isStreaming: isStreaming)
        case .heading(let level, let text):
            Prose(text: text, style: level == 1 ? .title2 : level == 2 ? .title3 : .headline, weight: level <= 2 ? .bold : .semibold, isStreaming: isStreaming)
                .padding(.top, level <= 2 ? 8 : 4)
                .accessibilityAddTraits(.isHeader)
        case .code(let language, let text):
            CodeBlock(language: language, code: text, isStreaming: isStreaming)
        case .list(let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(items.indices, id: \.self) { ListRow(item: items[$0], isStreaming: isStreaming && $0 == items.count - 1) }
            }
        case .quote(let blocks):
            Blocks(blocks: blocks, isStreaming: isStreaming)
                .opacity(0.7)
                .padding(.leading, 16)
                .overlay(alignment: .leading) { Capsule().fill(Theme.separator).frame(width: 3) }
        case .table(let header, let alignments, let rows):
            TableView(header: header, alignments: alignments, rows: rows)
        case .rule:
            Divider().padding(.vertical, 6)
        }
    }
}

private struct Prose: View {
    let text: String
    var style = Font.TextStyle.body
    var weight = Font.Weight.regular
    var color = Theme.label
    let isStreaming: Bool
    @Environment(FileOpener.self) private var opener: FileOpener?
    /// Follows Dynamic Type, for the code inside.
    @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

    var body: some View {
        Text(MarkdownInline.attributed(text, codeSize: codeSize * unit, codeWeight: weight, opensFiles: opener?.isOn == true, cacheResult: !isStreaming))
            .font(.klein(style).weight(weight))
            .lineSpacing(style == .body ? 1 : 0)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var codeSize: CGFloat {
        switch style {
        case .title2: return 20
        case .title3: return 18
        default: return 15.5
        }
    }
}

private struct ListRow: View {
    let item: MarkdownListItem
    let isStreaming: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Group {
                if let checked = item.checked {
                    Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                        .font(.klein(.subheadline))
                        .accessibilityLabel(checked ? "Done" : "To do")
                } else {
                    Text(item.marker).monospacedDigit()
                }
            }
            .foregroundStyle(Theme.secondary)
            .frame(minWidth: 18, alignment: item.marker == "•" ? .center : .trailing)
            Prose(text: item.text, color: item.checked == true ? Theme.secondary : Theme.label, isStreaming: isStreaming)
        }
        .padding(.leading, CGFloat(item.level) * 20)
    }
}

/// Columns keep their width and the table scrolls: squeezed into a phone, a
/// wide one can't be read. A narrow one stays where it is.
private struct TableView: View {
    let header: [String]
    let alignments: [MarkdownBlock.ColumnAlignment]
    let rows: [[String]]
    @Environment(FileOpener.self) private var opener: FileOpener?
    @ScaledMetric(relativeTo: .subheadline) private var unit: CGFloat = 1

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 24, verticalSpacing: 10) {
                GridRow {
                    ForEach(header.indices, id: \.self) { column in
                        cell(header[column], column, .semibold).gridColumnAlignment(horizontal(column))
                    }
                }
                ForEach(rows.indices, id: \.self) { row in
                    Divider().gridCellUnsizedAxes(.horizontal)
                    GridRow {
                        // A short row leaves its last cells empty.
                        ForEach(header.indices, id: \.self) { cell($0 < rows[row].count ? rows[row][$0] : "", $0, .regular) }
                    }
                }
            }
            .padding(.vertical, 2)
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }

    private func horizontal(_ column: Int) -> HorizontalAlignment {
        switch alignments[column] {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    private func cell(_ text: String, _ column: Int, _ weight: Font.Weight) -> some View {
        let alignment = alignments[column]
        return Text(MarkdownInline.attributed(text, codeSize: 13.5 * unit, codeWeight: weight, opensFiles: opener?.isOn == true))
            .font(.klein(.subheadline).weight(weight))
            .monospacedDigit()
            .foregroundStyle(Theme.label)
            .multilineTextAlignment(alignment == .leading ? .leading : alignment == .center ? .center : .trailing)
            .frame(maxWidth: 260, alignment: Alignment(horizontal: horizontal(column), vertical: .center))
            .fixedSize(horizontal: false, vertical: true)
    }
}

private final class BoxedAttributedString {
    let value: AttributedString
    init(_ value: AttributedString) { self.value = value }
}

enum MarkdownInline {
    private static let cache: NSCache<NSString, BoxedAttributedString> = {
        let cache = NSCache<NSString, BoxedAttributedString>()
        cache.countLimit = 1024
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()

    /// Fast byte scan: true only when the text contains a character that can
    /// start inline markdown (emphasis, code, links, strikethrough, escapes,
    /// or URL/email autolinks). Plain prose (including colons like "Sure:")
    /// bypasses CMark completely.
    private static func hasInlineSyntax(_ text: String) -> Bool {
        let utf8 = text.utf8
        var index = utf8.startIndex
        while index < utf8.endIndex {
            let byte = utf8[index]
            switch byte {
            case 42, 95, 96, 91, 93, 126, 92, 60, 64: // * _ ` [ ] ~ \ < @
                return true
            case 58: // ':' — only autolink schemes (`http://`, `https://`)
                let next = utf8.index(after: index)
                if next < utf8.endIndex && utf8[next] == 47 { // ":/"
                    return true
                }
            default:
                break
            }
            index = utf8.index(after: index)
        }
        return false
    }

    private static func weightTag(_ weight: Font.Weight) -> Int {
        switch weight {
        case .bold: return 2
        case .semibold: return 1
        default: return 0
        }
    }

    /// Inline markdown — emphasis, links, strikethrough — with `code` spans
    /// set in monospace on a quiet ground, a little smaller than the text
    /// around them (`codeSize`, which callers scale for Dynamic Type). Text
    /// that doesn't parse (a half-streamed link, say) shows as written.
    static func attributed(
        _ text: String,
        codeSize: CGFloat = 14.5,
        codeWeight: Font.Weight = .regular,
        opensFiles: Bool = false,
        cacheResult: Bool = true
    ) -> AttributedString {
        guard !text.isEmpty else { return AttributedString() }
        if !hasInlineSyntax(text) {
            return AttributedString(text)
        }
        let sizeBucket = Int((codeSize * 2).rounded())
        // The palette is part of it: links have its colour.
        let cacheKey = "\(ThemeStore.shared.palette.id)|\(sizeBucket)|\(weightTag(codeWeight))|\(opensFiles)|\(text)" as NSString
        if let cached = cache.object(forKey: cacheKey) {
            return cached.value
        }
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard var result = try? AttributedString(markdown: text, options: options) else {
            return AttributedString(text)
        }
        let codeFont = Font.kleinCode(fixed: codeSize).weight(codeWeight)
        for run in result.runs {
            let isCode = run.inlinePresentationIntent?.contains(.code) ?? false
            // A picture in the text is a link to it, under its description.
            var link = run.link ?? run.imageURL, isDead = false
            if let target = link, !isWebLink(target) {
                link = opensFiles ? FileLink(target.absoluteString)?.url : nil
                isDead = link == nil
            } else if link == nil, isCode, opensFiles {
                link = FileLink(code: String(result.characters[run.range]))?.url
            }
            result[run.range].imageURL = nil
            result[run.range].link = link
            if link != nil { result[run.range].swiftUI.foregroundColor = Theme.tint }
            // A link to a file from a computer that doesn't send them reads as
            // the path it is, not as a dead link.
            guard isCode || isDead else { continue }
            result[run.range].swiftUI.font = codeFont
            result[run.range].swiftUI.backgroundColor = Theme.quiet
        }
        if cacheResult {
            cache.setObject(BoxedAttributedString(result), forKey: cacheKey, cost: text.utf8.count * 2)
        }
        return result
    }

    static func isWebLink(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return ["http", "https", "mailto"].contains(scheme)
    }
}

/// Code on a quiet ground, scrolling sideways, a tap from the pasteboard.
struct CodeBlock: View, Equatable {
    let language: String?
    let code: String
    var isStreaming = false

    static func == (lhs: CodeBlock, rhs: CodeBlock) -> Bool {
        lhs.language == rhs.language && lhs.code == rhs.code && lhs.isStreaming == rhs.isStreaming
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Text(Self.highlight(code, language: language, cacheResult: !isStreaming))
                .font(.kleinCode(.footnote))
                .lineSpacing(3)
                .foregroundStyle(Theme.label)
                .padding(.leading, 16)
                .padding(.vertical, 14)
                .padding(.trailing, 48)
        }
        // A long line fades out: there is more of it to the side.
        .mask {
            HStack(spacing: 0) {
                Rectangle()
                LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 28)
            }
        }
        .background(Theme.quieter, in: RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
        .overlay(alignment: .topTrailing) { CopyButton(title: "Copy Code", value: code) }
        .clipShape(RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(language.map { "\($0) code" } ?? "Code")
    }

    private static let highlightCache: NSCache<NSString, BoxedAttributedString> = {
        let cache = NSCache<NSString, BoxedAttributedString>()
        cache.countLimit = 256
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()

    /// Built by appending runs in order: converting each token's range into
    /// the attributed string would be quadratic on a long block.
    static func highlight(_ code: String, language: String?, cacheResult: Bool = true) -> AttributedString {
        guard !code.isEmpty else { return AttributedString() }
        // Read palette.id so cached colours stay accurate across theme switches.
        let paletteId = ThemeStore.shared.palette.id
        let cacheKey = "\(paletteId)|\(language ?? "")|\(code)" as NSString
        if let cached = highlightCache.object(forKey: cacheKey) {
            return cached.value
        }
        let tokens = SyntaxTokens.tokenize(code, language: language)
        if tokens.isEmpty {
            let plain = AttributedString(code)
            if cacheResult {
                highlightCache.setObject(BoxedAttributedString(plain), forKey: cacheKey, cost: code.utf8.count)
            }
            return plain
        }
        var result = AttributedString()
        var cursor = code.startIndex
        for token in tokens {
            if cursor < token.range.lowerBound {
                result.append(AttributedString(String(code[cursor..<token.range.lowerBound])))
            }
            var piece = AttributedString(String(code[token.range]))
            piece.swiftUI.foregroundColor = color(token.kind)
            result.append(piece)
            cursor = token.range.upperBound
        }
        if cursor < code.endIndex {
            result.append(AttributedString(String(code[cursor...])))
        }
        if cacheResult {
            highlightCache.setObject(BoxedAttributedString(result), forKey: cacheKey, cost: code.utf8.count * 2)
        }
        return result
    }

    private static func color(_ kind: SyntaxTokens.Kind) -> Color {
        switch kind {
        case .comment, .hunk: return Theme.secondary
        case .string: return Theme.syntaxString
        case .number: return Theme.syntaxNumber
        case .keyword: return Theme.syntaxKeyword
        case .added: return Theme.green
        case .removed: return Theme.red
        }
    }
}
