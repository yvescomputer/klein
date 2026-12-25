import SwiftUI

/// The paired computers and the ones behind them, each a tap from its screen.
struct ScreenList: View {
    @Environment(AppModel.self) private var model
    let onOpen: (ScreenTarget) -> Void

    var body: some View {
        let entries = ScreenDirectory.entries(model.connections)
        NavigationStack {
            GroupedList(title: "Screens") {
                Section {
                    ForEach(entries) { entry in
                        Button {
                            guard entry.available else { return }
                            Haptics.selection()
                            onOpen(entry.target)
                        } label: {
                            ScreenRow(entry: entry)
                        }
                        // Not `.disabled`, which would fade the reason too.
                        .allowsHitTesting(entry.available)
                        .accessibilityRespondsToUserInteraction(entry.available)
                        .accessibilityIdentifier("screen-\(entry.name)")
                    }
                } footer: {
                    Footer {
                        if !entries.contains(where: \.available) {
                            Text("Remote control is turned on in Klein on the computer itself, under Settings.")
                        }
                    }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
            .refreshable { await refresh() }
            .task {
                // Turned on or unlocked over there while this is open.
                while !Task.isCancelled {
                    await refresh()
                    try? await Task.sleep(for: .seconds(4))
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func refresh() async {
        await withTaskGroup(of: Void.self) { group in
            for connection in model.connections { group.addTask { await connection.refreshRemote() } }
        }
    }
}

private struct ScreenRow: View {
    let entry: ScreenEntry

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.klein(.title2))
                .fontWeight(.light)
                .foregroundStyle(entry.available ? Theme.label : Theme.faint)
                .frame(width: 34)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).foregroundStyle(entry.available ? Theme.label : Theme.secondary)
                if let detail {
                    Text(detail)
                        .font(.klein(.subheadline))
                        .foregroundStyle(Theme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            if entry.available { Chevron() }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }

    private var symbol: String {
        guard entry.platform == "macos" || entry.platform == nil else { return "pc" }
        let name = entry.name.lowercased()
        if name.contains("macbook") || name.contains("laptop") { return "laptopcomputer" }
        if name.contains("mini") { return "macmini" }
        return "desktopcomputer"
    }

    private var detail: String? {
        if let reason = entry.reason { return reason }
        var parts: [String] = []
        if entry.locked { parts.append("Locked") }
        if !entry.isDirect { parts.append("\(parts.isEmpty ? "Through" : "through") \(entry.connection.server.name)") }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }
}

// MARK: - an agent waits for a person at a screen

/// Above the threads: what is to be done there, and a tap to it.
struct HandoffRow: View {
    let request: ScreenRequest
    let onOpen: () -> Void
    @State private var failure: Failure?

    var body: some View {
        let canAnswer = request.connection.status == .connected
        Button(action: onOpen) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Circle().fill(Theme.tint).frame(width: 10, height: 10).padding(.leading, 4)
                    .frame(width: Metrics.gutter, alignment: .leading)
                    .accessibilityLabel("Needs you")
                VStack(alignment: .leading, spacing: 3) {
                    Text(request.handoff.reason).fontWeight(.semibold).foregroundStyle(Theme.label).lines(3)
                    Text(origin).font(.klein(.subheadline)).foregroundStyle(Theme.secondary).lines(1)
                }
                Spacer(minLength: 12)
                Image(systemName: "display").foregroundStyle(Theme.secondary).accessibilityHidden(true)
            }
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .disabled(!canAnswer)
        .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .alignmentGuide(.listRowSeparatorLeading) { _ in Metrics.gutter }
        .swipeActions { Button("I Can’t") { decline() }.tint(.gray).disabled(!canAnswer) }
        .contextMenu {
            Button("Open Screen", systemImage: "display", action: onOpen).disabled(!canAnswer)
            Button("I Can’t", systemImage: "hand.raised", action: decline).disabled(!canAnswer)
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the screen")
        .accessibilityIdentifier("open-screen")
        .failureAlert($failure)
    }

    private var origin: String {
        let place = request.place.name
        guard let title = request.handoff.chatTitle, !title.isEmpty else { return "On \(place)" }
        return "\(title), on \(place)"
    }

    private func decline() {
        Task {
            if let problem = await request.decline() { failure = Failure(title: "Couldn’t Tell the Agent", message: problem) }
        }
    }
}

/// The same in the thread that asked, in the shape of its other questions.
struct HandoffPanel: View {
    let request: ScreenRequest
    let onOpen: () -> Void
    @State private var declining = false
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 3) {
                Text(request.handoff.reason)
                    .font(.klein(.headline))
                    .foregroundStyle(Theme.label)
                    .lineLimit(5)
                    .accessibilityAddTraits(.isHeader)
                Text("On \(request.place.name)").font(.klein(.subheadline)).foregroundStyle(Theme.secondary).lineLimit(2)
            }
            .fixedSize(horizontal: false, vertical: true)
            if let problem { ProblemText(message: problem) }
            HStack(spacing: 10) {
                // Final: the agent stops waiting. Leaving this alone is "not now".
                Button("I Can’t") {
                    declining = true
                    Task {
                        problem = await request.decline()
                        declining = false
                    }
                }
                .buttonStyle(.klein(.secondary, wide: true))
                .disabled(declining)
                .accessibilityHint("Tells the agent that nobody will do it")
                Button("Open Screen", action: onOpen)
                    .buttonStyle(.klein(.primary, wide: true))
                    .accessibilityIdentifier("open-screen")
            }
            .disabled(request.connection.status != .connected)
        }
        .padding(20)
        .glassPanel()
    }
}

private extension ScreenRequest {
    /// Says so to the agent; the reason when that didn't work.
    @MainActor func decline() async -> String? {
        do {
            try await connection.answerHandoff(handoff.id, done: false, note: nil)
            Haptics.selection()
            return nil
        } catch {
            Haptics.failure()
            return error.plain
        }
    }
}
