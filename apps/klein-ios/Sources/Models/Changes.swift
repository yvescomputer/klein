import Foundation

/// What a turn did to one file, all its edits together.
struct ChangedFile: Identifiable, Equatable {
    let path: String
    var kind: String
    var fromPath: String?
    /// Unified, one after the other, in the order they were made.
    var diff: String?
    var added = 0
    var removed = 0

    var id: String { path }
    var name: String {
        let name = (path as NSString).lastPathComponent
        return name.isEmpty ? path : name
    }
    /// Where it is, or where it was before, as the project knows it.
    func folder(in project: String?) -> String {
        if let fromPath { return "From \(fromPath.path(in: project))" }
        return ((path as NSString).deletingLastPathComponent).path(in: project)
    }

    /// Anything but an edit, which is what a file here normally had.
    var verb: String? {
        switch kind {
        case "create": return "New"
        case "delete": return "Deleted"
        case "rename": return "Renamed"
        default: return nil
        }
    }

    static func gather(_ changes: [FileChange]) -> [ChangedFile] {
        var files: [ChangedFile] = []
        var places: [String: Int] = [:]
        for change in changes {
            let diff = unified(change)
            let lines = count(diff)
            if let place = places[change.path] {
                files[place].diff = [files[place].diff, diff].compactMap(\.self).joined(separator: "\n")
                if files[place].diff?.isEmpty == true { files[place].diff = nil }
                files[place].added += lines.added
                files[place].removed += lines.removed
                // Made here and edited since is still a new file.
                if files[place].kind != "create" || change.kind == "delete" { files[place].kind = change.kind }
            } else {
                places[change.path] = files.count
                files.append(ChangedFile(
                    path: change.path, kind: change.kind, fromPath: change.fromPath, diff: diff, added: lines.added, removed: lines.removed
                ))
            }
        }
        return files
    }

    /// Codex sends a new or deleted file as its bare text: every line of it
    /// was added or removed.
    static func unified(_ change: FileChange) -> String? {
        guard let raw = change.diff, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        if raw.hasPrefix("@@") || raw.hasPrefix("--- ") || raw.hasPrefix("diff --git ") || raw.contains("\n@@ ") { return raw }
        let mark: String
        switch change.kind {
        case "create": mark = "+"
        case "delete": mark = "-"
        default: return raw
        }
        return raw.split(separator: "\n", omittingEmptySubsequences: false).map { mark + $0 }.joined(separator: "\n")
    }

    private static func count(_ diff: String?) -> (added: Int, removed: Int) {
        var added = 0, removed = 0
        for line in (diff ?? "").split(separator: "\n") {
            if line.hasPrefix("+"), !line.hasPrefix("+++") { added += 1 }
            if line.hasPrefix("-"), !line.hasPrefix("---") { removed += 1 }
        }
        return (added, removed)
    }
}

/// A line of a diff with its place in the file.
struct DiffLine: Identifiable, Equatable {
    enum Kind { case same, added, removed, gap }

    /// Its place in the diff.
    let id: Int
    let kind: Kind
    /// Without its mark. For a gap, what it is inside of, or how long it is.
    let text: String
    /// In the new file, or in the old one for a line that is gone. Not every
    /// agent says where its edits are.
    var number: Int?

    /// Agents get the lengths in a hunk's heading wrong, so every line that
    /// can be one counts, and only what names the file is left out.
    static func parse(_ diff: String) -> [DiffLine] {
        var source = diff.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false)
        while source.last?.isEmpty == true { source.removeLast() }
        let hasHunks = source.contains { $0.hasPrefix("@@") } || source.first?.hasPrefix("diff --git ") == true
        var lines: [DiffLine] = []
        // A new or deleted file comes as nothing but its lines, from the first.
        let bare = !hasHunks && (source.allSatisfy { $0.hasPrefix("+") } || source.allSatisfy { $0.hasPrefix("-") })
        var old: Int? = bare ? 1 : nil, new: Int? = bare ? 1 : nil

        func add(_ kind: Kind, _ text: Substring, _ number: Int?) {
            lines.append(DiffLine(id: lines.count, kind: kind, text: text.replacingOccurrences(of: "\t", with: "    "), number: number))
        }

        var index = 0
        while index < source.count {
            defer { index += 1 }
            let line = source[index]
            if line.hasPrefix("@@") {
                let start = hunk(line)
                let skipped = start.new.flatMap { next in new.map { next - $0 } ?? (next > 1 ? next - 1 : nil) }
                if !start.section.isEmpty {
                    add(.gap, start.section, nil)
                } else if let skipped, skipped > 0 {
                    add(.gap, skipped == 1 ? "1 unchanged line" : "\(skipped) unchanged lines", nil)
                } else if !lines.isEmpty, skipped != 0 {
                    // Another edit of the same file, further up or who knows where.
                    add(.gap, "", nil)
                }
                old = start.old
                new = start.new
            } else if line.hasPrefix("--- "), index + 1 < source.count, source[index + 1].hasPrefix("+++ ") {
                index += 1
            } else if line.hasPrefix("\\ No newline") {
                continue
            } else if line.hasPrefix("+") {
                add(.added, line.dropFirst(), new)
                new = new.map { $0 + 1 }
            } else if line.hasPrefix("-") {
                add(.removed, line.dropFirst(), old)
                old = old.map { $0 + 1 }
            } else if line.hasPrefix(" ") || line.isEmpty || !hasHunks {
                add(.same, hasHunks ? line.dropFirst() : line, new)
                old = old.map { $0 + 1 }
                new = new.map { $0 + 1 }
            }
        }
        return lines
    }

    /// "@@ -18,11 +18,14 @@ final class SearchIndex {", any of it missing.
    private static func hunk(_ line: Substring) -> (old: Int?, new: Int?, section: Substring) {
        let parts = line.dropFirst(2).split(separator: "@@", maxSplits: 1, omittingEmptySubsequences: false)
        var old: Int?, new: Int?
        for word in parts[0].split(separator: " ") {
            let number = Int(word.dropFirst().prefix { $0.isNumber })
            if word.hasPrefix("-") { old = number } else if word.hasPrefix("+") { new = number }
        }
        // Some write only what the edit is inside of.
        let rest = old == nil && new == nil ? parts[0] : parts.count > 1 ? parts[1] : ""
        let section = rest.drop { $0 == " " }
        return (old, new, section.allSatisfy { $0 == " " || $0 == "@" } ? "" : section)
    }
}

extension String {
    /// A path as the project knows it: "Sources/Map.swift".
    func path(in folder: String?) -> String {
        guard var folder, !folder.isEmpty else { return self }
        if !folder.hasSuffix("/") { folder += "/" }
        if self + "/" == folder { return "" }
        return hasPrefix(folder) && count > folder.count ? String(dropFirst(folder.count)) : self
    }
}
