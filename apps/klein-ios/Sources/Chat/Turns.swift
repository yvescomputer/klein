import Foundation

/// One turn of a thread, as it is read: what was asked, the work it took, and
/// the answer. The work folds behind a single line; nothing of it is lost.
struct Turn: Identifiable {
    struct End {
        let stopReason: String
        let tokens: Double?
        let elapsed: Double?
        let at: Date?
        var media: [ReplyMedia] = []

        var wasStopped: Bool { ["interrupted", "canceled", "cancelled", "aborted"].contains(stopReason) }
    }

    let id: String
    /// Everything in it, in order, the messages of the reader included.
    fileprivate(set) var items: [ChatItem] = []
    fileprivate(set) var end: End?
    /// Still at it.
    fileprivate(set) var isLive = false

    fileprivate init(id: String) { self.id = id }

    /// What the feed shows of it.
    enum Row: Identifiable {
        case message(ChatItem)
        /// `isLast`: the answer the turn ended on.
        case reply(id: String, text: String, isLast: Bool)
        case work(Turn)
        /// What it showed, and the pictures it looked at.
        case media(id: String, [ReplyMedia])
        case changes(id: String, [FileChange])
        case notice(ChatItem)
        /// A turn of words alone that was cut short, which no other line says.
        case stopped(id: String, String)

        var id: String {
            switch self {
            case .message(let item), .notice(let item): return item.id
            case .reply(let id, _, _): return id
            case .work(let turn): return "work-\(turn.id)"
            case .media(let id, _): return "media-\(id)"
            case .changes(let id, _): return "changes-\(id)"
            case .stopped(let id, _): return "stopped-\(id)"
            }
        }
    }

    // MARK: - from the transcript

    /// `waiting` are the messages no turn has taken yet: they stand below
    /// whatever is still going on.
    static func gather(_ items: [ChatItem], busy: Bool) -> (turns: [Turn], waiting: [ChatItem]) {
        var turns: [Turn] = []
        var waiting: [ChatItem] = []
        var open: Turn?
        func close() {
            if let turn = open { turns.append(turn) }
            open = nil
        }
        for item in items {
            switch item.content {
            case .user:
                switch item.delivery {
                case .queued, .waiting:
                    waiting.append(item)
                    continue
                case .steered:
                    break
                case .sent, .failed:
                    // One turn can take several messages; the agent's first
                    // word ends that.
                    if open?.items.contains(where: { !$0.isMessage }) == true || open?.items.last?.delivery == .failed { close() }
                }
            case .turnEnd(let stopReason, let tokens, let elapsed, let media):
                var turn = open ?? Turn(id: item.id)
                turn.end = End(stopReason: stopReason, tokens: tokens, elapsed: elapsed, at: item.at, media: media)
                open = turn
                close()
                continue
            default:
                break
            }
            if open == nil { open = Turn(id: item.id) }
            open?.items.append(item)
        }
        close()
        if busy, let last = turns.last, last.end == nil, last.items.last?.delivery != .failed { turns[turns.count - 1].isLive = true }
        return (turns, waiting)
    }

    // MARK: - to the feed

    var rows: [Row] {
        if isLive { return liveRows }
        let answer = answer
        var rows: [Row] = items.filter(\.isMessage).map { .message($0) }
        if folds { rows.append(.work(self)) }
        rows += answer.map { .reply(id: $0.id, text: $0.replyText ?? "", isLast: $0.id == answer.last?.id) }
        if let media = end?.media, !media.isEmpty { rows.append(.media(id: id, media)) }
        let changed = changes
        if !changed.isEmpty { rows.append(.changes(id: id, changed)) }
        if !folds, end?.wasStopped == true { rows.append(.stopped(id: id, title)) }
        rows += items.filter(\.isNotice).map { .notice($0) }
        return rows
    }

    /// Whether there was more to it than words.
    private var folds: Bool {
        items.contains { item in
            if case .permission = item.content { return true }
            return item.isWork || item.isChecklist
        }
    }

    /// What the agent says shows as it says it; its steps are one line, which
    /// the feed puts under this.
    private var liveRows: [Row] {
        items.compactMap { item in
            if item.isMessage { return .message(item) }
            if let text = item.replyText { return .reply(id: item.id, text: text, isLast: false) }
            return item.isNotice ? .notice(item) : nil
        }
    }

    /// The text it ended on. When an agent gives its answer, does one last
    /// thing and closes with a word, the longer text before is the answer too.
    private var answer: [ChatItem] {
        let texts = items.filter { $0.replyText != nil }
        guard let last = texts.last else { return [] }
        let afterWork = items.lastIndex(where: \.isWork).map { index in items[(index + 1)...].filter { $0.replyText != nil } } ?? texts
        let ending = afterWork.isEmpty ? [last] : afterWork
        let size = ending.reduce(0) { $0 + ($1.replyText?.count ?? 0) }
        let longest = texts.dropLast(ending.count).max { ($0.replyText?.count ?? 0) < ($1.replyText?.count ?? 0) }
        if let longest, let count = longest.replyText?.count, count > 600, count > size { return [longest] + ending }
        return ending
    }

    /// Everything the feed leaves out: what the line opens. Live, all of it.
    var steps: [ChatItem] {
        let shown = Set(isLive ? [] : answer.map(\.id))
        return items.enumerated().filter { index, item in
            !item.isMessage && !item.isNotice && !shown.contains(item.id) && !item.isChecklist && !isSaid(item, by: index + 1)
        }.map(\.element)
    }

    /// An edit whose change comes right after it is one step, not two.
    private func isSaid(_ item: ChatItem, by next: Int) -> Bool {
        guard case .tool(let call) = item.content, call.kind == "file_edit", !call.failed, !call.running, next < items.count,
              case .files(let changes) = items[next].content, let path = call.detail else { return false }
        return changes.contains { $0.path == path || $0.path.hasSuffix("/" + path) || path.hasSuffix("/" + $0.path) }
    }

    /// The agent's plan, as it last stood.
    var plan: [ChecklistItem] {
        for item in items.reversed() { if case .checklist(let plan) = item.content { return plan } }
        return []
    }

    var calls: [ToolCall] { items.compactMap { item -> ToolCall? in if case .tool(let call) = item.content { return call } else { return nil } } }
    var changes: [FileChange] { items.flatMap { item -> [FileChange] in if case .files(let changes) = item.content { return changes } else { return [] } } }
    var failures: Int { calls.filter(\.failed).count }

    /// "Read 4 files, ran the tests and changed Theme.swift".
    var sentence: String { WorkWords.sentence(tools: calls, files: changes, thought: true, live: isLive) }

    /// The line that stands for the work.
    var title: String {
        if isLive { return "Working" }
        guard let elapsed = end?.elapsed, elapsed >= 1 else { return end?.wasStopped == true ? "Stopped" : sentence }
        let verb = end?.wasStopped == true ? "Stopped after" : calls.isEmpty && changes.isEmpty ? "Thought for" : "Worked for"
        return "\(verb) \(elapsedLabel(elapsed))"
    }

    /// The step under way. Of several at once, one that is still running.
    var current: String {
        var finished = false
        for item in items.reversed() {
            switch item.content {
            case .tool(let call):
                if call.running { return WorkWords.phrase(call) }
                finished = true
            case .assistant, .reasoning, .files, .user: return "Thinking"
            default: continue
            }
        }
        return finished ? "Thinking" : "Working"
    }

    /// When it finished and what it took, for whoever asks.
    var footnote: String? {
        guard let end else { return nil }
        let time = end.at.map { "Finished \(listDate($0) == "Now" ? "just now" : "at \($0.formatted(date: .omitted, time: .shortened))")" }
        let tokens = end.tokens.flatMap { $0 > 0 ? "\(compactCount($0)) tokens" : nil }
        let said = [time, tokens].compactMap(\.self).joined(separator: ", ")
        return said.isEmpty ? nil : said
    }
}

extension ChatItem {
    var isMessage: Bool { if case .user = content { true } else { false } }
    var isChecklist: Bool { if case .checklist = content { true } else { false } }
    var isNotice: Bool { if case .notice = content { true } else { false } }
    var isWork: Bool { isActivity || isFileChange }
    var replyText: String? { if case .assistant(let text) = content { text } else { nil } }
}
