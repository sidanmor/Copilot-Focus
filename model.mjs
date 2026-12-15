export function decodeTool(result) {
    if (!result || typeof result !== "object" || result.resultType !== "success") {
        const message = result?.error || result?.textResultForLlm || "The native session tool did not confirm success.";
        if (["denied", "rejected"].includes(result?.resultType)) throw new FocusError("tool_access_denied", message);
        throw new Error(message);
    }
    if (result.structuredContent !== undefined) return result.structuredContent;
    const text = result.textResultForLlm;
    if (typeof text !== "string") throw new Error("The native tool returned no readable result.");
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed);
    const list = /^Found \d+ item\(s\):\s*([\s\S]+)$/.exec(trimmed);
    if (list) return JSON.parse(list[1]);
    const prefixedJson = /\n(\{[\s\S]*\})\s*(?:CorrelationId:[\s\S]*)?$/.exec(trimmed);
    if (prefixedJson) return JSON.parse(prefixedJson[1]);
    return text;
}

export function normalizeSessions(items, statuses, currentId) {
    if (!Array.isArray(items) || !Array.isArray(statuses?.sessions)) throw new Error("Unexpected native session list format.");
    const statusById = new Map(statuses.sessions.map(item => [item.id, item]));
    return items.map(item => {
        if (typeof item.id !== "string" || typeof item.app_url !== "string" || !item.app_url.startsWith("ghapp://sessions/")) {
            throw new Error("The app returned a session without a valid chat link.");
        }
        const live = statusById.get(item.id);
        const attention = !!(live?.awaiting_user_input || live?.awaiting_plan_approval || live?.repository_trust || live?.last_error);
        const workspaceName = [item.project_repo, item.project_name].find(value => typeof value === "string" && value.trim())?.trim()
            || (item.type === "session" && typeof item.path === "string"
                ? item.path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || undefined : undefined);
        return {
            id: item.id, name: live?.name || item.name || item.title || "Untitled session",
            appUrl: item.app_url, kind: item.type, project: item.project_name || "Chat",
            repo: item.project_repo, workspaceName, myCopilot: item.is_my_copilot === true,
            current: item.id === currentId,
            status: attention ? "attention" : live?.activity?.status || "unknown",
            mode: live?.mode || "unknown",
            parentId: item.parent_session_id || item.coordinating_creator_session_id || item.creator_session_id
                || live?.parent_session_id || live?.coordinating_creator_session_id || live?.creator_session_id || null,
            attentionKind: live?.repository_trust ? "trust" : live?.awaiting_user_input ? "input"
                : live?.awaiting_plan_approval ? "plan" : live?.last_error ? "error" : null,
            question: live?.awaiting_input?.prompt || live?.awaiting_input?.questions?.map(question => question.question || question.prompt || "").join("\n") || "",
            error: live?.last_error?.message || null,
            updatedAt: item.updated_at || item.created_at,
        };
    }).sort((a, b) => Number(b.current) - Number(a.current) || (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}

export function collectMessages(events) {
    return events.filter(event =>
        ["user.message", "assistant.message"].includes(event.type)
        && typeof event.data?.content === "string" && event.data.content.trim()
        && !event.agentId && !event.data?.parentToolCallId
        && (event.type !== "assistant.message" || !event.data.toolRequests?.length)
    ).map(event => ({
        id: event.id,
        role: event.type === "user.message" ? "user" : "assistant",
        content: event.data.content,
        timestamp: event.timestamp,
    }));
}

export function extractLinks(messages) {
    const links = new Map();
    for (const message of messages) {
        for (const match of message.content.matchAll(/(?:https?:\/\/|ghapp:\/\/)[^\s<>"'`]+/g)) {
            let raw = match[0].replace(/[.,;:!?]+$/, "");
            // Markdown's outer ')' is not part of the link; preserve balanced URL parentheses.
            while (raw.endsWith(")") && (raw.match(/\)/g)?.length || 0) > (raw.match(/\(/g)?.length || 0)) raw = raw.slice(0, -1);
            try {
                const url = new URL(raw);
                if (!["http:", "https:", "ghapp:"].includes(url.protocol)) continue;
                if (!links.has(raw)) links.set(raw, { url: raw, label: url.hostname + (url.pathname === "/" ? "" : url.pathname), source: message.role });
            } catch { /* Prose can contain incomplete URLs; these are not links. */ }
        }
    }
    return [...links.values()];
}

export function validateMessage(input) {
    if (!input || typeof input !== "object"
        || typeof input.sessionId !== "string" || !input.sessionId
        || typeof input.message !== "string" || !input.message.trim() || input.message.length > 32000
        || typeof input.requestId !== "string" || !input.requestId || input.requestId.length > 128) {
        throw new FocusError("invalid_message", "Choose a session and enter a message of 1-32,000 characters with a request ID.");
    }
}
export class FocusError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}
