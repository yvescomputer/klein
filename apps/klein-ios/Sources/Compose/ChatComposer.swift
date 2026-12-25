import SwiftUI

/// Where the reader writes to a running thread. One line until it is wanted;
/// then the way to attach, and who answers and how, come with it.
struct ChatComposer: View {
    let controller: SessionController
    let basket: AttachmentBasket
    @Binding var picker: AttachmentPickerState
    var writing: FocusState<Bool>.Binding
    let onSend: () -> Void
    let onStop: () -> Void

    @State private var catalog: Catalog?
    @State private var showsOptions = CommandLine.arguments.contains("-expandEffort")

    /// The models found for one agent. Finding them can take longer than the
    /// reader takes to pick another, so they stay with whose they are.
    private struct Catalog {
        let provider: String
        let models: [ModelInfo]
        let list: ModelList
    }

    private var isConnected: Bool { controller.connectionStatus == .connected }
    private var known: Catalog? { catalog.flatMap { $0.provider == controller.composerProvider ? $0 : nil } }
    private var current: ModelInfo? {
        guard let model = controller.composerModel else { return known?.models.first { $0.isDefault == true } }
        return known?.models.named(model)
    }
    private var levels: [String] {
        guard controller.composerEffortSupported else { return [] }
        return ComposerOptions.efforts(for: current, in: known?.list ?? ModelList(primary: [], more: [], fallback: nil))
    }
    private var isOpen: Bool {
        writing.wrappedValue || !controller.draft.isEmpty || !basket.isEmpty || controller.handoffProvider != nil
    }
    private var canSend: Bool {
        controller.live && !controller.connectionStatus.needsUser && !controller.handoffSending
            && (controller.handoffProvider == nil || (controller.canHandoff && controller.handoffBlocker == nil))
            && !basket.uploading
            && (!controller.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !basket.readyPaths.isEmpty)
    }

    var body: some View {
        let isOpen = isOpen
        VStack(spacing: 0) {
            if let target = controller.handoffProvider { handoff(to: target).padding([.horizontal, .top], 12) }
            AttachmentStrip(basket: basket).padding(basket.isEmpty ? [] : [.horizontal, .top], 12)
            HStack(alignment: .bottom, spacing: 0) {
                if !isOpen { attach }
                TextField(prompt, text: Binding(get: { controller.draft }, set: { controller.draft = $0 }), axis: .vertical)
                    .foregroundStyle(Theme.label)
                    .tint(Theme.tint)
                    .lineLimit(1...8)
                    .focused(writing)
                    .padding(.vertical, 13)
                    .padding(.leading, isOpen ? 18 : 2)
                    .padding(.trailing, isOpen ? 18 : 6)
                    .frame(minHeight: 50)
                    .contentShape(Rectangle())
                    .onTapGesture { writing.wrappedValue = true }
                    .accessibilityIdentifier("message")
                if !isOpen { actions }
            }
            if isOpen {
                HStack(spacing: 0) {
                    attach
                    options
                    Spacer(minLength: 8)
                    actions
                }
            }
        }
        .padding(.horizontal, 3)
        .glassPanel(radius: Metrics.composer)
        .animation(.snappy(duration: 0.22), value: isOpen)
        .disabled(controller.handoffSending)
        // Again once a handoff has gone through, against the new session.
        .task(id: isConnected ? [controller.provider, controller.composerProvider] : []) {
            if isConnected { await findModels() }
        }
        // A model that isn't known yet keeps the effort chosen for it.
        .onChange(of: levels) {
            guard current != nil, let effort = controller.composerEffort, !levels.contains(effort) else { return }
            controller.composerEffort = nil
        }
        .sheet(isPresented: $showsOptions) { sheet }
    }

    private var prompt: String {
        controller.busy ? "Add something" : "Message \(ProviderStyle.name(controller.composerProvider))"
    }

    // MARK: - parts

    private var attach: some View {
        AttachMenu(serverName: controller.serverName, picker: $picker)
            .buttonStyle(.klein(.plain, size: .icon))
            .font(.klein(.title3))
            .frame(height: 50)
    }

    private var options: some View {
        Button {
            Haptics.selection()
            showsOptions = true
        } label: {
            OptionsLabel(model: modelName, effort: controller.composerEffort, mode: controller.permissionModesSupported ? controller.permissionMode : nil)
        }
        .buttonStyle(.klein(.plain, size: .small))
        .disabled(!isConnected)
        .accessibilityIdentifier("options")
    }

    /// A follow-up can wait its turn while the agent works, so both can show.
    private var actions: some View {
        HStack(spacing: 0) {
            if controller.busy {
                Button("Stop", systemImage: "stop.fill", action: onStop)
                    .buttonStyle(.klein(.secondary, size: .icon))
                    .keyboardShortcut(".", modifiers: .command)
                    .accessibilityIdentifier("stop")
            }
            if !controller.busy || canSend {
                Button("Send", systemImage: "arrow.up", action: onSend)
                    .buttonStyle(.klein(.primary, size: .icon))
                    .disabled(!canSend)
                    .keyboardShortcut(.return, modifiers: .command)
                    .accessibilityIdentifier("send")
            }
        }
        .labelStyle(.iconOnly)
        .frame(height: 50)
    }

    private var modelName: String {
        current?.label ?? controller.composerModel.map(ModelList.formatModelName) ?? ProviderStyle.name(controller.composerProvider)
    }

    private func handoff(to target: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Hand over to \(ProviderStyle.name(target))").font(.klein(.subheadline).weight(.semibold)).foregroundStyle(Theme.label)
                Text(
                    controller.handoffSending ? "Switching agents…"
                        : controller.handoffBlocker ?? "Your next message shares this conversation and its recent work."
                )
                .font(.klein(.footnote))
                .foregroundStyle(Theme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            if controller.handoffSending {
                ProgressView()
            } else {
                Button("Cancel") {
                    Haptics.selection()
                    controller.chooseProvider(controller.provider)
                }
                .buttonStyle(.klein(.plain, size: .small))
                .padding(.vertical, -8)
                .accessibilityLabel("Cancel handing over")
            }
        }
        .padding(.leading, 6)
    }

    // MARK: - who answers, and how

    private var sheet: some View {
        let canChoose = controller.modelChangeSupported || controller.handoffProvider != nil
        return OptionsSheet(
            provider: controller.composerProvider,
            models: known?.list,
            model: controller.composerModel == nil ? nil : current?.id ?? controller.composerModel,
            onModel: canChoose ? { id in if let id { Task { await controller.setModel(id) } } } : nil,
            onFindModels: { await findModels() },
            levels: levels,
            effort: Binding(get: { controller.composerEffort }, set: { controller.composerEffort = $0 }),
            modes: controller.permissionModesSupported ? controller.allowedPermissionModes : [],
            mode: controller.permissionMode,
            onMode: { mode in Task { await controller.setPermissionMode(mode) } },
            agents: controller.ownerConnection.map { connection in
                OptionsSheet.Agents(
                    connection: connection, running: controller.provider,
                    blocker: controller.canHandoff ? controller.handoffBlocker : "Klein on \(controller.serverName) can’t switch agents in a thread yet.",
                    choose: { controller.chooseProvider($0) }
                )
            }
        )
    }

    private func findModels() async {
        let provider = controller.composerProvider
        let found = await controller.availableModels()
        guard !Task.isCancelled, provider == controller.composerProvider else { return }
        catalog = Catalog(provider: provider, models: found, list: ModelList.organize(found))
    }
}

/// "Opus 5.6 High", with what it may do in front.
struct OptionsLabel: View {
    let model: String
    let effort: String?
    let mode: String?

    var body: some View {
        HStack(spacing: 6) {
            if let mode {
                Image(systemName: ComposerOptions.modeIcon(mode)).imageScale(.small).accessibilityLabel(ComposerOptions.modeLabel(mode))
            }
            Text(model).lineLimit(1).truncationMode(.middle)
            if let effort { Text(effort.capitalized).foregroundStyle(Theme.secondary) }
        }
        .foregroundStyle(Theme.label)
    }
}
