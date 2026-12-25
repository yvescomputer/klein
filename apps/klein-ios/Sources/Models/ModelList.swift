import Foundation

/// Ports the desktop app's model naming, grouping and effort-level logic
/// (`model-list.ts` and `formatModelName` in `state.ts`) so iOS shows the same
/// clean model names, current-vs-older split, and effort controls.
struct ModelList {
    /// The newest model of each family, the agent's default first.
    let primary: [ModelInfo]
    /// Older versions of a primary model's family (behind "More models").
    let more: [ModelInfo]
    /// What the agent runs when no model is picked.
    let fallback: ModelInfo?

    var all: [ModelInfo] { primary + more }

    private static let primaryLimit = 8
    private static let vendorPrefixes: Set<String> = ["anthropic", "claude", "openai", "google"]

    static func organize(_ models: [ModelInfo]) -> ModelList {
        let visible = models.filter { $0.hidden != true }
        let defaults = visible.filter { $0.isDefault == true }
        let flagged = defaults.count == 1 ? defaults.first : nil
        let target: ModelInfo? = flagged?.resolvedId.flatMap { resolved in
            visible.first { $0.id != flagged?.id && $0.resolvedId == resolved }
        }
        let listed = target != nil ? visible.filter { $0.id != flagged?.id } : visible
        let fallback = target ?? flagged

        var newest: [String: (model: ModelInfo, version: [Int])] = [:]
        for model in listed {
            let parsed = parseName(model.displayName ?? model.id)
            guard let version = parsed.version else { continue }
            let key = "\(model.provider ?? "")\u{0000}\(parsed.family)"
            if let best = newest[key] {
                if compareVersions(version, best.version) > 0 {
                    newest[key] = (model, version)
                }
            } else {
                newest[key] = (model, version)
            }
        }

        let current = listed.filter { model in
            let parsed = parseName(model.displayName ?? model.id)
            guard parsed.version != nil else { return true }
            let key = "\(model.provider ?? "")\u{0000}\(parsed.family)"
            return newest[key]?.model.id == model.id
        }

        let ordered: [ModelInfo]
        if let fallback, current.contains(where: { $0.id == fallback.id }) {
            ordered = [fallback] + current.filter { $0.id != fallback.id }
        } else {
            ordered = current
        }

        let primary = Array(ordered.prefix(primaryLimit))
        let primaryIds = Set(primary.map(\.id))
        let more = listed.filter { !primaryIds.contains($0.id) }
        return ModelList(primary: primary, more: more, fallback: fallback)
    }

    func find(_ id: String?) -> ModelInfo? {
        guard let id else { return nil }
        return all.named(id)
    }

    /// True when models come from more than one upstream provider.
    var mixesProviders: Bool {
        Set(all.compactMap(\.provider).filter { !$0.isEmpty }).count > 1
    }

    /// The effort levels `model` takes: its own when listed. A model listed
    /// without any next to ones that have them has no effort control (`[]`);
    /// when no model lists any (or the model isn't known), the default three.
    func effortLevels(for model: ModelInfo?) -> [String] {
        if let own = model?.reasoningEfforts, !own.isEmpty { return own }
        if model != nil, all.contains(where: { !($0.reasoningEfforts ?? []).isEmpty }) {
            return []
        }
        return ComposerOptions.defaultEfforts
    }

    // MARK: - naming

    static func modelName(_ option: ModelInfo) -> String {
        guard let display = option.displayName, !display.isEmpty else {
            return formatModelName(option.id)
        }
        let bare = option.id.split(separator: "/").last.map(String.init) ?? option.id
        if display == option.id || squash(display) == squash(bare) {
            return formatModelName(option.id)
        }
        return display
    }

    /// `anthropic/claude-sonnet-4-5-20250929` → `Sonnet 4.5`, `gpt-5.6-sol` → `GPT-5.6 Sol`.
    static func formatModelName(_ id: String) -> String {
        var bare = id.split(separator: "/").last.map(String.init) ?? id
        if let range = bare.range(of: #"[-_@](\d{8}|latest|preview)$"#, options: [.regularExpression, .caseInsensitive]) {
            bare.removeSubrange(range)
        }
        var parts = bare.split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init).filter { !$0.isEmpty }
        if parts.count > 1,
           vendorPrefixes.contains(parts[0].lowercased()),
           parts[1].first?.isNumber != true {
            parts.removeFirst()
        }
        var words: [String] = []
        for part in parts {
            if let previous = words.last, part.first?.isNumber == true {
                if previous.range(of: #"^\d+(\.\d+)*$"#, options: .regularExpression) != nil {
                    words[words.count - 1] = "\(previous).\(part)"
                    continue
                }
                if previous == "GPT" {
                    words[words.count - 1] = "\(previous)-\(part)"
                    continue
                }
            }
            words.append(modelWord(part))
        }
        return words.isEmpty ? id : words.joined(separator: " ")
    }

    private static func modelWord(_ word: String) -> String {
        if word.range(of: #"^o\d"#, options: .regularExpression) != nil { return word }
        if word.lowercased() == "gpt" { return "GPT" }
        if word.first?.isNumber == true { return word }
        return word.prefix(1).uppercased() + word.dropFirst()
    }

    private static func squash(_ text: String) -> String {
        text.lowercased().filter { !" _.-".contains($0) }
    }

    private static func parseName(_ name: String) -> (family: String, version: [Int]?) {
        guard let range = name.range(of: #"\d+(?:\.\d+)*"#, options: .regularExpression) else {
            return (name.trimmingCharacters(in: .whitespaces).lowercased(), nil)
        }
        let before = name[..<range.lowerBound]
        let after = name[range.upperBound...]
        let family = (String(before) + String(after))
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
            .lowercased()
        let version = name[range].split(separator: ".").compactMap { Int($0) }
        return (family, version)
    }

    private static func compareVersions(_ a: [Int], _ b: [Int]) -> Int {
        for index in 0..<max(a.count, b.count) {
            let lhs = index < a.count ? a[index] : 0
            let rhs = index < b.count ? b[index] : 0
            if lhs != rhs { return lhs - rhs }
        }
        return 0
    }
}
