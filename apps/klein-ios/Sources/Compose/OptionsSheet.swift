import SwiftUI

/// Which agent and model answers, how hard it thinks and what it may do: all
/// of it in one place, for a new thread and a running one.
struct OptionsSheet: View {
    struct Agents {
        let connection: ServerConnection
        /// Whose thread this is; nil for a new one.
        let running: String?
        /// Why it can't change hands now.
        let blocker: String?
        let choose: (String) -> Void
    }

    let provider: String?
    let models: ModelList?
    /// Nil for the agent's own default.
    let model: String?
    /// Nil where the model can't change any more.
    let onModel: ((String?) -> Void)?
    let onFindModels: () async -> Void
    let levels: [String]
    @Binding var effort: String?
    let modes: [ComposerOptions.Mode]
    let mode: String?
    let onMode: (String) -> Void
    let agents: Agents?

    @State private var asksForModel = false
    @State private var customModel = ""
    @State private var finding = false

    var body: some View {
        NavigationStack {
            GroupedList(title: "Options") {
                if let agents { agent(agents) }
                if !levels.isEmpty {
                    Section {
                        EffortSlider(effort: $effort, levels: levels)
                    } header: {
                        Header("Effort")
                    }
                }
                if onModel != nil { modelSection }
                if modes.count > 1 { permissions }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task(id: provider) { if onModel != nil, models?.primary.isEmpty ?? true { await find() } }
        .alert("Another Model", isPresented: $asksForModel) {
            TextField("Model name", text: $customModel)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Use") {
                let name = customModel.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { onModel?(name) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Its exact name, as \(provider.map(ProviderStyle.name) ?? "the agent") knows it.")
        }
    }

    private func find() async {
        guard provider != nil, !finding else { return }
        finding = true
        await onFindModels()
        finding = false
    }

    // MARK: - agent

    private func agent(_ agents: Agents) -> some View {
        Section {
            NavigationLink {
                AgentList(agents: agents, selected: provider)
            } label: {
                ValueRow(title: "Agent", value: provider.map(ProviderStyle.name) ?? "None")
            }
            .accessibilityIdentifier("agent")
        }
    }

    // MARK: - model

    @ViewBuilder
    private var modelSection: some View {
        let list = models ?? ModelList(primary: [], more: [], fallback: nil)
        Section {
            // Listed as the default already, it needs no line of its own.
            if list.fallback == nil, agents?.running == nil { ChoiceRow(title: "Default", selected: model == nil) { onModel?(nil) } }
            ForEach(list.primary) { row($0, in: list) }
            // Picked from further down, it stands here too.
            if let model, !list.primary.contains(where: { $0.id == model }) {
                ChoiceRow(title: list.find(model)?.label ?? ModelList.formatModelName(model), selected: true) {}
            }
            if list.primary.isEmpty {
                Button { Task { await find() } } label: {
                    HStack {
                        Text(finding ? "Looking for models…" : "Look Again for Models").foregroundStyle(Theme.label)
                        Spacer()
                        if finding { ProgressView() }
                    }
                }
                .disabled(finding || provider == nil)
            }
            NavigationLink("More Models") {
                GroupedList(title: "More Models") {
                    if !list.more.isEmpty { Section { ForEach(list.more) { row($0, in: list) } } }
                    Button("Enter a Name…") {
                        customModel = model ?? ""
                        asksForModel = true
                    }
                    .foregroundStyle(Theme.tint)
                }
            }
        } header: {
            Header("Model")
        }
    }

    private func row(_ info: ModelInfo, in list: ModelList) -> some View {
        let isDefault = info.id == list.fallback?.id
        let detail = [list.mixesProviders ? info.provider : nil, isDefault ? "Default" : nil].compactMap(\.self).joined(separator: ", ")
        return ChoiceRow(title: info.label, detail: detail.isEmpty ? nil : detail, selected: model == info.id || (model == nil && isDefault)) {
            onModel?(info.id)
        }
    }

    // MARK: - permissions

    private var permissions: some View {
        Section {
            ForEach(modes) { mode in
                ChoiceRow(
                    title: mode.label, detail: provider.flatMap { ComposerOptions.modeCaveat(provider: $0, mode: mode.id) },
                    selected: self.mode == mode.id
                ) { onMode(mode.id) }
            }
        } header: {
            Header("Permissions")
        }
    }
}

/// From the agent's own judgement to all it has, one notch at a time.
private struct EffortSlider: View {
    @Binding var effort: String?
    let levels: [String]

    private var steps: [String?] { [nil] + levels }
    private var index: Int { effort.flatMap { steps.firstIndex(of: $0) } ?? 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(effort?.capitalized ?? "Automatic")
                .foregroundStyle(Theme.label)
                .contentTransition(.opacity)
            Slider(
                value: Binding(
                    get: { Double(index) },
                    set: { value in
                        let next = steps[min(steps.count - 1, max(0, Int(value.rounded())))]
                        guard next != effort else { return }
                        Haptics.selection()
                        effort = next
                    }
                ),
                in: 0...Double(steps.count - 1), step: 1
            )
            .accessibilityLabel("Effort")
            .accessibilityValue(effort?.capitalized ?? "Automatic")
            .accessibilityIdentifier("effort")
        }
        .padding(.vertical, 4)
    }
}

private struct AgentList: View {
    @Environment(\.dismiss) private var dismiss
    let agents: OptionsSheet.Agents
    let selected: String?

    var body: some View {
        let connection = agents.connection
        GroupedList(title: "Agent") {
            Section {
                ForEach(connection.providers) { status in
                    let isRunning = status.provider == agents.running
                    ChoiceRow(
                        title: ProviderStyle.name(status.provider),
                        detail: isRunning || status.usable ? nil : status.installed ? "Not signed in" : "Not installed",
                        selected: status.provider == selected
                    ) {
                        agents.choose(status.provider)
                        dismiss()
                    }
                    .disabled(!isRunning && (!status.usable || agents.blocker != nil))
                }
                if connection.providers.isEmpty && !connection.detecting {
                    Text("No agents found on \(connection.server.name).").foregroundStyle(Theme.secondary)
                }
                Button { Task { await connection.detectProviders() } } label: {
                    HStack {
                        Text(connection.detecting ? "Looking for agents…" : "Look Again").foregroundStyle(Theme.label)
                        Spacer()
                        if connection.detecting { ProgressView() }
                    }
                }
                .disabled(connection.detecting)
            } footer: {
                Footer {
                    if let blocker = agents.blocker {
                        Text(blocker)
                    } else if agents.running != nil {
                        Text("Another agent takes this thread over: with your next message it gets the conversation and its recent work.")
                    }
                }
            }
        }
    }
}
