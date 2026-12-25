import Foundation

/// A link in a reply to a file on the computer: `./review.html`,
/// `slides.pdf#page=14`, `/abs/file.ts#L42` or `file.ts:42`.
struct FileLink: Identifiable, Hashable {
    enum Kind { case page, drawing, pdf, markdown, preview, text }

    /// As the agent wrote it, which is how the computer finds it again.
    let link: String
    let path: String
    var line: Int?
    var page: Int?

    var id: String { link }
    var name: String { path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path }

    /// Nil for a web link, and for anything else that names no file.
    init?(_ link: String) {
        var path = link.trimmingCharacters(in: .whitespaces)
        if let match = path.firstMatch(of: #/^file:(?:\/\/(?:localhost)?(?=\/))?/#.ignoresCase()) {
            path.removeSubrange(match.range)
        } else if path.contains(#/^[a-z][a-z\d+.\-]*:(?!\d)/#.ignoresCase()), !path.contains(#/^[a-z]:[\\\/]/#.ignoresCase()) {
            return nil
        }
        if let hash = path.firstIndex(where: { $0 == "#" || $0 == "?" }) {
            let anchor = path[hash...]
            if let match = anchor.firstMatch(of: #/#L(\d+)/#.ignoresCase()) { line = Int(match.1) }
            if let match = anchor.firstMatch(of: #/#page=(\d+)/#.ignoresCase()) { page = Int(match.1) }
            path = String(path[..<hash])
        }
        path = path.removingPercentEncoding ?? path
        if let match = path.firstMatch(of: #/[^:](:(\d+)(?:[:\-]\d+)*)$/#) {
            line = Int(match.2)
            path.removeSubrange(match.1.startIndex...)
        }
        guard !path.isEmpty, !path.hasPrefix("//"), !path.contains("\0") else { return nil }
        self.link = link
        self.path = path
        if kind == .pdf, let line { (page, self.line) = (line, nil) }
    }

    var kind: Kind {
        switch (name as NSString).pathExtension.lowercased() {
        case "html", "htm": return .page
        case "svg": return .drawing
        case "pdf": return .pdf
        case "md", "markdown", "mdx": return .markdown
        case "png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "bmp", "mp4", "m4v", "mov", "mp3", "m4a", "wav", "aac",
             "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pages", "numbers", "key", "rtf", "usdz", "zip": return .preview
        default: return .text
        }
    }

    // MARK: - in text

    private static let scheme = "klein-file"

    /// The address its text carries, for a tap to come back with.
    var url: URL? {
        var parts = URLComponents()
        parts.scheme = Self.scheme
        parts.path = link
        return parts.url
    }

    init?(url: URL) {
        guard url.scheme == Self.scheme, let link = URLComponents(url: url, resolvingAgainstBaseURL: false)?.path else { return nil }
        self.init(link)
    }

    /// Inline code that is only a document's path is a link to it.
    init?(code: String) {
        guard code.wholeMatch(of: #/(?:~\/|\/|\.{1,2}\/|file:\/\/)?[^\s`'"<>|;&$]+\.(?:pdf(?:#page=\d+)?|html?)/#.ignoresCase()) != nil else { return nil }
        self.init(code)
    }

    /// Codex names files in ways of its own: a page it drew, a file it cites,
    /// and marks for notes only its own app has. They become links, or go.
    static func plain(_ text: String) -> String {
        guard text.utf8.contains(0xEE) || text.contains(":codex-") else { return text }
        var text = text.replacing(#/\u{E200}visualize\u{E202}(\{[^\n]*?\})\u{E201}/#) { match -> String in
            let json = (try? JSONSerialization.jsonObject(with: Data(match.1.utf8))) as? [String: Any]
            guard let path = json?["path"] as? String, !path.isEmpty else { return "" }
            return written(json?["title"] as? String ?? "Visualization", path)
        }
        text.replace(#/[ \t]*:codex-annotation\{[^}\n]*\}/#, with: "")
        text.replace(#/:codex-file-citation\{[^}\n]*?\bpath=(?:"((?:[^"\\]|\\.)*)"|([^\s"}]+))[^}\n]*\}/#) { match -> String in
            let path = match.1.map { unescaped(String($0)) } ?? String(match.2 ?? "")
            return written((path as NSString).lastPathComponent, path)
        }
        return text
    }

    private static func written(_ title: String, _ path: String) -> String {
        var safe = ""
        for character in title {
            if "[]\\".contains(character) { safe.append("\\") }
            safe.append(character)
        }
        return "[\(safe)](<\(path)>)"
    }

    private static func unescaped(_ text: String) -> String {
        var plain = "", isEscaped = false
        for character in text {
            if character == "\\", !isEscaped { isEscaped = true; continue }
            plain.append(character)
            isEscaped = false
        }
        return plain
    }
}
