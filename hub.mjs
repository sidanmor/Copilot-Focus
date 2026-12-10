import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { FocusError, normalizeSessions, collectMessages, extractLinks, validateMessage } from "./model.mjs";
import { historyQuery, parseRows } from "./attention.mjs";
import { createToolBridge } from "./tools.mjs";
import { readPersistedHistories } from "./history.mjs";

export function createHub(session, tool = createToolBridge(session).execute, readHistory = readPersistedHistories, readFocusState) {
    const preferencePath = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "extensions", "focus-arcade", "artifacts", "preferences.json");
    const draftPath = session.workspacePath ? join(session.workspacePath, "files", "focus-arcade-drafts.json") : undefined;
    let snapshotCache;
    let snapshotPromise;
    let preferenceQueue = Promise.resolve();
    let draftQueue = Promise.resolve();
    let conversationPromise;
    let conversationVersion = 0;
    let readVersion = -1;
    let cursor;
    let messages = new Map();
    const sends = new Map();

    async function preferences(input = {}) {
        if (input === null || typeof input !== "object" || Array.isArray(input)
            || Object.keys(input).some(key => !["selectedId", "playful"].includes(key))
            || (input.selectedId !== undefined && typeof input.selectedId !== "string")
            || (input.playful !== undefined && typeof input.playful !== "boolean")) {
            throw new FocusError("invalid_preferences", "Invalid appearance preferences.");
        }
        const operation = preferenceQueue.then(async () => {
            let value = { playful: true, selectedId: session.sessionId };
            try { value = { ...value, ...JSON.parse(await readFile(preferencePath, "utf8")) }; }
            catch (error) { if (error.code !== "ENOENT") throw error; }
            if (Object.keys(input).length) {
                value = { ...value, ...input };
                const directory = join(preferencePath, "..");
                await mkdir(directory, { recursive: true });
                const temporary = `${preferencePath}.${randomUUID()}.tmp`;
                await writeFile(temporary, JSON.stringify(value), "utf8");
                await rename(temporary, preferencePath);
            }
            return value;
        });
        preferenceQueue = operation.catch(() => {});
        return operation;
    }

    async function draft(input) {
        if (typeof input?.sessionId !== "string" || !input.sessionId
            || (input.message !== undefined && (typeof input.message !== "string" || input.message.length > 32000))) {
            throw new FocusError("invalid_draft", "Choose a session and a draft of at most 32,000 characters.");
        }
        if (!draftPath) throw new FocusError("draft_storage_unavailable", "This host did not provide a session workspace. Draft persistence is unavailable.");
        const operation = draftQueue.then(async () => {
            let drafts = {};
            try { drafts = JSON.parse(await readFile(draftPath, "utf8")); }
            catch (error) { if (error.code !== "ENOENT") throw error; }
            if (input.message !== undefined) {
                if (input.message) drafts[input.sessionId] = input.message;
                else delete drafts[input.sessionId];
                await mkdir(join(draftPath, ".."), { recursive: true });
                const temporary = `${draftPath}.${randomUUID()}.tmp`;
                await writeFile(temporary, JSON.stringify(drafts), "utf8");
                await rename(temporary, draftPath);
            }
            return { message: drafts[input.sessionId] || "" };
        });
        draftQueue = operation.catch(() => {});
        return operation;
    }

    async function snapshot(force = false) {
        if (!force && snapshotCache && Date.now() - snapshotCache.fetchedAt < 10000) return snapshotCache;
        if (snapshotPromise) return snapshotPromise;
        snapshotPromise = (async () => {
            const [items, statuses, prefs] = await Promise.all([
                tool("list_sessions_and_chats", {}),
                tool("get_sessions_status", {}),
                preferences(),
            ]);
            snapshotCache = {
                currentSessionId: session.sessionId,
                sessions: normalizeSessions(items, statuses, session.sessionId),
                preferences: prefs,
                fetchedAt: Date.now(),
                capabilities: {
                    nativeMessage: "Hosting conversation only",
                    otherMessages: "Agent-to-agent delivery; not a human chat message",
                    rename: "Hosting conversation only",
                    pin: false,
                    unread: false,
                    transcripts: "Live hosting conversation; bounded indexed local history for other sessions, which may lag native chat",
                },
            };
            return snapshotCache;
        })();
        try { return await snapshotPromise; } finally { snapshotPromise = undefined; }
    }

    async function findSession(id) {
        if (typeof id !== "string" || !id) throw new FocusError("invalid_session", "Choose a session.");
        let state = await snapshot();
        let item = state.sessions.find(value => value.id === id);
        if (!item) {
            state = await snapshot(true);
            item = state.sessions.find(value => value.id === id);
        }
        if (!item) throw new FocusError("session_not_found", "This session is no longer available. Refresh the roster.");
        return item;
    }

    async function readConversation() {
        let page;
        do {
            page = await session.rpc.eventLog.read({
                ...(cursor ? { cursor } : {}),
                view: "history", max: 1000, agentScope: "primary",
                includeEphemeral: false, types: ["user.message", "assistant.message"],
            });
            if (page.cursorStatus === "expired") messages = new Map();
            for (const message of collectMessages(page.events)) messages.set(message.id, message);
            cursor = page.cursor;
        } while (page.hasMore);
        return [...messages.values()];
    }

    async function conversation(input) {
        const id = input?.sessionId;
        if (typeof id !== "string" || !id) throw new FocusError("invalid_session", "Choose a session.");
        let item = { id }, canSend = true;
        if (id !== session.sessionId) {
            try { item = await findSession(id); }
            catch (error) {
                if (error.code !== "app_tools_unavailable" || !readFocusState) throw error;
                const state = await readFocusState();
                item = !state?.stale && !state?.settingsPending && state?.family?.find(value => value.id === id);
                if (!item) throw new FocusError("stale_selection", "The current Focus family changed or is unavailable. Refresh Focus or use Open chat.");
                canSend = false;
            }
        }
        if (item.id !== session.sessionId) {
            let rows, source = "indexed";
            try {
                rows = parseRows(await tool("session_store_sql", {
                    source: "local", description: "Read selected session conversation",
                    query: historyQuery([item.id], false),
                }));
            } catch (error) {
                if (error.code !== "history_unavailable") throw error;
                const result = await readHistory([item.id]);
                const failed = result.failures?.find(value => value.sessionId === item.id);
                if (failed) throw new FocusError("history_unavailable", failed.message);
                rows = result.rows;
                source = result.source;
            }
            const indexed = rows.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.turn - b.turn).flatMap(row => [
                ...(row.user ? [{ id: `${row.sessionId}:${row.turn}:user`, role: "user", content: row.user, timestamp: row.timestamp,
                    ...(row.requestSource ? { source: row.requestSource } : {}) }] : []),
                ...(row.assistant ? [{ id: `${row.sessionId}:${row.turn}:assistant`, role: "assistant", content: row.assistant, timestamp: row.timestamp }] : []),
            ]);
            return { available: indexed.length > 0, canSend, source, messages: indexed, links: extractLinks(indexed),
                chatUrl: item.appUrl, indexedAt: rows.length ? rows[rows.length - 1].timestamp : null,
                note: source === "persisted"
                    ? "Latest saved exchange, not a live transcript. Attachments, tools and older turns are omitted. Open native chat for the full conversation."
                    : "Indexed history, not a live transcript. Recent messages or attachments may be missing. Open native chat for live history and replies." };
        }
        if (!conversationPromise && (readVersion !== conversationVersion || !cursor)) {
            const version = conversationVersion;
            conversationPromise = readConversation().then(result => { readVersion = version; return result; });
        }
        if (conversationPromise) {
            const pending = conversationPromise;
            try { await pending; } finally { if (conversationPromise === pending) conversationPromise = undefined; }
        }
        const all = [...messages.values()];
        return { available: true, canSend: true, source: "live", messages: all.slice(-80), links: extractLinks(all), totalMessages: all.length, note: "Live conversation from this hosting session. Attachments and tool output stay in native chat." };
    }

    async function send(input) {
        validateMessage(input);
        const fingerprint = JSON.stringify([input.sessionId, input.message]);
        const previous = sends.get(input.requestId);
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new FocusError("request_conflict", "This request ID belongs to a different message.");
            return previous.promise;
        }
        const promise = (async () => {
            const target = input.sessionId === session.sessionId ? { id: session.sessionId } : await findSession(input.sessionId);
            if (target.id === session.sessionId) {
                const messageId = await session.send({ prompt: input.message });
                conversationVersion++;
                return { accepted: true, delivery: "native", messageId };
            }
            await tool("send_session_message", { session_id: target.id, message: input.message });
            return { accepted: true, delivery: "agent-to-agent", note: "Accepted for delivery. This is not a completed response or a human chat message." };
        })();
        // Retain uncertain results as well as successes; never automatically resend.
        sends.set(input.requestId, { fingerprint, promise });
        return promise;
    }

    return {
        snapshot, conversation, preferences, draft, send,
        async openChat(input) {
            const target = await findSession(input?.sessionId);
            await tool("navigate_to", { id: target.id });
            return { opened: true, sessionId: target.id };
        },
        invalidateConversation() { conversationVersion++; },
        async rename(input) {
            if (typeof input?.title !== "string" || !input.title.trim() || input.title.length > 40) {
                throw new FocusError("invalid_title", "Use a title between 1 and 40 characters.");
            }
            await tool("rename_session", { title: input.title.trim(), force: true });
            snapshotCache = undefined;
            return { renamed: true, sessionId: session.sessionId };
        },
    };
}
