import type { AgentEvent, PermissionQuestion, PermissionRequest } from "@klein-kit/core";

/**
 * request_user_input_async is delivered as an assistant message. Save its
 * structured choices for the window before the SDK's raw payload is dropped.
 * A regular message (including a Markdown list) stays plain text.
 */
export function codexQuestions(event: AgentEvent): PermissionRequest | undefined {
  if (event.provider !== "codex" || event.type !== "message.completed" || event.subagentId !== undefined) return;
  const raw = event.raw as { params?: { item?: Record<string, unknown> } } | undefined;
  const item = raw?.params?.item;
  if (item?.type !== "agentMessage" || item.delivery !== "async" || typeof item.id !== "string" || !item.id) return;
  if (!Array.isArray(item.questions) || !item.questions.length) return;
  const questions: PermissionQuestion[] = [];
  for (const entry of item.questions) {
    if (typeof entry?.title !== "string" || !entry.title.trim()) return;
    const options: unknown[] = Array.isArray(entry.options) ? entry.options : [];
    const labels = options.filter((label): label is string => typeof label === "string" && !!label.trim());
    questions.push({
      id: String(questions.length), question: entry.title, allowOther: true,
      options: [...new Set(labels)].map((label) => ({ label })),
    });
  }
  return {
    id: `codex-async:${item.id}`, kind: "question", questions, requiresUserInteraction: true,
    title: questions.length === 1 ? "Codex has a question" : "Codex has some questions",
  };
}
