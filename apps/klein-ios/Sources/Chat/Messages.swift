import SwiftUI
import ThinkingOrbsKit

/// What the reader wrote.
struct MessageBubble: View, Equatable {
    enum Action { case select, retry, steer, cancel }

    let text: String
    let delivery: ChatItem.Delivery
    let canRetry: Bool
    let act: (Action) -> Void

    static func == (lhs: MessageBubble, rhs: MessageBubble) -> Bool {
        lhs.text == rhs.text && lhs.delivery == rhs.delivery && lhs.canRetry == rhs.canRetry
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            Text(text)
                .foregroundStyle(Theme.label)
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .background(Theme.bubble, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 22, style: .continuous))
                .opacity(delivery == .sent || delivery == .steered ? 1 : 0.6)
                .contextMenu { menu }
            standing
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 56)
        .padding(.bottom, 20)
    }

    @ViewBuilder
    private var menu: some View {
        Button("Copy", systemImage: "square.on.square") { UIPasteboard.general.string = text }
        Button("Select Text", systemImage: "selection.pin.in.out") { act(.select) }
        if canRetry { Button("Try Again", systemImage: "arrow.clockwise") { act(.retry) } }
        if delivery == .queued { Button("Send Now", systemImage: "arrow.turn.down.right") { act(.steer) } }
        if delivery == .queued || delivery == .waiting {
            Button("Cancel Message", systemImage: "xmark", role: .destructive) { act(.cancel) }
        }
    }

    /// How far it has got, where that isn't simply "sent".
    @ViewBuilder
    private var standing: some View {
        switch delivery {
        case .sent:
            EmptyView()
        case .steered:
            Text("Sent while it worked").font(.klein(.footnote)).foregroundStyle(Theme.secondary).padding(.top, 6)
        case .waiting:
            HStack(spacing: 14) {
                Text("Sends when you’re back online").foregroundStyle(Theme.secondary)
                Button("Cancel") { act(.cancel) }.buttonStyle(.klein(.plain, size: .small))
            }
            .font(.klein(.footnote))
        case .queued:
            HStack(spacing: 14) {
                Text("Up next").foregroundStyle(Theme.secondary)
                Button("Send Now") { act(.steer) }.buttonStyle(.klein(.plain, size: .small))
                Button("Cancel") { act(.cancel) }.buttonStyle(.klein(.plain, size: .small))
            }
            .font(.klein(.footnote))
        case .failed:
            HStack(spacing: 14) {
                Text("Not delivered").foregroundStyle(Theme.red)
                if canRetry { Button("Try Again") { act(.retry) }.buttonStyle(.klein(.plain, size: .small)) }
            }
            .font(.klein(.footnote))
            .frame(minHeight: 34)
        }
    }
}

/// What the agent answered.
struct ReplyRow: View, Equatable {
    let text: String
    let footnote: String?
    let onSelect: () -> Void

    static func == (lhs: ReplyRow, rhs: ReplyRow) -> Bool { lhs.text == rhs.text && lhs.footnote == rhs.footnote }

    var body: some View {
        MarkdownView(text: text)
            .contextMenu {
                Section(footnote ?? "") { ReplyActions(text: text, onSelect: onSelect) }
            }
            .padding(.bottom, 20)
    }
}

private struct ReplyActions: View {
    let text: String
    let onSelect: () -> Void

    var body: some View {
        Button("Copy", systemImage: "square.on.square") { UIPasteboard.general.string = text }
        Button("Select Text", systemImage: "selection.pin.in.out", action: onSelect)
        ShareLink(item: text)
    }
}

/// The answer as it is being written. Only this row reads the text, so the
/// rest of the feed stays as it is.
struct StreamingReply: View {
    let buffer: StreamingTextBuffer
    let onSelect: (String) -> Void

    var body: some View {
        MarkdownView(text: buffer.text, isStreaming: true)
            .contextMenu { ReplyActions(text: buffer.text) { onSelect(buffer.text) } }
            .padding(.bottom, 20)
    }
}

/// A turn at work: the step it is on and how long it has been. While it waits
/// for the reader nothing moves, and the panel below says why.
struct LiveLine: View {
    let controller: SessionController
    let waits: Bool
    let step: String?
    let onOpen: () -> Void

    var body: some View {
        if !waits {
            line
        } else if step != nil {
            WorkLine(title: "Steps so far", failures: 0, onOpen: onOpen)
        }
    }

    private var line: some View {
        Button(action: onOpen) {
            HStack(spacing: 10) {
                ThinkingOrb(state: .working, size: .px20)
                    .frame(width: 20, height: 20)
                    .accessibilityHidden(true)
                Text(phrase)
                    .foregroundStyle(Theme.label)
                    .lines(1)
                    .truncationMode(.middle)
                    .contentTransition(.opacity)
                    .animation(.easeOut(duration: 0.2), value: phrase)
                TimelineView(.periodic(from: controller.busySince ?? .now, by: 1)) { context in
                    Text(Self.age(context.date.timeIntervalSince(controller.busySince ?? context.date)))
                        .monospacedDigit()
                        .foregroundStyle(Theme.secondary)
                }
                .fixedSize()
                if step != nil { Chevron() }
                Spacer(minLength: 0)
            }
            .font(.klein(.subheadline))
            .frame(minHeight: Metrics.target)
        }
        .buttonStyle(.kleinContent)
        .disabled(step == nil)
        .padding(.bottom, 12)
        .accessibilityHint("Shows every step")
        .accessibilityIdentifier("live-work")
    }

    private var phrase: String {
        if controller.isCreating { return "Starting" }
        return controller.streamingAssistant == nil ? step ?? "Working" : "Writing"
    }

    /// Seconds matter for the first minutes only.
    private static func age(_ seconds: Double) -> String {
        elapsedLabel(seconds < 600 ? seconds : (seconds / 60).rounded(.down) * 60)
    }
}

/// A settled turn's work, in one line.
struct WorkLine: View {
    let title: String
    let failures: Int
    let onOpen: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            onOpen()
        } label: {
            HStack(spacing: 6) {
                Text(title).lines(1)
                Chevron()
                Spacer(minLength: 0)
            }
            .font(.klein(.subheadline))
            .foregroundStyle(Theme.secondary)
            .frame(minHeight: 34)
        }
        .buttonStyle(.kleinContent)
        .padding(.top, -6)
        .padding(.bottom, 8)
        .accessibilityHint(failures > 0 ? "\(failures) steps failed. Shows every step." : "Shows every step")
        .accessibilityIdentifier("work")
    }
}

/// The files a turn left behind.
struct ChangesLine: View, Equatable {
    let changes: [FileChange]
    let onOpen: () -> Void

    static func == (lhs: ChangesLine, rhs: ChangesLine) -> Bool { lhs.changes == rhs.changes }

    var body: some View {
        let files = ChangedFile.gather(changes)
        Button {
            Haptics.selection()
            onOpen()
        } label: {
            HStack(spacing: 10) {
                Text(files.count == 1 ? files[0].name : "\(files.count) files changed")
                    .foregroundStyle(Theme.label)
                    .lines(1)
                    .truncationMode(.middle)
                Spacer(minLength: 8)
                LineCount(added: files.reduce(0) { $0 + $1.added }, removed: files.reduce(0) { $0 + $1.removed })
                Chevron()
            }
            .font(.klein(.subheadline))
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .background(Theme.quieter, in: RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
        }
        .buttonStyle(.kleinContent)
        .padding(.bottom, 20)
        .accessibilityHint("Shows what changed")
        .accessibilityIdentifier("changes")
    }
}

/// "+128 −40".
struct LineCount: View {
    let added: Int
    let removed: Int

    var body: some View {
        HStack(spacing: 6) {
            if added > 0 { Text("+\(added)").foregroundStyle(Theme.green) }
            if removed > 0 { Text("−\(removed)").foregroundStyle(Theme.red) }
        }
        .font(.klein(.footnote))
        .monospacedDigit()
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(added + removed == 0 ? "" : "\(added) lines added, \(removed) removed")
    }
}

/// Said by the session, not the agent.
struct NoticeRow: View {
    let level: String
    let message: String
    let onContinue: (() -> Void)?

    var body: some View {
        Group {
            switch level {
            case "error":
                ProblemText(message: message).textSelection(.enabled)
            case "gap", "handoff":
                Text(message)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Theme.secondary)
                    .frame(maxWidth: .infinity)
            default:
                VStack(alignment: .leading, spacing: 6) {
                    Text(message).foregroundStyle(Theme.secondary)
                    if let onContinue {
                        Button("Continue") {
                            Haptics.impact()
                            onContinue()
                        }
                        .buttonStyle(.klein(.secondary, size: .small))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .font(.klein(.subheadline))
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, 20)
    }
}

// MARK: - selecting part of a message

struct SelectableText: Identifiable {
    let id = UUID()
    let text: String
}

/// A message in a native text view, to take a part of it.
struct SelectTextSheet: View {
    let text: String

    var body: some View {
        NavigationStack {
            SelectableTextView(text: text)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("Select Text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
        }
    }
}

private struct SelectableTextView: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.alwaysBounceVertical = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 16, left: 15, bottom: 24, right: 15)
        view.font = .klein(.body)
        view.adjustsFontForContentSizeCategory = true
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
        view.textColor = UIColor(Theme.label)
    }
}
