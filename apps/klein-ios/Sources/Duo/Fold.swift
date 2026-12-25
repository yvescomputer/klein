import SwiftUI
import UIKit

/// How the device is folded, for iPhone Duo: whether its hinge is shut,
/// partly open (the book or tent posture) or flat, and where its crease
/// runs. Every other iPhone and iPad has no hinge: `status` stays `.none`
/// and `crease` nil, and the layout falls back to width alone.
struct Fold: Equatable {
    enum Status: Equatable {
        /// No hinge here, or the system hasn't said.
        case none
        case closed
        /// Somewhere between: held like a book, or stood up like a tent.
        case partlyOpen
        case open
    }

    enum VerticalBarEdge: Equatable {
        case none
        case leading
        case trailing
    }

    var status: Status = .none
    /// Radians; 0 shut, π flat.
    var angle: CGFloat = 0
    /// Where the display divides, in global (window) coordinates, margins
    /// included: content shouldn't be laid across it.
    var crease: CGRect?
    /// What the display itself covers (camera, island), in window coordinates.
    var occlusions: [CGRect] = []
    /// Where iOS 27.1+ places the Duo's vertical side-rail, when present.
    var verticalBarEdge: VerticalBarEdge = .none

    /// Held like a half-open book: the crease is a real valley.
    var isBook: Bool { status == .partlyOpen }
    /// True on Duo postures that host the system vertical side-rail
    /// (cover display and unfolded landscape).
    var hasVerticalBar: Bool { verticalBarEdge != .none }

    static let flat = Fold()
}

private struct FoldKey: EnvironmentKey {
    static let defaultValue = Fold.flat
}

extension EnvironmentValues {
    var fold: Fold {
        get { self[FoldKey.self] }
        set { self[FoldKey.self] = newValue }
    }
}

extension View {
    /// Reads the hinge and the crease under this view and puts them in the
    /// environment as `\.fold` for everything inside.
    func readsFold() -> some View {
        modifier(FoldReader())
    }
}

private struct FoldReader: ViewModifier {
    @State private var fold = Fold.flat

    func body(content: Content) -> some View {
        content
            .environment(\.fold, fold)
            .background {
                FoldSensor { next in
                    guard next != fold else { return }
                    withAnimation(.spring(duration: 0.45, bounce: 0.18)) { fold = next }
                }
                .ignoresSafeArea()
                .allowsHitTesting(false)
            }
    }
}

/// An invisible view filling the window: a hinge interaction for the fold,
/// and a query for division regions (the crease) whenever it lays out.
private struct FoldSensor: UIViewRepresentable {
    let onChange: (Fold) -> Void

    func makeUIView(context: Context) -> SensorView {
        let view = SensorView()
        view.onChange = onChange
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        view.install()
        return view
    }

    func updateUIView(_ view: SensorView, context: Context) {
        view.onChange = onChange
    }

    final class SensorView: UIView {
        var onChange: ((Fold) -> Void)?
        private var fold = Fold.flat

        func install() {
            if #available(iOS 27.1, *) {
                let interaction = UIHingeInteraction { [weak self] _, update in
                    guard let self else { return }
                    if let hinge = update.hinge {
                        fold.status = Self.status(hinge.status)
                        fold.angle = hinge.angle
                    } else {
                        fold.status = .none
                    }
                    refresh()
                }
                addInteraction(interaction)
                registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) { (view: SensorView, _) in
                    view.refresh()
                }
            }
            // Unfolding moves the app to the other display: new size, new
            // traits; a layout pass follows and re-reads the crease.
            registerForTraitChanges([UITraitHorizontalSizeClass.self, UITraitVerticalSizeClass.self]) { (view: SensorView, _) in
                view.setNeedsLayout()
            }
        }

        @available(iOS 27.1, *)
        private static func status(_ status: UIHinge.Status) -> Fold.Status {
            switch status {
            case .closed: return .closed
            case .partiallyOpen: return .partlyOpen
            case .fullyOpen: return .open
            default: return .none
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            refresh()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            refresh()
        }

        private func refresh() {
            var next = fold
            next.crease = crease()
            next.occlusions = occlusions()
            next.verticalBarEdge = verticalEdge()
            // Test hook: `-fakeCrease` pretends to be a Duo held like a book,
            // a 20-point crease down the middle, for simulators with no hinge.
            if CommandLine.arguments.contains("-fakeCrease"), let window {
                next.status = .partlyOpen
                next.angle = .pi * 0.75
                next.crease = CGRect(x: window.bounds.midX - 10, y: 0, width: 20, height: window.bounds.height)
            }
            // `-fakeLaptop`: the same, stood up like a laptop, the crease across.
            if CommandLine.arguments.contains("-fakeLaptop"), let window {
                next.status = .partlyOpen
                next.angle = .pi * 0.6
                next.crease = CGRect(x: 0, y: window.bounds.midY - 10, width: window.bounds.width, height: 20)
            }
            if CommandLine.arguments.contains("-fakeVerticalBar") {
                next.verticalBarEdge = .trailing
            }
            fold = next
            // Hinge updates can come mid-layout; hand them on after it.
            let report = next
            DispatchQueue.main.async { [weak self] in self?.onChange?(report) }
        }

        private func verticalEdge() -> Fold.VerticalBarEdge {
            guard #available(iOS 27.1, *), window != nil else { return .none }
            switch traitCollection.verticalBarEdge {
            case .leading: return .leading
            case .trailing: return .trailing
            default: return .none
            }
        }

        private func occlusions() -> [CGRect] {
            guard #available(iOS 27.1, *), window != nil else { return [] }
            return reservedRegions(kind: .occlusion).filter(\.isActive).map { convert($0.frame, to: nil) }
        }

        /// The first active division region, in window coordinates.
        private func crease() -> CGRect? {
            guard #available(iOS 27.1, *), window != nil else { return nil }
            let regions = reservedRegions(kind: .division).filter(\.isActive)
            guard let region = regions.first, !region.frame.isEmpty else { return nil }
            return convert(region.frame, to: nil)
        }
    }
}

/// Two pages side by side, split where the device folds: the leading page
/// ends at the crease and the trailing one starts past it, so nothing is
/// drawn into the valley. With no crease (an iPad, or a Duo that reports
/// none) the leading page takes a sidebar's share of the width.
struct Spread<Leading: View, Trailing: View>: View {
    @Environment(\.fold) private var fold
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        GeometryReader { proxy in
            let frame = proxy.frame(in: .global)
            let split = pages(in: frame)
            HStack(spacing: 0) {
                leading()
                    .frame(width: split.leading)
                // Nothing in the crease; a hairline where there is none.
                Group {
                    if split.gap > 1 { Theme.screen } else { Theme.separator }
                }
                .frame(width: split.gap > 1 ? split.gap : 0.5)
                .ignoresSafeArea()
                trailing()
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private func pages(in frame: CGRect) -> (leading: CGFloat, gap: CGFloat) {
        if let crease = fold.crease, crease.width < frame.width / 3,
           crease.minX > frame.minX + 200, crease.maxX < frame.maxX - 200 {
            return (crease.minX - frame.minX, crease.width)
        }
        // A sidebar: a third of the width, between 300 and 400 points.
        return (min(400, max(300, frame.width * 0.36)), 0)
    }
}

extension Fold {
    /// Wide enough for the thread list and a thread side by side: the
    /// Duo's inner display (or an iPad), not the outer one or a plain iPhone.
    static func isWide(_ width: CGFloat, fold: Fold) -> Bool {
        if fold.crease != nil, fold.status != .closed { return width >= 560 }
        return width >= 700
    }
}

enum DuoToolbarAxis {
    case vertical
    case horizontal
}

extension View {
    /// Enables or disables the iOS 27.1+ vertical side-rail toolbar on iPhone Duo.
    @ViewBuilder
    func duoVerticalToolbar(_ enabled: Bool = true) -> some View {
        if #available(iOS 27.1, *) {
            self.toolbarVerticalBehavior(enabled ? .automatic : .disabled)
        } else {
            self
        }
    }
}

extension ToolbarContent {
    /// Routes a toolbar item into the Duo's vertical side-rail (`.vertical`)
    /// or pins it to the horizontal top bar (`.horizontal`) on iOS 27.1+.
    @ToolbarContentBuilder
    func duoAxis(_ axis: DuoToolbarAxis) -> some ToolbarContent {
        if #available(iOS 27.1, *) {
            switch axis {
            case .vertical:
                self.axisBehavior(.verticalPreferred)
            case .horizontal:
                self.axisBehavior(.horizontalOnly)
            }
        } else {
            self
        }
    }
}
