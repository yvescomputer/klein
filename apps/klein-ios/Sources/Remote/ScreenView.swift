import SwiftUI
import UIKit

/// A computer's screen, in the hand: the picture, and under it whatever this
/// device can be right now, from a laptop's deck to a strip of keys.
struct ScreenView: View {
    let target: ScreenTarget
    /// The app's own, light or dark.
    let look: ColorScheme
    /// Leaves; true when a handoff was answered, for the chat it came from.
    let onClose: (Bool) -> Void

    @Environment(\.fold) private var fold
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var session: ScreenSession
    @State private var allowed = false
    @State private var refused = false
    @State private var showsKeys = true
    /// On its side a phone starts as all picture.
    @State private var showsStrip = false
    @State private var usesSystemKeyboard = false
    @State private var systemKeyboardHeight: CGFloat = 0
    @State private var fills = false
    @State private var asksPassword = false
    /// What the password panel takes, once it has been laid out.
    @State private var panelHeight: CGFloat = 116
    /// Face ID is asking now.
    @State private var asking = false
    @State private var skipsLockPanel = false
    @State private var handingBack = false
    @State private var note = ""
    @State private var failure: Failure?
    @AppStorage("screen-laptop-keys") private var prefersLaptop = false

    init(target: ScreenTarget, look: ColorScheme, onClose: @escaping (Bool) -> Void) {
        self.target = target
        self.look = look
        self.onClose = onClose
        _session = State(initialValue: ScreenSession(target))
    }

    var body: some View {
        // The outer one still knows the safe area the inner one draws under.
        GeometryReader { outer in
            GeometryReader { screen(size: $0.size, safe: outer.safeAreaInsets) }
                .ignoresSafeArea()
        }
        .ignoresSafeArea(.keyboard)
        .background(Color.black.ignoresSafeArea())
        .allowsHitTesting(!isCovered)
        .accessibilityHidden(isCovered)
        .overlay { if isCovered { cover } }
        .statusBarHidden(hidesStatusBar)
        // What is behind the clock is always black; the keys keep the app's look.
        .preferredColorScheme(.dark)
        .persistentSystemOverlays(.hidden)
        .defersSystemGestures(on: .bottom)
        .alert("Hand Back", isPresented: $handingBack) {
            TextField("Add a note (optional)", text: $note)
            Button("Done") { handBack(done: true) }
            Button("I Can’t") { handBack(done: false) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The agent carries on from here. Tell it whether you did this.")
        }
        .failureAlert($failure)
        .task { await enter() }
        .onAppear { OrientationGate.turns = true }
        .onDisappear {
            OrientationGate.turns = false
            session.stop()
            if allowed { ScreenGate.left() }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                // Face ID itself takes the display for a moment: don't ask again after a no.
                if allowed { session.resume() } else if !refused { Task { await enter() } }
            case .inactive: session.letGo()
            case .background:
                session.suspend()
                if allowed { ScreenGate.left() }
                allowed = false
                refused = false
                // An alert would lie on top of the cover; its note is kept.
                handingBack = false
            @unknown default: break
            }
        }
        .onChange(of: session.isLocked) { _, locked in
            if !locked { skipsLockPanel = false }
        }
        .onChange(of: asksUnlock) { _, asks in
            if asks { asksPassword = false }
        }
        .onChange(of: asksPassword) { _, asks in
            // A key still down would type into the password's field over there.
            if asks { session.letGo() }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { followKeyboard($0) }
    }

    private func screen(size: CGSize, safe: EdgeInsets) -> some View {
        let layout = layout(size, safe)
        let sideways = layout.style == .sideways
        return ZStack(alignment: .topLeading) {
            Color.black
            deck(layout)
                .environment(\.colorScheme, look)
                // The lock panel has the keyboard; keys that go nowhere mislead.
                .opacity(takesInput || showsPanel ? 1 : 0.4)
                .allowsHitTesting(takesInput)
                .animation(.easeOut(duration: 0.28), value: takesInput)
            if showsPanel {
                PasswordPanel(session: session, isWide: layout.panel.width >= 560) { asksPassword = false }
                    .environment(\.colorScheme, look)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { panelHeight = $0 }
                    .frame(maxHeight: .infinity, alignment: .top)
                    .placed(layout.panel)
                    .transition(.opacity)
            }
            picture(layout, height: size.height)
            if handoff != nil, layout.note != .zero {
                HandoffBar(reason: handoff?.reason ?? "") { handingBack = true }
                    .placed(layout.note)
            }
            ScreenBar(
                session: session, sideways: sideways, isOverPicture: sideways && (fills || layout.crops), showsKeys: sideways ? showsStrip : showsKeys, fills: $fills,
                usesSystemKeyboard: usesSystemKeyboard, asksPassword: showsPanel, hasPasswordKey: layout.keys == .laptop,
                laptopKeys: canChooseLaptop(layout, size) ? $prefersLaptop : nil,
                onBack: { leave() }, onPassword: { asksPassword.toggle() }, onKeys: { toggleKeys(sideways) },
                onSystemKeyboard: { useSystemKeyboard(!usesSystemKeyboard) }, onPaste: paste
            )
            .padding(barInsets(layout, safe))
            .placed(layout.bar)
            SystemKeyboard(session: session, isUp: usesSystemKeyboard && !showsPanel, look: look)
                .frame(width: 1, height: 1)
                .accessibilityHidden(true)
        }
        .frame(width: size.width, height: size.height)
        .animation(moves, value: layout)
    }

    private var moves: Animation? { reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: 0.42, bounce: 0.08) }
    private var handoff: RemoteHandoff? { target.handoff }
    private var showsPanel: Bool { asksPassword && !session.viewOnly }

    // MARK: - layout

    private func layout(_ size: CGSize, _ safe: EdgeInsets) -> ScreenLayout {
        let sideways = size.width > size.height && size.height < 500
        return ScreenLayout(ScreenLayout.Input(
            size: size,
            safe: ScreenLayout.Insets(top: safe.top, leading: safe.leading, bottom: safe.bottom, trailing: safe.trailing),
            crease: fold.status == .closed ? nil : fold.crease,
            camera: camera,
            aspect: session.aspect,
            showsKeys: sideways ? showsStrip : showsKeys,
            systemKeyboard: usesSystemKeyboard || showsPanel ? systemKeyboardHeight : 0,
            prefersLaptop: prefersLaptop,
            watching: session.viewOnly,
            hasNote: handoff != nil,
            panel: showsPanel ? panelHeight : 0
        ))
    }

    /// A camera in the corner, as on a Duo; an island is under the status bar instead.
    private var camera: CGRect? {
        fold.occlusions.first { $0.width < 60 && $0.height < 60 && $0.midY < 100 }
    }

    /// Beside a lone camera the toolbar fits where the status bar was.
    private var hidesStatusBar: Bool { camera != nil || fold.crease.map { $0.width > $0.height } == true }

    /// Clear of the camera.
    private func barInsets(_ layout: ScreenLayout, _ safe: EdgeInsets) -> EdgeInsets {
        guard layout.style != .sideways else {
            return EdgeInsets(top: 6, leading: max(safe.leading, 10), bottom: 6, trailing: max(safe.trailing, 10))
        }
        var trailing: CGFloat = 6
        if let camera, camera.minX > layout.bar.midX, camera.intersects(layout.bar) {
            trailing = layout.bar.maxX - camera.minX + 4
        }
        return EdgeInsets(top: 0, leading: 6, bottom: 0, trailing: trailing)
    }

    private func canChooseLaptop(_ layout: ScreenLayout, _ size: CGSize) -> Bool {
        size.width >= 600 && (layout.style == .upright || layout.style == .wide)
    }

    @ViewBuilder
    private func deck(_ layout: ScreenLayout) -> some View {
        if layout.deck != .zero {
            Color(KeyColors.deck)
                .overlay(alignment: .top) {
                    if layout.style == .laptop {
                        // The deck falls away into the hinge.
                        LinearGradient(colors: [.black.opacity(0.32), .black.opacity(0)], startPoint: .top, endPoint: .bottom)
                            .frame(height: 9)
                    }
                }
                .placed(layout.deck)
        }
        if layout.trackpad != .zero {
            TrackpadSurface(session: session)
                .placed(layout.trackpad)
                .transition(.opacity)
        }
        if layout.keys != .none, layout.keyboard != .zero {
            KeyboardSurface(session: session, board: board(layout.keys), platform: session.platform) {
                pressed($0, sideways: layout.style == .sideways)
            }
                .placed(layout.keyboard)
                .transition(.opacity)
        }
    }

    private func board(_ keys: ScreenLayout.Keys) -> KeyboardView.Board {
        switch keys {
        case .laptop: return .laptop
        case .thumbs: return .thumbs
        case .strip, .none: return .strip
        }
    }

    // MARK: - the picture and what stands over it

    private var asksUnlock: Bool {
        session.isLocked && !skipsLockPanel && session.phase == .live
    }

    private var takesInput: Bool { session.phase == .live && !asksUnlock }

    /// Something has to be said instead of shown.
    private var isDimmed: Bool { session.phase != .live || asksUnlock || session.stalled != nil || session.isQuiet || session.isAsleep }

    /// Words to read stand over it, for as long as it takes.
    private var isBlurred: Bool {
        if case .ended = session.phase { return true }
        return asksUnlock
    }

    private func picture(_ layout: ScreenLayout, height: CGFloat) -> some View {
        ZStack {
            PictureView(
                session: session, fills: fills || layout.crops,
                wantsKeys: takesInput && allowed && !showsPanel && !usesSystemKeyboard && !handingBack
            )
                .opacity(session.hasPicture ? (isDimmed ? 0.35 : 1) : 0)
                .blur(radius: isBlurred && !reduceMotion ? 14 : 0)
                .animation(.easeOut(duration: 0.28), value: isDimmed)
                .animation(.easeOut(duration: 0.28), value: session.hasPicture)
                .allowsHitTesting(takesInput)
            message
                // The keyboard for the lock panel may cover part of the picture.
                .padding(.bottom, max(0, layout.picture.maxY - (height - systemKeyboardHeight)))
                .environment(\.colorScheme, .dark)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .placed(layout.picture)
    }

    @ViewBuilder
    private var message: some View {
        switch session.phase {
        case .opening:
            ScreenProgress(text: "Opening \(target.name)…")
        case .reconnecting:
            ScreenProgress(text: session.isStruggling ? "Still trying to reach \(target.name)…" : "Reconnecting…")
        case .ended(let ending):
            ScreenMessage(title: ending.title, detail: ending.message) {
                HStack(spacing: 10) {
                    if ending.canReopen {
                        Button("Open Again") { Task { await reopen() } }
                            .buttonStyle(.klein(.primary, size: .small))
                    }
                    Button(ending.canReopen ? "Close" : "Done", action: { leave() })
                        .buttonStyle(.klein(ending.canReopen ? .secondary : .primary, size: .small))
                }
            }
        case .live:
            if asksUnlock {
                LockPanel(session: session) {
                    withAnimation(.easeOut(duration: 0.3)) { skipsLockPanel = true }
                }
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 1.06)))
            } else if let stalled = session.stalled {
                ScreenProgress(text: stalled)
            } else if session.isQuiet {
                ScreenProgress(text: "Waiting for \(target.name)…")
            } else if session.isAsleep, !session.viewOnly {
                ScreenMessage(title: "The display is asleep", detail: nil) {
                    Button("Wake It Up") { session.wake() }
                        .buttonStyle(.klein(.primary, size: .small))
                }
            } else if !session.hasPicture {
                ScreenProgress(text: "Opening \(target.name)…")
            }
        }
    }

    /// Not in the app switcher, not behind anything the system puts on top, and
    /// not before whoever holds the phone has shown who they are.
    private var isCovered: Bool { scenePhase != .active || !allowed }

    private var cover: some View {
        ZStack {
            Color.black
            if refused, scenePhase == .active {
                ScreenMessage(title: "\(ScreenGate.method) needed", detail: "It keeps \(target.name) yours when this phone isn’t in your hands.") {
                    HStack(spacing: 10) {
                        Button("Try Again") { Task { await enter() } }
                            .buttonStyle(.klein(.primary, size: .small))
                        Button("Close") { leave() }
                            .buttonStyle(.klein(.secondary, size: .small))
                    }
                }
            } else {
                VStack(spacing: 14) {
                    KleinMark(size: 40)
                    Text(target.place.opening)
                        .font(.klein(.headline))
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                }
                .padding(.horizontal, 28)
            }
        }
        .environment(\.colorScheme, .dark)
        .ignoresSafeArea()
    }

    // MARK: - doing things

    /// The first time, and each time the app has been away.
    private func enter() async {
        guard !allowed, !asking else { return }
        refused = false
        asking = true
        defer { asking = false }
        guard await ScreenGate.pass(for: target.name) else {
            refused = true
            return
        }
        allowed = true
        session.resume()
        if session.phase == .opening { session.start() }
    }

    /// It may have ended long ago, with the phone left lying open.
    private func reopen() async {
        if await ScreenGate.pass(for: target.name) { session.reopen() }
    }

    private func leave(handedBack: Bool = false) {
        session.stop()
        onClose(handedBack)
    }

    private func toggleKeys(_ sideways: Bool) {
        withAnimation(moves) {
            if usesSystemKeyboard {
                useSystemKeyboard(false)
            } else if sideways {
                showsStrip.toggle()
            } else {
                showsKeys.toggle()
            }
        }
    }

    private func useSystemKeyboard(_ on: Bool) {
        usesSystemKeyboard = on
    }

    private func pressed(_ local: ScreenKey.Local, sideways: Bool) {
        switch local {
        case .password: asksPassword = true
        case .systemKeyboard: useSystemKeyboard(true)
        case .toggleKeyboard:
            // On its side there is no room for ours: the strip brings up iOS's.
            if sideways, !usesSystemKeyboard { useSystemKeyboard(true) } else { toggleKeys(sideways) }
        case .letters, .numbers, .symbols: break
        }
    }

    private func paste() {
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            Haptics.failure()
            return
        }
        session.typing.type(text)
    }

    private func handBack(done: Bool) {
        guard let handoff else { return }
        let connection = target.connection
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        session.letGo()
        Task {
            do {
                try await connection.answerHandoff(handoff.id, done: done, note: words.isEmpty ? nil : words)
                Haptics.success()
                leave(handedBack: true)
            } catch {
                failure = Failure(title: "Couldn’t Hand Back", message: error.plain)
            }
        }
    }

    private func followKeyboard(_ notification: Notification) {
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
              let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return }
        let height = max(0, window.bounds.maxY - window.convert(frame, from: nil).minY)
        withAnimation(moves) { systemKeyboardHeight = height }
        // Dismissed from the keyboard itself.
        if height == 0, usesSystemKeyboard, !showsPanel, !asksUnlock { usesSystemKeyboard = false }
    }
}

extension View {
    /// At exactly this frame of the enclosing stack.
    func placed(_ frame: CGRect) -> some View {
        self.frame(width: max(frame.width, 0), height: max(frame.height, 0))
            .offset(x: frame.minX, y: frame.minY)
    }
}

// MARK: - pieces

private struct ScreenProgress: View {
    let text: String

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().tint(.white)
            Text(text)
                .font(.klein(.subheadline).weight(.medium))
                .foregroundStyle(.white.opacity(0.9))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        // Often over a page of text.
        .background(.black.opacity(0.7), in: Capsule())
        .transition(.opacity)
        .accessibilityElement(children: .combine)
    }
}

private struct ScreenMessage<Actions: View>: View {
    let title: String
    let detail: String?
    @ViewBuilder let actions: () -> Actions

    var body: some View {
        VStack(spacing: 6) {
            Text(title)
                .font(.klein(.title3).weight(.semibold))
                .foregroundStyle(.white)
            if let detail {
                Text(detail)
                    .font(.klein(.subheadline))
                    .foregroundStyle(.white.opacity(0.7))
                    .fixedSize(horizontal: false, vertical: true)
            }
            actions().padding(.top, 8)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 28)
        .frame(maxWidth: 460)
    }
}

/// What the agent needs, and the way back to it.
private struct HandoffBar: View {
    let reason: String
    let onBack: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Text(reason)
                .font(.klein(.footnote))
                .foregroundStyle(.white.opacity(0.88))
                .lineLimit(2)
                .minimumScaleFactor(0.85)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Hand Back", action: onBack)
                .buttonStyle(.klein(.secondary, size: .small))
        }
        .padding(.leading, 18)
        .padding(.trailing, 6)
        .frame(maxHeight: .infinity)
        .background(Color(white: 0.11), in: Capsule())
        .padding(.horizontal, 8)
        .environment(\.colorScheme, .dark)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
    }
}

/// Back, the display, a password, and the rest in a menu, on glass as in the
/// system's own toolbars. On a phone on its side it splits to both ends,
/// beside the picture instead of over it.
private struct ScreenBar: View {
    let session: ScreenSession
    let sideways: Bool
    /// The picture runs under the buttons, whatever its colour there.
    let isOverPicture: Bool
    let showsKeys: Bool
    @Binding var fills: Bool
    let usesSystemKeyboard: Bool
    /// The password panel has the room, and the keyboard.
    let asksPassword: Bool
    /// The laptop's keys have one where Touch ID would be.
    let hasPasswordKey: Bool
    let laptopKeys: Binding<Bool>?
    let onBack: () -> Void
    let onPassword: () -> Void
    let onKeys: () -> Void
    let onSystemKeyboard: () -> Void
    let onPaste: () -> Void

    private var canType: Bool { session.phase == .live && !session.viewOnly }
    private var detail: String? { session.target.place.detail(session.viewOnly ? "view only" : nil) }

    var body: some View {
        Group {
            if sideways {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        back
                        // The room beside the picture is narrow; the name is said only when it needs saying.
                        if let detail {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(session.target.place.heading).fontWeight(.semibold).foregroundStyle(.white)
                                Text(detail).foregroundStyle(.white.opacity(0.7))
                            }
                            .font(.klein(.caption))
                            .frame(maxWidth: 96, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(6)
                            .background { if isOverPicture { RoundedRectangle(cornerRadius: 8).fill(.black.opacity(0.55)) } }
                            .allowsHitTesting(false)
                            .accessibilityElement(children: .combine)
                        }
                    }
                    Spacer()
                    VStack(spacing: 0) {
                        more
                        // A keyboard leaves room for only so many.
                        if session.displays.count > 1, !usesSystemKeyboard, !asksPassword { displays }
                        if canType, !asksPassword {
                            password
                            keys
                        }
                    }
                    .glass(Capsule())
                }
                .frame(maxHeight: .infinity, alignment: .top)
            } else {
                HStack(spacing: 10) {
                    back
                    VStack(alignment: .leading, spacing: 0) {
                        Text(session.target.place.heading)
                            .font(.klein(.headline))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                        if let detail {
                            Text(detail)
                                .font(.klein(.caption))
                                .foregroundStyle(.white.opacity(0.7))
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("screen-name")
                    Spacer(minLength: 4)
                    HStack(spacing: 0) {
                        if session.displays.count > 1 { displays }
                        if canType, !hasPasswordKey { password }
                        more
                    }
                    .glass(Capsule())
                }
                .frame(maxHeight: .infinity)
            }
        }
        .environment(\.colorScheme, .dark)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
    }

    private var back: some View {
        Button("Close Screen", systemImage: "chevron.left", action: onBack)
            .labelStyle(.iconOnly)
            .buttonStyle(.kleinFloating)
            .accessibilityIdentifier("screen-back")
    }

    /// Lit while the computer waits for one.
    private var password: some View {
        Button("Password", systemImage: "key.fill", action: onPassword)
            .labelStyle(.iconOnly)
            .buttonStyle(.klein(session.isSecure == true ? .primary : .plain, size: .icon))
            .animation(.easeOut(duration: 0.25), value: session.isSecure)
            .accessibilityHint(session.isSecure == true ? "The computer is asking for one" : "Types a password on the computer")
            .accessibilityIdentifier("screen-password")
    }

    private var keys: some View {
        Button(showsKeys ? "Hide Keys" : "Show Keys", systemImage: showsKeys ? "keyboard.chevron.compact.down" : "keyboard", action: onKeys)
            .labelStyle(.iconOnly)
            .buttonStyle(.klein(.plain, size: .icon))
            .accessibilityIdentifier("screen-keys")
    }

    private var displays: some View {
        Menu("Display", systemImage: "display.2") {
            Picker("Display", selection: Binding(
                get: { session.displayID ?? "" },
                set: { id in session.displays.first { $0.id == id }.map(session.choose) }
            )) {
                ForEach(session.displays) { Text($0.name).tag($0.id) }
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.klein(.plain, size: .icon))
        .accessibilityValue(session.display?.name ?? "")
    }

    private var more: some View {
        Menu("More", systemImage: "ellipsis") {
            Picker("Picture", selection: $fills) {
                Label("Fit", systemImage: "rectangle.arrowtriangle.2.inward").tag(false)
                Label("Fill", systemImage: "rectangle.arrowtriangle.2.outward").tag(true)
            }
            .pickerStyle(.palette)
            if session.phase == .live, session.hostViewOnly {
                Section { Text("View only, set under Remote Access on \(session.target.place.computer).") }
            }
            if canType {
                Section {
                    if !sideways {
                        Button(showsKeys ? "Hide Keyboard" : "Show Keyboard", systemImage: "keyboard.chevron.compact.down", action: onKeys)
                    }
                    Button(usesSystemKeyboard ? "Hide iOS Keyboard" : "Use iOS Keyboard", systemImage: "globe", action: onSystemKeyboard)
                    if let laptopKeys { Toggle("Full Keyboard", systemImage: "keyboard", isOn: laptopKeys) }
                    Button("Type Clipboard", systemImage: "doc.on.clipboard", action: onPaste)
                }
            }
            if session.phase == .live, !session.hostViewOnly {
                Section {
                    Toggle("View Only", systemImage: "eye", isOn: Binding(get: { session.watches }, set: { session.watches = $0 }))
                    if !session.viewOnly {
                        Button("Lock \(session.target.place.computer)", systemImage: "lock") { session.lock() }
                    }
                }
            }
            if let latency = session.latencyMs, session.phase == .live {
                Section { Text("Responds in \(latency) ms") }
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.klein(.plain, size: .icon))
        .accessibilityIdentifier("screen-more")
    }
}
