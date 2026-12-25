import SwiftUI
import ThinkingOrbsKit

/// One thread in a list, the way Mail lists a message: a mark in the margin
/// when it wants something, its title, and when it last moved. A second line
/// only where there is something to say.
struct ThreadRow: View {
    let entry: ThreadArrangement.Entry
    let connection: ServerConnection
    let navigator: Navigator
    /// Outside its project's section, a row says which one it is from.
    var showsProject = false
    var indent: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var type

    private var info: SessionInfo { entry.info }
    private var ref: ThreadRef { ThreadRef(info: info, connection: connection) }

    var body: some View {
        Button {
            navigator.open(info, on: connection)
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                mark
                    .frame(width: Metrics.gutter, alignment: .leading)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(info.displayTitle ?? "New thread")
                            .fontWeight(entry.state.waitsOnReader ? .semibold : .regular)
                            .foregroundStyle(entry.state == .ended || info.isArchived ? Theme.secondary : Theme.label)
                            .lines(1)
                        Spacer(minLength: 4)
                        if !type.isAccessibilitySize { trailing }
                    }
                    if let line {
                        Text(line)
                            .font(.klein(.subheadline))
                            .foregroundStyle(Theme.secondary)
                            .lines(1)
                    }
                    if type.isAccessibilitySize { trailing }
                }
            }
            .padding(.leading, indent)
            .padding(.vertical, 5)
            // From before the connection broke, so it may no longer be so.
            .opacity(connection.isStale ? 0.55 : 1)
            .contentShape(Rectangle())
        }
        // Offline, only threads this phone already holds can open.
        .disabled(connection.status != .connected && connection.controller(for: info.sessionId) == nil)
        .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .alignmentGuide(.listRowSeparatorLeading) { _ in Metrics.gutter + indent }
        .swipeActions(edge: .leading) {
            if connection.offers(.pin) && !info.isArchived {
                Button(info.isPinned ? "Unpin" : "Pin", systemImage: info.isPinned ? "pin.slash" : "pin") {
                    navigator.setPinned(!info.isPinned, ref)
                }
                .tint(.gray)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: connection.offers(.archive)) {
            if connection.offers(.archive) {
                Button(info.isArchived ? "Unarchive" : "Archive", systemImage: info.isArchived ? "tray.and.arrow.up" : "archivebox") {
                    navigator.setArchived(!info.isArchived, ref)
                }
                .tint(.gray)
            }
            if info.live && connection.status == .connected {
                Button("End", systemImage: "stop") { navigator.ending = ref }
                    .tint(.red)
            }
        }
        .contextMenu { ThreadActions(ref: ref, navigator: navigator) }
        .accessibilityElement(children: .combine)
    }

    /// As in Mail: a dot for what is waiting to be read. Nothing for the rest.
    @ViewBuilder
    private var mark: some View {
        switch entry.state {
        case .needsYou, .handedOff:
            Circle().fill(Theme.tint).frame(width: 10, height: 10).padding(.leading, 4)
                .accessibilityLabel("Needs you")
        case .working:
            ThinkingOrb(state: .working, size: .px20)
                .scaleEffect(0.9)
                .frame(width: 18, height: 12)
                .accessibilityLabel("Working")
        case .idle, .ended:
            Color.clear.frame(width: 1, height: 1)
        }
    }

    private var trailing: some View {
        HStack(spacing: 6) {
            if info.isPinned && !info.isArchived {
                Image(systemName: "pin.fill")
                    .font(.klein(.caption2))
                    .foregroundStyle(Theme.faint)
                    .accessibilityLabel("Pinned")
            }
            // Which agent, on a computer where there are several to tell apart.
            if connection.runsSeveralAgents {
                ProviderMark(provider: info.provider, size: 12)
                    .foregroundStyle(Theme.faint)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                    .accessibilityLabel(ProviderStyle.name(info.provider))
            }
            if navigator.opening == info.sessionId {
                ProgressView().controlSize(.small).frame(height: 0)
            } else {
                TimelineView(.everyMinute) { context in
                    Text(listDate(Date(timeIntervalSince1970: info.activityAt / 1000), now: context.date))
                }
                .font(.klein(.subheadline))
                .foregroundStyle(Theme.secondary)
            }
        }
        .fixedSize()
    }

    /// What it wants, or where it is from.
    private var line: String? {
        let place = showsProject ? connection.projectLabel(of: info) : nil
        let said: String? = switch entry.state {
        case .needsYou(let count, let isQuestion):
            count > 1 ? "\(count) things wait for you" : isQuestion ? "Has a question" : "Waits for your answer"
        case .handedOff: "Needs you at the screen"
        case .working, .idle, .ended: nil
        }
        guard let said else { return place }
        return place.map { "\(said) in \($0)" } ?? said
    }
}
