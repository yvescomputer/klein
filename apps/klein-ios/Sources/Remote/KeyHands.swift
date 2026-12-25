import CoreGraphics
import Foundation

/// Which finger is on which key. A key is remembered itself, not where it was
/// on the board: the board can turn to its numbers under a finger, and that
/// finger's key must still be let go.
final class KeyHands {
    var engine: TypingEngine?
    /// The keys as they lie now.
    var placed: [KeyLayout.Placed] = []
    var plane = KeyLayout.Plane.letters
    /// Lay `placed` out again.
    var onPlane: () -> Void = {}
    var onLocal: (ScreenKey.Local) -> Void = { _ in }

    private var held: [Int: KeyLayout.Placed] = [:]

    func isDown(_ item: KeyLayout.Placed) -> Bool {
        held.values.contains { $0.key.code == item.key.code && $0.frame == item.frame }
    }

    /// False beside every key.
    func down(_ touch: Int, at point: CGPoint, now: Double) -> Bool {
        guard let item = item(at: point) else { return false }
        if case .local(let local) = item.key.kind, let turned = Self.plane(for: local) {
            // Planes turn at once, as on the iOS keyboard; fingers still on a key type it first.
            engine?.press(item.key, touch: touch, now: now)
            turn(to: turned)
            return true
        }
        held[touch] = item
        engine?.press(item.key, touch: touch, now: now)
        return true
    }

    func move(_ touch: Int, to point: CGPoint, now: Double) {
        // Off the key and it never happened.
        guard let item = held[touch], !item.frame.insetBy(dx: -14, dy: -14).contains(point) else { return }
        if case .modifier = item.key.kind { return }
        cancel(touch, now: now)
    }

    func up(_ touch: Int, now: Double) {
        guard let item = held.removeValue(forKey: touch) else { return }
        if case .local(let local) = item.key.kind { onLocal(local) } else { engine?.release(touch, now: now) }
    }

    func cancel(_ touch: Int, now: Double) {
        guard held.removeValue(forKey: touch) != nil else { return }
        engine?.cancel(touch, now: now)
    }

    /// VoiceOver's double tap: down and up again.
    func strike(_ key: ScreenKey, touch: Int, now: Double) {
        if case .local(let local) = key.kind {
            if let turned = Self.plane(for: local) { turn(to: turned) } else { onLocal(local) }
            return
        }
        engine?.press(key, touch: touch, now: now)
        engine?.release(touch, now: now + 0.05)
    }

    private func turn(to plane: KeyLayout.Plane) {
        self.plane = plane
        onPlane()
    }

    private func item(at point: CGPoint) -> KeyLayout.Placed? {
        var best: (item: KeyLayout.Placed, distance: CGFloat)?
        for item in placed {
            let dx = max(item.frame.minX - point.x, 0, point.x - item.frame.maxX)
            let dy = max(item.frame.minY - point.y, 0, point.y - item.frame.maxY)
            let distance = dx * dx + dy * dy
            if distance == 0 { return item }
            if distance < best?.distance ?? 400 { best = (item, distance) }
        }
        return best?.item
    }

    private static func plane(for local: ScreenKey.Local) -> KeyLayout.Plane? {
        switch local {
        case .letters: return .letters
        case .numbers: return .numbers
        case .symbols: return .symbols
        default: return nil
        }
    }
}
