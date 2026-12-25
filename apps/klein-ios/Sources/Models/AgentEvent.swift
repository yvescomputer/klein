import Foundation

/// One normalized event from a hosted session, decoded from the `event` field
/// of an `evt` frame. Variants the app doesn't render fall through to
/// `.unhandled` instead of failing the frame.
struct AgentEvent: Decodable {
    enum Kind {
        /// `mode` is as the provider reported it: see `permissionMode(_:provider:)`.
        case sessionStarted(model: String?, mode: String?)
        case sessionEnded(reason: String)
        case sessionError(ErrorInfo)
        case turnStarted
        /// Accepted behind a running turn; starts once that one settles.
        case turnQueued
        /// A queued prompt the running turn (`intoTurnId`) took in mid-turn;
        /// that turn goes on to answer it.
        case turnSteered(intoTurnId: String)
        case turnCompleted(TurnResult)
        case turnFailed(ErrorInfo)
        case messageDelta(String)
        case messageCompleted(String)
        case reasoningDelta(String)
        /// The whole block, when the provider sends it; replaces the deltas.
        case reasoningCompleted(String?)
        case checklistUpdated([ChecklistItem])
        case toolStarted(ToolInvocation)
        case toolOutput(toolId: String, chunk: String)
        case toolCompleted(toolId: String, outcome: String)
        case fileChanged([FileChange])
        case permissionRequested(PermissionRequest)
        case permissionResolved(
            requestId: String,
            behavior: String?,
            scope: String?,
            answers: [String: [String]]?
        )
        case usageUpdated(Usage)
        case subagentStarted(SubagentInfo)
        case subagentCompleted(SubagentInfo, summary: String?, outcome: String)
        case modelChanged(String)
        /// As the provider reported it: see `permissionMode(_:provider:)`.
        case modeChanged(String)
        case effortChanged(String)
        /// `key` names a changing status (retry progress): a newer notice replaces it.
        case notice(level: String, message: String, key: String?, handoff: ContextHandoff?)
        case unhandled(type: String)
    }

    let type: String
    let turnId: String?
    /// Set when the event happened inside a subagent: the id of the
    /// closest enclosing one. For Claude that is its launching tool call's
    /// id; Codex and opencode use the id of the thread it runs in.
    let subagentId: String?
    /// When the server emitted it; replayed events keep their original time.
    let at: Date?
    let kind: Kind

    /// Stands in for an event whose payload didn't decode.
    init(unhandled type: String) {
        self.type = type
        turnId = nil
        subagentId = nil
        at = nil
        kind = .unhandled(type: type)
    }

    private enum CodingKeys: String, CodingKey {
        case type, turnId, subagentId, model, reason, error, result, text, items, tool, toolId
        case outcome, changes, request, requestId, usage, subagent, summary, level, message
        case chunk, timestamp, key, mode, intoTurnId, behavior, scope, answers, effort, handoff
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        turnId = try c.decodeIfPresent(String.self, forKey: .turnId)
        subagentId = try c.decodeIfPresent(String.self, forKey: .subagentId)
        at = (try? c.decodeIfPresent(Double.self, forKey: .timestamp)).flatMap { $0 }
            .map { Date(timeIntervalSince1970: $0 / 1000) }

        switch type {
        case "session.started":
            kind = .sessionStarted(
                model: try c.decodeIfPresent(String.self, forKey: .model),
                mode: try c.decodeIfPresent(String.self, forKey: .mode)
            )
        case "session.ended":
            kind = .sessionEnded(reason: try c.decodeIfPresent(String.self, forKey: .reason) ?? "closed")
        case "session.error":
            kind = .sessionError(try c.decode(ErrorInfo.self, forKey: .error))
        case "turn.started":
            kind = .turnStarted
        case "turn.queued":
            kind = .turnQueued
        case "turn.steered":
            kind = .turnSteered(intoTurnId: try c.decode(String.self, forKey: .intoTurnId))
        case "turn.completed":
            kind = .turnCompleted(try c.decode(TurnResult.self, forKey: .result))
        case "turn.failed":
            kind = .turnFailed(try c.decode(ErrorInfo.self, forKey: .error))
        case "message.delta":
            kind = .messageDelta(try c.decode(String.self, forKey: .text))
        case "message.completed":
            kind = .messageCompleted(try c.decode(String.self, forKey: .text))
        case "reasoning.delta":
            kind = .reasoningDelta(try c.decode(String.self, forKey: .text))
        case "reasoning.completed":
            kind = .reasoningCompleted(try c.decodeIfPresent(String.self, forKey: .text))
        case "checklist.updated":
            kind = .checklistUpdated(try c.decode([ChecklistItem].self, forKey: .items))
        case "tool.started":
            kind = .toolStarted(try c.decode(ToolInvocation.self, forKey: .tool))
        case "tool.output":
            kind = .toolOutput(
                toolId: try c.decode(String.self, forKey: .toolId),
                chunk: try c.decode(String.self, forKey: .chunk)
            )
        case "tool.completed":
            kind = .toolCompleted(
                toolId: try c.decode(String.self, forKey: .toolId),
                outcome: try c.decodeIfPresent(String.self, forKey: .outcome) ?? "success"
            )
        case "file.changed":
            kind = .fileChanged(try c.decode([FileChange].self, forKey: .changes))
        case "permission.requested":
            kind = .permissionRequested(try c.decode(PermissionRequest.self, forKey: .request))
        case "permission.resolved":
            kind = .permissionResolved(
                requestId: try c.decode(String.self, forKey: .requestId),
                behavior: try c.decodeIfPresent(String.self, forKey: .behavior),
                scope: try c.decodeIfPresent(String.self, forKey: .scope),
                answers: try c.decodeIfPresent([String: [String]].self, forKey: .answers)
            )
        case "usage.updated":
            kind = .usageUpdated(try c.decode(Usage.self, forKey: .usage))
        case "subagent.started":
            kind = .subagentStarted(try c.decode(SubagentInfo.self, forKey: .subagent))
        case "subagent.completed":
            kind = .subagentCompleted(
                try c.decode(SubagentInfo.self, forKey: .subagent),
                summary: try c.decodeIfPresent(String.self, forKey: .summary),
                outcome: try c.decodeIfPresent(String.self, forKey: .outcome) ?? "success"
            )
        case "model.changed":
            kind = .modelChanged(try c.decode(String.self, forKey: .model))
        case "mode.changed":
            kind = .modeChanged(try c.decode(String.self, forKey: .mode))
        case "effort.changed":
            kind = .effortChanged(try c.decode(String.self, forKey: .effort))
        case "notice":
            kind = .notice(
                level: try c.decodeIfPresent(String.self, forKey: .level) ?? "info",
                message: try c.decode(String.self, forKey: .message),
                key: try c.decodeIfPresent(String.self, forKey: .key),
                handoff: try c.decodeIfPresent(ContextHandoff.self, forKey: .handoff)
            )
        default:
            kind = .unhandled(type: type)
        }
    }

    /// Klein's id for a mode a provider reports. Most report Klein's ids;
    /// Claude reports its native names when it starts and when its mode is
    /// changed inside the CLI. Other providers' native names say nothing
    /// (Cursor says "default" every turn, whatever it runs), so they're nil.
    static func permissionMode(_ reported: String, provider: String) -> String? {
        switch reported {
        case "read-only", "ask", "accept-edits", "full-auto": return reported
        case _ where provider != "claude": return nil
        case "plan": return "read-only"
        case "default": return "ask"
        case "acceptEdits": return "accept-edits"
        case "bypassPermissions": return "full-auto"
        default: return nil
        }
    }
}

struct EventFrame: Decodable {
    let sessionId: String
    let seq: Int
    /// First seq covered by a server-coalesced run (`[firstSeq...seq]`), nil when unmerged.
    let firstSeq: Int?
    let event: AgentEvent
    /// On turn.started and turn.steered: the prompt, when the turn went through the server.
    let input: QueuedTurn.UserInputText?

    private enum CodingKeys: String, CodingKey {
        case sessionId, seq, firstSeq, event, input
    }

    init(
        sessionId: String,
        seq: Int,
        firstSeq: Int? = nil,
        event: AgentEvent,
        input: QueuedTurn.UserInputText? = nil
    ) {
        self.sessionId = sessionId
        self.seq = seq
        self.firstSeq = firstSeq
        self.event = event
        self.input = input
    }

    /// A frame always keeps its place in the sequence: a payload this build
    /// can't read decodes as `.unhandled` instead of dropping the frame,
    /// which would look like a hole in the stream.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        seq = try c.decode(Int.self, forKey: .seq)
        firstSeq = try c.decodeIfPresent(Int.self, forKey: .firstSeq)
        event = (try? c.decode(AgentEvent.self, forKey: .event)) ?? AgentEvent(unhandled: "undecodable")
        input = try? c.decodeIfPresent(QueuedTurn.UserInputText.self, forKey: .input)
    }
}

/// Server-coalesced batch of events for one session (`t: "evts"`), negotiated
/// via `"event-batch"` / `"compact-events"`.
struct EventBatchFrame: Decodable {
    struct Item: Decodable {
        let seq: Int
        let firstSeq: Int?
        let event: AgentEvent
        let input: QueuedTurn.UserInputText?

        private enum CodingKeys: String, CodingKey {
            case seq, firstSeq, event, input
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            seq = try c.decode(Int.self, forKey: .seq)
            firstSeq = try c.decodeIfPresent(Int.self, forKey: .firstSeq)
            event = (try? c.decode(AgentEvent.self, forKey: .event)) ?? AgentEvent(unhandled: "undecodable")
            input = try? c.decodeIfPresent(QueuedTurn.UserInputText.self, forKey: .input)
        }
    }

    let sessionId: String
    var provider: String?
    let events: [Item]

    func toEventFrames() -> [EventFrame] {
        events.map { item in
            EventFrame(
                sessionId: sessionId,
                seq: item.seq,
                firstSeq: item.firstSeq,
                event: item.event,
                input: item.input
            )
        }
    }
}
