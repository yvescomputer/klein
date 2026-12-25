import Foundation

/// Portable checks for operating a computer: what fingers become on the wire,
/// video framing, and where things go in every posture.
enum RemoteChecks {
    static func run() {
        checkWire()
        checkReading()
        checkRetries()
        checkPlaces()
        checkGate()
        checkAnnexB()
        checkLayouts()
        checkTyping()
        checkChords()
        checkHolding()
        checkTurning()
        checkSystemKeyboard()
        checkHardware()
        checkTrackpad()
        checkPicture()
        checkViewport()
        checkPostures()
        print("Checked screen control: keys, chords, pointer, video framing and layout.")
    }

    // MARK: - wire

    private static func checkWire() {
        func fields(_ message: RemoteMessage) -> NSDictionary {
            (try! JSONSerialization.jsonObject(with: Data(message.json.utf8))) as! NSDictionary
        }
        precondition(fields(.text(id: 3, "pä\"ss\\", enter: true, secret: true))
            == ["t": "text", "id": 3, "text": "pä\"ss\\", "enter": true, "secret": true])
        precondition(fields(.text(id: 4, "a", enter: false, secret: false)) == ["t": "text", "id": 4, "text": "a"])
        precondition(fields(.key("MetaLeft", down: true)) == ["t": "key", "code": "MetaLeft", "down": true])
        precondition(fields(.scroll(dx: 0, dy: 4.5, phase: .momentumEnd)) == ["t": "scroll", "dx": 0, "dy": 4.5, "phase": "momentum-end"])
        precondition(fields(.view(width: 100, height: 50, fps: 60)) == ["t": "view", "width": 100, "height": 50, "fps": 60])

        func event(_ json: String) -> RemoteEvent { try! JSONDecoder().decode(RemoteEvent.self, from: Data(json.utf8)) }
        precondition(event(#"{"t":"state","locked":true}"#) == .state(locked: true, secure: nil, asleep: false), "Can't tell isn't no")
        precondition(event(#"{"t":"typed","id":7,"ok":false,"message":"No field"}"#) == .typed(id: 7, ok: false, message: "No field"))
        precondition(event(#"{"t":"stalled"}"#) == .stalled(nil))
        precondition(event(#"{"t":"later"}"#) == .unknown, "A newer computer may say more")

        // Header: kind, keyframe, codec, spare, seq, time, width, height.
        let bytes: [UInt8] = [1, 1, 0, 0, 0xFF, 0, 0, 2, 0, 0, 0, 9, 0x07, 0x80, 0x04, 0x38, 0xAA]
        let frame = RemoteVideoFrame(Data(bytes))!
        precondition(frame.seq == 0xFF00_0002 && frame.keyframe && frame.width == 1920 && frame.height == 1080)
        precondition(frame.data.count == 1 && frame.data.first == 0xAA)
        precondition(RemoteVideoFrame(Data(bytes.prefix(16))) == nil && RemoteVideoFrame(Data([2] + bytes.dropFirst())) == nil)
    }

    private static func checkReading() {
        let listing = try! JSONDecoder().decode(RemoteListing.self, from: Data(#"""
        {"computers":[{"id":"self","name":"Atlas","available":true},{"id":7},"no",{"id":"b","name":"Studio","available":false}],
         "handoffs":[{"id":"x"},{"id":"h","computer":"self","computerName":"Atlas","reason":"r","target":"screen","createdAt":1}]}
        """#.utf8))
        assert(listing.computers.map(\.name) == ["Atlas", "Studio"], "One bad computer must not hide the others")
        assert(listing.handoffs.map(\.id) == ["h"], "nor one bad request")
    }

    private static func checkRetries() {
        var retries = ScreenRetries()
        var now = 0.0
        var waits: [Double] = []
        for _ in 0..<20 {
            retries.shown(at: now)
            now += 0.2
            guard let wait = retries.lost(at: now) else { break }
            waits.append(wait)
            now += wait
        }
        assert(waits.first == 0 && waits.count == 8, "A screen that keeps closing is given up")
        assert(waits == waits.sorted() && waits.last == 5, "after longer and longer waits")
        retries = ScreenRetries()
        for _ in 0..<20 {
            retries.shown(at: now)
            now += 11
            assert(retries.lost(at: now) == 0, "One that stayed up comes straight back")
        }
    }

    private static func checkPlaces() {
        // A paired work machine says its handoff is the MacBook's: the phone says whose it is.
        let posing = ScreenPlace(id: "self", listed: "MacBook", server: "Work")
        precondition(posing.name == "Work" && posing.heading == "Work" && posing.detail() == nil && posing.caution == nil)
        let relayed = ScreenPlace(id: "c1", listed: "MacBook", server: "Work")
        precondition(relayed.name == "MacBook through Work" && relayed.heading == "MacBook" && relayed.detail() == "Through Work")
        precondition(relayed.caution == "It passes through Work, which could read it.")
        let agents = ScreenPlace(id: "self", listed: nil, server: "Studio", isAgents: true)
        precondition(agents.name == "the agent’s desktop on Studio" && agents.opening == "The agent’s desktop on Studio")
        precondition(agents.heading == "The agent’s desktop" && agents.detail("view only") == "On Studio, view only")
        precondition(agents.caution?.contains("Studio’s own password doesn’t belong here") == true)
        precondition(ScreenPlace(id: "self", listed: nil, server: "mac-mini").opening == "mac-mini", "A name keeps its spelling")
        precondition(ScreenPlace(id: "self", listed: nil, server: "Studio").detail("view only") == "View only")
    }

    private static func checkGate() {
        var pass = GatePass()
        let start = ContinuousClock.now
        precondition(!pass.holds(start))
        pass.renew(start)
        precondition(pass.holds(start + .seconds(59)) && !pass.holds(start + .seconds(61)))
        // Three hours at the screen, then a look at a password app.
        pass.renew(start + .seconds(10_800))
        precondition(pass.holds(start + .seconds(10_830)) && !pass.holds(start + .seconds(20_000)), "Hours later it asks again")
    }

    private static func checkAnnexB() {
        // Three and four byte start codes, padding zeros, and a payload with 00 00 03.
        let sps: [UInt8] = [0x67, 1, 2, 3], pps: [UInt8] = [0x68, 4]
        let idr: [UInt8] = [0x65, 0, 0, 3, 1, 9], slice: [UInt8] = [0x41, 1, 0, 1]
        let stream = [0, 0, 0, 1, 0x09, 0xF0] + [0, 0, 0, 1] + sps + [0, 0, 1] + pps + [0, 0, 0, 0, 1] + idr + [0, 0, 1] + slice
        // As it arrives: a slice of a larger buffer, whose indices don't start at zero.
        let unit = AnnexB(Data([9, 9] + stream).dropFirst(2))
        precondition(unit.sps == Data(sps) && unit.pps == Data(pps))
        precondition([UInt8](unit.sample) == [0, 0, 0, 6] + idr + [0, 0, 0, 4] + slice)
        precondition(AnnexB(Data([1, 2, 3])).sample.isEmpty && AnnexB(Data()).sample.isEmpty)
    }

    // MARK: - keys

    private static func keys(_ layout: KeyLayout) -> [ScreenKey] {
        layout.place(in: CGRect(x: 0, y: 0, width: 700, height: 300), gap: 6).map(\.key)
    }

    private static func checkLayouts() {
        for platform in ["macos", "linux"] {
            let laptop = KeyLayout.laptop(platform)
            for row in laptop.rows {
                let width = row.slots.reduce(0) { $0 + $1.width }
                precondition(abs(width - 14.5) < 0.001, "Every row ends at the keyboard's edge, not at \(width)")
            }
            let bounds = CGRect(x: 10, y: 20, width: 650, height: 240)
            let placed = laptop.place(in: bounds, gap: 6)
            precondition(Set(placed.map(\.key.code)).count == placed.count, "Each key is there once")
            for (index, item) in placed.enumerated() {
                precondition(bounds.insetBy(dx: -0.01, dy: -0.01).contains(item.frame))
                precondition(placed[(index + 1)...].allSatisfy { !$0.frame.insetBy(dx: 0.5, dy: 0.5).intersects(item.frame) })
            }
            let codes = Set(placed.map(\.key.code))
            for code in ["Escape", "F1", "F12", "Tab", "Enter", "ShiftLeft", "ShiftRight", "ArrowUp", "ArrowLeft", "Space", "MetaLeft"] {
                precondition(codes.contains(code))
            }
            let up = placed.first { $0.key.code == "ArrowUp" }!.frame, down = placed.first { $0.key.code == "ArrowDown" }!.frame
            let letter = placed.first { $0.key.code == "KeyG" }!.frame
            precondition(up.height >= letter.height && down.height >= letter.height && up.width >= letter.width && up.maxX < down.minX,
                         "Up and Down are whole keys, side by side")
            for plane in [KeyLayout.Plane.letters, .numbers, .symbols] {
                for case .character(let plain, _) in keys(.thumbs(platform, plane: plane, shifted: false)).map(\.kind) where plain != "€" && plain != "£" {
                    precondition(KeyStroke(plain) != nil, "\(plain) needs a key for chords")
                }
            }
            precondition(KeyLayout.thumbBoard(platform, plane: .letters, shifted: false).rows.dropLast().allSatisfy {
                abs($0.slots.reduce(0) { $0 + $1.width } - 10) < 0.51
            })
        }
        precondition(keys(.laptop("macos")).contains { $0.code == "Fn" } && !keys(.laptop("linux")).contains { $0.code == "Fn" })
        precondition(KeyStroke("?")!.code == "Slash" && KeyStroke("?")!.shift)
        precondition(KeyStroke("a")!.code == "KeyA" && !KeyStroke("a")!.shift && KeyStroke("ä") == nil)
    }

    /// Plays keys and writes down what the computer is told.
    private final class Player {
        let engine = TypingEngine()
        var log: [String] = []
        var now = 100.0
        private var touches: [String: Int] = [:]
        private var next = 0
        private let layout: [ScreenKey]

        init(_ platform: String = "macos") {
            layout = keys(.laptop(platform))
            engine.send = { [unowned self] message in
                switch message {
                case .key(let code, let down): log.append((down ? "+" : "-") + code)
                case .text(_, let text, _, _): log.append("'\(text)'")
                default: log.append("?")
                }
            }
        }

        func key(_ code: String) -> ScreenKey { layout.first { $0.code == code }! }

        func down(_ code: String, _ key: ScreenKey? = nil) {
            next += 1
            touches[code] = next
            engine.press(key ?? self.key(code), touch: next, now: now)
            now += 0.02
        }

        func up(_ code: String) {
            engine.release(touches.removeValue(forKey: code)!, now: now)
            now += 0.02
        }

        func slideOff(_ code: String) { engine.cancel(touches.removeValue(forKey: code)!, now: now) }

        func tap(_ codes: String...) {
            for code in codes {
                down(code)
                up(code)
            }
        }

        func wait(_ seconds: Double) {
            let end = now + seconds
            while now < end {
                now += 0.01
                engine.poll(now: now)
            }
        }

        func expect(_ expected: String, _ why: String, line: UInt = #line) {
            precondition(log.joined(separator: " ") == expected, "\(why) (line \(line)): \(log.joined(separator: " "))")
            log.removeAll()
        }
    }

    private static func checkTyping() {
        let play = Player()
        play.tap("KeyH", "KeyI", "Space", "Digit1")
        play.expect("'h' 'i' ' ' '1'", "Plain characters are text")

        // The second key lands before the first lifts, as fast typing does.
        play.down("KeyA"); play.down("KeyS"); play.up("KeyA"); play.down("KeyD"); play.up("KeyS"); play.up("KeyD")
        play.expect("'a' 's' 'd'", "Rolling fingers keep their order, each once")

        play.down("KeyQ"); play.slideOff("KeyQ"); play.down("Enter"); play.slideOff("Enter")
        play.expect("", "Sliding off is taking it back")

        play.tap("ShiftLeft"); play.tap("KeyA", "KeyB")
        play.expect("'A' 'b'", "A tapped Shift is for one letter, and never reaches the computer")
        play.tap("ShiftLeft", "ShiftLeft"); play.tap("KeyA", "Digit1"); play.tap("ShiftLeft"); play.tap("KeyA")
        play.expect("'A' '!' 'a'", "Tapped twice it stays, and a third tap clears it")
        play.down("ShiftRight"); play.tap("KeyA", "Slash"); play.up("ShiftRight"); play.tap("KeyA")
        play.expect("'A' '?' 'a'", "Held, it is an ordinary Shift")
        // Shift lands before the letter lifts, or even comes and goes under it.
        play.down("KeyA"); play.down("ShiftLeft"); play.up("KeyA"); play.up("ShiftLeft"); play.tap("KeyB")
        play.expect("'a' 'B'", "That Shift is for the next letter")
        play.down("KeyA"); play.tap("ShiftLeft"); play.up("KeyA"); play.tap("KeyB")
        play.expect("'a' 'B'", "whichever lifts first")
        play.down("ArrowLeft"); play.down("ShiftLeft"); play.up("ArrowLeft"); play.up("ShiftLeft"); play.tap("KeyB")
        play.expect("+ArrowLeft -ArrowLeft 'B'", "also after a key that was held")
        play.tap("ShiftLeft"); play.down("KeyX"); play.wait(0.6); play.up("KeyX"); play.tap("KeyB")
        precondition(play.log.dropLast().allSatisfy { $0 == "'X'" } && play.log.count > 2 && play.log.last == "'b'", "One Shift, one held letter")
        play.log.removeAll()
        play.tap("CapsLock"); play.tap("KeyA", "Digit1"); play.tap("CapsLock"); play.tap("KeyA")
        play.expect("'A' '1' 'a'", "Caps Lock is for letters")

        play.tap("Enter", "Tab", "Escape", "F5")
        play.expect("+Enter -Enter +Tab -Tab +Escape -Escape +F5 -F5", "Keys that act are keys")
        play.down("Backspace")
        play.expect("+Backspace", "Delete acts at once")
        play.up("Backspace")
        play.expect("-Backspace", "and lets go")
        play.down("Fn"); play.tap("ArrowLeft", "Backspace"); play.up("Fn")
        play.expect("+Home -Home +Delete -Delete", "fn turns arrows into their other selves")
        precondition(TypingEngine.pieces(String(repeating: "é👍", count: 3), limit: 4).allSatisfy { $0.utf16.count <= 4 })
        precondition(TypingEngine.pieces(String(repeating: "é👍", count: 3), limit: 4).joined() == "é👍é👍é👍")
    }

    private static func checkChords() {
        let play = Player()
        play.down("MetaLeft")
        play.expect("", "A held modifier waits until it means something")
        play.tap("KeyC")
        play.expect("+MetaLeft +KeyC -KeyC", "Hold Command, tap C")
        play.tap("KeyV"); play.up("MetaLeft")
        play.expect("+KeyV -KeyV -MetaLeft", "and it stays down until the finger lifts")

        play.down("MetaLeft"); play.down("KeyC"); play.up("MetaLeft"); play.up("KeyC")
        play.expect("+MetaLeft +KeyC -KeyC -MetaLeft", "Letting go of Command first still copies, once")

        play.tap("MetaLeft"); play.tap("KeyC", "KeyC")
        play.expect("+MetaLeft +KeyC -KeyC -MetaLeft 'c'", "Tapped, it is for one key")
        play.tap("ControlLeft", "ControlLeft"); play.tap("KeyA", "KeyB"); play.tap("ControlLeft"); play.tap("KeyC")
        play.expect("+ControlLeft +KeyA -KeyA +KeyB -KeyB -ControlLeft 'c'", "Locked, it is for all of them")
        play.tap("MetaLeft", "ShiftLeft"); play.tap("Digit4")
        play.expect("+ShiftLeft +MetaLeft +Digit4 -Digit4 -MetaLeft -ShiftLeft", "Two taps make a two-key chord")
        play.down("ShiftLeft"); play.tap("ArrowRight", "KeyA"); play.up("ShiftLeft")
        play.expect("+ShiftLeft +ArrowRight -ArrowRight -ShiftLeft 'A'", "Selecting then typing: the text brings its own Shift")
        play.tap("MetaLeft", "MetaLeft", "MetaLeft")
        play.expect("", "Changing your mind tells the computer nothing")

        // A mark on the thumb keyboard is Shift and its key once in a chord.
        play.tap("MetaLeft")
        play.down("Equal", .character("Equal", "+", "+")); play.up("Equal")
        play.expect("+MetaLeft +ShiftLeft +Equal -Equal -ShiftLeft -MetaLeft", "Command and plus")

        // Command-click.
        play.down("MetaLeft"); play.engine.willPoint(); play.engine.didPoint(); play.up("MetaLeft")
        play.expect("+MetaLeft -MetaLeft", "Modifiers count for the pointer too")

        play.down("MetaLeft"); play.wait(0.6); play.up("MetaLeft")
        play.expect("+MetaLeft -MetaLeft", "Super held by itself opens a launcher")
        let linux = Player("linux")
        linux.down("ControlLeft"); linux.down("AltLeft"); linux.tap("Delete"); linux.up("AltLeft"); linux.up("ControlLeft")
        linux.expect("+ControlLeft +AltLeft +Delete -Delete -AltLeft -ControlLeft", "Three fingers, one chord")
    }

    private static func checkHolding() {
        let play = Player()
        play.down("KeyX"); play.wait(0.35)
        play.expect("", "Not yet")
        play.wait(0.2)
        precondition(play.log.count >= 3 && play.log.allSatisfy { $0 == "'x'" }, "A held letter repeats: \(play.log)")
        play.log.removeAll(); play.up("KeyX")
        play.expect("", "and letting go adds none")

        play.down("ArrowDown"); precondition(play.engine.isHolding); play.wait(1); play.up("ArrowDown")
        play.expect("+ArrowDown -ArrowDown", "The computer repeats held keys itself")
        precondition(!play.engine.isHolding && !play.engine.isTiming)

        play.down("MetaLeft"); play.tap("Tab"); play.down("ArrowLeft"); play.log.removeAll()
        play.engine.letGo()
        precondition(Set(play.log) == ["-ArrowLeft", "-MetaLeft"] && !play.engine.isHolding, "Nothing stays down: \(play.log)")
        play.tap("ControlLeft"); play.engine.letGo(); play.log.removeAll()
        play.down("KeyA"); play.engine.letGo()
        play.expect("", "A key not yet struck is forgotten")
    }

    /// Rolling from a key into the one that turns the thumb board.
    private static func checkTurning() {
        let play = Player()
        let hands = KeyHands()
        var opened: [ScreenKey.Local] = []
        hands.engine = play.engine
        hands.onLocal = { opened.append($0) }
        func lay() {
            hands.placed = KeyLayout.thumbBoard("macos", plane: hands.plane, shifted: false)
                .place(in: CGRect(x: 0, y: 0, width: 394, height: 242), gap: 5.5)
        }
        hands.onPlane = lay
        lay()
        func at(_ name: String) -> CGPoint {
            let frame = hands.placed.first { $0.key.name == name }!.frame
            return CGPoint(x: frame.midX, y: frame.midY)
        }
        for (key, turn, why) in [("Space", "Numbers", "' '"), ("z", "Numbers", "'z'")] {
            precondition(hands.down(1, at: at(key), now: play.now))
            play.now += 0.04
            precondition(hands.down(2, at: at(turn), now: play.now))
            play.now += 0.04
            hands.up(1, now: play.now); hands.up(2, now: play.now)
            play.wait(2)
            play.expect(why, "Once, before the board turned")
            precondition(opened.isEmpty && !play.engine.isTiming, "Nothing is left running, nothing else opens")
            precondition(hands.down(3, at: at("1"), now: play.now)); hands.up(3, now: play.now)
            play.expect("'1'", "and the numbers are there")
            _ = hands.down(4, at: at("Letters"), now: play.now); hands.up(4, now: play.now)
        }
        _ = hands.down(1, at: at("Numbers"), now: play.now); hands.up(1, now: play.now)
        _ = hands.down(2, at: at("Delete"), now: play.now); _ = hands.down(3, at: at("Letters"), now: play.now)
        precondition(play.engine.isHolding)
        hands.up(2, now: play.now); hands.up(3, now: play.now)
        play.expect("+Backspace -Backspace", "Delete is let go of")
        precondition(!play.engine.isHolding && !play.engine.isTiming)

        // A finger that moves is measured against the key it is on, not what lies there now.
        _ = hands.down(1, at: at("z"), now: play.now)
        let z = at("z")
        _ = hands.down(2, at: at("Numbers"), now: play.now); hands.up(2, now: play.now)
        hands.move(1, to: CGPoint(x: z.x + 2, y: z.y), now: play.now); hands.up(1, now: play.now)
        play.expect("'z'", "Still that key")
        _ = hands.down(1, at: at("iOS keyboard"), now: play.now); hands.up(1, now: play.now)
        precondition(opened == [.systemKeyboard])
    }

    private static func checkSystemKeyboard() {
        let play = Player()
        play.engine.type("Grüezi 👋\nls\t")
        play.expect("'Grüezi 👋' +Enter -Enter 'ls' +Tab -Tab", "Lines end with Return")
        play.tap("MetaLeft"); play.engine.type("c"); play.engine.type("c")
        play.expect("+MetaLeft +KeyC -KeyC -MetaLeft 'c'", "The strip's modifiers work with the iOS keyboard")
        precondition(TextChange(from: "hello wrld", to: "hello world") == TextChange(from: "xwrld", to: "xworld"))
        let change = TextChange(from: "I scream", to: "ice cream")
        precondition(change.deleted == 8 && change.inserted == "ice cream")
        precondition(TextChange(from: "ab", to: "a").deleted == 1 && TextChange(from: "", to: "日本").inserted == "日本")
    }

    private static func checkHardware() {
        precondition(HardwareKeys.code(0x04) == "KeyA" && HardwareKeys.code(0x1D) == "KeyZ" && HardwareKeys.code(0x27) == "Digit0"
            && HardwareKeys.code(0x3A) == "F1" && HardwareKeys.code(0x45) == "F12" && HardwareKeys.code(0xE3) == "MetaLeft")
        let play = Player()
        // A Swiss German keyboard's ö, then Command-Z, then a held Shift with an arrow.
        play.engine.pressHardware(0x33, characters: "ö", plain: "ö", now: 1); play.engine.releaseHardware(0x33, now: 1.05)
        play.engine.pressHardware(0xE3, characters: "", plain: "", now: 2); play.engine.pressHardware(0x1C, characters: "z", plain: "z", now: 2.1)
        play.engine.releaseHardware(0x1C, now: 2.2); play.engine.releaseHardware(0xE3, now: 2.3)
        play.expect("'ö' +MetaLeft +KeyZ -KeyZ -MetaLeft", "An attached keyboard keeps its layout and its chords")
        // French Command-A is where a US keyboard has Q.
        play.engine.pressHardware(0xE3, characters: "", plain: "", now: 2.4); play.engine.pressHardware(0x14, characters: "a", plain: "a", now: 2.5)
        play.engine.releaseHardware(0x14, now: 2.6); play.engine.releaseHardware(0xE3, now: 2.7)
        play.expect("+MetaLeft +KeyA -KeyA -MetaLeft", "A chord is the letter on the key, wherever it is")
        // Option-Left, then Swiss Option-G, then Option with a key it doesn't change.
        play.engine.pressHardware(0xE2, characters: "", plain: "", now: 2.8)
        play.engine.pressHardware(0x50, characters: "\u{F702}", plain: "\u{F702}", now: 2.8); play.engine.releaseHardware(0x50, now: 2.8)
        play.engine.pressHardware(0x0A, characters: "@", plain: "g", now: 2.8); play.engine.releaseHardware(0x0A, now: 2.8)
        play.expect("+AltLeft +ArrowLeft -ArrowLeft -AltLeft '@'", "What Option types is text, with no Option left down under it")
        play.engine.pressHardware(0x0A, characters: "g", plain: "g", now: 2.8); play.engine.releaseHardware(0x0A, now: 2.8)
        play.engine.releaseHardware(0xE2, now: 2.9)
        play.expect("+AltLeft +KeyG -KeyG -AltLeft", "and a chord where it types nothing else")
        play.engine.pressHardware(0xE1, characters: "", plain: "", now: 3); play.engine.releaseHardware(0xE1, now: 3.1)
        precondition(!play.engine.isActive(.shift), "A real Shift doesn't stick")
        play.engine.pressHardware(0x52, characters: "\u{F700}", plain: "\u{F700}", now: 4); play.engine.releaseHardware(0x52, now: 4.1)
        play.expect("+ArrowUp -ArrowUp", "Arrows aren't text")
    }

    // MARK: - pointer

    private final class Hand {
        let engine: PointerEngine
        var log: [PointerEngine.Event] = []
        var now = 10.0
        private var at: [Int: CGPoint] = [:]

        init(_ surface: PointerEngine.Surface) {
            engine = PointerEngine(surface)
            engine.emit = { [unowned self] in log.append($0) }
        }

        func down(_ x: Double, _ y: Double, finger: Int = 1) {
            at[finger] = CGPoint(x: x, y: y)
            engine.down(finger, at: at[finger]!, now: now)
        }

        func move(_ dx: Double, _ dy: Double, fingers: [Int] = [1], steps: Int = 10) {
            for _ in 0..<steps {
                now += 1 / 120
                for finger in fingers { at[finger]!.x += dx / Double(steps); at[finger]!.y += dy / Double(steps) }
                engine.move(fingers.map { ($0, at[$0]!) }, now: now)
                engine.tick(now: now)
            }
        }

        func up(_ fingers: Int...) { for finger in fingers { engine.up(finger, now: now) } }
        func wait(_ seconds: Double) {
            let end = now + seconds
            while now < end { now += 1 / 120; engine.tick(now: now) }
        }
        func tap(_ x: Double = 50, _ y: Double = 50) { down(x, y); now += 0.06; up(1) }
        func take() -> [PointerEngine.Event] { defer { log.removeAll() }; return log }
    }

    private static func checkTrackpad() {
        let pad = Hand(.trackpad)
        pad.tap()
        precondition(pad.take() == [.click(.left, clicks: 1)], "A tap clicks at once")
        pad.now += 0.1; pad.tap()
        precondition(pad.take() == [.click(.left, clicks: 2)], "Two are a double click")
        pad.wait(0.5)
        // Fingers slip a little: 4 points in 100 ms.
        pad.down(50, 50); pad.move(4, 0, steps: 12); pad.up(1)
        precondition(pad.take().last == .click(.left, clicks: 1), "Slipping a little is still a tap")
        pad.now += 0.1; pad.down(50, 50); pad.move(4, 0, steps: 12); pad.up(1)
        precondition(pad.take() == [.click(.left, clicks: 2)], "and the second one no drag")
        pad.wait(0.5)
        pad.down(50, 50); pad.move(5, 0, steps: 30); pad.up(1)
        precondition(pad.take().allSatisfy { if case .nudge = $0 { return true } else { return false } }, "Placing the pointer clicks nothing")
        pad.wait(0.5)

        pad.down(20, 20); pad.move(60, 0); pad.up(1)
        let moved = pad.take().reduce(0.0) { if case .nudge(let dx, _, _) = $1 { return $0 + dx } else { return $0 } }
        precondition(abs(moved - 60) < 0.01, "The pointer gets the finger's whole way: \(moved)")
        pad.wait(0.5)

        pad.tap(); pad.now += 0.1; pad.down(50, 50); pad.move(40, 0); pad.up(1)
        let drag = pad.take()
        precondition(drag[0] == .click(.left, clicks: 1) && drag[1] == .dragBegan && drag.last == .dragEnded, "Tap and a half drags")
        pad.wait(0.5)

        pad.down(20, 50); pad.down(60, 50, finger: 2); pad.now += 0.08; pad.up(1, 2)
        precondition(pad.take() == [.click(.right, clicks: 1)], "Two fingers are the other button")
        pad.wait(0.5)
        pad.down(20, 50); pad.now += 0.03; pad.down(60, 50, finger: 2); pad.now += 0.07; pad.up(1); pad.now += 0.04; pad.up(2)
        precondition(pad.take() == [.click(.right, clicks: 1)], "and need not land or lift together")
        pad.wait(0.5)

        pad.down(20, 80); pad.down(60, 80, finger: 2); pad.move(3, -60, fingers: [1, 2]); pad.up(1, 2)
        var scroll = pad.take()
        precondition(scroll.first == .scroll(dx: 0, dy: 0, phase: .begin) && scroll.last == .scroll(dx: 0, dy: 0, phase: .end), "\(scroll)")
        precondition(!scroll.contains { if case .click = $0 { return true } else { return false } })
        for case .scroll(let dx, let dy, .change) in scroll { precondition(dx == 0 && dy < 0, "Nearly straight up is straight up") }
        pad.wait(2)
        scroll = pad.take()
        precondition(scroll.count > 10 && scroll.last == .scroll(dx: 0, dy: 0, phase: .momentumEnd), "It glides, and stops")

        pad.down(20, 80); pad.down(60, 80, finger: 2); pad.move(0, -60, fingers: [1, 2]); pad.up(1, 2); pad.wait(0.05); _ = pad.take()
        pad.down(20, 20)
        precondition(pad.take() == [.scroll(dx: 0, dy: 0, phase: .momentumEnd)], "A finger stops the glide")
        pad.wait(0.3); pad.up(1); _ = pad.take(); pad.wait(0.5)

        pad.down(40, 50); pad.down(60, 50, finger: 2); pad.move(30, 0, fingers: [2]); pad.up(1, 2)
        let zoom = pad.take().reduce(1.0) { if case .zoom(let by, _, _, _) = $1 { return $0 * by } else { return $0 } }
        precondition(zoom > 1.2 && zoom < 2.6, "Spreading zooms: \(zoom)")
        precondition(PointerCurve.gain(speed: 5) < 1 && PointerCurve.gain(speed: 2000) > 4 && PointerCurve.gain(speed: 600) > PointerCurve.gain(speed: 300))
    }

    private static func checkPicture() {
        let point = CGPoint(x: 50, y: 50)
        let glass = Hand(.picture)
        glass.tap()
        precondition(glass.take() == [.place(point), .click(.left, clicks: 1)], "It clicks there at once")
        glass.wait(0.5); glass.tap(); glass.now += 0.08; glass.tap(58, 47)
        precondition(glass.take() == [.place(point), .click(.left, clicks: 1), .click(.left, clicks: 2)], "Twice is a double click, in one place")
        glass.now += 0.08; glass.tap(200, 50)
        precondition(glass.take() == [.place(CGPoint(x: 200, y: 50)), .click(.left, clicks: 1)], "and somewhere else is a new one")
        glass.wait(0.5)

        glass.down(50, 50); glass.wait(0.5); glass.move(30, 0); glass.up(1)
        var events = glass.take()
        precondition(events[0] == .pressed && events[1] == .place(point) && events[2] == .dragBegan && events.last == .dragEnded, "Press, then drag")
        glass.down(50, 50); glass.wait(0.5); glass.up(1)
        precondition(glass.take() == [.pressed, .place(point), .click(.right, clicks: 1)], "Press and lift is the other button")

        glass.engine.isZoomed = true
        glass.down(50, 50); glass.move(30, 10); glass.up(1)
        events = glass.take()
        precondition(events.allSatisfy { if case .pan = $0 { return true } else { return false } } && !events.isEmpty, "Zoomed in, a finger moves the picture")
        glass.down(50, 50); glass.engine.cancel(now: glass.now); glass.wait(0.5)
        precondition(glass.take().isEmpty, "Cancelled, a tap never was")
    }

    private static func checkViewport() {
        var port = Viewport()
        port.bounds = CGSize(width: 400, height: 400)
        port.display = CGSize(width: 1600, height: 1000)
        precondition(port.rect == CGRect(x: 0, y: 75, width: 400, height: 250), "Fits whole, in the middle")
        precondition(port.fraction(at: CGPoint(x: 200, y: 200)) == CGPoint(x: 0.5, y: 0.5))
        precondition(port.fraction(at: CGPoint(x: -50, y: 0)) == .zero, "Beside the picture is its edge")
        let corner = CGPoint(x: 100, y: 150)
        let under = port.fraction(at: corner)
        port.zoom(to: 3, around: corner)
        let after = port.fraction(at: corner)
        precondition(abs(after.x - under.x) < 1e-9 && abs(after.y - under.y) < 1e-9, "Zooming holds what is under the fingers")
        port.pan(dx: 5000, dy: 5000)
        precondition(abs(port.rect.minX) < 1e-6 && abs(port.rect.minY) < 1e-6, "It never leaves the glass empty")
        while port.follow(CGPoint(x: 1, y: 1), ease: 0.3) {}
        let at = port.point(at: CGPoint(x: 1, y: 1))
        precondition(at.x <= 400.5 && at.y <= 400.5, "The pointer comes back into sight")
        port.zoom(to: 1.01, around: corner)
        precondition(port.zoom == 1 && port.rect.minY == 75, "Nearly out is out")
        port.fills = true
        precondition(port.size.height == 400 && port.isCropped)
        // A flat gap over a keyboard: the pointer's own part of the display.
        port.bounds = CGSize(width: 800, height: 140)
        port.show(CGPoint(x: 0.3, y: 0.8))
        precondition(port.size.width == 800 && abs(port.point(at: CGPoint(x: 0.3, y: 0.8)).y - 70) < 1e-6)
        port.show(CGPoint(x: 1, y: 1))
        precondition(abs(port.rect.maxY - 140) < 1e-6, "and never past its edge")
    }

    // MARK: - postures

    private static func checkPostures() {
        typealias Input = ScreenLayout.Input
        func sound(_ layout: ScreenLayout, _ size: CGSize, _ why: String) {
            let glass = CGRect(origin: .zero, size: size).insetBy(dx: -0.01, dy: -0.01)
            for frame in [layout.picture, layout.keyboard, layout.trackpad, layout.bar, layout.note, layout.panel] where frame != .zero {
                precondition(glass.contains(frame) && frame.width > 0 && frame.height > 0, "\(why): \(frame)")
            }
            precondition(!layout.keyboard.intersects(layout.trackpad) || layout.trackpad == .zero, "\(why): keys over trackpad")
            precondition(!layout.picture.insetBy(dx: 1, dy: 1).intersects(layout.keyboard) || layout.keyboard == .zero, "\(why): keys over picture")
            precondition(!layout.picture.insetBy(dx: 1, dy: 1).intersects(layout.bar) || layout.style == .sideways, "\(why): bar over picture")
        }

        // iPhone Duo's inner display, half folded: the crease lies across it.
        let duo = CGSize(width: 669, height: 951)
        let crease = CGRect(x: 0, y: 465, width: 669, height: 20)
        for note in [false, true] {
            let camera = CGRect(x: 602, y: 29, width: 37, height: 37)
            let laptop = ScreenLayout(Input(size: duo, safe: .init(bottom: 20), crease: crease, camera: camera, hasNote: note))
            precondition(laptop.bar.minY < camera.midY && laptop.bar.maxY > camera.midY && laptop.picture.minY >= camera.maxY, "The toolbar is beside the camera")
            sound(laptop, duo, "laptop")
            precondition(laptop.style == .laptop && laptop.keys == .laptop)
            precondition(laptop.picture.maxY <= crease.minY && laptop.keyboard.minY > crease.maxY, "Nothing lies in the crease")
            precondition(laptop.trackpad.minY > laptop.keyboard.maxY && laptop.trackpad.height > 130 && laptop.trackpad.width > 330)
            precondition(abs(laptop.trackpad.midX - duo.width / 2) < 0.01)
        }
        let typing = ScreenLayout(Input(size: duo, safe: .init(top: 82, bottom: 20), crease: crease, systemKeyboard: 330))
        sound(typing, duo, "laptop with the iOS keyboard")
        precondition(typing.keys == .strip && typing.keyboard.maxY <= duo.height - 330)

        // The same bend with the device turned: a book.
        let turned = CGSize(width: 951, height: 669)
        let book = ScreenLayout(Input(size: turned, safe: .init(top: 20, bottom: 20), crease: CGRect(x: 465, y: 0, width: 20, height: 669)))
        sound(book, turned, "book")
        precondition(book.style == .book && book.picture.maxX <= 465 && book.keyboard.minX >= 485 && book.trackpad != .zero)

        let flat = ScreenLayout(Input(size: duo, safe: .init(top: 82, bottom: 20)))
        sound(flat, duo, "flat")
        precondition(flat.style == .upright && flat.keys == .thumbs && flat.trackpad != .zero)
        precondition(ScreenLayout(Input(size: duo, prefersLaptop: true)).keys == .laptop)
        let wide = ScreenLayout(Input(size: turned, safe: .init(top: 20, bottom: 20)))
        sound(wide, turned, "flat, turned")
        precondition(wide.style == .wide && wide.trackpad.minX > wide.keyboard.maxX)

        // Ordinary iPhones, and the Duo's cover with its rail.
        for (size, safe) in [
            (CGSize(width: 402, height: 874), ScreenLayout.Insets(top: 62, bottom: 34)),
            (CGSize(width: 375, height: 667), ScreenLayout.Insets(top: 20)),
            (CGSize(width: 466, height: 678), ScreenLayout.Insets(bottom: 34, trailing: 84)),
        ] {
            for keys in [true, false] {
                for note in [true, false] {
                    let layout = ScreenLayout(Input(size: size, safe: safe, showsKeys: keys, hasNote: note))
                    sound(layout, size, "upright \(size)")
                    precondition(layout.keys == (keys ? .thumbs : .strip))
                    if !keys { precondition(layout.trackpad.height > 150, "Without the keys the trackpad has the room") }
                }
            }
        }
        let side = CGSize(width: 874, height: 402)
        let bare = ScreenLayout(Input(size: side, safe: .init(leading: 62, bottom: 20, trailing: 62), showsKeys: false))
        sound(bare, side, "sideways")
        precondition(bare.style == .sideways && bare.picture == CGRect(origin: .zero, size: side) && bare.keyboard == .zero)
        let strip = ScreenLayout(Input(size: side, safe: .init(leading: 62, bottom: 20, trailing: 62)))
        sound(strip, side, "sideways with keys")
        precondition(strip.keys == .strip && strip.picture.maxY <= strip.keyboard.minY)
        precondition(ScreenLayout(Input(size: duo, crease: crease, watching: true)).keyboard == .zero, "Watching needs no keys")

        // A password is typed with the picture in sight, in every posture.
        let phone = CGSize(width: 402, height: 874), book2 = CGRect(x: 465, y: 0, width: 20, height: 669)
        for (size, safe, bend, board, panel, least) in [
            (duo, ScreenLayout.Insets(bottom: 20), crease, 330.0, 112.0, 400.0),
            (duo, .init(top: 82, bottom: 20), nil, 330, 112, 370),
            (turned, .init(top: 20, bottom: 20), book2, 350, 160, 240),
            (turned, .init(top: 20, bottom: 20), nil, 350, 112, 130),
            (phone, .init(top: 62, bottom: 34), nil, 336, 160, 250),
            (CGSize(width: 375, height: 667), .init(top: 20), nil, 304, 160, 130),
            (side, .init(leading: 62, bottom: 20, trailing: 62), nil, 210, 112, 75),
        ] as [(CGSize, ScreenLayout.Insets, CGRect?, Double, Double, Double)] {
            for keyboard in [0, board] {
                let layout = ScreenLayout(Input(size: size, safe: safe, crease: bend, systemKeyboard: keyboard, panel: panel))
                sound(layout, size, "password \(size)")
                precondition(layout.keys == .none && layout.keyboard == .zero && layout.trackpad == .zero, "The panel is there instead of the keys")
                precondition(layout.panel.height == panel && layout.panel.maxY <= size.height - keyboard + 0.01, "over the keyboard: \(size)")
                precondition(!layout.picture.insetBy(dx: 1, dy: 1).intersects(layout.panel), "\(size): the panel covers the picture")
                precondition(layout.picture.height >= least, "\(size): \(layout.picture.height) of picture left")
            }
        }
        precondition(ScreenLayout(Input(size: duo, watching: true, panel: 112)).panel == .zero)

        // On its side the iOS keyboard leaves a strip: a thumbnail in it helps nobody.
        let squeezed = ScreenLayout(Input(size: side, safe: .init(leading: 62, bottom: 20, trailing: 62), aspect: 1.54, systemKeyboard: 210))
        precondition(squeezed.crops && !strip.crops && !bare.crops && !typing.crops)
        let spread = ScreenLayout(Input(size: turned, safe: .init(top: 20, bottom: 20), crease: book2, systemKeyboard: 350))
        precondition(spread.picture.maxY <= turned.height - 350 && !spread.crops, "The iOS keyboard lies over both pages")
    }
}
