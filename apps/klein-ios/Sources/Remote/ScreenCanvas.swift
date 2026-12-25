import AVFoundation
import GameController
import SwiftUI
import UIKit

/// The picture: video, the pointer over it, and fingers directly on it.
final class ScreenCanvas: UIView {
    private let session: ScreenSession
    private let stage = VideoStage()
    private let arrow = UIImageView()
    private let touch = PointerEngine(.picture)
    private(set) var viewport = Viewport()
    private var fingers: [UITouch: Int] = [:]
    private var nextFinger = 0
    private var mouse: UITouch?
    private var cursors: [String: (image: UIImage, size: CGSize, hot: CGPoint)] = [:]
    private var cursorOrder: [String] = []
    private var cursor: String?
    /// The finger is moving the picture, or just did: don't pull it back.
    private var handled = false
    /// Where a finger last tapped.
    private var tappedAt = CGPoint.zero

    init(_ session: ScreenSession) {
        self.session = session
        super.init(frame: .zero)
        backgroundColor = .black
        clipsToBounds = true
        isMultipleTouchEnabled = true
        stage.show(session.video.layer)
        addSubview(stage)
        arrow.image = Self.plainArrow
        arrow.layer.shadowOpacity = 0.35
        arrow.layer.shadowRadius = 1.5
        arrow.layer.shadowOffset = CGSize(width: 0, height: 1)
        addSubview(arrow)
        touch.emit = { [weak self] in self?.handle($0) }
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered)))
        let wheel = UIPanGestureRecognizer(target: self, action: #selector(scrolled))
        wheel.allowedScrollTypesMask = .all
        wheel.allowedTouchTypes = []
        addGestureRecognizer(wheel)
        isAccessibilityElement = true
        accessibilityIdentifier = "screen-picture"
        accessibilityTraits = [.image, .allowsDirectInteraction]
        accessibilityLabel = "Screen of \(session.target.name)"
        NotificationCenter.default.addObserver(self, selector: #selector(takeKeys), name: .GCKeyboardDidConnect, object: nil)
        session.canvas = self
        displayChanged()
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    // MARK: - layout

    var fills: Bool {
        get { viewport.fills }
        set {
            guard newValue != viewport.fills else { return }
            viewport.fills = newValue
            // Whatever was looked at before, what comes next happens at the pointer.
            handled = false
            viewport.show(session.pointer)
            settle(animated: true)
        }
    }

    func displayChanged() {
        if let display = session.display { viewport.display = CGSize(width: display.width, height: display.height) }
        settle(animated: false)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard viewport.bounds != bounds.size else { return }
        viewport.bounds = bounds.size
        if !handled { viewport.show(session.pointer) }
        settle(animated: false)
    }

    private func settle(animated: Bool) {
        viewport.clamp()
        touch.isZoomed = viewport.isCropped
        // Soft corners while all of it shows, as on the computer's own display.
        stage.layer.cornerRadius = viewport.isCropped ? 0 : 7
        session.zoom = viewport.zoom
        let change = {
            self.stage.frame = self.viewport.rect
            self.stage.layoutIfNeeded()
            self.pointerMoved(follows: false)
        }
        if animated, !UIAccessibility.isReduceMotionEnabled {
            UIView.animate(withDuration: 0.38, delay: 0, usingSpringWithDamping: 0.88, initialSpringVelocity: 0, options: [.allowUserInteraction, .beginFromCurrentState], animations: change)
        } else {
            change()
        }
        let scale = window?.screen.scale ?? traitCollection.displayScale
        let size = viewport.size
        session.showsPicture(CGSize(width: size.width * scale, height: size.height * scale))
    }

    /// Zoom from the trackpad: around the pointer.
    func zoom(by factor: Double) {
        zoom(by: factor, around: viewport.point(at: session.pointer))
    }

    private func zoom(by factor: Double, around point: CGPoint) {
        viewport.zoom(to: viewport.zoom * factor, around: point)
        settle(animated: false)
    }

    // MARK: - pointer

    func pointerMoved(follows: Bool = true) {
        let scale = viewport.display.width > 0 ? viewport.size.width / viewport.display.width : 1
        // True to size when large, never too small to find.
        let drawn = max(scale, 0.62)
        let look = cursor.flatMap { cursors[$0] }
        let size = look?.size ?? CGSize(width: 17, height: 24)
        let hot = look?.hot ?? CGPoint(x: 2, y: 2)
        let at = viewport.point(at: session.pointer)
        arrow.image = look?.image ?? Self.plainArrow
        arrow.frame = CGRect(x: at.x - hot.x * drawn, y: at.y - hot.y * drawn, width: size.width * drawn, height: size.height * drawn)
        arrow.isHidden = session.drawsPointer || !session.pointerShown || session.viewOnly || !session.hasPicture
        guard follows, viewport.isCropped, !handled else { return }
        session.clock.run("follow") { [weak self] _ in
            guard let self, viewport.isCropped, !handled else { return false }
            let ease = UIAccessibility.isReduceMotionEnabled ? 1 : 0.16
            let more = viewport.follow(session.pointer, ease: ease)
            stage.frame = viewport.rect
            pointerMoved(follows: false)
            return more
        }
    }

    func learnCursor(_ cursor: RemoteEvent.CursorImage) {
        guard cursor.width > 0, cursor.height > 0, cursor.width <= 512, cursor.height <= 512,
              let data = Data(base64Encoded: cursor.png), let image = UIImage(data: data) else { return }
        if cursors[cursor.id] == nil { cursorOrder.append(cursor.id) }
        cursors[cursor.id] = (image, CGSize(width: cursor.width, height: cursor.height), CGPoint(x: cursor.hotX, y: cursor.hotY))
        if cursorOrder.count > 64 { cursors[cursorOrder.removeFirst()] = nil }
        pointerMoved(follows: false)
    }

    func useCursor(_ id: String) { cursor = id }

    /// The arrow everyone knows, until the computer sends its own.
    private static let plainArrow: UIImage = {
        let path = UIBezierPath()
        path.move(to: CGPoint(x: 2, y: 2))
        for point in [(2, 18.5), (5.9, 14.9), (8.4, 20.9), (11.3, 19.7), (8.8, 13.8), (14, 13.6)] {
            path.addLine(to: CGPoint(x: point.0, y: point.1))
        }
        path.close()
        path.lineJoinStyle = .round
        return UIGraphicsImageRenderer(size: CGSize(width: 17, height: 24)).image { _ in
            UIColor.white.setStroke()
            path.lineWidth = 2.6
            path.stroke()
            UIColor.black.setFill()
            path.fill()
        }
    }()

    // MARK: - fingers

    private func handle(_ event: PointerEngine.Event) {
        switch event {
        case .place(let point):
            tappedAt = point
            session.place(viewport.fraction(at: point))
        case .click(_, let clicks) where session.viewOnly:
            // Nothing to click: twice looks closer, and back.
            if clicks == 2 { toggleZoom(tappedAt) }
        case .click(let button, let clicks):
            session.click(button, clicks: clicks)
        case .pressed:
            if !session.viewOnly { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
        case .dragBegan:
            session.beginDrag()
        case .dragEnded:
            session.endDrag()
        case .scroll(let dx, let dy, let phase):
            if session.viewOnly {
                viewport.pan(dx: dx, dy: dy)
                stage.frame = viewport.rect
                return
            }
            // The content keeps up with the fingers on it.
            let scale = viewport.size.width > 0 ? viewport.display.width / viewport.size.width : 1
            session.scroll(dx: dx, dy: dy, scale: scale, phase: phase)
        case .zoom(let factor, let point, let dx, let dy):
            handled = true
            viewport.zoom(to: viewport.zoom * factor, around: point)
            viewport.pan(dx: dx, dy: dy)
            settle(animated: false)
        case .zoomEnded:
            break
        case .pan(let dx, let dy):
            handled = true
            viewport.pan(dx: dx, dy: dy)
            stage.frame = viewport.rect
            pointerMoved(follows: false)
        case .nudge:
            break
        }
    }

    private func toggleZoom(_ point: CGPoint) {
        handled = true
        viewport.zoom(to: viewport.zoom > 1.05 ? 1 : 2.5, around: point)
        settle(animated: true)
        Haptics.selection()
    }

    /// The trackpad has the pointer again: the picture follows it.
    func releasePicture() { handled = false }

    private func keepTime() {
        session.clock.run("picture") { [weak self] now in
            guard let self, touch.isTiming else { return false }
            touch.tick(now: now)
            return true
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        takeKeys()
        for touch in touches {
            if touch.type == .indirectPointer {
                mouse = touch
                session.place(viewport.fraction(at: touch.location(in: self)))
                let secondary = event?.buttonMask.contains(.secondary) == true
                session.beginDrag(secondary ? .right : .left, clicks: min(max(touch.tapCount, 1), 3))
                continue
            }
            nextFinger += 1
            fingers[touch] = nextFinger
            self.touch.down(nextFinger, at: touch.location(in: self), now: touch.timestamp)
        }
        keepTime()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let mouse, touches.contains(mouse) { session.place(viewport.fraction(at: mouse.location(in: self))) }
        let moves = touches.compactMap { touch in fingers[touch].map { (id: $0, point: touch.location(in: self)) } }
        if !moves.isEmpty { touch.move(moves, now: touches.first?.timestamp ?? CACurrentMediaTime()) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            if touch == mouse {
                mouse = nil
                session.endDrag()
            }
            if let id = fingers.removeValue(forKey: touch) { self.touch.up(id, now: touch.timestamp) }
        }
        keepTime()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if mouse != nil { session.endDrag() }
        mouse = nil
        fingers.removeAll()
        touch.cancel(now: CACurrentMediaTime())
    }

    @objc private func hovered(_ hover: UIHoverGestureRecognizer) {
        guard mouse == nil, hover.state == .changed || hover.state == .began else { return }
        session.place(viewport.fraction(at: hover.location(in: self)))
    }

    @objc private func scrolled(_ wheel: UIPanGestureRecognizer) {
        let delta = wheel.translation(in: self)
        wheel.setTranslation(.zero, in: self)
        let phase: RemoteScrollPhase = wheel.state == .began ? .begin : wheel.state == .changed ? .change : .end
        session.scroll(dx: delta.x, dy: delta.y, scale: 1.4, phase: phase)
    }

    // MARK: - attached keyboards

    override var canBecomeFirstResponder: Bool { true }
    /// A menu over the view that has the keys would raise the iOS keyboard.
    private let noKeyboard = UIView()
    override var inputView: UIView? { noKeyboard }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        takeKeys()
    }

    /// Nothing else on this screen is being typed into. A field that goes away
    /// leaves the keys with nobody, so take them back.
    var wantsKeys = false {
        didSet {
            // After this pass: focus changes lay the screen out again.
            if wantsKeys, !oldValue { DispatchQueue.main.async { [weak self] in self?.takeKeys() } }
        }
    }

    /// Only worth having with a keyboard attached.
    @objc func takeKeys() {
        if wantsKeys, window != nil, !isFirstResponder, GCKeyboard.coalesced != nil { becomeFirstResponder() }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !session.hardware(presses, down: true) { super.pressesBegan(presses, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !session.hardware(presses, down: false) { super.pressesEnded(presses, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !session.hardware(presses, down: false) { super.pressesCancelled(presses, with: event) }
    }
}

extension ScreenSession {
    /// Keys of an attached keyboard; false when these presses aren't keys.
    func hardware(_ presses: Set<UIPress>, down: Bool) -> Bool {
        let keys = presses.compactMap(\.key)
        guard !keys.isEmpty else { return false }
        let now = CACurrentMediaTime()
        for key in keys {
            if down {
                typing.pressHardware(key.keyCode.rawValue, characters: key.characters, plain: key.charactersIgnoringModifiers, now: now)
            } else {
                typing.releaseHardware(key.keyCode.rawValue, now: now)
            }
        }
        keysActive()
        return true
    }
}

/// Holds the display layer at its own size, moving with whatever moves it.
private final class VideoStage: UIView {
    private var video: CALayer?

    func show(_ layer: CALayer) {
        video = layer
        self.layer.addSublayer(layer)
        isUserInteractionEnabled = false
        self.layer.cornerCurve = .continuous
        clipsToBounds = true
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        if UIView.inheritedAnimationDuration > 0 {
            CATransaction.setAnimationDuration(UIView.inheritedAnimationDuration)
        } else {
            CATransaction.setDisableActions(true)
        }
        video?.frame = bounds
        CATransaction.commit()
    }
}

/// The trackpad under the keys.
final class TrackpadView: UIView {
    private let session: ScreenSession
    private let touch = PointerEngine(.trackpad)
    private var fingers: [UITouch: Int] = [:]
    private var nextFinger = 0

    init(_ session: ScreenSession) {
        self.session = session
        super.init(frame: .zero)
        isMultipleTouchEnabled = true
        layer.cornerCurve = .continuous
        layer.cornerRadius = 13
        layer.borderWidth = 1 / max(traitCollection.displayScale, 1)
        touch.emit = { [weak self] in self?.handle($0) }
        isAccessibilityElement = true
        accessibilityLabel = "Trackpad"
        accessibilityHint = "Moves the pointer. Tap to click."
        accessibilityTraits = .allowsDirectInteraction
        accessibilityIdentifier = "screen-trackpad"
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: TrackpadView, _) in view.paint() }
        paint()
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    private func paint() {
        backgroundColor = KeyColors.pad
        layer.borderColor = KeyColors.padEdge.resolvedColor(with: traitCollection).cgColor
    }

    private func handle(_ event: PointerEngine.Event) {
        switch event {
        case .nudge(let dx, let dy, let seconds):
            session.canvas?.releasePicture()
            session.nudge(dx: dx, dy: dy, seconds: seconds)
        case .click(let button, let clicks): session.click(button, clicks: clicks)
        case .dragBegan: session.beginDrag()
        case .dragEnded: session.endDrag()
        case .scroll(let dx, let dy, let phase):
            // A pad is smaller than what it scrolls.
            session.scroll(dx: dx, dy: dy, scale: 2.4, phase: phase)
        case .zoom(let factor, _, _, _):
            session.canvas?.releasePicture()
            session.canvas?.zoom(by: factor)
        case .place, .pan, .pressed, .zoomEnded: break
        }
    }

    private func keepTime() {
        session.clock.run("trackpad") { [weak self] now in
            guard let self, touch.isTiming else { return false }
            touch.tick(now: now)
            return true
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        session.canvas?.takeKeys()
        for touch in touches {
            nextFinger += 1
            fingers[touch] = nextFinger
            self.touch.down(nextFinger, at: touch.location(in: self), now: touch.timestamp)
        }
        keepTime()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        let moves = touches.compactMap { touch in fingers[touch].map { (id: $0, point: touch.location(in: self)) } }
        if !moves.isEmpty { touch.move(moves, now: touches.first?.timestamp ?? CACurrentMediaTime()) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches.sorted(by: { $0.timestamp < $1.timestamp }) {
            if let id = fingers.removeValue(forKey: touch) { self.touch.up(id, now: touch.timestamp) }
        }
        keepTime()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        fingers.removeAll()
        touch.cancel(now: CACurrentMediaTime())
    }
}

/// Where the iOS keyboard types while it stands in for the drawn one. Out of
/// sight; what it holds is only there so words can be revised in place.
final class SystemKeyboardField: UITextView, UITextViewDelegate {
    private let session: ScreenSession
    private var settled = ""

    init(_ session: ScreenSession) {
        self.session = session
        super.init(frame: .zero, textContainer: nil)
        delegate = self
        autocorrectionType = .no
        autocapitalizationType = .none
        spellCheckingType = .no
        smartQuotesType = .no
        smartDashesType = .no
        smartInsertDeleteType = .no
        inlinePredictionType = .no
        alpha = 0.02
        isAccessibilityElement = false
        accessibilityIdentifier = "screen-system-keyboard"
    }

    required init?(coder: NSCoder) { fatalError("Not used") }

    /// Asked for. Left to itself, focus lands here when a menu opens.
    var isWanted = false
    override var canBecomeFirstResponder: Bool { isWanted }

    override func caretRect(for position: UITextPosition) -> CGRect { .zero }

    override func deleteBackward() {
        if text.isEmpty { session.typing.strikeKey("Backspace") }
        super.deleteBackward()
    }

    func textViewDidChange(_ textView: UITextView) {
        // Composing (Chinese, Japanese, dictation): wait for the words.
        guard markedTextRange == nil else { return }
        let change = TextChange(from: settled, to: text)
        settled = text
        for _ in 0..<change.deleted { session.typing.strikeKey("Backspace") }
        session.typing.type(change.inserted)
        if change.inserted.contains("\n") || text.count > 400 { forget() }
    }

    func forget() {
        settled = ""
        text = ""
    }

    override func resignFirstResponder() -> Bool {
        forget()
        return super.resignFirstResponder()
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !session.hardware(presses, down: true) { super.pressesBegan(presses, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !session.hardware(presses, down: false) { super.pressesEnded(presses, with: event) }
    }
}

// MARK: - SwiftUI

struct PictureView: UIViewRepresentable {
    let session: ScreenSession
    let fills: Bool
    let wantsKeys: Bool

    func makeUIView(context: Context) -> ScreenCanvas { session.canvas ?? ScreenCanvas(session) }

    func updateUIView(_ canvas: ScreenCanvas, context: Context) {
        canvas.fills = fills
        canvas.wantsKeys = wantsKeys
        canvas.pointerMoved(follows: false)
    }
}

struct TrackpadSurface: UIViewRepresentable {
    let session: ScreenSession
    func makeUIView(context: Context) -> TrackpadView { TrackpadView(session) }
    func updateUIView(_ view: TrackpadView, context: Context) {}
}

struct KeyboardSurface: UIViewRepresentable {
    let session: ScreenSession
    let board: KeyboardView.Board
    let platform: String
    let onLocal: (ScreenKey.Local) -> Void

    func makeUIView(context: Context) -> KeyboardView {
        let view = KeyboardView()
        view.engine = session.typing
        view.onActivity = { [weak session] in session?.keysActive() }
        session.keyboard = view
        return view
    }

    func updateUIView(_ view: KeyboardView, context: Context) {
        view.onLocal = onLocal
        view.wantsPassword = session.isSecure == true
        view.show(board, platform: platform)
    }
}

struct SystemKeyboard: UIViewRepresentable {
    let session: ScreenSession
    let isUp: Bool
    let look: ColorScheme

    func makeUIView(context: Context) -> SystemKeyboardField { SystemKeyboardField(session) }

    func updateUIView(_ field: SystemKeyboardField, context: Context) {
        field.isWanted = isUp
        field.keyboardAppearance = look == .dark ? .dark : .light
        // After this pass: focus changes lay the screen out again.
        DispatchQueue.main.async { [weak session] in
            if isUp, !field.isFirstResponder {
                field.becomeFirstResponder()
            } else if !isUp, field.isFirstResponder {
                field.resignFirstResponder()
                session?.canvas?.takeKeys()
            }
        }
    }
}
