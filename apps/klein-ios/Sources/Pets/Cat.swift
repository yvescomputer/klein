import SwiftUI

// Minou, Klein's cat: "chat" is French for one. It has the eyes of Klein's
// mark and the theme's colour. Nothing is written beside it: the tail stands
// up when things go well, lies flat when they don't, and curls into a
// question mark when the agent needs an answer.
//
// Drawn on a cell of 96 by 104 with the ground at 99.

/// Where every part is at one moment.
struct CatPose: Equatable {
    enum Eyes { case open, low, blink, happy, sad, shut }

    var hop = 0.0
    var stretch = 1.0
    var headY = 0.0
    var tilt = 0.0
    /// 0 upright, 1 folded out.
    var ears = 0.0
    var twitch = 0.0
    var eyes = Eyes.open
    var look = CGPoint.zero
    /// A start and three curves.
    var tail = Self.restingTail
    var leftPaw = 0.0
    var rightPaw = 0.0
    var wave = 0.0
    var swing = 0.0
    /// Lying down, all paws under.
    var isLoaf = false
    var breath = 0.0

    /// Seconds with nothing to do until it falls asleep.
    static let bedtime = 60.0

    private static func still(_ points: [Double]) -> [Double] { points + (0..<3).flatMap { _ in points.suffix(2) } }
    private static let restingTail = still([56, 92, 70, 97, 84, 93, 83, 81, 82, 73, 76, 69, 79, 61])
    private static let raisedTail = still([56, 92, 70, 95, 80, 90, 79, 74, 78, 60, 76, 52, 83, 44])
    private static let flatTail = still([54, 94, 64, 96, 72, 95.5, 79, 95, 84, 95, 88, 95, 91, 94.5])
    private static let askingTail: [Double] = [55, 92, 70, 96, 79, 91, 79, 74, 79, 60, 91, 58, 91, 45, 91, 32, 71, 32, 71, 45]

    private init() {}

    init(_ state: PetState, at t: Double) {
        breath = sin(t * 2) * 0.5
        switch state {
        case .idle:
            sway(3.4, sin(t * 1.5))
            look.x = sin(t * 0.45) * 1.6
            if t.truncatingRemainder(dividingBy: 4.1) > 3.95 { eyes = .blink }
            if t.truncatingRemainder(dividingBy: 5.3) > 5.1 { twitch = 1 }
            if t > Self.bedtime {
                var asleep = CatPose()
                asleep.isLoaf = true
                asleep.eyes = .shut
                asleep.breath = sin(t * 1.3)
                self = blended(to: asleep, (t - Self.bedtime) / 0.4)
            }
        case .running, .runningRight, .runningLeft:
            // Kneading away at it.
            eyes = .low
            headY = 4 + sin(t * 11) * 0.7
            look = CGPoint(x: state == .runningRight ? 3 : state == .runningLeft ? -3 : sin(t * 1.7) * 2, y: 3)
            leftPaw = max(0, sin(t * 11)) * 5
            rightPaw = max(0, -sin(t * 11)) * 5
            tail = Self.raisedTail
            sway(4, sin(t * 3))
        case .waiting:
            tilt = -8 + sin(t * 1.6) * 1.5
            look.y = -1.5
            tail = Self.askingTail
            if t.truncatingRemainder(dividingBy: 3.4) > 3.25 { eyes = .blink }
        case .review:
            let beat = t.truncatingRemainder(dividingBy: 1.6) / 1.6
            hop = beat < 0.3 ? sin(beat / 0.3 * .pi) * 7 : 0
            stretch = beat < 0.3 ? 1.03 : 1 - 0.04 * sin(min(1, (beat - 0.3) / 0.2) * .pi)
            eyes = .happy
            tail = Self.raisedTail
            sway(3, sin(t * 6))
        case .jumping:
            let progress = min(1, t / state.length)
            hop = sin(progress * .pi) * 17
            stretch = progress < 0.12 || progress > 0.88 ? 0.9 : 1.07
            eyes = .happy
            tail = Self.raisedTail
        case .waving:
            wave = 1
            swing = sin(t * 11) * 16
            tilt = -5
            eyes = .happy
            tail = Self.flatTail
        case .failed:
            ears = 1
            headY = 6 + sin(t * 1.2) * 0.5
            eyes = .sad
            look.y = 1
            tail = Self.flatTail
        }
    }

    /// The tip moves most, the root not at all.
    private mutating func sway(_ amount: Double, _ phase: Double) {
        for index in stride(from: 4, to: tail.count, by: 2) { tail[index] += amount * phase * min(1, Double(index) / 12) }
    }

    /// On the way to another pose: parts move, eyes change early on.
    func blended(to next: CatPose, _ progress: Double) -> CatPose {
        guard progress < 1 else { return next }
        let k = 1 - pow(1 - max(0, progress), 3)
        func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * k }
        var pose = progress < 0.3 ? self : next
        pose.hop = mix(hop, next.hop)
        pose.stretch = mix(stretch, next.stretch)
        pose.headY = mix(headY, next.headY)
        pose.tilt = mix(tilt, next.tilt)
        pose.ears = mix(ears, next.ears)
        pose.look = CGPoint(x: mix(look.x, next.look.x), y: mix(look.y, next.look.y))
        pose.tail = zip(tail, next.tail).map(mix)
        pose.leftPaw = mix(leftPaw, next.leftPaw)
        pose.rightPaw = mix(rightPaw, next.rightPaw)
        pose.wave = mix(wave, next.wave)
        pose.swing = mix(swing, next.swing)
        pose.breath = mix(breath, next.breath)
        return pose
    }
}

struct CatDrawing: View {
    let pose: CatPose

    @Environment(\.self) private var environment

    /// A tilted ear and a hop reach past the cell.
    private static let room = 0.12

    var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            let room = size.height * Self.room
            Canvas { context, _ in
                context.translateBy(x: room, y: room)
                context.scaleBy(x: size.width / 96, y: size.height / 104)
                draw(in: context)
            }
            .frame(width: size.width + room * 2, height: size.height + room * 2)
            .offset(x: -room, y: -room)
        }
    }

    /// The head and paws, and behind them the body, and in the ears.
    private struct Coat {
        let light: Color, mid: Color, dark: Color, face: Color

        init(_ environment: EnvironmentValues) {
            let fill = Theme.fill.resolve(in: environment)
            let red = Double(fill.red), green = Double(fill.green), blue = Double(fill.blue)
            // Black can't get darker, so there the shade is lighter.
            let isBlack = max(red, green, blue) < 0.2
            func shade(_ amount: Double) -> Color {
                func mix(_ value: Double) -> Double { isBlack ? value + (1 - value) * amount * 0.6 : value * (1 - amount) }
                return Color(.sRGB, red: mix(red), green: mix(green), blue: mix(blue))
            }
            light = Theme.fill
            mid = shade(0.2)
            dark = shade(0.38)
            face = Theme.onFill
        }
    }

    private func draw(in canvas: GraphicsContext) {
        let coat = Coat(environment)
        var context = canvas
        if pose.isLoaf {
            let breath = pose.breath
            context.fill(Path {
                $0.move(to: CGPoint(x: 8, y: 99))
                $0.addCurve(to: CGPoint(x: 26, y: 71 - breath), control1: CGPoint(x: 1, y: 99), control2: CGPoint(x: 2, y: 76 - breath))
                $0.addCurve(to: CGPoint(x: 90, y: 88), control1: CGPoint(x: 56, y: 65 - breath), control2: CGPoint(x: 90, y: 70 - breath))
                $0.addCurve(to: CGPoint(x: 80, y: 99), control1: CGPoint(x: 90, y: 95), control2: CGPoint(x: 87, y: 99))
                $0.closeSubpath()
            }, with: .color(coat.mid))
            context.stroke(Path {
                $0.move(to: CGPoint(x: 84, y: 90))
                $0.addCurve(to: CGPoint(x: 60, y: 95.4), control1: CGPoint(x: 84, y: 97), control2: CGPoint(x: 74, y: 96))
            }, with: .color(coat.dark), style: StrokeStyle(lineWidth: 7, lineCap: .round))
            context.translateBy(x: -1, y: 23.5 - breath * 0.4)
            head(in: context, coat)
            return
        }

        context.translateBy(x: 36, y: 99 - pose.hop)
        context.scaleBy(x: 1 / pose.stretch.squareRoot(), y: pose.stretch)
        context.translateBy(x: -36, y: -99)

        let tail = stride(from: 0, to: pose.tail.count, by: 2).map { CGPoint(x: pose.tail[$0], y: pose.tail[$0 + 1]) }
        context.stroke(Path {
            $0.move(to: tail[0])
            for index in stride(from: 1, to: tail.count, by: 3) {
                $0.addCurve(to: tail[index + 2], control1: tail[index], control2: tail[index + 1])
            }
        }, with: .color(coat.mid), style: StrokeStyle(lineWidth: 8.4, lineCap: .round, lineJoin: .round))

        context.fill(Path {
            $0.move(to: CGPoint(x: 36, y: 60))
            $0.addCurve(to: CGPoint(x: 59, y: 88), control1: CGPoint(x: 52, y: 60), control2: CGPoint(x: 59, y: 74))
            $0.addQuadCurve(to: CGPoint(x: 48, y: 99), control: CGPoint(x: 59, y: 99))
            $0.addLine(to: CGPoint(x: 24, y: 99))
            $0.addQuadCurve(to: CGPoint(x: 13, y: 88), control: CGPoint(x: 13, y: 99))
            $0.addCurve(to: CGPoint(x: 36, y: 60), control1: CGPoint(x: 13, y: 74), control2: CGPoint(x: 20, y: 60))
            $0.closeSubpath()
        }, with: .color(coat.mid))
        paw(x: 21.5, lift: pose.leftPaw, in: context, coat)
        if pose.wave < 0.5 { paw(x: 38, lift: pose.rightPaw, in: context, coat) }

        var top = context
        top.translateBy(x: 36, y: 74 + pose.headY + pose.breath * 0.5)
        top.rotate(by: .degrees(pose.tilt))
        top.translateBy(x: -36, y: -74)
        head(in: top, coat)

        if pose.wave > 0.02 {
            let reach = pose.wave
            var arm = context
            arm.translateBy(x: 53, y: 84)
            arm.rotate(by: .degrees(pose.swing * reach))
            arm.stroke(Path {
                $0.move(to: CGPoint(x: -4, y: 2))
                $0.addLine(to: CGPoint(x: 14 * reach, y: -17 * reach))
            }, with: .color(coat.mid), style: StrokeStyle(lineWidth: 10.5, lineCap: .round))
            arm.fill(Path(ellipseIn: CGRect(x: 15 * reach - 6.6, y: -18.5 * reach - 6.6, width: 13.2, height: 13.2)), with: .color(coat.light))
        }
    }

    private func paw(x: Double, lift: Double, in context: GraphicsContext, _ coat: Coat) {
        context.fill(Capsule().path(in: CGRect(x: x, y: 88 - lift, width: 12.5, height: 11)), with: .color(coat.light))
    }

    private func head(in context: GraphicsContext, _ coat: Coat) {
        for side in [-1.0, 1.0] { ear(side, in: context, coat) }
        context.fill(Path {
            $0.move(to: CGPoint(x: 36, y: 29.5))
            $0.addCurve(to: CGPoint(x: 67, y: 53), control1: CGPoint(x: 58, y: 29.5), control2: CGPoint(x: 67, y: 38))
            $0.addCurve(to: CGPoint(x: 36, y: 75.5), control1: CGPoint(x: 67, y: 68.5), control2: CGPoint(x: 55, y: 75.5))
            $0.addCurve(to: CGPoint(x: 5, y: 53), control1: CGPoint(x: 17, y: 75.5), control2: CGPoint(x: 5, y: 68.5))
            $0.addCurve(to: CGPoint(x: 36, y: 29.5), control1: CGPoint(x: 5, y: 38), control2: CGPoint(x: 14, y: 29.5))
            $0.closeSubpath()
        }, with: .color(coat.light))
        for side in [-1.0, 1.0] { eye(side, in: context, coat) }

        let nose = CGPoint(x: 36 + pose.look.x, y: 61 + pose.look.y * 0.6)
        let shape = triangle(CGPoint(x: nose.x - 1.7, y: nose.y), CGPoint(x: nose.x + 1.7, y: nose.y), CGPoint(x: nose.x, y: nose.y + 2))
        context.fill(shape, with: .color(coat.face))
        context.stroke(shape, with: .color(coat.face), style: StrokeStyle(lineWidth: 1.6, lineJoin: .round))
    }

    private func ear(_ side: Double, in context: GraphicsContext, _ coat: Coat) {
        let fold = pose.ears, twitch = side > 0 ? pose.twitch * 2 : 0
        let outer = CGPoint(x: 26.4 - fold * 2.4, y: 43 + fold * 11)
        let tip = CGPoint(x: 25.8 + fold * 13.2 + twitch, y: 21.5 + fold * 29 + twitch)
        let inner = CGPoint(x: 9.5 + fold * 12.5, y: 32 + fold * 7)
        func place(_ point: CGPoint) -> CGPoint { CGPoint(x: 36 + side * point.x, y: point.y) }

        let shape = triangle(place(outer), place(tip), place(inner))
        // Folded out, they lie behind the head and take the body's shade.
        let colour = GraphicsContext.Shading.color(fold > 0.5 ? coat.mid : coat.light)
        context.fill(shape, with: colour)
        context.stroke(shape, with: colour, style: StrokeStyle(lineWidth: 6.4, lineJoin: .round))
        guard fold < 0.2 else { return }

        let middle = CGPoint(x: (outer.x + tip.x + inner.x) / 3, y: (outer.y + tip.y + inner.y) / 3)
        func shrink(_ point: CGPoint) -> CGPoint {
            place(CGPoint(x: middle.x + (point.x - middle.x) * 0.44, y: middle.y + (point.y - middle.y) * 0.44 + 0.8))
        }
        let inside = triangle(shrink(outer), shrink(tip), shrink(inner))
        context.fill(inside, with: .color(coat.dark))
        context.stroke(inside, with: .color(coat.dark), style: StrokeStyle(lineWidth: 2.4, lineJoin: .round))
    }

    private func eye(_ side: Double, in context: GraphicsContext, _ coat: Coat) {
        let x = 36 + side * 11.2 + pose.look.x, y = 53 + pose.look.y
        func capsule(_ width: Double, _ height: Double, dy: Double = 0) {
            context.fill(Capsule().path(in: CGRect(x: x - width / 2, y: y + dy - height / 2, width: width, height: height)), with: .color(coat.face))
        }
        func arc(_ ends: Double, _ middle: Double, _ width: Double) {
            context.stroke(Path {
                $0.move(to: CGPoint(x: x - 5, y: y + ends))
                $0.addQuadCurve(to: CGPoint(x: x + 5, y: y + ends), control: CGPoint(x: x, y: y + middle))
            }, with: .color(coat.face), style: StrokeStyle(lineWidth: width, lineCap: .round))
        }
        switch pose.eyes {
        case .open: capsule(7, 12)
        case .low: capsule(7, 8.4)
        case .blink: capsule(8, 2.6, dy: 1)
        case .happy: arc(2.4, -7, 3.6)
        case .shut: arc(0, 5, 3.2)
        case .sad:
            context.stroke(Path {
                $0.move(to: CGPoint(x: x - side * 4, y: y - 1.4))
                $0.addLine(to: CGPoint(x: x + side * 4, y: y + 2))
            }, with: .color(coat.face), style: StrokeStyle(lineWidth: 3.6, lineCap: .round))
        }
    }

    private func triangle(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint) -> Path {
        Path {
            $0.move(to: a)
            $0.addLine(to: b)
            $0.addLine(to: c)
            $0.closeSubpath()
        }
    }
}
