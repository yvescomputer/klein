import Foundation
import Observation
import UIKit

/// What to open: a computer, through the paired one that answers for it.
struct ScreenTarget: Identifiable, Equatable {
    let id = UUID()
    let connection: ServerConnection
    /// As in `RemoteComputer.id`.
    let computer: String
    let place: ScreenPlace
    var platform: String?
    var handoff: RemoteHandoff?

    var name: String { place.name }

    static func == (left: ScreenTarget, right: ScreenTarget) -> Bool { left.id == right.id }
}

/// Runs at the display's rate while someone needs it, and not otherwise.
@MainActor
final class ScreenClock: NSObject {
    private var link: CADisplayLink?
    private var clients: [String: (Double) -> Bool] = [:]

    /// `tick` returns whether it wants another.
    func run(_ name: String, _ tick: @escaping (Double) -> Bool) {
        clients[name] = tick
        guard link == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(step))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        clients.removeAll()
        link?.invalidate()
        link = nil
    }

    @objc private func step() {
        let now = CACurrentMediaTime()
        for (name, tick) in clients where !tick(now) { clients[name] = nil }
        if clients.isEmpty { stop() }
    }
}

/// One open screen: the link, what the computer says about itself, the
/// pointer and the keys. Survives a dropped link by asking for a new session.
@MainActor
@Observable
final class ScreenSession {
    enum Phase: Equatable {
        case opening
        case live
        case reconnecting
        /// Over until the person does something about it.
        case ended(Ending)
    }

    struct Ending: Equatable {
        let title: String
        let message: String
        /// Asking again could work.
        var canReopen = true
    }

    let target: ScreenTarget
    private(set) var phase = Phase.opening
    private(set) var platform: String
    private(set) var displays: [RemoteDisplay] = []
    private(set) var displayID: String?
    private(set) var isLocked = false
    /// A password field has the computer's keyboard. Nil where that can't be told.
    private(set) var isSecure: Bool?
    private(set) var isAsleep = false
    private(set) var hostViewOnly = false
    private(set) var stalled: String?
    private(set) var hasPicture = false
    private(set) var latencyMs: Int?
    /// Live, but nothing has answered for a moment: what is typed may not arrive.
    private(set) var isQuiet = false
    /// Trying for long enough to say so.
    private(set) var isStruggling = false
    /// Look, don't touch: the person's choice, or the computer's.
    var watches = false { didSet { if watches { letGo() } } }
    var viewOnly: Bool { watches || hostViewOnly }

    /// The pointer, as fractions of the display.
    @ObservationIgnored private(set) var pointer = CGPoint(x: 0.5, y: 0.5)
    @ObservationIgnored private(set) var pointerShown = true
    /// The computer draws the pointer into the picture itself.
    @ObservationIgnored private(set) var drawsPointer = true
    @ObservationIgnored private var movedAt = 0.0
    @ObservationIgnored private var owesMove = false
    @ObservationIgnored private var heldButton: (which: RemoteButton, clicks: Int)?
    /// How far in the picture is, so the trackpad gets finer with it.
    @ObservationIgnored var zoom = 1.0

    @ObservationIgnored let video: ScreenVideo
    @ObservationIgnored let clock = ScreenClock()
    @ObservationIgnored let typing = TypingEngine()
    @ObservationIgnored weak var canvas: ScreenCanvas?
    @ObservationIgnored weak var keyboard: KeyboardView?

    @ObservationIgnored private var link: ScreenLink?
    @ObservationIgnored private var remoteSession: String?
    @ObservationIgnored private var opener: Task<Void, Never>?
    @ObservationIgnored private var heartbeat: Task<Void, Never>?
    @ObservationIgnored private var viewSettles: Task<Void, Never>?
    @ObservationIgnored private var heardAt = 0.0
    @ObservationIgnored private var viewSize: CGSize?
    @ObservationIgnored private var sentView: CGSize?
    @ObservationIgnored private var answers: [Int: CheckedContinuation<String?, Never>] = [:]
    @ObservationIgnored private let linkBox = LinkBox()
    @ObservationIgnored private var suspended = false
    @ObservationIgnored private var retries = ScreenRetries()
    @ObservationIgnored private var firstWait = 0.0

    /// The video queue talks to whichever link is up.
    private final class LinkBox: @unchecked Sendable {
        private let lock = NSLock()
        private weak var link: ScreenLink?
        func set(_ link: ScreenLink?) { lock.withLock { self.link = link } }
        func send(_ message: RemoteMessage) { lock.withLock { link }?.send(message) }
    }

    init(_ target: ScreenTarget) {
        self.target = target
        platform = target.platform ?? "macos"
        video = ScreenVideo()
        let box = linkBox
        video.onAck = { box.send(.ack($0)) }
        video.onRefresh = { box.send(.refresh) }
        video.onPicture = { [weak self] in self?.hasPicture = true }
        typing.send = { [weak self] in self?.send($0) }
        typing.onChange = { [weak self] in self?.keyboard?.refresh() }
    }

    var display: RemoteDisplay? { displays.first { $0.id == displayID } ?? displays.first }
    var aspect: Double {
        guard let display, display.width > 0, display.height > 0 else { return 1.6 }
        return display.width / display.height
    }

    // MARK: - opening

    func start() {
        guard opener == nil, link == nil else { return }
        if case .ended = phase { phase = .opening }
        opener = Task { [weak self] in
            await self?.open()
            self?.opener = nil
        }
        if heartbeat == nil { heartbeat = Task { [weak self] in await self?.beat() } }
    }

    /// Ends it from here, for good.
    func stop() {
        letGo()
        opener?.cancel()
        opener = nil
        heartbeat?.cancel()
        heartbeat = nil
        viewSettles?.cancel()
        clock.stop()
        dropLink()
        if let remoteSession {
            let connection = target.connection
            Task { await connection.closeScreen(remoteSession) }
        }
        remoteSession = nil
        settleAnswers("The screen was closed.")
    }

    private func open() async {
        let connection = target.connection
        let name = target.name
        let began = CACurrentMediaTime()
        var wait = 0.2
        if firstWait > 0 { try? await Task.sleep(for: .seconds(firstWait)) }
        while !Task.isCancelled {
            isStruggling = CACurrentMediaTime() - began > 10
            if connection.status.needsUser {
                return finish(Ending(title: "Can’t connect", message: "\(connection.server.name) needs your attention on the home screen first.", canReopen: false))
            }
            guard connection.status == .connected else {
                if phase == .opening, isStruggling {
                    return finish(Ending(title: "Can’t reach \(connection.server.name)", message: "Check that Klein is open on it and that Tailscale is connected on both devices."))
                }
                connection.wake()
                try? await Task.sleep(for: .seconds(0.4))
                continue
            }
            guard let url = ScreenLink.url(server: connection.server.url) else {
                return finish(Ending(title: "Pair again first", message: "This connection isn’t encrypted. Scan a fresh pairing code to open \(name)’s screen.", canReopen: false))
            }
            do {
                let opened = try await connection.openScreen(
                    computer: target.computer, display: displayID, handoff: target.handoff?.id, device: UIDevice.current.name
                )
                guard !Task.isCancelled else {
                    await connection.closeScreen(opened.session)
                    return
                }
                remoteSession = opened.session
                attach(url: url, ticket: opened.ticket, fingerprint: connection.server.fingerprint)
                // `hello` is the first thing it says; silence means try again.
                for _ in 0..<80 {
                    try? await Task.sleep(for: .milliseconds(100))
                    if Task.isCancelled || phase == .live { return }
                    if case .ended = phase { return }
                    if link == nil { break }
                }
                if link != nil { dropLink() }
            } catch let error as WireError {
                // Coming back, the computer may need a while itself, unless
                // someone turned this off there.
                if phase == .reconnecting { await connection.refreshRemote() }
                let isOff = connection.remoteComputers.first { $0.id == target.computer }?.unavailable == "off"
                if phase == .opening || isOff || CACurrentMediaTime() - began > 60 {
                    return finish(Ending(title: "Can’t open \(name)", message: error.localizedDescription))
                }
            } catch {
                // The control link went: it reconnects by itself.
            }
            if phase == .opening, isStruggling {
                return finish(Ending(title: "Can’t open \(name)", message: "It didn’t answer in time."))
            }
            try? await Task.sleep(for: .seconds(wait))
            wait = min(wait * 1.8, 3)
        }
    }

    private func attach(url: URL, ticket: String, fingerprint: String?) {
        dropLink()
        video.reset()
        sentView = nil
        heardAt = CACurrentMediaTime()
        let video = video
        let link = ScreenLink(
            url: url, ticket: ticket, fingerprint: fingerprint,
            onVideo: { video.receive($0) },
            onEvent: { [weak self] in self?.receive($0) },
            onClose: { [weak self] in self?.lost() }
        )
        self.link = link
        linkBox.set(link)
    }

    private func dropLink() {
        linkBox.set(nil)
        link?.close()
        link = nil
    }

    /// The link went without a word: keep the picture and get another.
    private func lost(_ why: String? = nil) {
        dropLink()
        settleAnswers("The connection dropped. Look at the screen before trying again.")
        typing.letGo()
        heldButton = nil
        owesMove = false
        // While opening, whoever asked is still asking. Coming back, only what the computer says counts.
        guard phase == .live || phase == .reconnecting && why != nil else { return }
        guard let wait = retries.lost(at: CACurrentMediaTime()) else {
            return finish(Ending(title: "The screen keeps closing", message: why ?? "\(target.place.opening) ended it again and again. Look at Klein there."))
        }
        firstWait = wait
        phase = .reconnecting
        if !suspended { start() }
    }

    private func finish(_ ending: Ending) {
        dropLink()
        settleAnswers(ending.message)
        typing.letGo()
        heldButton = nil
        phase = .ended(ending)
        isStruggling = false
    }

    /// Asks again after an ending.
    func reopen() {
        guard case .ended = phase else { return }
        phase = .opening
        retries = ScreenRetries()
        firstWait = 0
        isStruggling = false
        start()
    }

    // MARK: - coming and going

    /// Off screen: nothing stays held, and no video is sent to nobody.
    func suspend() {
        guard !suspended else { return }
        letGo()
        transmit(.pause)
        suspended = true
    }

    func resume() {
        guard suspended else { return }
        suspended = false
        video.recover()
        if link != nil {
            transmit(.resume)
            let asked = CACurrentMediaTime()
            // The silence while away was ours, not the computer's.
            heardAt = asked
            transmit(.ping(at: asked * 1000))
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(1.5))
                guard let self, phase == .live, !suspended, heardAt <= asked else { return }
                lost()
            }
        } else if phase == .reconnecting {
            start()
        }
    }

    // MARK: - what the computer says

    private func receive(_ event: RemoteEvent) {
        heardAt = CACurrentMediaTime()
        switch event {
        case .hello(let hello):
            platform = hello.platform
            displays = hello.displays
            displayID = hello.display
            isLocked = hello.locked
            hostViewOnly = hello.viewOnly
            drawsPointer = !hello.cursor
            phase = .live
            retries.shown(at: CACurrentMediaTime())
            isStruggling = false
            canvas?.displayChanged()
            settleView(now: true)
            if !viewOnly { transmit(.wake) }
            if suspended { transmit(.pause) }
        case .displays(let all, let current):
            displays = all
            displayID = current
            canvas?.displayChanged()
            settleView(now: true)
        case .state(let locked, let secure, let asleep):
            isLocked = locked
            if secure != isSecure {
                isSecure = secure
                keyboard?.wantsPassword = secure == true
            }
            isAsleep = asleep
        case .cursor(let x, let y, let visible, let image):
            // Our own move is on its way there; an older place would tug it back.
            if CACurrentMediaTime() - movedAt > 0.25, heldButton == nil {
                pointer = CGPoint(x: min(max(x, 0), 1), y: min(max(y, 0), 1))
            }
            pointerShown = visible
            if let image { canvas?.useCursor(image) }
            canvas?.pointerMoved()
        case .cursorImage(let image):
            canvas?.learnCursor(image)
        case .typed(let id, let ok, let message), .unlocked(let id, let ok, let message):
            answers.removeValue(forKey: id)?.resume(returning: ok ? nil : message ?? "That didn’t work. Try again.")
        case .pong(let at):
            latencyMs = max(1, Int(CACurrentMediaTime() * 1000 - at))
        case .stalled(let message):
            stalled = message
        case .end(let reason, let message):
            ended(reason, message)
        case .unknown:
            break
        }
    }

    private func ended(_ reason: String, _ message: String?) {
        let name = target.name
        let opening = target.place.opening
        remoteSession = nil
        switch reason {
        case "closed",
             "failed" where phase != .opening:
            // Nobody's decision: the control link went, Klein is restarting there, or its screen helper is.
            lost(message)
        case "stopped":
            finish(Ending(title: "Stopped", message: message ?? "Someone ended this at \(name)."))
        case "replaced":
            finish(Ending(title: "Open on another device", message: message ?? "Another device took over \(name)."))
        case "off":
            finish(Ending(title: "Remote control is off", message: message ?? "It was turned off on \(name). Turn it on there to come back.", canReopen: false))
        case "idle":
            finish(Ending(title: "Still there?", message: message ?? "Nothing happened for a while, so the screen was closed."))
        case "handoff-ended":
            finish(Ending(title: "All done", message: message ?? "The agent no longer needs you here.", canReopen: false))
        default:
            finish(Ending(title: "The screen closed", message: message ?? "\(opening) ended the session."))
        }
    }

    // MARK: - what the person does

    private func transmit(_ message: RemoteMessage) { link?.send(message) }

    /// Input, which never comes from a session that only watches, nor from one
    /// nobody has come back to yet.
    private func send(_ message: RemoteMessage) {
        guard phase == .live, !viewOnly, !suspended else { return }
        transmit(message)
    }

    /// Lets go of every key and button, here and there.
    func letGo() {
        typing.letGo()
        if let held = heldButton {
            button(held.which, down: false, clicks: held.clicks)
            heldButton = nil
        }
        transmit(.release)
    }

    func choose(_ display: RemoteDisplay) {
        guard display.id != displayID else { return }
        letGo()
        transmit(.display(display.id))
    }

    func lock() { send(.lock) }
    func wake() { send(.wake) }

    /// Keeps text timers and sent moves going while something is happening.
    func keysActive() {
        clock.run("keys") { [weak self] now in
            guard let self, typing.isTiming else { return false }
            typing.poll(now: now)
            return true
        }
    }

    func nudge(dx: Double, dy: Double, seconds: Double) {
        guard let display else { return }
        let gain = PointerCurve.gain(speed: hypot(dx, dy) / seconds) * display.width / 1500 / pow(zoom, 0.8)
        place(CGPoint(x: pointer.x + dx * gain / display.width, y: pointer.y + dy * gain / display.height))
    }

    func place(_ fraction: CGPoint) {
        guard !viewOnly else { return }
        pointer = CGPoint(x: min(max(fraction.x, 0), 1), y: min(max(fraction.y, 0), 1))
        pointerShown = true
        movedAt = CACurrentMediaTime()
        owesMove = true
        canvas?.pointerMoved()
        // One move a frame says everything the ones between would have.
        clock.run("moves") { [weak self] _ in
            guard let self, owesMove else { return false }
            guard link?.isCongested == false else { return link != nil }
            owesMove = false
            send(.move(x: Self.rounded(pointer.x), y: Self.rounded(pointer.y)))
            return true
        }
    }

    func click(_ which: RemoteButton, clicks: Int) {
        guard !viewOnly else { return }
        typing.willPoint()
        button(which, down: true, clicks: clicks)
        button(which, down: false, clicks: clicks)
        typing.didPoint()
        Haptics.impact()
    }

    func beginDrag(_ which: RemoteButton = .left, clicks: Int = 1) {
        guard !viewOnly, heldButton == nil else { return }
        typing.willPoint()
        button(which, down: true, clicks: clicks)
        heldButton = (which, clicks)
        Haptics.selection()
    }

    func endDrag() {
        guard let held = heldButton else { return }
        heldButton = nil
        button(held.which, down: false, clicks: held.clicks)
        typing.didPoint()
    }

    private func button(_ which: RemoteButton, down: Bool, clicks: Int) {
        owesMove = false
        send(.button(which, down: down, x: Self.rounded(pointer.x), y: Self.rounded(pointer.y), clicks: clicks))
    }

    /// Finger travel, which content follows; the wire counts the other way.
    func scroll(dx: Double, dy: Double, scale: Double, phase: RemoteScrollPhase) {
        if phase == .begin { typing.willPoint() }
        send(.scroll(dx: Self.tenth(-dx * scale), dy: Self.tenth(-dy * scale), phase: phase))
        if phase == .end { typing.didPoint() }
    }

    private static func rounded(_ value: Double) -> Double { (value * 100_000).rounded() / 100_000 }
    private static func tenth(_ value: Double) -> Double { (value * 10).rounded() / 10 + 0 }

    // MARK: - passwords

    /// Types a password on the computer. Nil when it was typed, or why not.
    func typeSecret(_ secret: String, enter: Bool) async -> String? {
        await ask(within: 12) { .text(id: $0, secret, enter: enter, secret: true) }
    }

    func unlock(_ password: String) async -> String? {
        await ask(within: 25) { .unlock(id: $0, password: password) }
    }

    private func ask(within seconds: Double, _ message: (Int) -> RemoteMessage) async -> String? {
        guard phase == .live, !suspended else { return "\(target.place.opening) isn’t connected right now." }
        guard !viewOnly else { return "This screen is view only." }
        let id = typing.nextID()
        let name = target.place.opening
        let message = message(id)
        let timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.answers.removeValue(forKey: id)?
                .resume(returning: "\(name) didn’t answer. Look at the screen before trying again.")
        }
        defer { timeout.cancel() }
        return await withCheckedContinuation { continuation in
            answers[id] = continuation
            transmit(message)
        }
    }

    private func settleAnswers(_ message: String) {
        let waiting = answers
        answers.removeAll()
        for continuation in waiting.values { continuation.resume(returning: message) }
    }

    // MARK: - the picture's size

    /// The whole display's size on this screen, in pixels, zoom included.
    func showsPicture(_ size: CGSize) {
        guard size.width >= 16, size.height >= 16, size != viewSize else { return }
        viewSize = size
        settleView(now: sentView == nil)
    }

    /// Asks for that size once it stops changing.
    private func settleView(now: Bool) {
        viewSettles?.cancel()
        viewSettles = Task { [weak self] in
            if !now {
                try? await Task.sleep(for: .seconds(0.35))
                if Task.isCancelled { return }
            }
            guard let self, let viewSize, phase == .live, let display else { return }
            // The display has no more than this to give.
            let most = CGSize(width: display.width * display.scale, height: display.height * display.scale)
            let scale = min(1, most.width / viewSize.width, most.height / viewSize.height)
            let size = CGSize(width: (viewSize.width * scale / 2).rounded() * 2, height: (viewSize.height * scale / 2).rounded() * 2)
            guard size != sentView, size.width >= 16, size.height >= 16 else { return }
            sentView = size
            transmit(.view(width: Int(size.width), height: Int(size.height), fps: 60))
        }
    }

    // MARK: - heartbeat

    /// Often while something is held down (the host lets go when it stops
    /// hearing us), now and then otherwise, for the latency and a dead link.
    private func beat() async {
        var idle = 0
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(250))
            let quiet = phase == .live && !suspended && CACurrentMediaTime() - heardAt > 3.5
            if quiet != isQuiet { isQuiet = quiet }
            guard link != nil, !suspended else { continue }
            idle += 1
            guard typing.isHolding || heldButton != nil || idle >= 8 else { continue }
            idle = 0
            let now = CACurrentMediaTime()
            if phase == .live, now - heardAt > 7 {
                lost()
                continue
            }
            transmit(.ping(at: (now * 1000).rounded()))
        }
    }
}
