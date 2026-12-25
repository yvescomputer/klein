import SwiftUI

/// The Klein mark — a Klein-blue tile with two eyes, the same proportions
/// the desktop app draws (klein-mark.tsx) and the app icon is rendered from
/// (build/make-icons.mjs). Drawn on a 36 grid: corner 11, eyes 4.5 × 7.5,
/// 5 apart. With a `color`, the tile is flat in it and the eyes are cut out,
/// for quiet places like an empty state.
struct KleinMark: View {
    var size: CGFloat = 44
    var color: Color? = nil

    private static let stops: [Gradient.Stop] = [
        .init(color: Color(red: 0x4A / 255, green: 0x76 / 255, blue: 0xFF / 255), location: 0),
        .init(color: Color(red: 0x0A / 255, green: 0x3A / 255, blue: 0xD0 / 255), location: 0.5),
        .init(color: Color(red: 0x00 / 255, green: 0x1C / 255, blue: 0x78 / 255), location: 1),
    ]

    var body: some View {
        let unit = size / 36
        let tile = RoundedRectangle(cornerRadius: 11 * unit, style: .continuous)
        let eyes = HStack(spacing: 5 * unit) {
            Capsule().frame(width: 4.5 * unit, height: 7.5 * unit)
            Capsule().frame(width: 4.5 * unit, height: 7.5 * unit)
        }

        Group {
            if let color {
                tile.fill(color)
                    .overlay(eyes.blendMode(.destinationOut))
                    .compositingGroup()
            } else {
                tile.fill(
                    RadialGradient(
                        stops: Self.stops,
                        center: UnitPoint(x: 0.3, y: 0.18),
                        startRadius: 0,
                        endRadius: size * 1.2
                    )
                )
                .overlay(
                    tile.strokeBorder(
                        LinearGradient(
                            stops: [
                                .init(color: .white.opacity(0.35), location: 0),
                                .init(color: .white.opacity(0), location: 0.5),
                                .init(color: .black.opacity(0.25), location: 1),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        ),
                        lineWidth: unit
                    )
                )
                .overlay(eyes.foregroundStyle(.white))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
