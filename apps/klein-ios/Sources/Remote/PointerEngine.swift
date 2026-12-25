import CoreGraphics
import Foundation

/// Fingers on glass to what a pointer does: the trackpad (moves are relative)
/// and the picture itself (touches land where they are). No views and no
/// clock of its own.
final class PointerEngine {
    enum Surface { case trackpad, picture }

    enum Event: Equatable {
        /// Finger travel in points, and over how long.
        case nudge(dx: Double, dy: Double, seconds: Double)
        /// The pointer goes under the finger.
        case place(CGPoint)
        case click(RemoteButton, clicks: Int)
        case dragBegan
        case dragEnded
        /// Finger travel; the owner turns it into content points.
        case scroll(dx: Double, dy: Double, phase: RemoteScrollPhase)
        case zoom(by: Double, around: CGPoint, dx: Double, dy: Double)
        case zoomEnded
        /// Moves the picture under a finger, while zoomed in.
        case pan(dx: Double, dy: Double)
        /// Long enough to drag, or to right click on letting go.
        case pressed
    }

    let surface: Surface
    var emit: (Event) -> Void = { _ in }
    /// Whether a finger on the picture moves the picture.
    var isZoomed = false

    private static let tapLength = 0.24
    /// How far a finger that only taps may slip.
    private static let tapSlop = 9.0
    /// A tap that slipped far enough to move the pointer has to be this short,
    /// or placing the pointer exactly would click.
    private static let slipLength = 0.18
    /// Between a tap and what makes it a double tap or a drag.
    private static let tapGap = 0.28
    private static let longPress = 0.42

    private struct Finger {
        let start: CGPoint
        let since: Double
        var at: CGPoint
        var last: Double
    }

    private enum Mode {
        case idle
        /// One finger, not yet known what for.
        case undecided
        case moving
        case held
        case dragging
        case twoUndecided
        case scrolling
        case zooming
        /// Waits for every finger to lift.
        case spent
    }

    private var fingers: [Int: Finger] = [:]
    private var order: [Int] = []
    private var mode = Mode.idle
    private var began = 0.0
    private var mostFingers = 0
    private var travelled = 0.0
    private var lastMove = 0.0

    /// The last tap, while it can still become more.
    private var tapAt: (point: CGPoint, time: Double, clicks: Int)?

    private var spread = 0.0
    private var velocity = CGPoint.zero
    private var momentum: (velocity: CGPoint, last: Double)?

    init(_ surface: Surface) { self.surface = surface }

    var isDragging: Bool { if case .dragging = mode { return true } else { return false } }
    /// Whether `tick` has anything to time.
    var isTiming: Bool { momentum != nil || !fingers.isEmpty }

    // MARK: - touches

    func down(_ id: Int, at point: CGPoint, now: Double) {
        stopMomentum()
        fingers[id] = Finger(start: point, since: now, at: point, last: now)
        order.append(id)
        lastMove = now
        mostFingers = max(mostFingers, fingers.count)
        switch fingers.count {
        case 1:
            began = now
            mostFingers = 1
            travelled = 0
            mode = .undecided
            if let tap = tapAt, now - tap.time > Self.tapGap { tapAt = nil }
        case 2:
            switch mode {
            case .undecided, .moving:
                mode = .twoUndecided
                spread = distance()
                velocity = .zero
                tapAt = nil
            case .held:
                mode = .spent
            default:
                break
            }
        default:
            endGesture(now)
            mode = .spent
        }
    }

    /// Every finger that moved in one frame, together, so two fingers read as one motion.
    func move(_ moves: [(id: Int, point: CGPoint)], now: Double) {
        let before = center()
        var delta = CGPoint.zero
        let elapsed = max(now - lastMove, 0.001)
        lastMove = now
        for (id, point) in moves {
            guard var finger = fingers[id] else { continue }
            if id == order.first {
                delta = CGPoint(x: point.x - finger.at.x, y: point.y - finger.at.y)
            }
            finger.at = point
            finger.last = now
            fingers[id] = finger
        }
        guard let first = order.first.flatMap({ fingers[$0] }) else { return }
        travelled = max(travelled, hypot(first.at.x - first.start.x, first.at.y - first.start.y))
        switch mode {
        case .undecided:
            let again = surface == .trackpad && tapAt.map { first.since - $0.time <= Self.tapGap } == true
            guard travelled > (surface == .trackpad && !again ? 3 : Self.tapSlop) else { return }
            if again {
                // Tap, then down and away: a drag from where the pointer is.
                tapAt = nil
                mode = .dragging
                emit(.dragBegan)
            } else {
                tapAt = nil
                mode = .moving
            }
            // From where the finger landed, or slow starts would be lost.
            let whole = CGPoint(x: first.at.x - first.start.x, y: first.at.y - first.start.y)
            follow(first, whole, elapsed: max(now - first.since, 0.001))
        case .moving, .dragging:
            follow(first, delta, elapsed: elapsed)
        case .held:
            guard travelled > 6 else { return }
            mode = .dragging
            emit(.place(first.start))
            emit(.dragBegan)
            emit(.place(first.at))
        case .twoUndecided, .scrolling, .zooming:
            twoFingers(from: before, now: now, elapsed: elapsed)
        case .idle, .spent:
            break
        }
    }

    func up(_ id: Int, now: Double) {
        guard let finger = fingers.removeValue(forKey: id) else { return }
        order.removeAll { $0 == id }
        guard fingers.isEmpty else {
            // The rest of a two-finger tap may still be lifting.
            if case .twoUndecided = mode { return }
            if case .dragging = mode { return }
            endGesture(now)
            mode = .spent
            return
        }
        let quick = now - began < Self.tapLength + (mostFingers > 1 ? 0.08 : 0)
        switch mode {
        case .undecided where quick || surface == .trackpad && now - began < Self.longPress:
            tapped(finger.at, now: now)
        case .undecided where surface == .picture:
            // Slower than a tap, shorter than a hold: still a click.
            tapped(finger.at, now: now)
        case .moving where surface == .trackpad && now - began < Self.slipLength && travelled < Self.tapSlop:
            tapped(finger.at, now: now)
        case .twoUndecided where quick && mostFingers == 2 && travelled < Self.tapSlop:
            if surface == .picture { emit(.place(finger.start)) }
            emit(.click(.right, clicks: 1))
        case .held:
            emit(.place(finger.at))
            emit(.click(.right, clicks: 1))
        default:
            endGesture(now)
        }
        mode = .idle
    }

    /// The system took the touches: end what was going on without acting.
    func cancel(now: Double) {
        momentum = nil
        velocity = .zero
        endGesture(now)
        fingers.removeAll()
        order.removeAll()
        tapAt = nil
        mode = .idle
    }

    func tick(now: Double) {
        if case .undecided = mode, let first = order.first.flatMap({ fingers[$0] }), now - first.since >= Self.longPress {
            if surface == .picture {
                tapAt = nil
                mode = .held
                emit(.pressed)
            } else if let tap = tapAt, first.since - tap.time <= Self.tapGap {
                tapAt = nil
                mode = .dragging
                emit(.dragBegan)
            }
        }
        coast(now)
    }

    // MARK: - one finger

    private func follow(_ finger: Finger, _ delta: CGPoint, elapsed: Double) {
        switch surface {
        case .trackpad:
            emit(.nudge(dx: delta.x, dy: delta.y, seconds: elapsed))
        case .picture:
            if case .dragging = mode {
                emit(.place(finger.at))
            } else if isZoomed {
                emit(.pan(dx: delta.x, dy: delta.y))
            } else {
                emit(.place(finger.at))
            }
        }
    }

    /// Clicks at once, and again as a double click: what the computer does with
    /// each is what it would do with a mouse.
    private func tapped(_ point: CGPoint, now: Double) {
        let previous = tapAt.flatMap { tap in
            now - tap.time < Self.tapGap + Self.tapLength
                && (surface == .trackpad || hypot(tap.point.x - point.x, tap.point.y - point.y) < 40) ? tap : nil
        }
        let clicks = min((previous?.clicks ?? 0) + 1, 3)
        // A second tap counts where the first one was, or it wouldn't be a double click there.
        if surface == .picture, previous == nil { emit(.place(point)) }
        emit(.click(.left, clicks: clicks))
        tapAt = (previous?.point ?? point, now, clicks)
    }

    // MARK: - two fingers

    private func twoFingers(from before: CGPoint, now: Double, elapsed: Double) {
        guard fingers.count == 2 else { return }
        let middle = center()
        let delta = CGPoint(x: middle.x - before.x, y: middle.y - before.y)
        let apart = distance()
        if case .twoUndecided = mode {
            let starts = order.compactMap { fingers[$0]?.start }
            let origin = CGPoint(x: (starts[0].x + starts[1].x) / 2, y: (starts[0].y + starts[1].y) / 2)
            let slid = hypot(middle.x - origin.x, middle.y - origin.y)
            // One finger resting while the other moves is a pinch as well: the
            // middle then goes half as far as the gap grows.
            let pinched = abs(apart - spread)
            if pinched > 6, pinched > slid * 1.4 {
                guard pinched > 14 else { return }
                mode = .zooming
            } else if slid > 5 {
                mode = .scrolling
                emit(.scroll(dx: 0, dy: 0, phase: .begin))
            } else {
                return
            }
            if case .zooming = mode { spread = apart }
        }
        switch mode {
        case .scrolling:
            let step = Self.straighten(delta)
            let blend = 0.35
            velocity.x = velocity.x * (1 - blend) + step.x / elapsed * blend
            velocity.y = velocity.y * (1 - blend) + step.y / elapsed * blend
            if step != .zero { emit(.scroll(dx: step.x, dy: step.y, phase: .change)) }
        case .zooming:
            let factor = spread > 1 ? apart / spread : 1
            spread = apart
            emit(.zoom(by: factor, around: middle, dx: delta.x, dy: delta.y))
        default:
            break
        }
    }

    /// Mostly vertical is meant as vertical, and the same across.
    private static func straighten(_ delta: CGPoint) -> CGPoint {
        if abs(delta.y) > abs(delta.x) * 2.5 { return CGPoint(x: 0, y: delta.y) }
        if abs(delta.x) > abs(delta.y) * 2.5 { return CGPoint(x: delta.x, y: 0) }
        return delta
    }

    private func endGesture(_ now: Double) {
        switch mode {
        case .dragging:
            emit(.dragEnded)
        case .zooming:
            emit(.zoomEnded)
        case .scrolling:
            // A finger that stopped before lifting meant to stop.
            let rested = now - (fingers.values.map(\.last).max() ?? now) > 0.08
            emit(.scroll(dx: 0, dy: 0, phase: .end))
            if !rested, hypot(velocity.x, velocity.y) > 120 { momentum = (velocity, now) }
        default:
            break
        }
        velocity = .zero
    }

    // MARK: - momentum

    private func coast(_ now: Double) {
        guard var coasting = momentum else { return }
        let elapsed = min(now - coasting.last, 0.05)
        guard elapsed > 0 else { return }
        let decay = exp(-elapsed / 0.325)
        coasting.velocity.x *= decay
        coasting.velocity.y *= decay
        coasting.last = now
        guard hypot(coasting.velocity.x, coasting.velocity.y) > 12 else { return stopMomentum() }
        momentum = coasting
        emit(.scroll(dx: coasting.velocity.x * elapsed, dy: coasting.velocity.y * elapsed, phase: .momentum))
    }

    private func stopMomentum() {
        guard momentum != nil else { return }
        momentum = nil
        emit(.scroll(dx: 0, dy: 0, phase: .momentumEnd))
    }

    private func center() -> CGPoint {
        let points = order.prefix(2).compactMap { fingers[$0]?.at }
        guard !points.isEmpty else { return .zero }
        return CGPoint(
            x: points.reduce(0) { $0 + $1.x } / CGFloat(points.count),
            y: points.reduce(0) { $0 + $1.y } / CGFloat(points.count)
        )
    }

    private func distance() -> Double {
        let points = order.prefix(2).compactMap { fingers[$0]?.at }
        guard points.count == 2 else { return 0 }
        return hypot(points[0].x - points[1].x, points[0].y - points[1].y)
    }
}

/// How far the pointer goes for how fast the finger went: exact when slow,
/// across the whole display in one flick when fast.
enum PointerCurve {
    static func gain(speed: Double) -> Double {
        let t = min(max((speed - 40) / 1100, 0), 1)
        return 0.85 + 3.9 * t * t * (3 - 2 * t)
    }
}

/// Which part of the display is on screen, and where. `rect` is the whole
/// display in the view's coordinates; the view shows what falls inside it.
struct Viewport: Equatable {
    static let maxZoom = 6.0

    var bounds = CGSize.zero
    /// The display's size in its own points; only the ratio matters here.
    var display = CGSize(width: 16, height: 10)
    var fills = false
    private(set) var zoom = 1.0
    /// The display's point, as fractions, at the middle of the view.
    private(set) var center = CGPoint(x: 0.5, y: 0.5)

    init() {}

    private var base: CGSize {
        guard bounds.width > 0, bounds.height > 0, display.width > 0, display.height > 0 else { return .zero }
        let across = bounds.width / display.width
        let down = bounds.height / display.height
        let scale = fills ? max(across, down) : min(across, down)
        return CGSize(width: display.width * scale, height: display.height * scale)
    }

    var size: CGSize { CGSize(width: base.width * zoom, height: base.height * zoom) }

    var rect: CGRect {
        let size = size
        return CGRect(
            x: bounds.width / 2 - center.x * size.width, y: bounds.height / 2 - center.y * size.height,
            width: size.width, height: size.height
        )
    }

    /// Some of the display is outside the view.
    var isCropped: Bool { size.width > bounds.width + 1 || size.height > bounds.height + 1 }

    func fraction(at point: CGPoint) -> CGPoint {
        let rect = rect
        guard rect.width > 0, rect.height > 0 else { return CGPoint(x: 0.5, y: 0.5) }
        return CGPoint(
            x: min(max((point.x - rect.minX) / rect.width, 0), 1),
            y: min(max((point.y - rect.minY) / rect.height, 0), 1)
        )
    }

    func point(at fraction: CGPoint) -> CGPoint {
        let rect = rect
        return CGPoint(x: rect.minX + fraction.x * rect.width, y: rect.minY + fraction.y * rect.height)
    }

    mutating func zoom(to value: Double, around anchor: CGPoint) {
        let held = unclamped(anchor)
        zoom = min(max(value, 1), Self.maxZoom)
        if zoom < 1.04 { zoom = 1 }
        // Keep what was under the fingers under them.
        let size = size
        guard size.width > 0, size.height > 0 else { return }
        center.x = held.x - (anchor.x - bounds.width / 2) / size.width
        center.y = held.y - (anchor.y - bounds.height / 2) / size.height
        clamp()
    }

    mutating func pan(dx: Double, dy: Double) {
        let size = size
        guard size.width > 0, size.height > 0 else { return }
        center.x -= dx / size.width
        center.y -= dy / size.height
        clamp()
    }

    /// Moves towards showing `pointer` with some room around it. `ease` is how
    /// much of the way to go now; returns whether there is more to go.
    mutating func follow(_ pointer: CGPoint, ease: Double) -> Bool {
        let at = point(at: pointer)
        let room = CGSize(width: bounds.width * 0.22, height: bounds.height * 0.22)
        var dx = 0.0
        var dy = 0.0
        if at.x < room.width { dx = room.width - at.x } else if at.x > bounds.width - room.width { dx = bounds.width - room.width - at.x }
        if at.y < room.height { dy = room.height - at.y } else if at.y > bounds.height - room.height { dy = bounds.height - room.height - at.y }
        guard dx != 0 || dy != 0 else { return false }
        let before = center
        pan(dx: dx * ease, dy: dy * ease)
        return hypot((center.x - before.x) * size.width, (center.y - before.y) * size.height) > 0.2
    }

    /// Puts the display's point in the middle, as far as its edges allow.
    mutating func show(_ point: CGPoint) {
        center = point
        clamp()
    }

    mutating func clamp() {
        let size = size
        func limited(_ value: Double, _ view: Double, _ content: Double) -> Double {
            guard content > view else { return 0.5 }
            let margin = view / 2 / content
            return min(max(value, margin), 1 - margin)
        }
        center.x = limited(center.x, bounds.width, size.width)
        center.y = limited(center.y, bounds.height, size.height)
    }

    /// `fraction(at:)` past the display's edges too, for a zoom's anchor.
    private func unclamped(_ point: CGPoint) -> CGPoint {
        let rect = rect
        guard rect.width > 0, rect.height > 0 else { return CGPoint(x: 0.5, y: 0.5) }
        return CGPoint(x: (point.x - rect.minX) / rect.width, y: (point.y - rect.minY) / rect.height)
    }
}
