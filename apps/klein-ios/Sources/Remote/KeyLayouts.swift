import CoreGraphics
import Foundation

/// One key: what it is called on the wire, what it does, and what is printed on it.
struct ScreenKey: Hashable {
    enum Kind: Hashable {
        /// Types `plain`, or `shifted` with Shift.
        case character(plain: String, shifted: String)
        /// Return, Tab, Escape, F-keys: on letting go, so sliding off cancels.
        case action
        /// Arrows and deletes: at once, and held for as long as the finger is.
        case repeating
        case modifier(KeyModifier)
        case capsLock
        /// Something for the app rather than the computer.
        case local(Local)
    }

    enum Local: Hashable {
        case letters, numbers, symbols
        case password
        case systemKeyboard
        case toggleKeyboard
    }

    /// Where the legend sits, as printed on the real thing.
    enum Placement: Hashable {
        case center, leading, trailing
        /// Symbol above the word.
        case stacked
    }

    let code: String
    let kind: Kind
    var label = ""
    /// The second legend: Shift's character on a number key.
    var upper: String?
    /// An SF Symbol, printed instead of the label, or above it when stacked.
    var symbol: String?
    var placement = Placement.center
    /// What VoiceOver says.
    var name: String

    static func character(_ code: String, _ plain: String, _ shifted: String, label: String? = nil) -> ScreenKey {
        let letter = plain.count == 1 && plain.first?.isLetter == true
        return ScreenKey(
            code: code, kind: .character(plain: plain, shifted: shifted),
            label: label ?? (letter ? shifted : plain), upper: letter || plain == shifted ? nil : shifted,
            name: plain
        )
    }

    static func action(
        _ code: String, _ label: String, _ name: String, symbol: String? = nil, placement: Placement = .center
    ) -> ScreenKey {
        ScreenKey(code: code, kind: .action, label: label, symbol: symbol, placement: placement, name: name)
    }

    static func repeating(
        _ code: String, _ label: String, _ name: String, symbol: String? = nil, placement: Placement = .center
    ) -> ScreenKey {
        ScreenKey(code: code, kind: .repeating, label: label, symbol: symbol, placement: placement, name: name)
    }

    static func modifier(
        _ modifier: KeyModifier, _ code: String, _ label: String, symbol: String? = nil, placement: Placement = .center,
        name: String? = nil
    ) -> ScreenKey {
        ScreenKey(code: code, kind: .modifier(modifier), label: label, symbol: symbol, placement: placement,
                  name: name ?? label)
    }

    static func local(
        _ local: Local, _ label: String, _ name: String, symbol: String? = nil, placement: Placement = .center
    ) -> ScreenKey {
        ScreenKey(code: "", kind: .local(local), label: label, symbol: symbol, placement: placement, name: name)
    }
}

enum KeyModifier: CaseIterable, Hashable {
    case control, option, shift, command
    /// Stays on the phone: turns arrows into Home, End and Page keys.
    case function
}

/// A keyboard as rows of slots measured in key widths.
struct KeyLayout: Equatable {
    enum Slot: Equatable {
        case key(ScreenKey, width: Double)
        case space(Double)

        var width: Double {
            switch self {
            case .key(_, let width), .space(let width): return width
            }
        }
    }

    struct Row: Equatable {
        let slots: [Slot]
        /// Against a full key's height.
        var height = 1.0
    }

    struct Placed: Equatable {
        let key: ScreenKey
        let frame: CGRect
    }

    let rows: [Row]

    var width: Double { rows.map { $0.slots.reduce(0) { $0 + $1.width } }.max() ?? 1 }
    var height: Double { rows.reduce(0) { $0 + $1.height } }

    /// Every key's cap in `bounds`, `gap` apart, with no gap at the outside.
    func place(in bounds: CGRect, gap: CGFloat) -> [Placed] {
        let unit = (bounds.width + gap) / width
        let line = (bounds.height + gap) / height
        var placed: [Placed] = []
        var y = bounds.minY
        for row in rows {
            var x = bounds.minX
            let full = line * row.height - gap
            for slot in row.slots {
                let span = unit * slot.width
                let frame = CGRect(x: x, y: y, width: span - gap, height: full)
                switch slot {
                case .key(let key, _):
                    placed.append(Placed(key: key, frame: frame))
                case .space:
                    break
                }
                x += span
            }
            y += line * row.height
        }
        return placed
    }
}

// MARK: - keyboards

extension KeyLayout {
    /// The keyboard a computer of this kind has under its own screen.
    static func laptop(_ platform: String) -> KeyLayout {
        platform == "macos" ? mac : pc
    }

    private static let digits: [Slot] = [
        ("Backquote", "`", "~"), ("Digit1", "1", "!"), ("Digit2", "2", "@"), ("Digit3", "3", "#"),
        ("Digit4", "4", "$"), ("Digit5", "5", "%"), ("Digit6", "6", "^"), ("Digit7", "7", "&"),
        ("Digit8", "8", "*"), ("Digit9", "9", "("), ("Digit0", "0", ")"), ("Minus", "-", "_"), ("Equal", "=", "+"),
    ].map { .key(.character($0.0, $0.1, $0.2), width: 1) }

    private static func letters(_ row: String) -> [Slot] {
        row.map { .key(.character("Key\($0)", $0.lowercased(), String($0)), width: 1) }
    }

    private static let brackets: [Slot] = [
        .key(.character("BracketLeft", "[", "{"), width: 1), .key(.character("BracketRight", "]", "}"), width: 1),
        .key(.character("Backslash", "\\", "|"), width: 1),
    ]
    private static let quotes: [Slot] = [
        .key(.character("Semicolon", ";", ":"), width: 1), .key(.character("Quote", "'", "\""), width: 1),
    ]
    private static let marks: [Slot] = [
        .key(.character("Comma", ",", "<"), width: 1), .key(.character("Period", ".", ">"), width: 1),
        .key(.character("Slash", "/", "?"), width: 1),
    ]
    private static let space = ScreenKey(code: "Space", kind: .character(plain: " ", shifted: " "), name: "Space")

    private static let up = ScreenKey.repeating("ArrowUp", "", "Up arrow", symbol: "arrowtriangle.up.fill")
    private static let down = ScreenKey.repeating("ArrowDown", "", "Down arrow", symbol: "arrowtriangle.down.fill")
    private static let left = ScreenKey.repeating("ArrowLeft", "", "Left arrow", symbol: "arrowtriangle.left.fill")
    private static let right = ScreenKey.repeating("ArrowRight", "", "Right arrow", symbol: "arrowtriangle.right.fill")

    /// In a row, whole: half-height ones are too small to hit on glass.
    private static let arrows: [Slot] = [left, up, down, right].map { .key($0, width: 1) }

    private static func functionKeys(width: Double) -> [Slot] {
        (1...12).map { .key(.action("F\($0)", "F\($0)", "F \($0)"), width: width) }
    }

    /// Where a Mac has Touch ID.
    private static let password = ScreenKey.local(.password, "", "Password", symbol: "key.fill")

    /// MacBook, US: fourteen and a half keys wide on every row.
    private static let mac = KeyLayout(rows: [
        Row(slots: [.key(.action("Escape", "esc", "Escape", placement: .leading), width: 1.5)]
            + functionKeys(width: 1) + [.key(password, width: 1)], height: 0.78),
        Row(slots: digits + [.key(.repeating("Backspace", "delete", "Delete", placement: .trailing), width: 1.5)]),
        Row(slots: [.key(.action("Tab", "tab", "Tab", placement: .leading), width: 1.5)]
            + letters("QWERTYUIOP") + brackets),
        Row(slots: [.key(ScreenKey(code: "CapsLock", kind: .capsLock, label: "caps lock", placement: .leading, name: "Caps lock"), width: 1.75)]
            + letters("ASDFGHJKL") + quotes
            + [.key(.action("Enter", "return", "Return", placement: .trailing), width: 1.75)]),
        Row(slots: [.key(.modifier(.shift, "ShiftLeft", "shift", placement: .leading), width: 2.25)]
            + letters("ZXCVBNM") + marks
            + [.key(.modifier(.shift, "ShiftRight", "shift", placement: .trailing), width: 2.25)]),
        Row(slots: [
            .key(.modifier(.function, "Fn", "fn", placement: .leading, name: "Function"), width: 1),
            .key(.modifier(.control, "ControlLeft", "control", symbol: "control", placement: .stacked), width: 1),
            .key(.modifier(.option, "AltLeft", "option", symbol: "option", placement: .stacked), width: 1),
            .key(.modifier(.command, "MetaLeft", "command", symbol: "command", placement: .stacked), width: 1.25),
            .key(space, width: 4),
            .key(.modifier(.command, "MetaRight", "command", symbol: "command", placement: .stacked), width: 1.25),
            .key(.modifier(.option, "AltRight", "option", symbol: "option", placement: .stacked), width: 1),
        ] + arrows, height: 1.06),
    ])

    /// A PC laptop, US, with the paging keys at the top.
    private static let pc = KeyLayout(rows: [
        Row(slots: [.key(.action("Escape", "Esc", "Escape", placement: .leading), width: 1.1)]
            + functionKeys(width: 0.8)
            + [.key(.repeating("PageUp", "PgUp", "Page up"), width: 0.95), .key(.repeating("PageDown", "PgDn", "Page down"), width: 0.95),
               .key(.repeating("Delete", "Del", "Delete forward"), width: 0.95), .key(password, width: 0.95)], height: 0.78),
        Row(slots: digits + [.key(.repeating("Backspace", "Backspace", "Backspace", placement: .trailing), width: 1.5)]),
        Row(slots: [.key(.action("Tab", "Tab", "Tab", placement: .leading), width: 1.5)]
            + letters("QWERTYUIOP") + brackets),
        Row(slots: [.key(ScreenKey(code: "CapsLock", kind: .capsLock, label: "Caps Lock", placement: .leading, name: "Caps lock"), width: 1.75)]
            + letters("ASDFGHJKL") + quotes
            + [.key(.action("Enter", "Enter", "Enter", placement: .trailing), width: 1.75)]),
        Row(slots: [.key(.modifier(.shift, "ShiftLeft", "Shift", placement: .leading), width: 2.25)]
            + letters("ZXCVBNM") + marks
            + [.key(.modifier(.shift, "ShiftRight", "Shift", placement: .trailing), width: 2.25)]),
        Row(slots: [
            .key(.modifier(.control, "ControlLeft", "Ctrl", placement: .leading, name: "Control"), width: 1.25),
            .key(.modifier(.command, "MetaLeft", "Super", name: "Super"), width: 1.25),
            .key(.modifier(.option, "AltLeft", "Alt", name: "Alt"), width: 1.25),
            .key(space, width: 4.25),
            .key(.modifier(.option, "AltRight", "Alt", name: "Right Alt"), width: 1.25),
            .key(.modifier(.control, "ControlRight", "Ctrl", name: "Right Control"), width: 1.25),
        ] + arrows, height: 1.06),
    ])

    // MARK: for thumbs

    enum Plane: Equatable { case letters, numbers, symbols }

    /// The keys a phone's keyboard lacks, on the same ten columns as its letters.
    static func strip(_ platform: String, keyboardShown: Bool) -> KeyLayout {
        let mac = platform == "macos"
        let modifiers: [ScreenKey] = mac
            ? [.modifier(.control, "ControlLeft", "", symbol: "control", name: "Control"),
               .modifier(.option, "AltLeft", "", symbol: "option", name: "Option"),
               .modifier(.command, "MetaLeft", "", symbol: "command", name: "Command")]
            : [.modifier(.control, "ControlLeft", "Ctrl", name: "Control"),
               .modifier(.option, "AltLeft", "Alt", name: "Alt"),
               .modifier(.command, "MetaLeft", "Super", name: "Super")]
        let toggle = ScreenKey.local(
            .toggleKeyboard, "", keyboardShown ? "Hide keyboard" : "Show keyboard",
            symbol: keyboardShown ? "keyboard.chevron.compact.down" : "keyboard"
        )
        let keys = [.action("Escape", mac ? "esc" : "Esc", "Escape"), .action("Tab", mac ? "tab" : "Tab", "Tab")]
            + modifiers + [left, up, down, right, toggle]
        return KeyLayout(rows: [Row(slots: keys.map { .key($0, width: 1) }, height: keyboardShown ? 0.84 : 1)])
    }

    /// The strip over a phone's own keyboard, as one board.
    static func thumbBoard(_ platform: String, plane: Plane, shifted: Bool) -> KeyLayout {
        KeyLayout(rows: strip(platform, keyboardShown: true).rows + thumbs(platform, plane: plane, shifted: shifted).rows)
    }

    static func thumbs(_ platform: String, plane: Plane, shifted: Bool) -> KeyLayout {
        let delete = ScreenKey.repeating("Backspace", "", "Delete", symbol: "delete.left")
        let enter = ScreenKey.action("Enter", "", "Return", symbol: "return")
        let other = ScreenKey.local(.systemKeyboard, "", "iOS keyboard", symbol: "globe")
        func bottom(_ plane: ScreenKey) -> Row {
            Row(slots: [.key(plane, width: 1.25), .key(other, width: 1.25), .key(space, width: 5), .key(enter, width: 2.5)])
        }
        func marks(_ text: String) -> [Slot] {
            text.map { .key(mark(String($0)), width: 1) }
        }
        let toLetters = ScreenKey.local(.letters, "ABC", "Letters")
        switch plane {
        case .letters:
            func letters(_ row: String) -> [Slot] {
                row.map { letter in
                    let plain = letter.lowercased()
                    return .key(.character("Key\(letter)", plain, String(letter), label: shifted ? String(letter) : plain), width: 1)
                }
            }
            let shift = ScreenKey.modifier(.shift, "ShiftLeft", "", symbol: "shift", name: "Shift")
            return KeyLayout(rows: [
                Row(slots: letters("QWERTYUIOP")),
                Row(slots: [.space(0.5)] + letters("ASDFGHJKL")),
                Row(slots: [.key(shift, width: 1.3), .space(0.2)] + letters("ZXCVBNM") + [.space(0.2), .key(delete, width: 1.3)]),
                bottom(.local(.numbers, "123", "Numbers")),
            ])
        case .numbers, .symbols:
            let numbers = plane == .numbers
            let more: ScreenKey = numbers ? .local(.symbols, "#+=", "Symbols") : .local(.numbers, "123", "Numbers")
            return KeyLayout(rows: [
                Row(slots: marks(numbers ? "1234567890" : "[]{}#%^*+=")),
                Row(slots: marks(numbers ? "-/:;()$&@\"" : "_\\|~<>€£`'")),
                Row(slots: [.key(more, width: 1.3), .space(0.2)]
                    + ".,?!'-_".map { .key(mark(String($0)), width: 1) }
                    + [.space(0.2), .key(delete, width: 1.3)]),
                bottom(toLetters),
            ])
        }
    }

    /// A mark on its own key. Its code is where a US keyboard has it.
    private static func mark(_ text: String) -> ScreenKey {
        ScreenKey(
            code: KeyStroke(text)?.code ?? "", kind: .character(plain: text, shifted: text), label: text,
            name: text
        )
    }
}

/// The key, and whether it takes Shift, that types a character on a US keyboard.
struct KeyStroke: Equatable {
    let code: String
    let shift: Bool

    init?(_ text: String) {
        guard text.count == 1, let stroke = Self.table[text] else { return nil }
        self = stroke
    }

    private init(code: String, shift: Bool) {
        self.code = code
        self.shift = shift
    }

    private static let table: [String: KeyStroke] = {
        var table: [String: KeyStroke] = [:]
        for row in KeyLayout.laptop("linux").rows {
            for case .key(let key, _) in row.slots {
                guard case .character(let plain, let shifted) = key.kind else { continue }
                table[shifted] = KeyStroke(code: key.code, shift: true)
                table[plain] = KeyStroke(code: key.code, shift: false)
            }
        }
        return table
    }()
}

/// USB HID usages, as UIKey reports them, to W3C codes.
enum HardwareKeys {
    static func code(_ usage: Int) -> String? {
        switch usage {
        case 0x04...0x1D: return "Key" + String(UnicodeScalar(UInt8(0x41 + usage - 0x04)))
        case 0x1E...0x26: return "Digit\(usage - 0x1D)"
        case 0x27: return "Digit0"
        case 0x3A...0x45: return "F\(usage - 0x39)"
        case 0x68...0x73: return "F\(usage - 0x5B)"
        case 0x59...0x61: return "Numpad\(usage - 0x58)"
        default: return named[usage]
        }
    }

    static func modifier(_ usage: Int) -> KeyModifier? {
        switch usage {
        case 0xE0, 0xE4: return .control
        case 0xE1, 0xE5: return .shift
        case 0xE2, 0xE6: return .option
        case 0xE3, 0xE7: return .command
        default: return nil
        }
    }

    private static let named: [Int: String] = [
        0x28: "Enter", 0x29: "Escape", 0x2A: "Backspace", 0x2B: "Tab", 0x2C: "Space", 0x2D: "Minus", 0x2E: "Equal",
        0x2F: "BracketLeft", 0x30: "BracketRight", 0x31: "Backslash", 0x32: "Backslash", 0x33: "Semicolon",
        0x34: "Quote", 0x35: "Backquote", 0x36: "Comma", 0x37: "Period", 0x38: "Slash", 0x39: "CapsLock",
        0x46: "PrintScreen", 0x47: "ScrollLock", 0x48: "Pause", 0x49: "Insert", 0x4A: "Home", 0x4B: "PageUp",
        0x4C: "Delete", 0x4D: "End", 0x4E: "PageDown", 0x4F: "ArrowRight", 0x50: "ArrowLeft", 0x51: "ArrowDown",
        0x52: "ArrowUp", 0x53: "NumLock", 0x54: "NumpadDivide", 0x55: "NumpadMultiply", 0x56: "NumpadSubtract",
        0x57: "NumpadAdd", 0x58: "NumpadEnter", 0x62: "Numpad0", 0x63: "NumpadDecimal", 0x64: "IntlBackslash",
        0x65: "ContextMenu", 0xE0: "ControlLeft", 0xE1: "ShiftLeft", 0xE2: "AltLeft", 0xE3: "MetaLeft",
        0xE4: "ControlRight", 0xE5: "ShiftRight", 0xE6: "AltRight", 0xE7: "MetaRight",
    ]
}
