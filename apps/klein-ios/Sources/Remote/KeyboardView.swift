import SwiftUI
import UIKit

/// The keys. One UIKit view that takes every touch itself: ten fingers at
/// once, chords held for real, and no button to wait for.
final class KeyboardView: UIView {
    enum Board: Equatable {
        case laptop, thumbs, strip
    }

    private(set) var board = Board.laptop
    private(set) var platform = "macos"
    var engine: TypingEngine? {
        get { hands.engine }
        set {
            hands.engine = newValue
            refresh()
        }
    }
    var onLocal: (ScreenKey.Local) -> Void {
        get { hands.onLocal }
        set { hands.onLocal = newValue }
    }
    /// Something is down: keep the clock running.
    var onActivity: () -> Void = {}
    /// The computer asks for a password: its key says so.
    var wantsPassword = false { didSet { if wantsPassword != oldValue { refresh() } } }

    private let hands = KeyHands()
    private var layoutShifted = false
    private var caps: [KeyCapView] = []
    private var touchIDs: [UITouch: Int] = [:]
    private var nextTouch = 0
    private let tap = UIImpactFeedbackGenerator(style: .light)

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
        backgroundColor = .clear
        accessibilityIdentifier = "screen-keyboard"
        hands.onPlane = { [weak self] in self?.rebuild() }
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: KeyboardView, _) in view.refresh() }
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    func show(_ board: Board, platform: String) {
        guard board != self.board || platform != self.platform || caps.isEmpty else { return }
        self.board = board
        self.platform = platform
        hands.plane = .letters
        rebuild()
    }

    /// Redraws what the engine's state changes: sticky modifiers, capitals.
    func refresh() {
        if board == .thumbs, hands.plane == .letters, layoutShifted != engine?.shifted ?? false {
            rebuild()
            return
        }
        for (index, cap) in caps.enumerated() { cap.show(look(of: index)) }
    }

    /// Only the keys whose look a finger changed: the rest may still be settling.
    private func repaint() {
        for (index, cap) in caps.enumerated() where cap.look != look(of: index) { cap.show(look(of: index)) }
    }

    private var currentLayout: KeyLayout {
        switch board {
        case .laptop: return .laptop(platform)
        case .thumbs: return .thumbBoard(platform, plane: hands.plane, shifted: layoutShifted)
        case .strip: return .strip(platform, keyboardShown: false)
        }
    }

    private func rebuild() {
        layoutShifted = engine?.shifted ?? false
        place()
        // Same keys, other legends: keep the views, so nothing flickers.
        while caps.count > hands.placed.count { caps.removeLast().removeFromSuperview() }
        while caps.count < hands.placed.count {
            let cap = KeyCapView()
            cap.activate = { [weak self, weak cap] in
                guard let self, let cap, let index = caps.firstIndex(of: cap), index < hands.placed.count else { return }
                nextTouch += 1
                hands.strike(hands.placed[index].key, touch: nextTouch, now: CACurrentMediaTime())
                refresh()
            }
            addSubview(cap)
            caps.append(cap)
        }
        for (index, item) in hands.placed.enumerated() {
            caps[index].frame = item.frame
            caps[index].print(item.key, thumb: board != .laptop)
            caps[index].show(look(of: index))
        }
    }

    private func place() {
        let gap: CGFloat = board == .laptop ? min(max(bounds.width * 0.009, 4), 7) : (bounds.width > 560 ? 7 : 5.5)
        hands.placed = currentLayout.place(in: bounds, gap: gap)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if caps.isEmpty { return rebuild() }
        place()
        for (index, item) in hands.placed.enumerated() where index < caps.count { caps[index].frame = item.frame }
    }

    private func look(of index: Int) -> KeyCapView.Look {
        guard index < hands.placed.count else { return .up }
        let item = hands.placed[index]
        if hands.isDown(item) { return .pressed }
        switch item.key.kind {
        case .modifier(let modifier):
            switch engine?.latch(modifier) ?? .off {
            case .off: return .up
            case .armed: return .armed
            case .locked: return .locked
            }
        case .capsLock: return engine?.capsLock == true ? .lit : .up
        case .local(.password): return wantsPassword ? .locked : .up
        default: return .up
        }
    }

    // MARK: - touches

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        // Fingers land a little outside the caps.
        bounds.insetBy(dx: -6, dy: -5).contains(point)
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        self.point(inside: point, with: event) ? self : nil
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches.sorted(by: { $0.timestamp < $1.timestamp }) {
            nextTouch += 1
            guard hands.down(nextTouch, at: touch.location(in: self), now: touch.timestamp) else { continue }
            touchIDs[touch] = nextTouch
            tap.impactOccurred(intensity: 0.7)
        }
        repaint()
        onActivity()
        tap.prepare()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            if let id = touchIDs[touch] { hands.move(id, to: touch.location(in: self), now: touch.timestamp) }
        }
        repaint()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches.sorted(by: { $0.timestamp < $1.timestamp }) {
            if let id = touchIDs.removeValue(forKey: touch) { hands.up(id, now: touch.timestamp) }
        }
        repaint()
        onActivity()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            if let id = touchIDs.removeValue(forKey: touch) { hands.cancel(id, now: touch.timestamp) }
        }
        repaint()
    }
}

/// One key cap. It darkens and sinks a point; nothing pops up over the picture.
final class KeyCapView: UIView {
    enum Look { case up, pressed, armed, locked, lit }

    var activate: () -> Void = {}
    private let face = UIView()
    private let main = UILabel()
    private let upper = UILabel()
    private let symbol = UIImageView()
    private let light = UIView()
    private var key: ScreenKey?
    private var thumb = false
    private(set) var look = Look.up

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        face.layer.cornerCurve = .continuous
        addSubview(face)
        for label in [main, upper] {
            label.adjustsFontSizeToFitWidth = true
            label.minimumScaleFactor = 0.5
            label.baselineAdjustment = .alignCenters
            face.addSubview(label)
        }
        symbol.contentMode = .center
        face.addSubview(symbol)
        light.layer.cornerRadius = 2
        face.addSubview(light)
        layer.shadowOffset = CGSize(width: 0, height: 1)
        layer.shadowRadius = 0
        layer.shadowOpacity = 1
        isAccessibilityElement = true
        accessibilityTraits = .keyboardKey
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    override func accessibilityActivate() -> Bool {
        activate()
        return true
    }

    func print(_ key: ScreenKey, thumb: Bool) {
        self.key = key
        self.thumb = thumb
        accessibilityLabel = key.name
        accessibilityIdentifier = "key-" + (key.code.isEmpty ? key.name : key.code)
        main.text = key.label
        upper.text = key.upper
        upper.isHidden = key.upper == nil
        symbol.isHidden = key.symbol == nil
        setNeedsLayout()
    }

    func show(_ look: Look) {
        // Down is instant; letting go settles.
        let settles = self.look == .pressed && look != .pressed
        self.look = look
        accessibilityValue = switch look {
        case .armed: "On for the next key"
        case .locked, .lit: "On"
        default: nil
        }
        if settles, !UIAccessibility.isReduceMotionEnabled {
            UIView.animate(withDuration: 0.12, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState]) { self.paint() }
        } else {
            UIView.performWithoutAnimation { paint() }
        }
    }

    private func paint() {
        let accent = UIColor(Theme.fill)
        let fill: UIColor = switch look {
        case .up, .lit: KeyColors.cap
        case .pressed: KeyColors.pressed
        case .armed: accent.withAlphaComponent(0.24)
        case .locked: accent
        }
        // The armed tint sits on the cap's own colour.
        backgroundColor = look == .armed ? KeyColors.cap : .clear
        layer.cornerRadius = face.layer.cornerRadius
        layer.cornerCurve = .continuous
        face.backgroundColor = fill
        let ink: UIColor = look == .locked ? UIColor(Theme.onFill) : look == .armed ? UIColor(Theme.tint) : KeyColors.ink
        main.textColor = ink
        upper.textColor = ink
        symbol.tintColor = ink
        layer.shadowColor = (look == .pressed ? UIColor.clear : KeyColors.edge).resolvedColor(with: traitCollection).cgColor
        face.transform = look == .pressed ? CGAffineTransform(translationX: 0, y: 1) : .identity
        light.isHidden = key?.kind != .capsLock
        light.backgroundColor = look == .lit ? UIColor(red: 0.2, green: 0.84, blue: 0.4, alpha: 1) : KeyColors.ink.withAlphaComponent(0.18)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let key, bounds.width > 0 else { return }
        face.bounds = CGRect(origin: .zero, size: bounds.size)
        face.center = CGPoint(x: bounds.midX, y: bounds.midY)
        let height = bounds.height
        let full = min(height, bounds.width)
        face.layer.cornerRadius = min(thumb ? 8.5 : 7, height / 3.2)
        let word = key.label.count > 1
        let inset = CGRect(origin: .zero, size: bounds.size).insetBy(dx: thumb ? 3 : 7, dy: thumb ? 3 : 5)
        if thumb {
            main.font = .klein(fixed: word ? min(height * 0.32, 15) : min(height * 0.44, 25))
        } else {
            main.font = .klein(fixed: word ? min(max(height * 0.25, 8.5), 11) : min(full * 0.41, 18))
        }
        main.textAlignment = .center
        light.frame = .zero
        switch key.placement {
        case .center where key.upper != nil:
            // Two legends, one over the other, as printed on a number key.
            upper.font = .klein(fixed: min(full * 0.35, 15))
            main.font = upper.font
            upper.textAlignment = .center
            upper.frame = CGRect(x: 0, y: height * 0.1, width: bounds.width, height: height * 0.4)
            main.frame = CGRect(x: 0, y: height * 0.5, width: bounds.width, height: height * 0.4)
        case .center:
            main.frame = inset
            symbol.frame = CGRect(origin: .zero, size: bounds.size)
            setSymbol(key.symbol, size: thumb ? min(height * 0.36, 19) : min(height * 0.34, 14))
        case .leading, .trailing:
            // Words sit low, towards the keyboard's edge.
            main.textAlignment = key.placement == .leading ? .left : .right
            let line = main.font.lineHeight
            main.frame = CGRect(x: inset.minX, y: height < 40 ? (height - line) / 2 : height - line - 5, width: inset.width, height: line)
            if key.kind == .capsLock { light.frame = CGRect(x: height < 40 ? bounds.width - 9 : 8, y: height < 40 ? 5 : 8, width: 4, height: 4) }
        case .stacked:
            main.font = .klein(fixed: min(max(height * 0.2, 7.5), 9.5))
            let line = main.font.lineHeight
            main.frame = CGRect(x: 2, y: height - line - 4, width: bounds.width - 4, height: line)
            symbol.frame = CGRect(x: 0, y: 3, width: bounds.width, height: height - line - 8)
            setSymbol(key.symbol, size: min(height * 0.28, 13))
        }
        paint()
    }

    private func setSymbol(_ name: String?, size: CGFloat) {
        guard let name else { return symbol.image = nil }
        let filled = name == "shift" && (look == .armed || look == .locked)
        symbol.image = UIImage(
            systemName: filled ? "shift.fill" : name,
            withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: .regular)
        )
    }
}

/// Aluminium and white by day, black on graphite by night.
enum KeyColors {
    static let deck = dynamic(0xD3D5DA, 0x1B1B1D)
    static let cap = dynamic(0xFFFFFF, 0x3B3B3F)
    static let pressed = dynamic(0xB4B8C1, 0x5E5E64)
    static let ink = dynamic(0x1C1C1E, 0xF2F2F4)
    static let edge = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0, alpha: 0.55) : UIColor(hex: 0x5C6270, alpha: 0.45) }
    static let pad = dynamic(0xDFE1E5, 0x252528)
    static let padEdge = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.10) : UIColor(hex: 0x5C6270, alpha: 0.28) }

    private static func dynamic(_ light: UInt32, _ dark: UInt32) -> UIColor {
        UIColor { UIColor(hex: $0.userInterfaceStyle == .dark ? dark : light) }
    }
}
