import CoreGraphics
import Foundation

/// Where everything goes, from nothing but sizes: the same screen in a hand,
/// on its side, half folded on a table and flat.
struct ScreenLayout: Equatable {
    enum Style: Equatable {
        /// Half folded, the crease across: picture above it, a laptop's deck below.
        case laptop
        /// Upright: picture on top, keys for thumbs below.
        case upright
        /// Half folded like a book: picture on one page, keys on the other.
        case book
        /// Wide and tall: picture on top, keys and trackpad side by side below.
        case wide
        /// A phone on its side: the picture, edge to edge.
        case sideways
    }

    enum Keys: Equatable {
        /// A whole laptop keyboard.
        case laptop
        /// The strip of extra keys over a phone's letters.
        case thumbs
        /// Only the strip.
        case strip
        case none
    }

    struct Insets: Equatable {
        var top = 0.0, leading = 0.0, bottom = 0.0, trailing = 0.0
    }

    struct Input: Equatable {
        var size: CGSize
        var safe = Insets()
        /// Where the glass bends, when it does.
        var crease: CGRect?
        /// A camera in a corner of this display, with the status bar hidden.
        var camera: CGRect?
        /// The display's width over its height.
        var aspect = 1.6
        /// The person wants keys on screen.
        var showsKeys = true
        /// The iOS keyboard's share of the bottom, when it is up.
        var systemKeyboard = 0.0
        /// A whole keyboard where there is room for one, even without a crease.
        var prefersLaptop = false
        /// Only watching: no keys, no trackpad.
        var watching = false
        /// A line under the toolbar (what an agent needs).
        var hasNote = false
        /// The password panel's height, while it is open in place of the keys.
        var panel = 0.0
    }

    var style: Style
    var keys: Keys
    var bar = CGRect.zero
    var note = CGRect.zero
    var picture = CGRect.zero
    /// The body the keys sit on; empty when there is none.
    var deck = CGRect.zero
    var keyboard = CGRect.zero
    var trackpad = CGRect.zero
    /// Where a password is typed, with the picture still in sight.
    var panel = CGRect.zero
    /// The keyboard leaves a gap too flat to read a whole display in: show its
    /// full width and as much of the height as fits.
    var crops = false

    /// The buttons, and air above and below them.
    static let barHeight = 52.0
    static let noteHeight = 44.0
    private static let smallestTrackpad = 96.0

    init(_ input: Input) {
        let size = input.size
        let safe = input.safe
        let bottom = size.height - max(safe.bottom, input.systemKeyboard)
        let crease = input.crease.flatMap { Self.divides($0, size) ? $0 : nil }
        let typing = input.systemKeyboard > 0
        let asking = input.panel > 0 && !input.watching
        defer { crops = (typing || asking) && picture.height > 0 && picture.width > picture.height * input.aspect * 1.6 }
        style = .upright
        keys = .none
        if let camera = input.camera {
            // Level with it, so the picture gets the rest.
            bar = CGRect(x: 0, y: max(camera.midY - Self.barHeight / 2, 0), width: size.width, height: Self.barHeight)
        } else {
            bar = CGRect(x: safe.leading, y: safe.top, width: size.width - safe.leading - safe.trailing, height: Self.barHeight)
        }

        if let crease, crease.width > crease.height {
            style = .laptop
            top(bar.maxY, to: crease.minY, x: 0, width: size.width, input, fill: true)
            guard !input.watching else { return }
            deck = CGRect(x: 0, y: crease.maxY, width: size.width, height: size.height - crease.maxY)
            // Clear of the bend, where glass is hard to press.
            let start = crease.maxY + 6
            let margin = 9.0
            let width = size.width - margin * 2
            if asking {
                panel = CGRect(x: 0, y: min(start, bottom - input.panel), width: size.width, height: input.panel)
            } else if typing {
                stack(from: start, to: bottom - 5, x: margin, width: width, strip: true)
            } else if input.showsKeys {
                keys = .laptop
                let height = min((bottom - start) * 0.6, width / 14.5 * 5.45)
                keyboard = CGRect(x: margin, y: start, width: width, height: height)
                let pad = CGSize(width: width * 0.6, height: bottom - keyboard.maxY - 14)
                trackpad = CGRect(x: (size.width - pad.width) / 2, y: keyboard.maxY + 12, width: pad.width, height: pad.height)
            } else {
                stack(from: start, to: bottom, x: margin, width: width, strip: true)
            }
            return
        }

        if let crease {
            style = .book
            bar.size.width = crease.minX - bar.minX
            // The iOS keyboard lies across both pages.
            top(bar.maxY, to: bottom, x: 0, width: input.watching ? size.width : crease.minX, input, fill: true)
            guard !input.watching else { return }
            deck = CGRect(x: crease.maxX, y: 0, width: size.width - crease.maxX, height: size.height)
            if asking {
                panel = CGRect(x: deck.minX, y: min(safe.top + 10, bottom - input.panel), width: deck.width, height: input.panel)
                return
            }
            thumbs(from: safe.top + 10, to: bottom, x: deck.minX + 8, width: deck.width - 16 - safe.trailing, input)
            return
        }

        if size.width > size.height, size.height < 500 {
            style = .sideways
            var end = size.height - (typing ? input.systemKeyboard : 0)
            if asking {
                panel = CGRect(x: 0, y: bottom - input.panel, width: size.width, height: input.panel)
                deck = CGRect(x: 0, y: panel.minY, width: size.width, height: size.height - panel.minY)
                end = panel.minY
            } else if typing || input.showsKeys, !input.watching {
                keys = .strip
                let height = 44.0
                let lift = typing ? 4 : max(safe.bottom - 8, 6)
                deck = CGRect(x: 0, y: end - height - lift - 4, width: size.width, height: height + lift + 4 + (typing ? input.systemKeyboard : 0))
                keyboard = CGRect(x: max(safe.leading, 60), y: deck.minY + 4, width: size.width - max(safe.leading, 60) - max(safe.trailing, 60), height: height)
                end = deck.minY
            }
            bar = CGRect(x: 0, y: 0, width: size.width, height: end)
            if input.hasNote {
                note = CGRect(x: size.width * 0.2, y: 4, width: size.width * 0.6, height: Self.noteHeight - 6)
            }
            let start = input.hasNote ? note.maxY + 2 : 0
            picture = CGRect(x: 0, y: start, width: size.width, height: end - start)
            return
        }

        let whole = input.prefersLaptop && size.width >= 600 && input.showsKeys && !typing
        if size.width > size.height {
            style = .wide
            guard !input.watching else {
                top(bar.maxY, to: size.height - safe.bottom, x: 0, width: size.width, input, fill: true)
                return
            }
            if asking {
                panel = CGRect(x: 0, y: bottom - input.panel, width: size.width, height: input.panel)
                deck = CGRect(x: 0, y: panel.minY, width: size.width, height: size.height - panel.minY)
                top(bar.maxY, to: deck.minY, x: 0, width: size.width, input, fill: true)
                return
            }
            let height = whole ? min(size.width / 14.5 * 4.6, 300) : input.showsKeys && !typing ? 222 : 150
            let start = bottom - height
            deck = CGRect(x: 0, y: start - 10, width: size.width, height: size.height - start + 10)
            top(bar.maxY, to: deck.minY, x: 0, width: size.width, input, fill: true)
            if whole || !input.showsKeys || typing {
                if whole {
                    keys = .laptop
                    keyboard = CGRect(x: 9, y: start, width: size.width - 18, height: height)
                } else {
                    stack(from: start, to: bottom, x: 9, width: size.width - 18, strip: true)
                }
            } else {
                keys = .thumbs
                keyboard = CGRect(x: 9, y: start, width: size.width * 0.6, height: height)
                trackpad = CGRect(x: keyboard.maxX + 14, y: start, width: size.width - keyboard.maxX - 23, height: height)
            }
            return
        }

        // Upright. The picture keeps its shape; the deck has the rest.
        guard !input.watching else {
            top(bar.maxY, to: size.height - safe.bottom, x: 0, width: size.width, input, fill: true)
            return
        }
        let natural = size.width / max(input.aspect, 0.2)
        let room = bottom - bar.maxY - (input.hasNote ? Self.noteHeight : 0)
        let height = min(natural, asking ? room - input.panel : room * (typing ? 0.62 : 0.52))
        top(bar.maxY, to: bar.maxY + (input.hasNote ? Self.noteHeight : 0) + height, x: 0, width: size.width, input, fill: true)
        deck = CGRect(x: 0, y: picture.maxY, width: size.width, height: size.height - picture.maxY)
        let margin = size.width >= 600 ? 9.0 : 4.0
        if asking {
            panel = CGRect(x: 0, y: deck.minY, width: size.width, height: input.panel)
        } else if whole {
            keys = .laptop
            let width = size.width - margin * 2
            let tall = min((bottom - deck.minY) * 0.62, width / 14.5 * 5.45)
            keyboard = CGRect(x: margin, y: bottom - tall, width: width, height: tall)
            trackpad = pad(from: deck.minY, to: keyboard.minY, x: margin, width: width)
        } else {
            thumbs(from: deck.minY + 10, to: bottom, x: margin, width: size.width - margin * 2, input)
        }
    }

    /// Keys at the bottom for thumbs, the trackpad in what is left above them.
    private mutating func thumbs(from start: Double, to end: Double, x: Double, width: Double, _ input: Input) {
        guard input.showsKeys, input.systemKeyboard == 0 else {
            // The iOS keyboard's own top edge is round.
            return stack(from: start, to: end - (input.systemKeyboard > 0 ? 5 : 0), x: x, width: width, strip: true)
        }
        keys = .thumbs
        // Taller keys where there is width for them, up to an iPad's.
        let tall = min(max(width * 0.13, 50), 62) * 4.84
        let height = min(tall, end - start)
        keyboard = CGRect(x: x, y: end - height, width: width, height: height)
        trackpad = pad(from: start - 10, to: keyboard.minY, x: x, width: width)
    }

    /// The trackpad over the strip of extra keys.
    private mutating func stack(from start: Double, to end: Double, x: Double, width: Double, strip: Bool) {
        keys = strip ? .strip : .none
        let height = strip ? 46.0 : 0
        keyboard = CGRect(x: x, y: end - height - 2, width: width, height: height)
        trackpad = pad(from: start - 10, to: keyboard.minY, x: x, width: width)
    }

    private func pad(from start: Double, to end: Double, x: Double, width: Double) -> CGRect {
        let height = end - start - 20
        guard height >= Self.smallestTrackpad * 0.6 else { return .zero }
        return CGRect(x: x + 4, y: start + 10, width: width - 8, height: height)
    }

    private mutating func top(_ start: Double, to end: Double, x: Double, width: Double, _ input: Input, fill: Bool) {
        var start = start
        if input.hasNote {
            note = CGRect(x: x, y: start, width: width, height: Self.noteHeight)
            start = note.maxY
        }
        picture = CGRect(x: x, y: start, width: width, height: max(end - start, 0))
    }

    /// Whether this bend leaves two halves worth using.
    private static func divides(_ crease: CGRect, _ size: CGSize) -> Bool {
        crease.width > crease.height
            ? crease.minY > 200 && size.height - crease.maxY > 260
            : crease.minX > 280 && size.width - crease.maxX > 280
    }
}
