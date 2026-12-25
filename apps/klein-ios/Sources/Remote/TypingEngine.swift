import Foundation

/// Turns fingers on keys into what the computer is sent. No views and no
/// clock of its own, so Tests/ComponentChecks can play it like a piano.
///
/// Characters go as text and act on letting go, or when the next finger
/// lands, so fast rolls keep their order and sliding off cancels. Keys that
/// act (Return, Tab) work the same way; arrows and deletes act at once.
/// Modifiers stay on the phone until something uses them: a tap alone then
/// never opens the host's launcher, and nothing is held down there by accident.
final class TypingEngine {
    enum Latch: Equatable { case off, armed, locked }

    static let holdDelay = 0.42
    static let repeatEvery = 0.055
    private static let tapLength = 0.5

    private struct Modifier {
        var touches: Set<Int> = []
        var latch = Latch.off
        /// Something was struck while a finger held it.
        var used = false
        var since = 0.0
        var code = ""
        /// The host has it down.
        var down = false

        var active: Bool { !touches.isEmpty || latch != .off }
    }

    private struct Press {
        enum Phase {
            case waiting
            /// Down on the host, which repeats it.
            case holding
            /// Text repeats from here.
            case repeating(next: Double)
        }

        let touch: Int
        let key: ScreenKey
        /// Nil for keys and chords.
        let text: String?
        let code: String
        let addsShift: Bool
        let since: Double
        var phase = Phase.waiting
        /// What it holds down on the host with it, used up when it lets go.
        var chord: Set<KeyModifier> = []
    }

    /// Every message, in order.
    var send: (RemoteMessage) -> Void = { _ in }
    /// Modifiers or Caps Lock changed: redraw.
    var onChange: () -> Void = {}

    private(set) var capsLock = false
    private var modifiers: [KeyModifier: Modifier] = [:]
    private var presses: [Press] = []
    private var lastID = 0

    /// Whether `poll` has anything to time.
    var isTiming: Bool { !presses.isEmpty }
    /// The host has a key down for us, so it must keep hearing from us.
    var isHolding: Bool {
        modifiers.values.contains(where: \.down) || presses.contains { if case .holding = $0.phase { return true } else { return false } }
    }

    func isActive(_ modifier: KeyModifier) -> Bool { modifiers[modifier]?.active ?? false }
    func latch(_ modifier: KeyModifier) -> Latch { modifiers[modifier]?.latch ?? .off }
    var shifted: Bool { capsLock || isActive(.shift) }
    private var active: Set<KeyModifier> { Set(KeyModifier.allCases.filter(isActive)) }
    private var inChord: Bool { isActive(.control) || isActive(.option) || isActive(.command) }

    func nextID() -> Int {
        lastID += 1
        return lastID
    }

    // MARK: - fingers

    func press(_ key: ScreenKey, touch: Int, now: Double) {
        settle()
        switch key.kind {
        case .local:
            break
        case .capsLock:
            capsLock.toggle()
            onChange()
        case .modifier(let modifier):
            var state = modifiers[modifier] ?? Modifier()
            if state.touches.isEmpty {
                state.used = false
                state.since = now
                if !state.down { state.code = key.code }
            }
            state.touches.insert(touch)
            modifiers[modifier] = state
            onChange()
        case .character, .action:
            presses.append(capture(key, touch: touch, now: now))
        case .repeating:
            var press = capture(key, touch: touch, now: now)
            press.phase = .holding
            press.chord = active
            engage()
            send(.key(press.code, down: true))
            presses.append(press)
        }
    }

    func release(_ touch: Int, now: Double) {
        if let index = presses.firstIndex(where: { $0.touch == touch }) {
            let press = presses.remove(at: index)
            switch press.phase {
            case .waiting:
                strike(press)
                spend(active)
            case .holding:
                send(.key(press.code, down: false))
                spend(press.chord)
            // Struck a while ago: a Shift pressed since is for the next key.
            case .repeating: break
            }
            return
        }
        lift(touch, now: now, sticks: true)
    }

    /// The finger slid off, or the system took it: nothing it hadn't done yet happens.
    func cancel(_ touch: Int, now: Double) {
        if let index = presses.firstIndex(where: { $0.touch == touch }) {
            let press = presses.remove(at: index)
            if case .holding = press.phase {
                send(.key(press.code, down: false))
                spend(press.chord)
            }
            return
        }
        lift(touch, now: now, sticks: false)
    }

    private func lift(_ touch: Int, now: Double, sticks: Bool) {
        guard let (modifier, held) = modifiers.first(where: { $0.value.touches.contains(touch) }) else { return }
        // A chord whose letter is still down was meant with this modifier.
        settle()
        var state = modifiers[modifier] ?? held
        state.touches.remove(touch)
        if state.touches.isEmpty {
            let tapped = now - state.since < Self.tapLength
            if state.used || !tapped || !sticks {
                // Held by itself on purpose: that is how Super opens a launcher.
                if sticks, !state.used, state.latch == .off, modifier == .command {
                    send(.key(state.code, down: true))
                    send(.key(state.code, down: false))
                }
                state.latch = .off
            } else {
                switch state.latch {
                case .off: state.latch = .armed
                case .armed: state.latch = .locked
                case .locked: state.latch = .off
                }
            }
        }
        modifiers[modifier] = state
        disengage(modifier)
        onChange()
    }

    /// Starts repeats. Call it while `isTiming`.
    func poll(now: Double) {
        for index in presses.indices {
            let press = presses[index]
            switch press.phase {
            case .waiting where now - press.since >= Self.holdDelay:
                if let text = press.text {
                    emit(text)
                    presses[index].phase = .repeating(next: now + Self.repeatEvery)
                    spend(active)
                } else if press.addsShift {
                    strike(press)
                    presses[index].phase = .repeating(next: .infinity)
                    spend(active)
                } else {
                    presses[index].chord = active
                    engage()
                    send(.key(press.code, down: true))
                    presses[index].phase = .holding
                }
            case .repeating(let next) where now >= next:
                if let text = press.text { emit(text) }
                presses[index].phase = .repeating(next: now + Self.repeatEvery)
            default:
                break
            }
        }
    }

    // MARK: - other ways in

    /// Text from the iOS keyboard, dictation or a paste.
    func type(_ text: String) {
        guard !text.isEmpty else { return }
        settle()
        if inChord, text.count == 1 {
            if let stroke = KeyStroke(text.lowercased()) ?? KeyStroke(text) {
                let shifted = stroke.shift || text != text.lowercased()
                tap(stroke.code, addsShift: shifted && !isActive(.shift))
                spend(active)
                return
            }
        }
        // Line ends are Return, so forms and terminals treat them as typed.
        var line = ""
        func flush() {
            for piece in Self.pieces(line) { emit(piece) }
            line = ""
        }
        for character in text {
            switch character {
            case "\n", "\r\n", "\r": flush(); tap("Enter")
            case "\t": flush(); tap("Tab")
            default: line.append(character)
            }
        }
        flush()
        spend(active)
    }

    func strikeKey(_ code: String) {
        settle()
        tap(code)
        spend(active)
    }

    /// A key on an attached keyboard. Its characters come from the layout
    /// chosen on the phone; they go out at once, as from any keyboard. `plain`
    /// is what the key types by itself: a chord is named after that, since the
    /// key itself may be somewhere else on a US keyboard.
    func pressHardware(_ usage: Int, characters: String, plain: String, now: Double) {
        guard var code = HardwareKeys.code(usage) else { return }
        let touch = -1 - usage
        if let modifier = HardwareKeys.modifier(usage) {
            press(.modifier(modifier, code, ""), touch: touch, now: now)
            return
        }
        if code == "CapsLock" { return }
        let printable = !characters.isEmpty && characters.unicodeScalars.allSatisfy { $0.value >= 0x20 && !(0xF700...0xF8FF).contains($0.value) && $0.value != 0x7F }
        settle()
        // Option that made another character (Swiss Option-G is @) was part of typing it.
        let typed = !inChord || !isActive(.control) && !isActive(.command) && characters != plain
        if printable, typed {
            emit(characters)
            presses.append(Press(
                touch: touch, key: .action(code, "", ""), text: characters, code: code, addsShift: false, since: now,
                phase: .repeating(next: now + Self.holdDelay)
            ))
            spend(active)
        } else {
            if !code.hasPrefix("Numpad"), let stroke = KeyStroke(plain.lowercased()) { code = stroke.code }
            press(.repeating(code, "", ""), touch: touch, now: now)
        }
    }

    func releaseHardware(_ usage: Int, now: Double) {
        let touch = -1 - usage
        if HardwareKeys.modifier(usage) != nil {
            // A real key doesn't stick.
            cancel(touch, now: now)
        } else {
            release(touch, now: now)
        }
    }

    /// Command-click and friends: holds the modifiers for the pointer.
    func willPoint() {
        settle()
        engage()
    }

    func didPoint() { spend(active) }

    /// Lets go of everything, here and on the host.
    func letGo() {
        for press in presses {
            if case .holding = press.phase { send(.key(press.code, down: false)) }
        }
        presses.removeAll()
        for modifier in KeyModifier.allCases.reversed() {
            modifiers[modifier]?.touches.removeAll()
            modifiers[modifier]?.latch = .off
            disengage(modifier)
        }
        onChange()
    }

    // MARK: - internals

    private static let functionCodes = [
        "ArrowLeft": "Home", "ArrowRight": "End", "ArrowUp": "PageUp", "ArrowDown": "PageDown", "Backspace": "Delete",
    ]

    private func capture(_ key: ScreenKey, touch: Int, now: Double) -> Press {
        var text: String?
        var addsShift = false
        if case .character(let plain, let shifted) = key.kind {
            if inChord {
                // A mark on its own thumb key may need Shift where it lives.
                addsShift = plain == shifted && !isActive(.shift) && KeyStroke(plain)?.shift == true
            } else {
                let letter = plain.first?.isLetter == true
                text = isActive(.shift) || (capsLock && letter) ? shifted : plain
            }
        }
        let code = isActive(.function) ? Self.functionCodes[key.code] ?? key.code : key.code
        return Press(touch: touch, key: key, text: text, code: code, addsShift: addsShift, since: now)
    }

    /// Fingers that have yet to act do so now, in the order they landed.
    private func settle() {
        guard presses.contains(where: { if case .waiting = $0.phase { return true } else { return false } }) else { return }
        for index in presses.indices {
            guard case .waiting = presses[index].phase else { continue }
            strike(presses[index])
            presses[index].phase = .repeating(next: .infinity)
        }
        spend(active)
    }

    private func strike(_ press: Press) {
        if let text = press.text {
            emit(text)
        } else {
            tap(press.code, addsShift: press.addsShift)
        }
    }

    private func tap(_ code: String, addsShift: Bool = false) {
        guard !code.isEmpty else { return }
        engage()
        if addsShift { send(.key("ShiftLeft", down: true)) }
        send(.key(code, down: true))
        send(.key(code, down: false))
        if addsShift { send(.key("ShiftLeft", down: false)) }
    }

    private func emit(_ text: String) {
        // The text already says which character it wants.
        for modifier in [KeyModifier.option, .shift] {
            guard let state = modifiers[modifier], state.down else { continue }
            send(.key(state.code, down: false))
            modifiers[modifier]?.down = false
        }
        send(.text(id: nextID(), text, enter: false, secret: false))
    }

    /// Puts the active modifiers down on the host.
    private func engage() {
        for modifier in KeyModifier.allCases where modifier != .function {
            guard let state = modifiers[modifier], state.active, !state.down else { continue }
            send(.key(state.code, down: true))
            modifiers[modifier]?.down = true
        }
    }

    private func disengage(_ modifier: KeyModifier) {
        guard let state = modifiers[modifier], !state.active, state.down else { return }
        send(.key(state.code, down: false))
        modifiers[modifier]?.down = false
    }

    /// Something was struck: armed modifiers are used up, held ones were a chord.
    private func spend(_ used: Set<KeyModifier>) {
        var changed = false
        for modifier in KeyModifier.allCases.reversed() where used.contains(modifier) {
            guard let state = modifiers[modifier] else { continue }
            if !state.touches.isEmpty {
                modifiers[modifier]?.used = true
            } else if state.latch == .armed {
                modifiers[modifier]?.latch = .off
                changed = true
                disengage(modifier)
            }
        }
        if changed { onChange() }
    }

    /// At most the wire's limit each, never splitting a character.
    static func pieces(_ text: String, limit: Int = RemoteWire.textLimit) -> [String] {
        guard !text.isEmpty else { return [] }
        guard text.utf16.count > limit else { return [text] }
        var pieces: [String] = []
        var piece = ""
        var size = 0
        for character in text {
            let length = String(character).utf16.count
            if size + length > limit {
                pieces.append(piece)
                piece = ""
                size = 0
            }
            piece.append(character)
            size += length
        }
        pieces.append(piece)
        return pieces
    }
}

/// What changed in the iOS keyboard's buffer: how much of its end is gone, and
/// what took its place. Dictation and other keyboards revise words in place.
struct TextChange: Equatable {
    let deleted: Int
    let inserted: String

    init(from old: String, to new: String) {
        let shared = zip(old, new).prefix { $0 == $1 }.count
        deleted = old.count - shared
        inserted = String(new.dropFirst(shared))
    }
}
