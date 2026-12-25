import SwiftUI

/// Before any computer is paired: what this is, and the one thing to do.
struct WelcomeView: View {
    let onPair: () -> Void

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 40)
                    KleinMark(size: 84)
                    Text("Welcome to Klein")
                        .font(.klein(.largeTitle).bold())
                        .foregroundStyle(Theme.label)
                        .padding(.top, 28)
                    Text("Your agents run on your computer.\nFollow them and answer them from here.")
                        .foregroundStyle(Theme.secondary)
                        .padding(.top, 10)
                    Spacer(minLength: 36)
                    VStack(alignment: .leading, spacing: 20) {
                        step(1, "Connect Tailscale on your computer and on this device.")
                        step(2, "On your computer, open Klein and choose Remote Access.")
                        step(3, "Scan the code it shows.")
                    }
                    .frame(maxWidth: 340)
                    Spacer(minLength: 40)
                }
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)
                .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .floatingBar {
            Button("Pair a Computer", action: onPair)
                .buttonStyle(.klein(.primary, wide: true))
                .frame(maxWidth: 420)
                .padding(.horizontal, 28)
                .padding(.bottom, 12)
        }
        .background { BackdropLayer() }
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text("\(number)")
                .font(.klein(.body).weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.secondary)
                .frame(width: 14)
            Text(text)
                .foregroundStyle(Theme.label)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}
