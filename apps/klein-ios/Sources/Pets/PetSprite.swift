import SwiftUI

/// One pet, doing one thing: a Codex sheet's cells in turn, or Klein's cat
/// drawn live. Width follows the 192:208 cell.
struct PetSprite: View {
    let pet: Pet
    let state: PetState
    let height: CGFloat
    /// Play the state once and hold its last frame, instead of looping.
    var once = false
    /// Called when a state played `once` has finished.
    var onDone: (() -> Void)?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()
    /// How the cat was when the state changed: it moves on from there.
    @State private var from: CatPose?
    @State private var isAsleep = false

    private var width: CGFloat { (height * PetStore.cellWidth / PetStore.cellHeight).rounded() }

    private var frameInterval: TimeInterval {
        switch pet.look {
        case .cat: return isAsleep ? 1 / 10 : 1 / 30
        // Sprite sheet frames change at most every 110ms (~9 fps); 12 fps keeps
        // timing accurate while cutting redundant SwiftUI redraws by 2.5x.
        case .sheet: return 1 / 12
        }
    }

    var body: some View {
        let _ = PetStore.shared.sheetLoadVersion
        TimelineView(.animation(minimumInterval: frameInterval, paused: reduceMotion)) { timeline in
            let elapsed = reduceMotion ? 0 : timeline.date.timeIntervalSince(start)
            switch pet.look {
            case .cat:
                CatDrawing(pose: catPose(state, elapsed))
            case .sheet:
                if let sheet = PetStore.shared.sheet(for: pet),
                   let cell = sheet.cell(row: state.rawValue, column: state.frame(at: elapsed, loop: !once)) {
                    Image(decorative: cell, scale: 1)
                        .resizable()
                        .interpolation(.high)
                } else {
                    Color.clear
                }
            }
        }
        .frame(width: width, height: height)
        .onChange(of: state) { old, _ in
            from = reduceMotion || pet.look != .cat ? nil : catPose(old, Date().timeIntervalSince(start))
            start = Date()
        }
        .task(id: state) {
            isAsleep = false
            guard state == .idle, pet.look == .cat, !reduceMotion else { return }
            try? await Task.sleep(for: .seconds(CatPose.bedtime + 1))
            if !Task.isCancelled { isAsleep = true }
        }
        .onChange(of: pet.id) { start = Date() }
        .task(id: "\(state.rawValue)-\(once)") {
            guard once else { return }
            try? await Task.sleep(for: .seconds(state.length))
            if !Task.isCancelled { onDone?() }
        }
        .accessibilityHidden(true)
    }

    private func catPose(_ state: PetState, _ elapsed: Double) -> CatPose {
        let pose = CatPose(state, at: elapsed)
        return from.map { $0.blended(to: pose, elapsed / 0.4) } ?? pose
    }
}

/// The pet where it lives: perched on the composer, or keeping an empty
/// page. It acts out `activity`, waves when tapped, and jumps when an
/// iPhone Duo opens under it.
struct PetPerch: View {
    let activity: PetActivity
    /// Overrides the size from Settings.
    var height: CGFloat?

    @Environment(\.fold) private var fold
    @State private var oneShot: PetState?

    var body: some View {
        let store = PetStore.shared
        ZStack {
            if let pet = store.selected, visible(store) {
                Button {
                    Haptics.selection()
                    oneShot = .waving
                } label: {
                    PetSprite(
                        pet: pet,
                        state: oneShot ?? activity.state,
                        height: height ?? store.size.height,
                        once: oneShot != nil
                    ) {
                        oneShot = nil
                    }
                }
                .buttonStyle(.kleinContent)
                .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                .accessibilityLabel("\(pet.name), \(label)")
                .accessibilityHint("Makes your pet wave")
            }
        }
        .animation(.spring(duration: 0.4, bounce: 0.3), value: visible(store))
        .onChange(of: fold.status) { old, new in
            if new == .open, old != .open { oneShot = .jumping }
        }
        .onChange(of: activity) { _, new in
            // A finished turn is worth a hop before the pet settles to review.
            if new == .done { oneShot = .jumping }
        }
    }

    private func visible(_ store: PetStore) -> Bool {
        store.visibility == .always || activity != .idle
    }

    private var label: String {
        switch activity {
        case .resting, .idle: return "resting"
        case .running: return "working"
        case .waiting: return "waiting for you"
        case .done: return "done"
        case .failed: return "something went wrong"
        }
    }
}
