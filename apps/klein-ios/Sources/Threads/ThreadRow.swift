import SwiftUI

/// One thread in a list: its title, its project and whose it is. When it last
/// moved, and on which computer, is said by a long press.
struct ThreadRow: View {
    @Environment(AppModel.self) private var model
    let entry: Inbox.Entry
    let navigator: Navigator
    /// What the rows of this list need to say to be told apart.
    var says = Says()
    /// Under the thread whose agent started it.
    var indent: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var mark: CGFloat = 18

    /// A list about one project doesn't repeat it.
    struct Says {
        var project = true
        var computer = false
    }

    private var info: SessionInfo { entry.info }
    private var connection: ServerConnection { entry.connection }
    private var ref: ThreadRef { ThreadRef(info: info, connection: connection) }

    var body: some View {
        Button {
            navigator.open(info, on: connection)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(info.displayTitle ?? "New thread")
                        .fontWeight(entry.state.waitsOnReader ? .semibold : .regular)
                        .foregroundStyle(entry.state == .ended || info.isArchived ? Theme.secondary : Theme.label)
                        .lines(1)
                    Spacer(minLength: 4)
                    trailing
                }
                if let place { Text(place).font(.klein(.subheadline)).foregroundStyle(Theme.secondary).lines(1) }
            }
            .padding(.vertical, 5)
            // From before the connection broke, so it may no longer be so.
            .opacity(connection.isStale ? 0.55 : 1)
            .contentShape(Rectangle())
            .dividerUnderText()
        }
        // Offline, only threads this phone already holds can open.
        .disabled(connection.status != .connected && connection.controller(for: info.sessionId) == nil)
        .listRowInsets(EdgeInsets(top: 6, leading: Metrics.margin + indent, bottom: 6, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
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
        .contextMenu {
            Text(moved)
            if model.connections.count > 1 { Text("On \(connection.server.name)") }
            ThreadActions(ref: ref, navigator: navigator)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { navigator.open(info, on: connection) }
    }

    private var trailing: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if info.isPinned && !info.isArchived {
                Image(systemName: "pin.fill")
                    .font(.klein(.caption2))
                    .foregroundStyle(Theme.faint)
                    .accessibilityLabel("Pinned")
            }
            agent
        }
        .fixedSize()
    }

    private var agent: some View {
        Group {
            if navigator.opening == info.sessionId {
                ProgressView().controlSize(.small)
            } else {
                ProviderMark(provider: info.provider, size: mark).foregroundStyle(Theme.secondary)
            }
        }
        .frame(width: mark, height: mark)
        // Level with the title's capitals.
        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - mark / 7 }
    }

    /// "Last active 9:12".
    private var moved: String { "Last active \(listDate(Date(timeIntervalSince1970: info.activityAt / 1000)))" }

    /// "almanac", or "almanac on Studio" from a computer the list isn't showing.
    private var place: String? {
        let parts = [says.project ? connection.projectLabel(of: info) : nil, says.computer ? connection.server.name : nil]
        let said = parts.compactMap(\.self).joined(separator: " on ")
        return said.isEmpty ? nil : said
    }

    /// "Needs you, Rainfall alerts, almanac on Studio, pinned, Claude Code".
    private var spoken: String {
        [standing, info.displayTitle ?? "New thread", place, info.isPinned ? "pinned" : nil, ProviderStyle.name(info.provider)].compactMap(\.self).joined(separator: ", ")
    }

    /// Said first, as the heading isn't read with the row.
    private var standing: String? {
        switch entry.state {
        case .needsYou, .handedOff: "Needs you"
        case .working: "Working"
        case .idle, .ended: nil
        }
    }
}
