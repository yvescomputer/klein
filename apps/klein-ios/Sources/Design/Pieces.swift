import SwiftUI
import UIKit

/// What went wrong, in words, where it went wrong.
struct ProblemText: View {
    let message: String

    var body: some View {
        Text(message)
            .font(.klein(.subheadline))
            .foregroundStyle(Theme.red)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel("Problem: \(message)")
    }
}

/// The mark at the end of a row that leads somewhere.
struct Chevron: View {
    /// For a row that unfolds in place.
    var open: Bool?

    var body: some View {
        Image(systemName: "chevron.right")
            .font(.klein(.footnote).weight(.semibold))
            .foregroundStyle(Theme.faint)
            .rotationEffect(.degrees(open == true ? 90 : 0))
            .accessibilityHidden(true)
    }
}

/// Copies, and says so for a moment.
struct CopyButton: View {
    enum Look { case symbol, row }

    let title: String
    let value: String
    var look = Look.symbol
    @State private var copied: UUID?

    var body: some View {
        Group {
            if look == .symbol {
                button.labelStyle(.iconOnly).buttonStyle(.klein(.plain, size: .icon))
            } else {
                button
            }
        }
        .accessibilityLabel(title)
        .accessibilityValue(copied == nil ? "" : "Copied")
        .task(id: copied) {
            guard copied != nil else { return }
            try? await Task.sleep(for: .seconds(1.5))
            if !Task.isCancelled { copied = nil }
        }
    }

    private var button: some View {
        Button {
            UIPasteboard.general.string = value
            Haptics.selection()
            copied = UUID()
        } label: {
            Label(copied == nil ? title : "Copied", systemImage: copied == nil ? "square.on.square" : "checkmark")
                .contentTransition(.symbolEffect(.replace))
                .font(.klein(look == .symbol ? .subheadline : .body))
                .foregroundStyle(look == .symbol ? Theme.secondary : Theme.label)
        }
    }
}

/// A short notice over the page: glass, one line.
struct Notice: View {
    let text: String
    var symbol: String?
    var working = false

    var body: some View {
        HStack(spacing: 8) {
            if working {
                ProgressView().controlSize(.small)
            } else if let symbol {
                Image(systemName: symbol).foregroundStyle(Theme.secondary)
            }
            Text(text).foregroundStyle(Theme.label)
        }
        .font(.klein(.subheadline))
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .glass(Capsule())
        .accessibilityElement(children: .combine)
    }
}

/// A grouped list on the theme's ground, as in Settings.
struct GroupedList<Content: View>: View {
    let title: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        List {
            content()
                .listRowBackground(Theme.card)
        }
        .listStyle(.insetGrouped)
        .foregroundStyle(Theme.label)
        // What a picker is set to reads like any other value.
        .tint(Theme.secondary)
        .toggleStyle(SwitchStyle())
        .contentMargins(.top, 12, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background { BackdropLayer(ground: Theme.grouped) }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// The system's switch in the system's green, whatever the tint around it.
private struct SwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Toggle(configuration).toggleStyle(.switch).tint(.green)
    }
}

/// What stands over a group. Before iOS 26 the system sets it small.
struct Header: View {
    let title: String

    init(_ title: String) { self.title = title }

    var body: some View {
        if #available(iOS 26.0, *) {
            Text(title).font(.klein(.headline))
        } else {
            Text(title).font(.klein(.footnote))
        }
    }
}

/// What stands under a group: quieter than its rows.
struct Footer<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View { Group(content: content).font(.klein(.footnote)).foregroundStyle(Theme.secondary) }
}

/// A row's name and where it stands.
struct ValueRow: View {
    let title: String
    let value: String

    var body: some View {
        LabeledContent {
            Text(value).foregroundStyle(Theme.secondary).lineLimit(1).truncationMode(.middle)
        } label: {
            Text(title).foregroundStyle(Theme.label)
        }
    }
}

/// One of several, as in Settings: a checkmark on the one in use.
struct ChoiceRow: View {
    let title: String
    var detail: String?
    let selected: Bool
    var busy = false
    let action: () -> Void

    var body: some View {
        Button {
            Haptics.selection()
            action()
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Theme.label)
                    if let detail {
                        Text(detail)
                            .font(.klein(.footnote))
                            .foregroundStyle(Theme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                if busy {
                    ProgressView()
                } else if selected {
                    Image(systemName: "checkmark")
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.tint)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

extension ServerConnection.Status {
    var label: String {
        switch self {
        case .connected: return "Connected"
        case .connecting: return "Connecting…"
        case .reconnecting: return "Reconnecting…"
        case .offline: return "Offline"
        case .blocked: return "Blocked"
        case .revoked: return "Pairing revoked"
        case .incompatible: return "Update needed"
        }
    }
}

/// The question a confirmation asks, carrying what it is about.
extension View {
    func confirm<Item>(
        _ title: String, item: Binding<Item?>, button: String, message: @escaping (Item) -> String?, action: @escaping (Item) -> Void
    ) -> some View {
        confirmationDialog(
            title, isPresented: Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } }),
            titleVisibility: .visible, presenting: item.wrappedValue
        ) { held in
            Button(button, role: .destructive) { action(held) }
            Button("Cancel", role: .cancel) {}
        } message: { held in
            if let message = message(held) { Text(message) }
        }
    }

    /// At most this many lines, and three times that at the accessibility text
    /// sizes, where a line holds only a word or two.
    func lines(_ count: Int) -> some View { modifier(Lines(count: count)) }

    /// Why something didn't happen.
    func failureAlert(_ failure: Binding<Failure?>) -> some View {
        alert(
            failure.wrappedValue?.title ?? "",
            isPresented: Binding(get: { failure.wrappedValue != nil }, set: { if !$0 { failure.wrappedValue = nil } }),
            presenting: failure.wrappedValue
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { Text($0.message) }
    }
}

private struct Lines: ViewModifier {
    let count: Int
    @Environment(\.dynamicTypeSize) private var type

    func body(content: Content) -> some View {
        content.lineLimit(type.isAccessibilitySize ? count * 3 : count)
    }
}

struct Failure: Equatable {
    let title: String
    let message: String
}

/// Closes a sheet that has nothing to save.
struct DoneButton: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if #available(iOS 26.0, *) {
            Button(role: .close) { dismiss() }
        } else {
            Button("Done") { dismiss() }
        }
    }
}
