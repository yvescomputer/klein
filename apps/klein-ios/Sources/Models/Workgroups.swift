import Foundation

/// Ports the desktop app's workgroup summaries (workgroups.ts): a run of
/// tool calls folds behind one aggregate header — "Edited 2 files, explored
/// 3 files, 1 search" — with present-tense verbs while any entry still runs.
enum Workgroups {
    struct Summary {
        let verb: String
        let rest: String
        /// True when `rest` is a path/command that reads better in monospace.
        let mono: Bool
    }

    /// Leading verb for a single tool row, tensed by whether it still runs.
    static func entryAction(kind: String, name: String, detail: String?, isQuery: Bool, running: Bool) -> String {
        switch kind {
        case "shell": return running ? "Running" : "Ran"
        case "file_read": return running ? "Reading" : "Read"
        case "file_edit": return running ? "Editing" : "Edited"
        case "search": return running ? "Searching for" : "Searched for"
        case "web":
            if isQuery || (detail?.hasPrefix("http") == false && detail != nil) {
                return running ? "Searching the web for" : "Searched the web for"
            }
            return running ? "Fetching" : "Fetched"
        case "mcp": return running ? "Using" : "Used"
        case "task": return running ? "Running agent" : "Ran agent"
        default: return name
        }
    }

    struct Entry {
        let kind: String
        let name: String
        let detail: String?
        let isQuery: Bool
        let running: Bool
        let failed: Bool
    }

    static func summarize(_ entries: [Entry], running: Bool) -> Summary {
        var editedPaths = Set<String>()
        var readPaths = Set<String>()
        var editCount = 0
        var readCount = 0
        var searchCount = 0
        var webCount = 0
        var commandCount = 0
        var genericCount = 0

        for entry in entries {
            switch entry.kind {
            case "file_edit":
                if let detail = entry.detail, !detail.isEmpty { editedPaths.insert(detail) } else { editCount += 1 }
            case "file_read":
                if let detail = entry.detail, !detail.isEmpty { readPaths.insert(detail) } else { readCount += 1 }
            case "search": searchCount += 1
            case "web": webCount += 1
            case "shell": commandCount += 1
            default: genericCount += 1
            }
        }

        var segments: [(verb: String, rest: String)] = []

        let edits = editedPaths.count + editCount
        if edits > 0 {
            segments.append((running ? "Editing" : "Edited", pluralize(edits, "file")))
        }
        var exploration: [String] = []
        let reads = readPaths.count + readCount
        if reads > 0 { exploration.append(pluralize(reads, "file")) }
        if searchCount > 0 { exploration.append(pluralize(searchCount, "search", "searches")) }
        if webCount > 0 { exploration.append(pluralize(webCount, "web lookup")) }
        if !exploration.isEmpty {
            segments.append((running ? "Exploring" : "Explored", exploration.joined(separator: ", ")))
        }
        if commandCount > 0 {
            segments.append((running ? "Running" : "Ran", pluralize(commandCount, "command")))
        }
        if genericCount > 0 {
            segments.append((running ? "Calling" : "Called", pluralize(genericCount, "tool")))
        }

        if entries.count == 1, segments.count <= 1, let only = entries.first {
            let detail = only.detail ?? ""
            return Summary(
                verb: entryAction(
                    kind: only.kind,
                    name: only.name,
                    detail: only.detail,
                    isQuery: only.isQuery,
                    running: only.running
                ),
                rest: detail,
                mono: !detail.isEmpty && ["shell", "file_read", "file_edit"].contains(only.kind)
            )
        }

        guard let first = segments.first else {
            return Summary(verb: running ? "Working" : "Worked", rest: "", mono: false)
        }
        var restParts = first.rest.isEmpty ? [] : [first.rest]
        for segment in segments.dropFirst() {
            restParts.append("\(segment.verb.lowercased()) \(segment.rest)")
        }
        return Summary(verb: first.verb, rest: restParts.joined(separator: ", "), mono: false)
    }

    private static func pluralize(_ count: Int, _ singular: String, _ plural: String? = nil) -> String {
        "\(count) \(count == 1 ? singular : (plural ?? singular + "s"))"
    }
}
