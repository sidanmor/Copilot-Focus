function isReadableAnswer(event) {
    if (event?.type !== "assistant.message" || event.agentId || event.checkpoint ||
        typeof event.data?.content !== "string" || !event.data.content.trim()) return false;
    return event.data.phase ? ["commentary", "final", "final_answer"].includes(event.data.phase) :
        !event.data.toolRequests?.length;
}

function isRequest(event) {
    return event.type === "user.message" && !event.agentId && !event.checkpoint &&
        !event.data.isAutopilotContinuation && !event.data.source?.startsWith("agent");
}

export function answerFromEvent(event) {
    if (!isReadableAnswer(event)) return undefined;
    const text = event.data.content;
    return {
        id: event.data.messageId || event.id || `${event.timestamp || ""}:${text}`,
        text,
    };
}

export async function readLatestResponseEvents(read, signal) {
    let cursor;
    const events = [];
    let found = false;
    for (;;) {
        signal?.throwIfAborted();
        const page = await read({
            direction: "backward",
            view: "history",
            max: 30,
            types: ["user.message", "assistant.message"],
            agentScope: "primary",
            includeEphemeral: false,
            ...(cursor === undefined ? {} : { cursor }),
        });
        signal?.throwIfAborted();
        if (page.cursorStatus === "expired") {
            throw new Error("Conversation history changed while loading the current answer.");
        }
        for (const event of page.events.toReversed()) {
            events.push(event);
            found ||= isReadableAnswer(event);
            if (found && isRequest(event)) return events.reverse();
        }
        if (!page.hasMore) return events.reverse();
        if (!page.cursor || page.cursor === cursor) {
            throw new Error("Conversation history did not advance to an older page.");
        }
        cursor = page.cursor;
    }
}

export function createAnswerStore(initialAnswer) {
    let answer = initialAnswer;
    let requestId, started = false, origin;
    const messageTimes = new Map();
    let revision = 0;
    const listeners = new Set();
    return {
        snapshot: () => ({ answer, revision }),
        set(nextAnswer) {
            if (!nextAnswer || JSON.stringify(answer) === JSON.stringify(nextAnswer)) return false;
            answer = nextAnswer;
            const state = { answer, revision: ++revision };
            for (const listener of listeners) listener(state);
            return true;
        },
        observe(event) {
            if (isRequest(event)) {
                requestId = event.data.messageId || event.id;
                started = false;
                origin = undefined;
                return;
            }
            const message = answerFromEvent(event);
            if (!message) return;
            const from = event.data.originatingMessageId;
            if (requestId && from && from !== requestId) return;
            const sameResponse = started && !(from && origin && from !== origin);
            const messages = sameResponse ? [...answer.messages] : [];
            if (!sameResponse) messageTimes.clear();
            const index = messages.findIndex(part => part.id === message.id);
            if (index < 0) {
                // Live callbacks can deliver earlier updates after a later reply is already visible.
                const time = Date.parse(event.timestamp);
                messageTimes.set(message.id, time);
                const next = messages.findIndex(part => messageTimes.get(part.id) > time);
                messages.splice(next < 0 ? messages.length : next, 0, message);
            } else {
                messages[index] = message;
            }
            started = true;
            origin = from || origin;
            this.set({ messages });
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

export function markSpeechWords(root, className = "word") {
    const ranges = [], wordElements = [];
    let spokenText = "";
    function visit(parent) {
        for (const child of [...parent.childNodes]) {
            if (child.nodeType === Node.ELEMENT_NODE) {
                if (child.matches(".code-heading")) continue;
                visit(child);
                if (child.matches("p, li, pre, blockquote, h1, h2, h3, h4, tr")) spokenText += "\n";
                else if (child.matches("th, td")) spokenText += " ";
                continue;
            }
            if (child.nodeType !== Node.TEXT_NODE) continue;
            const text = child.data;
            const words = document.createDocumentFragment();
            let offset = 0;
            for (const range of wordRanges(text)) {
                words.append(text.slice(offset, range.start));
                const word = document.createElement("span");
                word.className = className;
                word.dataset.wordIndex = String(ranges.length);
                word.textContent = text.slice(range.start, range.end);
                words.append(word);
                ranges.push({ start: spokenText.length + range.start, end: spokenText.length + range.end });
                wordElements.push(word);
                offset = range.end;
            }
            words.append(text.slice(offset));
            child.replaceWith(words);
            spokenText += text;
        }
    }
    visit(root);
    return { spokenText, ranges, wordElements };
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
