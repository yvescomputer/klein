import Foundation

/// Tool calls in plain words: what was done, not how. Paths shrink to file
/// names, commands to what they were for.
enum WorkWords {
    static func phrase(_ call: ToolCall) -> String {
        let running = call.running
        let file = call.detail.map { ($0 as NSString).lastPathComponent }.flatMap { $0.isEmpty ? nil : $0 }
        if call.name.hasSuffix("show_media") || call.name.hasSuffix("show_visualization") {
            return running ? "Showing you something" : call.failed ? "Couldn’t show you something" : "Showed you something"
        }
        switch call.kind {
        case "file_read":
            return (running ? "Reading " : "Read ") + (file ?? "a file")
        case "file_edit":
            return (running ? "Editing " : "Changed ") + (file ?? "a file")
        case "search":
            return running ? "Searching the code" : "Searched the code"
        case "web":
            if let detail = call.detail, detail.hasPrefix("http"), !call.isQuery,
               let host = URL(string: detail)?.host() {
                return (running ? "Reading " : "Read ") + host.replacingOccurrences(of: "www.", with: "")
            }
            return running ? "Searching the web" : "Searched the web"
        case "shell":
            return command(call.detail ?? "", running: running)
        case "task":
            return running ? "Briefing a helper" : "Sent a helper"
        case "question":
            return running ? "Asking you" : "Asked you"
        case "mcp":
            return (running ? "Using " : "Used ") + (kleinPlace(call.name) ?? mcpServer(call.name))
        default:
            return (running ? "Using " : "Used ") + (kleinPlace(call.name) ?? call.name)
        }
    }

    private static let commandGuesses: [(needles: [String], now: String, then: String)] = [
        (["test", "vitest", "jest", "pytest", "xctest"], "Running the tests", "Ran the tests"),
        (["lint", "eslint", "swiftlint", "ruff"], "Linting", "Linted"),
        (["tsc", "typecheck", "type-check"], "Type-checking", "Type-checked"),
        (["build", "xcodebuild", "compile", "make"], "Building", "Built it"),
        (["install", "pnpm add", "npm i ", "pip"], "Installing packages", "Installed packages"),
        (["git commit"], "Committing", "Committed"),
        (["git push"], "Pushing", "Pushed"),
        (["git"], "Checking git", "Checked git"),
        (["curl", "wget"], "Fetching", "Fetched"),
        (["ls", "find", "tree", "pwd"], "Looking around", "Looked around"),
        (["cat", "head", "tail", "sed -n", "grep", "rg"], "Reading", "Read some files"),
    ]

    /// What a command was for, when that's plain from it.
    static func command(_ line: String, running: Bool) -> String {
        let text = line.lowercased()
        let words = Set(
            text.split { ch in
                ch.isWhitespace || "|&;()<>\"'`=".contains(ch)
            }.map { token in
                // Strip leading path (e.g. /usr/bin/git -> git).
                (String(token) as NSString).lastPathComponent
            }
        )
        func matches(_ needle: String) -> Bool {
            if needle.contains(" ") { return text.contains(needle) }
            return words.contains(needle)
        }
        for guess in Self.commandGuesses where guess.needles.contains(where: matches) {
            return running ? guess.now : guess.then
        }
        return running ? "Running a command" : "Ran a command"
    }

    /// What one of Klein's own tools used, in the desktop's words. Every agent
    /// spells the names its own way: "mcp__klein-computer__browser_open",
    /// "klein-computer/browser_open", "klein-computer_browser_open".
    private static func kleinPlace(_ name: String) -> String? {
        let name = name.replacingOccurrences(of: "klein_", with: "klein-")
        guard let match = name.firstMatch(of: #/^(?:mcp__?)?klein-(computer|threads|sites|ui|visualize|checklist)(?:__?|/)([a-z][a-z_]*)$/#) else { return nil }
        let tool = String(match.2)
        if tool.hasPrefix("browser_") { return "the Browser" }
        if ["list_machines", "run_remote", "remote_job", "stop_remote", "remote_changes"].contains(tool) { return "Machines" }
        return switch match.1 {
        case "computer": "the Computer"
        case "threads": "Threads"
        case "sites": "Sites"
        case "ui": "Klein’s UI"
        case "visualize": "Visuals"
        default: "the Checklist"
        }
    }

    private static func mcpServer(_ name: String) -> String {
        // mcp__server__tool → server
        let parts = name.components(separatedBy: "__").filter { !$0.isEmpty }
        if parts.count >= 2, parts[0] == "mcp" { return parts[1] }
        return name
    }

    /// The group as one sentence. Live, the step under way; settled, what
    /// came of it all.
    static func sentence(tools: [ToolCall], files: [FileChange] = [], thought: Bool, live: Bool) -> String {
        if live, let current = tools.last(where: \.running) ?? tools.last {
            return phrase(current)
        }
        if tools.isEmpty {
            if !files.isEmpty {
                let unique = Array(NSOrderedSet(array: files.map(\.path))) as? [String] ?? files.map(\.path)
                if unique.count == 1, let only = unique.first {
                    let name = (only as NSString).lastPathComponent
                    return "Changed \(name.isEmpty ? only : name)"
                }
                return "Changed \(unique.count) files"
            }
            return live ? "Thinking" : "Thought it through"
        }
        if tools.count == 1 { return phrase(tools[0]) }

        var namedReads = Set<String>(), unnamedReads = 0
        var namedEdits = Set<String>(), unnamedEdits = 0
        var searches = 0, web = 0, helpers = 0, others = 0
        var commands: [String] = []
        for call in tools {
            switch call.kind {
            case "file_read":
                if let detail = call.detail, !detail.isEmpty { namedReads.insert(detail) } else { unnamedReads += 1 }
            case "file_edit":
                if let detail = call.detail, !detail.isEmpty { namedEdits.insert(detail) } else { unnamedEdits += 1 }
            case "search": searches += 1
            case "web": web += 1
            case "shell": commands.append(command(call.detail ?? "", running: false))
            case "task": helpers += 1
            default: others += 1
            }
        }
        var parts: [String] = []
        let totalReads = namedReads.count + unnamedReads
        if totalReads > 0 {
            if totalReads == 1, let only = namedReads.first {
                let name = (only as NSString).lastPathComponent
                parts.append("read \(name.isEmpty ? "a file" : name)")
            } else {
                parts.append(totalReads == 1 ? "read a file" : "read \(totalReads) files")
            }
        }
        if searches > 0 { parts.append(searches == 1 ? "searched the code" : "searched \(searches) times") }
        if web > 0 { parts.append("looked things up online") }
        let distinct = Array(NSOrderedSet(array: commands)) as? [String] ?? commands
        if distinct.count == 1, let only = distinct.first, only != "Ran a command" {
            parts.append(only.prefix(1).lowercased() + only.dropFirst())
        } else if !commands.isEmpty {
            parts.append(commands.count == 1 ? "ran a command" : "ran \(commands.count) commands")
        }
        if helpers > 0 { parts.append(helpers == 1 ? "sent a helper" : "sent \(helpers) helpers") }
        if others > 0 { parts.append(others == 1 ? "used a tool" : "used \(others) tools") }
        // The edits last: they're what the reader came for.
        let totalEdits = namedEdits.count + unnamedEdits
        if totalEdits > 0 {
            if totalEdits == 1, let only = namedEdits.first {
                let name = (only as NSString).lastPathComponent
                parts.append("changed \(name.isEmpty ? "a file" : name)")
            } else {
                parts.append(totalEdits == 1 ? "changed a file" : "changed \(totalEdits) files")
            }
        }
        if parts.count > 3 { parts = Array(parts.prefix(2)) + [parts.last!] }
        let joined: String
        switch parts.count {
        case 0: joined = "worked"
        case 1: joined = parts[0]
        default: joined = parts.dropLast().joined(separator: ", ") + " and " + parts.last!
        }
        return joined.prefix(1).uppercased() + joined.dropFirst()
    }
}
