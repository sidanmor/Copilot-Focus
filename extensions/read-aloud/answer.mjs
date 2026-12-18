function isReadableAnswer(event) {
    if (event?.type !== "assistant.message" || event.agentId || event.checkpoint ||
        typeof event.data?.content !== "string" || !event.data.content.trim() ||
        event.data.toolRequests?.length) return false;
    return !event.data.phase || ["final", "final_answer"].includes(event.data.phase);
}

export function readableText(markdown) {
    return markdown
        .replace(/\r\n?/g, "\n")
        .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
        .replace(/^[ \t]*>[ \t]?/gm, "")
        .replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/gm, "")
        .replace(/(\*\*|__|~~|`)/g, "")
        .replace(/(?<!\*)\*(?!\*)/g, "")
        .replace(/\\([\\`*_{}\[\]()#+.!|>~-])/g, "$1")
        .trim();
}

export function answerFromEvent(event) {
    if (!isReadableAnswer(event)) return undefined;
    const text = readableText(event.data.content);
    if (!text) return undefined;
    return {
        id: event.data.messageId || event.id || `${event.timestamp || ""}:${text}`,
        text,
    };
}

export async function readLatestAnswer(read, signal) {
    let cursor;
    for (;;) {
        signal?.throwIfAborted();
        const page = await read({
            direction: "backward",
            view: "history",
            max: 30,
            types: ["assistant.message"],
            agentScope: "primary",
            includeEphemeral: false,
            ...(cursor === undefined ? {} : { cursor }),
        });
        signal?.throwIfAborted();
        if (page.cursorStatus === "expired") {
            throw new Error("Conversation history changed while loading the current answer.");
        }
        const answer = page.events.findLast(event => answerFromEvent(event));
        if (answer) return answerFromEvent(answer);
        if (!page.hasMore) return undefined;
        if (!page.cursor || page.cursor === cursor) {
            throw new Error("Conversation history did not advance to an older page.");
        }
        cursor = page.cursor;
    }
}

export function createAnswerStore(initialAnswer) {
    let answer = initialAnswer;
    let revision = 0;
    const listeners = new Set();
    return {
        snapshot: () => ({ answer, revision }),
        set(nextAnswer) {
            if (!nextAnswer || (answer?.id === nextAnswer.id && answer.text === nextAnswer.text)) return false;
            answer = nextAnswer;
            const state = { answer, revision: ++revision };
            for (const listener of listeners) listener(state);
            return true;
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

export function wordRanges(text) {
    const ranges = [];
    const words = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
    for (const match of text.matchAll(words)) {
        ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    return ranges;
}

export function wordIndexAtOffset(ranges, offset) {
    let low = 0;
    let high = ranges.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (ranges[middle].end <= offset) low = middle + 1;
        else high = middle;
    }
    return ranges[low]?.start <= offset ? low : -1;
}

export function wordIndexAtTime(marks, time) {
    let low = 0;
    let high = marks.length;
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (marks[mid].time <= time) low = mid + 1;
        else high = mid;
    }
    return marks[low - 1]?.word ?? -1;
}

export function skipTime(position, duration, delta) {
    return Math.max(0, Math.min(duration, position + delta));
}
