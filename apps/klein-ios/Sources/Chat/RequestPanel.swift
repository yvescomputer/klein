import ImageIO
import SwiftUI

/// The agent has stopped for an answer. In the composer's place, and shaped
/// like the system's own alerts: what it wants, and two equal buttons.
/// Several wait in a row, and any of them can be answered first.
struct RequestPanel: View {
    let controller: SessionController
    let onStop: (() -> Void)?
    @State private var chosen: String?

    var body: some View {
        let requests = controller.pendingPermissions
        if let index = requests.firstIndex(where: { $0.id == chosen }) ?? requests.indices.first {
            let request = requests[index]
            let canAnswer = controller.canRespondToPermission && !controller.respondingTo.contains(request.id)
            let answer: (PermissionResponse) -> Void = { response in
                Haptics.impact()
                Task { await controller.respond(request, with: response) }
            }
            VStack(alignment: .leading, spacing: 14) {
                if requests.count > 1 { queue(requests, at: index) }
                if request.isQuestion {
                    QuestionForm(request: request, canAnswer: canAnswer, problem: controller.permissionErrors[request.id], onStop: onStop, answer: answer)
                } else {
                    ApprovalForm(controller: controller, request: request, canAnswer: canAnswer, onStop: onStop, answer: answer)
                }
            }
            .id(request.id)
            .padding(20)
            .glassPanel()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("request")
        }
    }

    private func queue(_ requests: [PermissionRequest], at index: Int) -> some View {
        HStack(spacing: 0) {
            Text("\(index + 1) of \(requests.count)").font(.klein(.subheadline)).foregroundStyle(Theme.secondary).monospacedDigit()
            Spacer()
            step("Previous", "chevron.left") { requests[(index + requests.count - 1) % requests.count].id }
            step("Next", "chevron.right") { requests[(index + 1) % requests.count].id }
        }
        .padding(.vertical, -10)
        .padding(.trailing, -10)
    }

    private func step(_ title: String, _ symbol: String, _ id: @escaping () -> String) -> some View {
        Button(title, systemImage: symbol) {
            Haptics.selection()
            chosen = id()
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.klein(.plain, size: .icon))
    }
}

/// A key for something in a menu, which hears the keyboard only while open.
private struct Shortcut: View {
    let key: KeyEquivalent
    let modifiers: EventModifiers
    let action: (() -> Void)?

    var body: some View {
        if let action {
            Button("", action: action).keyboardShortcut(key, modifiers: modifiers).opacity(0).accessibilityHidden(true)
        }
    }
}

/// Grows with what is in it, and scrolls once that is a lot.
private struct FittedScroll<Content: View>: View {
    var limit: CGFloat = 340
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat = 1

    var body: some View {
        ScrollView {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: min(height, limit))
        .layoutPriority(1)
    }
}

// MARK: - may it?

private struct ApprovalForm: View {
    let controller: SessionController
    let request: PermissionRequest
    let canAnswer: Bool
    let onStop: (() -> Void)?
    let answer: (PermissionResponse) -> Void

    @State private var asksForNote = false
    @State private var note = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(request.title)
                        .font(.klein(.headline))
                        .foregroundStyle(Theme.label)
                        .lineLimit(4)
                        .accessibilityAddTraits(.isHeader)
                    if let place { Text(place).font(.klein(.subheadline)).foregroundStyle(Theme.secondary).lineLimit(1).truncationMode(.middle) }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                menu
            }
            if RequestContent.isNeeded(request) { FittedScroll(limit: 280) { RequestContent(request: request) } }
            if let problem = controller.permissionErrors[request.id] { ProblemText(message: problem) }
            HStack(spacing: 10) {
                Button("Deny") { answer(PermissionResponse(behavior: "deny")) }
                    .buttonStyle(.klein(.secondary, wide: true))
                    .accessibilityIdentifier("deny")
                Button("Allow") { answer(PermissionResponse(behavior: "allow", scope: "once")) }
                    .buttonStyle(.klein(.primary, wide: true))
                    .keyboardShortcut(.return, modifiers: .command)
                    .accessibilityIdentifier("allow")
            }
            .disabled(!canAnswer)
        }
        .background {
            Shortcut(key: ".", modifiers: .command, action: onStop)
            Shortcut(key: .return, modifiers: [.command, .shift], action: !canAnswer || request.requiresUserInteraction == true ? nil : {
                answer(PermissionResponse(behavior: "allow", scope: "session"))
            })
        }
        .alert("Deny With a Note", isPresented: $asksForNote) {
            TextField("What to do instead", text: $note)
            Button("Deny", role: .destructive) {
                let said = note.trimmingCharacters(in: .whitespacesAndNewlines)
                answer(PermissionResponse(behavior: "deny", message: said.isEmpty ? nil : said))
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The agent reads it and goes on from there.")
        }
    }

    /// The rest of the answers, and the ways out.
    private var menu: some View {
        Menu("More", systemImage: "ellipsis") {
            Section {
                if request.requiresUserInteraction != true {
                    Button("Allow for This Chat", systemImage: "checkmark.shield") {
                        answer(PermissionResponse(behavior: "allow", scope: "session"))
                    }
                }
                Button("Deny With a Note…", systemImage: "text.bubble") { asksForNote = true }
            }
            .disabled(!canAnswer)
            if controller.permissionModesSupported, controller.allowedPermissionModes.count > 1, controller.connectionStatus == .connected {
                Picker("Permissions", systemImage: "hand.raised", selection: Binding(
                    get: { controller.permissionMode },
                    set: { mode in
                        guard let mode else { return }
                        Haptics.selection()
                        Task { await controller.setPermissionMode(mode) }
                    }
                )) {
                    ForEach(controller.allowedPermissionModes) { Label($0.label, systemImage: $0.icon).tag(Optional($0.id)) }
                }
                .pickerStyle(.menu)
            }
            if let onStop {
                Button("Stop the Turn", systemImage: "stop.fill", role: .destructive, action: onStop)
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.klein(.plain, size: .icon))
        .padding(.top, -11)
        .padding(.trailing, -10)
        .accessibilityIdentifier("request-more")
    }

    private var place: String? {
        guard let cwd = request.cwd, !cwd.isEmpty else { return nil }
        return "In \((cwd as NSString).lastPathComponent)"
    }
}

/// What a request is about: the command, the files, what the agent sees.
private struct RequestContent: View {
    let request: PermissionRequest
    @State private var preview: UIImage?
    @State private var showsPreview = false
    @State private var showsChanges = false
    @State private var showsCommand = false

    /// Said only where the command doesn't already.
    private static func detail(_ request: PermissionRequest) -> String? {
        let detail = request.detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return detail.isEmpty || detail == request.command?.trimmingCharacters(in: .whitespacesAndNewlines) ? nil : detail
    }

    static func isNeeded(_ request: PermissionRequest) -> Bool {
        request.command?.isEmpty == false || detail(request) != nil || request.changes?.isEmpty == false || request.preview != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let command = request.command, !command.isEmpty {
                Button { showsCommand = true } label: {
                    Text(command)
                        .font(.kleinCode(.subheadline))
                        .foregroundStyle(Theme.label)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .background(Theme.quieter, in: RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
                }
                .buttonStyle(.kleinContent)
                .contextMenu { Button("Copy", systemImage: "square.on.square") { UIPasteboard.general.string = command } }
                .accessibilityHint("Opens it to select or copy")
            }
            if let detail = Self.detail(request) {
                if let url = Self.link(detail) {
                    Link(detail, destination: url).foregroundStyle(Theme.tint).lineLimit(2).truncationMode(.middle)
                } else {
                    Text(detail).foregroundStyle(Theme.secondary).textSelection(.enabled)
                }
            }
            if let changes = request.changes, !changes.isEmpty { files(changes) }
            if let preview {
                Button { showsPreview = true } label: {
                    Image(uiImage: preview)
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
                }
                .buttonStyle(.kleinContent)
                .accessibilityLabel("What it sees. Opens larger.")
            }
        }
        .font(.klein(.subheadline))
        .fixedSize(horizontal: false, vertical: true)
        .task(id: request.preview) {
            guard let encoded = request.preview else { return preview = nil }
            let image = await Task.detached(priority: .userInitiated) { Self.decode(encoded) }.value
            if !Task.isCancelled { preview = image }
        }
        .sheet(isPresented: $showsPreview) { if let preview { PictureSheet(image: preview, title: request.title) } }
        .sheet(isPresented: $showsChanges) { ChangesSheet(changes: request.changes ?? []) }
        .sheet(isPresented: $showsCommand) { SelectTextSheet(text: request.command ?? "") }
    }

    private func files(_ changes: [FileChange]) -> some View {
        let files = ChangedFile.gather(changes)
        return Button { showsChanges = true } label: {
            VStack(spacing: 0) {
                ForEach(files.prefix(3)) { file in
                    HStack {
                        FileRow(file: file)
                        Chevron()
                    }
                    .padding(.vertical, 9)
                    if file.id != files.prefix(3).last?.id { Divider() }
                }
                if files.count > 3 {
                    Text("and \(files.count - 3) more").foregroundStyle(Theme.secondary).padding(.bottom, 10)
                }
            }
            .padding(.horizontal, 14)
            .background(Theme.quieter, in: RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous))
        }
        .buttonStyle(.kleinContent)
        .accessibilityHint("Shows what would change")
    }

    private static func link(_ text: String) -> URL? {
        guard !text.contains(where: \.isWhitespace), let url = URL(string: text), url.host()?.isEmpty == false else { return nil }
        return url.scheme == "https" || url.scheme == "http" ? url : nil
    }

    /// No larger than a phone can show, and not on the main thread.
    private nonisolated static func decode(_ base64: String) -> UIImage? {
        guard let data = Data(base64Encoded: base64) else { return nil }
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceShouldCacheImmediately: true,
                  kCGImageSourceThumbnailMaxPixelSize: 1600,
              ] as [CFString: Any] as CFDictionary)
        else { return UIImage(data: data) }
        return UIImage(cgImage: image)
    }
}

/// A picture to look at closely: pinch, or tap twice.
private struct PictureSheet: View {
    let image: UIImage
    let title: String
    @State private var zoom: CGFloat = 1
    @GestureState private var pinch: CGFloat = 1

    var body: some View {
        NavigationStack {
            GeometryReader { proxy in
                ScrollView([.horizontal, .vertical]) {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(width: proxy.size.width * max(1, min(5, zoom * pinch)))
                        .frame(minHeight: proxy.size.height)
                }
                .gesture(MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }
                    .onEnded { zoom = max(1, min(5, zoom * $0.magnification)) })
                .onTapGesture(count: 2) { withAnimation(.snappy) { zoom = zoom > 1 ? 1 : 2.5 } }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
        }
    }
}

// MARK: - which?

private struct QuestionForm: View {
    let request: PermissionRequest
    let canAnswer: Bool
    let problem: String?
    let onStop: (() -> Void)?
    let answer: (PermissionResponse) -> Void

    @State private var step = 0
    @State private var picks: [String: [String]] = [:]
    @State private var typed: [String: String] = [:]
    @State private var revealed: Set<String> = []
    @FocusState private var typing: Bool

    private var questions: [PermissionQuestion] { request.questions ?? [] }
    private var question: PermissionQuestion { questions[min(step, questions.count - 1)] }
    private var isLast: Bool { step >= questions.count - 1 }

    /// One question with one answer: a tap on it is the answer.
    private var answersOnTap: Bool {
        questions.count == 1 && question.options?.isEmpty == false && question.multiSelect != true && question.optional != true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    if let line { Text(line).font(.klein(.subheadline)).foregroundStyle(Theme.secondary) }
                    Text(question.question).font(.klein(.headline)).foregroundStyle(Theme.label).accessibilityAddTraits(.isHeader)
                    if let hint { Text(hint).font(.klein(.subheadline)).foregroundStyle(Theme.secondary) }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let onStop {
                    Menu("More", systemImage: "ellipsis") {
                        Button("Stop the Turn", systemImage: "stop.fill", role: .destructive, action: onStop)
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.klein(.plain, size: .icon))
                    .padding(.top, -11)
                    .padding(.trailing, -10)
                }
            }
            FittedScroll {
                VStack(alignment: .leading, spacing: 12) {
                    if RequestContent.isNeeded(request) { RequestContent(request: request) }
                    if let options = question.options, !options.isEmpty { choices(options) }
                    if question.allowOther == true || question.options?.isEmpty != false { field }
                    if let wrong = Self.wrong(text, question.numeric) { ProblemText(message: wrong) }
                }
            }
            .id(question.id)
            .disabled(!canAnswer)
            if let problem { ProblemText(message: problem) }
            HStack(spacing: 10) {
                if step > 0 {
                    Button("Back") { go(-1) }.buttonStyle(.klein(.secondary, wide: true))
                } else {
                    Button("Skip") { answer(PermissionResponse(behavior: "deny")) }.buttonStyle(.klein(.secondary, wide: true))
                }
                if !answersOnTap || !text.isEmpty {
                    Button(isLast ? "Answer" : "Next", action: next)
                        .buttonStyle(.klein(.primary, wide: true))
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(isLast ? !questions.allSatisfy(isAnswered) : !isAnswered(question))
                }
            }
            .disabled(!canAnswer)
        }
        .background { Shortcut(key: ".", modifiers: .command, action: onStop) }
    }

    /// Who asks, and where in the questions this is: "Codex has some questions, 1 of 2".
    private var line: String? {
        let place = questions.count > 1 ? "\(step + 1) of \(questions.count)" : nil
        if request.title.isEmpty || request.title == question.question { return place.map { "Question \($0)" } }
        return [request.title, place].compactMap(\.self).joined(separator: ", ")
    }

    /// What the question is about, and what the reader may leave out.
    private var hint: String? {
        let header = question.header.flatMap { $0.isEmpty || $0 == question.question || $0 == request.title ? nil : $0 }
        let parts = [header, question.optional == true ? "optional" : nil, question.multiSelect == true ? "choose any" : nil]
        let said = parts.compactMap(\.self).joined(separator: ", ")
        return said.isEmpty ? nil : said.prefix(1).uppercased() + said.dropFirst()
    }

    private func choices(_ options: [PermissionQuestion.Option]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                let isPicked = picks[question.id, default: []].contains(option.label)
                Button { pick(option.label) } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label).foregroundStyle(Theme.label)
                            if let description = option.description, !description.isEmpty {
                                Text(description).font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
                            }
                        }
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 8)
                        if question.multiSelect == true {
                            Image(systemName: isPicked ? "checkmark.circle.fill" : "circle")
                                .font(.klein(.title3))
                                .foregroundStyle(isPicked ? Theme.tint : Theme.faint)
                        } else if isPicked {
                            Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Theme.tint)
                        }
                    }
                    .padding(.vertical, 12)
                    .frame(minHeight: 48)
                }
                .buttonStyle(.kleinContent)
                .accessibilityAddTraits(isPicked ? .isSelected : [])
                if index < options.count - 1 { Divider() }
            }
        }
        .padding(.horizontal, 16)
        .background(Theme.quieter, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private var field: some View {
        let isSecret = question.secret == true, isShown = revealed.contains(question.id)
        let prompt = question.options?.isEmpty == false ? "Something else" : "Your answer"
        let input = Binding(get: { typed[question.id, default: ""] }, set: { text in
            typed[question.id] = text
            // Words of one's own are the answer, so nothing stays ticked beside them.
            if !text.isEmpty { picks[question.id] = nil }
        })
        return HStack(spacing: 0) {
            Group {
                if isSecret && !isShown { SecureField(prompt, text: input) } else { TextField(prompt, text: input) }
            }
            .focused($typing)
            .keyboardType(question.numeric == "integer" ? .numberPad : question.numeric == nil ? .default : .decimalPad)
            .textInputAutocapitalization(isSecret || question.numeric != nil ? .never : .sentences)
            .autocorrectionDisabled(isSecret || question.numeric != nil)
            .submitLabel(isLast ? .done : .next)
            .onSubmit(next)
            .accessibilityLabel(question.question)
            .frame(minHeight: 48)
            if isSecret {
                Button(isShown ? "Hide" : "Show", systemImage: isShown ? "eye.slash" : "eye") { revealed.formSymmetricDifference([question.id]) }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.klein(.plain, size: .icon))
                    .padding(.trailing, -10)
            }
        }
        .padding(.horizontal, 16)
        .background(Theme.quieter, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    // MARK: - answering

    private var text: String { trimmed(question) }

    private func trimmed(_ question: PermissionQuestion) -> String {
        typed[question.id, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func given(_ question: PermissionQuestion) -> [String] {
        let text = trimmed(question)
        return text.isEmpty ? picks[question.id, default: []] : [text]
    }

    private func isAnswered(_ question: PermissionQuestion) -> Bool {
        Self.wrong(trimmed(question), question.numeric) == nil && (!given(question).isEmpty || question.optional == true)
    }

    private static func wrong(_ text: String, _ numeric: String?) -> String? {
        guard !text.isEmpty, let numeric else { return nil }
        let number = Double(plainNumber(text))
        if numeric == "integer" { return number.map { $0.isFinite && $0.rounded() == $0 } == true ? nil : "Enter a whole number." }
        return number?.isFinite == true ? nil : "Enter a number."
    }

    /// Some keypads have a comma where an agent expects a point.
    private static func plainNumber(_ text: String) -> String {
        Locale.current.decimalSeparator == "," ? text.replacingOccurrences(of: ",", with: ".") : text
    }

    private func pick(_ label: String) {
        if answersOnTap { return answer(PermissionResponse(behavior: "allow", scope: "once", answers: [question.id: [label]])) }
        Haptics.selection()
        typed[question.id] = nil
        let picked = picks[question.id, default: []]
        if question.multiSelect == true {
            picks[question.id] = picked.contains(label) ? picked.filter { $0 != label } : picked + [label]
        } else {
            picks[question.id] = picked == [label] ? [] : [label]
        }
    }

    private func go(_ by: Int) {
        Haptics.selection()
        withAnimation(.snappy(duration: 0.22)) { step += by }
    }

    private func next() {
        guard canAnswer, isAnswered(question) else { return }
        guard isLast else { return go(1) }
        guard questions.allSatisfy(isAnswered) else { return }
        var answers: [String: [String]] = [:]
        for question in questions {
            let given = given(question)
            if !given.isEmpty { answers[question.id] = question.numeric == nil ? given : given.map(Self.plainNumber) }
        }
        answer(PermissionResponse(behavior: "allow", scope: "once", answers: answers))
    }
}
