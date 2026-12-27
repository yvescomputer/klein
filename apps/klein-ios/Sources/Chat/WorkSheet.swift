import SwiftUI

/// Every step of a turn, one line each, and each a tap from all it did.
/// While the turn runs, the list runs with it.
struct WorkSheet: View {
    let controller: SessionController
    let turn: String

    var body: some View {
        NavigationStack {
            Group {
                if let turn = Turn.gather(controller.items, busy: controller.busy).turns.first(where: { $0.id == turn }) {
                    StepList(turn: turn)
                } else {
                    ContentUnavailableView("No Longer Here", systemImage: "clock")
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
            .navigationDestination(for: String.self) { id in
                if let item = controller.items.first(where: { $0.id == id }) { StepPage(item: item) }
            }
        }
        .modifier(OpensFiles(controller: controller))
        .environment(\.projectFolder, controller.folder)
        .readingSheet()
    }
}

private struct StepList: View {
    let turn: Turn

    var body: some View {
        let steps = turn.steps, plan = turn.plan
        List {
            if !plan.isEmpty {
                Section {
                    SectionTitle("Plan").headingRow()
                    ForEach(Array(plan.enumerated()), id: \.offset) { PlanRow(step: $0.element) }
                        .listRowSeparator(.hidden)
                }
            }
            Section {
                if !plan.isEmpty { SectionTitle("Steps").headingRow() }
                ForEach(steps) { item in
                    NavigationLink(value: item.id) { StepRow(item: item) }
                }
            }
            .listSectionSeparator(.hidden)
            if let footnote = turn.footnote {
                Text(footnote).font(.klein(.footnote)).foregroundStyle(Theme.secondary).padding(.top, 6).listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .navigationTitle(turn.title)
        .overlay {
            if steps.isEmpty && plan.isEmpty { ContentUnavailableView("Nothing Yet", systemImage: "ellipsis") }
        }
    }
}

private struct PlanRow: View {
    let step: ChecklistItem

    var body: some View {
        let done = step.status == "completed", now = step.status == "in_progress"
        Label {
            Text(step.text)
                .foregroundStyle(done ? Theme.secondary : Theme.label)
                .fontWeight(now ? .semibold : .regular)
        } icon: {
            Image(systemName: done ? "checkmark.circle.fill" : now ? "circle.dotted.circle" : "circle")
                .foregroundStyle(done || now ? Theme.secondary : Theme.faint)
        }
        .listRowInsets(EdgeInsets(top: 5, leading: 20, bottom: 5, trailing: 20))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(step.text)
        .accessibilityValue(done ? "Done" : now ? "Under way" : "To do")
    }
}

/// A step in words, whatever it was.
struct StepText {
    let title: String
    /// What the title leaves out. The step's own page has the rest.
    var detail: String?
    var failed = false
    var running = false
    /// The agent's own words, which need no title in the list.
    var isProse = false

    init(_ item: ChatItem) {
        switch item.content {
        case .tool(let call):
            title = WorkWords.phrase(call)
            detail = call.kind.hasPrefix("file_") ? nil : call.detail
            failed = call.failed
            running = call.running
        case .reasoning(let text):
            title = "Thought"
            detail = text
            isProse = true
        case .files(let changes):
            let files = ChangedFile.gather(changes)
            title = files.count == 1 ? "\(files[0].verb ?? "Changed") \(files[0].name)" : "Changed \(files.count) files"
            detail = files.count == 1 ? nil : files.map(\.name).joined(separator: ", ")
        case .assistant(let text):
            title = "Said"
            detail = text
            isProse = true
        case .permission(let record):
            title = record.outcomeText
            detail = record.title
        case .notice(_, let message, _):
            title = "Note"
            detail = message
            isProse = true
        case .user, .checklist, .turnEnd:
            title = ""
        }
        detail = detail?.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " ")
        if detail?.isEmpty == true { detail = nil }
    }
}

/// What it did in black, what it thought or said in grey.
private struct StepRow: View {
    let item: ChatItem

    var body: some View {
        let step = StepText(item)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                if step.isProse, let words = step.detail {
                    Text(words).font(.klein(.subheadline)).foregroundStyle(Theme.secondary).lines(2)
                        .accessibilityLabel("\(step.title): \(words)")
                } else {
                    Text(step.title).foregroundStyle(Theme.label).lines(1)
                    if let detail = step.detail {
                        Text(detail).font(.klein(.footnote)).foregroundStyle(Theme.secondary).lineLimit(1).truncationMode(.middle)
                    }
                }
            }
            Spacer(minLength: 0)
            if step.running {
                ProgressView().controlSize(.small)
            } else if step.failed {
                Text("Failed").font(.klein(.subheadline)).foregroundStyle(Theme.red)
            }
        }
    }
}

/// One step, all of it: what went in and what came out.
private struct StepPage: View {
    let item: ChatItem

    var body: some View {
        let step = StepText(item)
        Group {
            if case .files(let changes) = item.content {
                DiffView(files: ChangedFile.gather(changes))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 24) { parts }
                        .padding(Metrics.margin)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .navigationTitle(step.title)
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var parts: some View {
        switch item.content {
        case .tool(let call):
            if let detail = call.detail, !detail.isEmpty { CodePart(title: Self.input(call), text: detail, wraps: true) }
            if !call.steps.isEmpty { CodePart(title: "Its steps", text: call.steps.joined(separator: "\n"), wraps: true) }
            if !call.output.isEmpty {
                CodePart(title: "Output", text: call.output, note: call.droppedCount > 0
                    ? "The first \(call.droppedCount.formatted()) characters aren’t kept on this phone." : nil)
            } else if call.running {
                Text("Still running").foregroundStyle(Theme.secondary)
            } else {
                Text(call.failed ? "It failed without saying why." : "No output.").foregroundStyle(Theme.secondary)
            }
        case .reasoning(let text), .assistant(let text):
            MarkdownView(text: text)
            CopyButton(title: "Copy", value: text).padding(.leading, -12)
        case .permission(let record):
            PermissionDetails(record: record)
        case .notice(_, let message, _):
            Text(message).textSelection(.enabled)
        case .files, .user, .checklist, .turnEnd:
            EmptyView()
        }
    }

    private static func input(_ call: ToolCall) -> String {
        switch call.kind {
        case "shell": return "Command"
        case "file_read", "file_edit": return "File"
        case "search": return "Searched for"
        case "web": return call.isQuery ? "Searched for" : "Page"
        case "task": return "Asked it to"
        default: return call.name
        }
    }
}

/// A titled run of code, with its own way to copy it.
struct CodePart: View {
    let title: String
    let text: String
    var note: String?
    /// Fits the width: a command is read whole, output keeps its columns.
    var wraps = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                    .font(.klein(.headline))
                    .foregroundStyle(Theme.label)
                    .lineLimit(1)
                    .truncationMode(.head)
                Spacer(minLength: 8)
                CopyButton(title: "Copy \(title)", value: text).padding(.trailing, -12)
            }
            Group {
                if wraps {
                    code.frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    ScrollView(.horizontal) { code }
                }
            }
            .background(Theme.quieter, in: RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
            if let note { Text(note).font(.klein(.footnote)).foregroundStyle(Theme.secondary) }
        }
    }

    private var code: some View {
        Text(text)
            .font(.kleinCode(.footnote))
            .foregroundStyle(Theme.label)
            .textSelection(.enabled)
            .padding(14)
    }
}

// MARK: - what was allowed

extension PermissionRecord {
    var wasDenied: Bool { if case .denied = outcome { true } else { false } }

    var outcomeText: String {
        switch outcome {
        case .allowed(let scope): return scope == "session" ? "You allowed it for this chat" : scope == "always" ? "You always allow it" : "You allowed it"
        case .denied: return "You denied it"
        case .answered: return "You answered"
        case .skipped: return "You skipped it"
        case .expired: return "It expired"
        }
    }
}

private struct PermissionDetails: View {
    let record: PermissionRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(record.title).font(.klein(.headline)).foregroundStyle(Theme.label)
            if case .denied(let reason?) = record.outcome, !reason.isEmpty {
                Text("“\(reason)”").foregroundStyle(Theme.secondary)
            }
        }
        if let detail = record.detail, !detail.isEmpty, detail != record.title {
            CodePart(title: "Details", text: detail, wraps: true)
        }
        if case .answered(let answers) = record.outcome {
            ForEach(Array(answers.enumerated()), id: \.offset) { _, answer in
                VStack(alignment: .leading, spacing: 4) {
                    Text(answer.label).font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
                    Text(answer.value).foregroundStyle(Theme.label).textSelection(.enabled)
                }
            }
        }
    }
}
