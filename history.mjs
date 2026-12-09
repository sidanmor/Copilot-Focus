import { homedir } from "node:os";
import { join } from "node:path";
import { resolveCopilotPath } from "./provider/runtime.mjs";
import { digest, historyQuery, parseRows } from "./attention.mjs";
import { FocusError } from "./model.mjs";

function visible(event) {
    if (event.agentId || event.checkpoint || event.data?.parentToolCallId ||
        typeof event.data?.content !== "string" || !event.data.content.trim()) return false;
    if (event.type === "user.message") return !event.data.isAutopilotContinuation &&
        (!event.data.source || event.data.source === "user" || event.data.source.startsWith("agent-"));
    return event.type === "assistant.message" && !event.data.toolRequests?.length &&
        (!event.data.phase || ["final", "final_answer"].includes(event.data.phase));
}

function excerpt(text, maximum) {
    if (text.length <= maximum) return text;
    const half = Math.floor((maximum - 60) / 2);
    return `${text.slice(0, half)}\n[Middle omitted from persisted history excerpt]\n${text.slice(-half)}`;
}

function latestRow(sessionId, events) {
    const request = events.findLast(event => event.type === "user.message");
    if (!request) return null;
    const requestId = request.data.messageId || request.id;
    const answers = events.slice(events.indexOf(request) + 1).filter(event => event.type === "assistant.message" &&
        (!event.data.originatingMessageId || event.data.originatingMessageId === requestId));
    const answer = answers.map(event => event.data.content).join("\n\n");
    return { sessionId, turn: requestId || digest(request), timestamp: answers.at(-1)?.timestamp || request.timestamp,
        user: excerpt(request.data.content, 6000), assistant: excerpt(answer, 16000),
        assistantCharacters: answer.length, requestSource: request.data.source || "user", source: "persisted" };
}

export async function readPersistedLatest(read, sessionId, signal) {
    if (typeof sessionId !== "string" || !/^[a-zA-Z0-9._-]{1,256}$/.test(sessionId)) {
        throw new FocusError("invalid_session_ids", "Choose a valid local session.");
    }
    let cursor;
    const messages = [];
    for (let pages = 0; pages < 40; pages++) {
        signal?.throwIfAborted();
        const page = await read({ sessionId, direction: "backward", max: 100, ...(cursor ? { cursor } : {}) });
        signal?.throwIfAborted();
        if (page.cursorStatus !== "ok") throw new Error("Persisted history changed or expired while reading; no old reply was used.");
        if (!Array.isArray(page.events)) throw new Error("Persisted history returned invalid events.");
        // Pages remain chronological even when traversing the journal backward.
        messages.unshift(...page.events.filter(visible));
        const row = latestRow(sessionId, messages);
        if (row || !page.hasMore) return row;
        if (!page.cursor || page.cursor === cursor) throw new Error("Persisted history did not advance to an older page.");
        cursor = page.cursor;
    }
    throw new Error("The latest user request is outside the bounded history window.");
}

export async function startHistoryClient() {
    const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
    const client = new CopilotClient({
        mode: "empty",
        runtime: RuntimeConnection.forSpawnedStdio({
            path: await resolveCopilotPath(),
            baseDirectory: process.env.COPILOT_HOME || join(homedir(), ".copilot"),
        }),
    });
    try { await client.start(); }
    catch (error) { await client.forceStop(); throw error; }
    return client;
}

export async function readPersistedHistories(ids, { createClient = startHistoryClient, signal } = {}) {
    if (!ids.length) return { rows: [], source: "persisted", failures: [] };
    signal?.throwIfAborted();
    const client = await createClient();
    const rows = [], failures = [];
    let index = 0, timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        void close().catch(() => {});
    }, 20000);
    let closing;
    function close() { return closing ||= client.forceStop(); }
    const abort = () => { void close().catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
        signal?.throwIfAborted();
        await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
            while (index < ids.length && !timedOut && !signal?.aborted) {
                const id = ids[index++];
                try {
                    const row = await readPersistedLatest(input => client.rpc.sessions.readPersistedEvents(input), id, signal);
                    if (row) rows.push(row);
                } catch (error) {
                    if (signal?.aborted) throw error;
                    failures.push({ sessionId: id, message: error.message });
                }
            }
        }));
        signal?.throwIfAborted();
        if (timedOut) throw new Error("Persisted history read timed out. Live waiting requests remain available.");
        return { rows, source: "persisted", failures };
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        // Ending the reader releases pinned journal snapshots; no sessions were resumed.
        await close();
    }
}

export function createAttentionHistoryReader(tool, readPersisted = readPersistedHistories) {
    return async (ids, signal) => {
        if (!ids.length) return { rows: [], source: "none", failures: [] };
        try {
            const rows = parseRows(await tool("session_store_sql", {
                source: "local", description: "Read latest session attention evidence", query: historyQuery(ids),
            }));
            return { rows, source: "indexed", failures: [] };
        } catch (error) {
            // Absence permits this independent documented source; denied access never does.
            if (error.code !== "history_unavailable") throw error;
            return readPersisted(ids, { signal });
        }
    };
}
