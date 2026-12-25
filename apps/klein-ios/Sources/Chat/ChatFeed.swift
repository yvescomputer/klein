import SwiftUI

/// The conversation, following its end for as long as the reader is there.
struct ChatFeed: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let controller: SessionController
    /// The agent has stopped for the reader.
    let waits: Bool
    let sends: Int
    /// The feed runs on behind the bar; its end is seen only above this.
    let barTop: CGFloat
    let onContinue: () -> Void

    @State private var follows = true
    @State private var place = Place()

    /// Where the content was, to tell scrolling from growing. A class: noting
    /// it mustn't redraw anything.
    private final class Place {
        var content: CGRect = .zero
        var barTop: CGFloat = 0
        /// Something other than this view moves the feed.
        var isScrolling = false
        /// This view does, with an animation.
        var isJumping = false
        /// Looks once more whether the end is in sight.
        var check: Task<Void, Never>?
        let since = Date()
    }

    private struct End: Equatable {
        let tick: Int
        let busy: Bool
        let barTop: CGFloat
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    ChatRows(controller: controller, waits: waits, onContinue: onContinue)
                    Color.clear.frame(height: 12).id("end")
                }
                .frame(maxWidth: Metrics.readableWidth)
                .padding(.horizontal, Metrics.margin)
                .padding(.top, 12)
                .frame(maxWidth: .infinity)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { note($0, proxy) }
            }
            .scrollDismissesKeyboard(.interactively)
            .modifier(OpensAtEnd())
            .softEdges()
            .modifier(ScrollWatch { moves in
                place.isScrolling = moves && !place.isJumping
                if !moves { place.isJumping = false }
            })
            // Not animated: the next words would land halfway.
            .onChange(of: End(tick: controller.streamTick, busy: controller.busy, barTop: barTop)) {
                if follows { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: barTop) { note(place.content, proxy) }
            .onChange(of: sends) {
                follows = true
                proxy.scrollTo("end", anchor: .bottom)
            }
            .onAppear {
                proxy.scrollTo("end", anchor: .bottom)
                // Rows far down get their real heights only once laid out.
                DispatchQueue.main.async { proxy.scrollTo("end", anchor: .bottom) }
            }
            .overlay(alignment: .bottom) {
                if !follows && controller.hasContent {
                    Button("Jump to Latest", systemImage: "arrow.down") {
                        Haptics.selection()
                        follows = true
                        place.isJumping = !reduceMotion
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { proxy.scrollTo("end", anchor: .bottom) }
                        // Before iOS 18 nothing says when it has arrived.
                        if !ScrollWatch.works { DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { place.isJumping = false } }
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.kleinFloating)
                    .padding(.bottom, 12)
                    .transition(.scale(scale: 0.8).combined(with: .opacity))
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: follows)
        }
    }

    /// Following stops when the reader scrolls away, not when an answer grows,
    /// the keyboard comes up or a row turns out taller than guessed, and starts
    /// again at the end.
    private func note(_ content: CGRect, _ proxy: ScrollViewProxy) {
        let before = place.content, beforeBar = place.barTop
        place.content = content
        place.barTop = barTop
        guard barTop.isFinite, barTop > 0, content.height > 0 else { return }
        let resized = content.height != before.height || barTop != beforeBar
        if content.maxY - barTop <= 48 {
            if !follows { follows = true }
            // A little taller is still at the end, but the end must show.
            if resized, content.maxY - barTop > 1, !place.isScrolling, !place.isJumping { keepEnd(proxy) }
            return
        }
        guard follows, !place.isJumping else { return }
        if place.isScrolling || (!ScrollWatch.works && Date().timeIntervalSince(place.since) > 1 && !resized) {
            follows = false
        } else {
            keepEnd(proxy)
        }
    }

    /// Goes to the end, and again if rows still finding their height held it
    /// short of it: nothing moves after that, so nothing else would notice.
    private func keepEnd(_ proxy: ScrollViewProxy) {
        DispatchQueue.main.async { if follows { proxy.scrollTo("end", anchor: .bottom) } }
        place.check?.cancel()
        place.check = Task { @MainActor in
            for _ in 0..<3 {
                try? await Task.sleep(for: .milliseconds(120))
                guard !Task.isCancelled, follows, !place.isScrolling, !place.isJumping,
                      place.content.maxY - place.barTop > 1 else { return }
                proxy.scrollTo("end", anchor: .bottom)
            }
        }
    }
}

/// Whether the feed is being moved: by a finger, what it set going, or VoiceOver (iOS 18).
private struct ScrollWatch: ViewModifier {
    static var works: Bool { if #available(iOS 18.0, *) { true } else { false } }
    let onChange: (Bool) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in onChange(phase != .idle && phase != .tracking) }
        } else {
            content
        }
    }
}

/// Opens at the newest turn before anything above is measured (iOS 18).
private struct OpensAtEnd: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.defaultScrollAnchor(.bottom, for: .initialOffset)
        } else {
            content
        }
    }
}

// MARK: - rows

private struct ChatRows: View {
    let controller: SessionController
    let waits: Bool
    let onContinue: () -> Void

    @State private var openWork: OpenTurn?
    @State private var openChanges: OpenChanges?
    @State private var selecting: SelectableText?

    private struct OpenTurn: Identifiable { let id: String }

    var body: some View {
        let (turns, waiting) = Turn.gather(controller.items, busy: controller.busy)
        LazyVStack(alignment: .leading, spacing: 0) {
            if !controller.hasContent && !controller.busy { empty }
            ForEach(turns) { turn in
                ForEach(turn.rows) { row($0, in: turn, isLatest: turn.id == turns.last?.id) }
            }
            if let streaming = controller.streamingAssistant {
                StreamingReply(buffer: streaming) { selecting = SelectableText(text: $0) }
                    .id(streaming.id)
            }
            if controller.busy {
                LiveLine(controller: controller, waits: waits, step: turns.last.flatMap { $0.isLive ? $0.current : nil }) {
                    if let live = turns.last, live.isLive { openWork = OpenTurn(id: live.id) }
                }
            }
            ForEach(waiting) { message($0) }
        }
        // Colours are read as rows are drawn; another theme draws them anew.
        .id(ThemeStore.shared.palette.id)
        .sheet(item: $openWork) { open in WorkSheet(controller: controller, turn: open.id) }
        .sheet(item: $openChanges) { ChangesSheet(changes: $0.changes) }
        .sheet(item: $selecting) { SelectTextSheet(text: $0.text) }
    }

    private var empty: some View {
        VStack(spacing: 16) {
            KleinMark(size: 48)
            Text(controller.live ? "What should it do?" : "Nothing was sent here")
                .font(.klein(.title3).weight(.semibold))
                .foregroundStyle(Theme.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 120)
    }

    @ViewBuilder
    private func row(_ row: Turn.Row, in turn: Turn, isLatest: Bool) -> some View {
        switch row {
        case .message(let item):
            message(item)
        case .reply(_, let text, let isLast):
            ReplyRow(text: text, footnote: isLast ? turn.footnote : nil, showsCopy: isLast && isLatest && !controller.busy) {
                selecting = SelectableText(text: text)
            }
            .equatable()
        case .work(let turn):
            WorkLine(title: turn.title, failures: turn.failures) { openWork = OpenTurn(id: turn.id) }
        case .media(_, let media):
            ReplyMediaView(media: media, controller: controller)
        case .changes(_, let changes):
            ChangesLine(changes: changes) { openChanges = OpenChanges(changes: changes) }
                .equatable()
        case .stopped(_, let said):
            Text(said).font(.klein(.subheadline)).foregroundStyle(Theme.secondary).padding(.bottom, 20)
        case .notice(let item):
            if case .notice(let level, let message, let continuable) = item.content {
                NoticeRow(level: level, message: message, onContinue: continuable && canContinue ? onContinue : nil)
            }
        }
    }

    private var canContinue: Bool {
        controller.live && !controller.busy && controller.pendingPermissions.isEmpty && controller.handoffProvider == nil
    }

    @ViewBuilder
    private func message(_ item: ChatItem) -> some View {
        if case .user(let text) = item.content {
            let turnId = item.turnId ?? ""
            let canRetry = controller.handoffProvider == nil && controller.canRetry(turnId: item.turnId)
            MessageBubble(
                text: text, delivery: item.delivery, canRetry: canRetry,
                act: { action in
                    Haptics.impact()
                    switch action {
                    case .select: selecting = SelectableText(text: text)
                    case .retry: Task { await controller.retry(turnId: turnId) }
                    case .steer: Task { await controller.steerQueued(turnId: turnId) }
                    case .cancel:
                        if item.delivery == .waiting { controller.cancelWaiting(turnId: turnId) }
                        else { Task { await controller.cancelQueued(turnId: turnId) } }
                    }
                }
            )
            .equatable()
        }
    }
}

struct OpenChanges: Identifiable {
    let id = UUID()
    let changes: [FileChange]
}
