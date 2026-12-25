import SwiftUI
import UIKit

/// A password field iCloud Passwords, 1Password and others can fill. UIKit, so
/// showing the characters keeps the text, the caret and the keyboard.
struct SecretField: UIViewRepresentable {
    let prompt: String
    @Binding var text: String
    let isRevealed: Bool
    /// Raise the keyboard as soon as the field is there.
    var focuses = true
    /// Goes up when the text was refused: it is selected, for typing over.
    var refusals = 0
    var submitLabel = UIReturnKeyType.send
    let onSubmit: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.placeholder = prompt
        field.font = .klein(.body)
        field.adjustsFontForContentSizeCategory = true
        field.isSecureTextEntry = true
        field.textContentType = .password
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.returnKeyType = submitLabel
        field.enablesReturnKeyAutomatically = true
        field.delegate = context.coordinator
        field.accessibilityIdentifier = "secret-field"
        field.addTarget(context.coordinator, action: #selector(Coordinator.edited), for: .editingChanged)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        if focuses { DispatchQueue.main.async { field.becomeFirstResponder() } }
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.owner = self
        if context.coordinator.refusals != refusals {
            context.coordinator.refusals = refusals
            field.becomeFirstResponder()
            field.selectAll(nil)
        }
        if field.text != text { field.text = text }
        if field.isSecureTextEntry == isRevealed {
            field.isSecureTextEntry = !isRevealed
            // Otherwise the next key starts the password over.
            if !isRevealed, let held = field.text, field.isFirstResponder {
                context.coordinator.retypes = true
                field.text = ""
                field.insertText(held)
                context.coordinator.retypes = false
            }
        }
    }

    static func dismantleUIView(_ field: UITextField, coordinator: Coordinator) {
        field.text = nil
        field.undoManager?.removeAllActions()
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        var owner: SecretField
        var refusals = 0
        /// The same text is going back in: nothing to tell.
        var retypes = false
        init(_ owner: SecretField) { self.owner = owner }

        @objc func edited(_ field: UITextField) {
            if !retypes { owner.text = field.text ?? "" }
        }

        func textFieldShouldReturn(_ field: UITextField) -> Bool {
            owner.onSubmit()
            return false
        }
    }
}

/// The field with its eye, used for typing a password and for unlocking.
struct SecretRow<Trailing: View>: View {
    let prompt: String
    @Binding var text: String
    var invalid = false
    var refusals = 0
    var submitLabel = UIReturnKeyType.send
    let onSubmit: () -> Void
    @ViewBuilder var trailing: () -> Trailing
    @Environment(\.scenePhase) private var scenePhase
    @State private var isRevealed = false

    var body: some View {
        HStack(spacing: 0) {
            SecretField(prompt: prompt, text: $text, isRevealed: isRevealed, refusals: refusals, submitLabel: submitLabel, onSubmit: onSubmit)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                isRevealed.toggle()
            } label: {
                Label(isRevealed ? "Hide password" : "Show password", systemImage: isRevealed ? "eye.slash" : "eye")
                    .labelStyle(.iconOnly)
            }
            .buttonStyle(.klein(.plain, size: .icon))
            .disabled(text.isEmpty)
            .opacity(text.isEmpty ? 0 : 1)
            trailing()
        }
        .padding(.leading, 18)
        .padding(.trailing, 3)
        .frame(minHeight: 50)
        .background(Theme.card, in: Capsule())
        .overlay { if invalid { Capsule().strokeBorder(Theme.red, lineWidth: 1.5) } }
        .onChange(of: scenePhase) { _, phase in
            // Never readable to whoever comes back, and gone once the app is.
            if phase != .active { isRevealed = false }
            if phase == .background { text = "" }
        }
        .onDisappear { text = "" }
    }
}

/// Types a password on the computer: filled in here, sent once, kept nowhere.
/// It takes the keys' place, so the window it goes to stays in sight.
struct PasswordPanel: View {
    let session: ScreenSession
    /// Room for the switch beside the words.
    let isWide: Bool
    let onClose: () -> Void
    @AppStorage("screen-password-return") private var pressesReturn = true
    @State private var secret = ""
    @State private var problem: String?
    @State private var refusals = 0
    @State private var sending = false
    @State private var sent = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 12) {
                words.padding(.vertical, 8).padding(.leading, 2).frame(maxWidth: .infinity, alignment: .leading)
                if isWide { returnSwitch.fixedSize() }
                Button(action: onClose) {
                    Label("Close", systemImage: "xmark").labelStyle(.iconOnly)
                }
                .buttonStyle(.klein(.plain, size: .icon))
                .padding(.trailing, -10)
                .accessibilityIdentifier("close-password")
            }
            SecretRow(prompt: "Password", text: $secret, invalid: problem != nil, refusals: refusals, onSubmit: send) {
                Button(action: send) {
                    if sending {
                        ProgressView().controlSize(.small)
                    } else {
                        Label(sent ? "Typed" : "Send", systemImage: sent ? "checkmark" : "arrow.up").labelStyle(.iconOnly)
                    }
                }
                .buttonStyle(.klein(.primary, size: .icon))
                .disabled(secret.isEmpty && !sent || sending)
                .accessibilityIdentifier("send-password")
            }
            if !isWide { returnSwitch.padding(.horizontal, 2).padding(.top, 4) }
        }
        .allowsHitTesting(!sent)
        .padding(.horizontal, 16)
        .padding(.top, 2)
        .padding(.bottom, 10)
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .animation(.easeOut(duration: 0.2), value: session.isSecure)
        .onDisappear { secret = "" }
    }

    /// Whether this is the moment for it: said, never enforced. The computer
    /// can't always tell, and the person sees the picture.
    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Group {
                if let problem {
                    Text(problem).foregroundStyle(Theme.red)
                } else if sent {
                    Text("Typed.")
                } else {
                    switch session.isSecure {
                    case true?: Text("\(place.opening) is asking for a password.").foregroundStyle(Theme.tint)
                    case false?: Text("\(place.opening) doesn’t seem to be asking for a password. This goes to the window in front.")
                    case nil: Text("This is typed where the cursor is on \(place.name).")
                    }
                }
            }
            .font(.klein(.footnote).weight(.medium))
            .foregroundStyle(Theme.label)
            if let caution = place.caution {
                Text(caution).font(.klein(.footnote)).foregroundStyle(Theme.secondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("password-words")
    }

    private var place: ScreenPlace { session.target.place }

    private var returnSwitch: some View {
        Toggle("Press Return after", isOn: $pressesReturn)
            .font(.klein(.footnote))
            .foregroundStyle(Theme.label)
            .tint(.green)
    }

    private func send() {
        guard !secret.isEmpty, !sending, !sent else { return }
        sending = true
        problem = nil
        Task {
            let failure = await session.typeSecret(secret, enter: pressesReturn)
            sending = false
            if let failure {
                Haptics.failure()
                problem = failure
                refusals += 1
                return
            }
            secret = ""
            sent = true
            Haptics.success()
            try? await Task.sleep(for: .seconds(0.55))
            onClose()
        }
    }
}

/// The locked computer's own question, over its dimmed picture.
struct LockPanel: View {
    let session: ScreenSession
    let onLiveScreen: () -> Void
    @State private var password = ""
    @State private var problem: String?
    @State private var refusals = 0
    @State private var working = false

    var body: some View {
        VStack(spacing: 0) {
            Text(session.target.place.heading)
                .font(.klein(.title3).weight(.semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
            Text(session.viewOnly ? "Locked" : "Locked. Enter its password to unlock it.")
                .font(.klein(.subheadline))
                .foregroundStyle(.white.opacity(0.7))
                .padding(.top, 3)
            if !session.viewOnly, let caution = session.target.place.caution {
                Text(caution)
                    .font(.klein(.footnote))
                    .foregroundStyle(.white.opacity(0.7))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 320)
                    .padding(.top, 4)
            }
            Color.clear.frame(height: 14)
            if !session.viewOnly {
                SecretRow(prompt: "Password", text: $password, invalid: problem != nil, refusals: refusals, submitLabel: .go, onSubmit: unlock) {
                    Button(action: unlock) {
                        if working {
                            ProgressView().controlSize(.small)
                        } else {
                            Label("Unlock", systemImage: "arrow.right").labelStyle(.iconOnly)
                        }
                    }
                    .buttonStyle(.klein(.primary, size: .icon))
                    .disabled(password.isEmpty || working)
                    .accessibilityIdentifier("unlock")
                }
                .frame(maxWidth: 320)
                if let problem {
                    Text(problem)
                        .font(.klein(.footnote))
                        .foregroundStyle(Theme.red)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 8)
                        .transition(.opacity)
                }
            }
            Button("Use the Live Screen", action: onLiveScreen)
                .buttonStyle(.klein(.plain, size: .small))
                .padding(.top, 4)
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: 460)
        .animation(.snappy(duration: 0.2), value: problem)
        .environment(\.colorScheme, .dark)
    }

    private func unlock() {
        guard !password.isEmpty, !working else { return }
        working = true
        problem = nil
        Task {
            let failure = await session.unlock(password)
            working = false
            if let failure {
                Haptics.failure()
                problem = failure
                refusals += 1
            } else {
                password = ""
                Haptics.success()
            }
        }
    }
}
