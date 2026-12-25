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
    /// The diff without the lines that only name the file.
    var hunks: String? {
        guard let diff else { return nil }
        let lines = diff.split(separator: "\n", omittingEmptySubsequences: false)
        return lines.enumerated().filter { index, line in
            if line.hasPrefix("diff --git ") || line.hasPrefix("index ") { return false }
            if line.hasPrefix("--- "), index + 1 < lines.count, lines[index + 1].hasPrefix("+++ ") { return false }
            return !(line.hasPrefix("+++ ") && index > 0 && lines[index - 1].hasPrefix("--- "))
        }.map(\.element).joined(separator: "\n")
    }
    var folder: String {
        if let fromPath { return "From \(fromPath)" }
        return (path as NSString).deletingLastPathComponent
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
