import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHub } from "./hub.mjs";
import { FocusError } from "./model.mjs";

const root = await mkdtemp(join(tmpdir(), "focus-arcade-tests-"));
process.env.COPILOT_HOME = root;
test.after(async () => rm(root, { recursive: true, force: true }));

function fixture() {
    const calls = [];
    const session = {
        sessionId: "current", workspacePath: root,
        send: async input => { calls.push(["native", input]); return "message-one"; },
        rpc: {
            tools: {
                getCurrentMetadata: async () => ({ tools: ["list_sessions_and_chats", "get_sessions_status", "session_store_sql", "send_session_message", "navigate_to", "rename_session"].map(name => ({ name })) }),
                execute: async ({ name, arguments: args }) => {
                calls.push([name, args]);
                const data = name === "list_sessions_and_chats"
                    ? [{ id: "current", app_url: "ghapp://sessions/current", title: "Current" }, { id: "other", app_url: "ghapp://sessions/other", title: "Other" }]
                    : name === "get_sessions_status" ? { sessions: [] } : name === "session_store_sql" ? [] : { accepted: true };
                return { resultType: "success", textResultForLlm: JSON.stringify(data) };
            } },
            eventLog: { read: async () => ({ cursor: "tail", cursorStatus: "ok", hasMore: false, events: [{ id: "one", type: "assistant.message", data: { content: "https://example.com" } }] }) },
        },
    };
    return { session, calls, hub: createHub(session) };
}
test("native send is confined to hosting chat and duplicate request IDs do not resend", async () => {
    const { hub, calls } = fixture();
    const input = { sessionId: "current", message: "Hello", requestId: "one" };
    const first = await hub.send(input);
    assert.equal(first.delivery, "native");
    assert.deepEqual(await hub.send(input), first);
    assert.equal(calls.filter(([name]) => name === "native").length, 1);
    await assert.rejects(hub.send({ ...input, message: "Changed" }), /different message/);
});
test("other sessions use explicit agent-to-agent delivery without native send", async () => {
    const { hub, calls } = fixture();
    const result = await hub.send({ sessionId: "other", message: "Hello", requestId: "two" });
    assert.equal(result.delivery, "agent-to-agent");
    assert.deepEqual(calls.find(([name]) => name === "send_session_message")[1], { session_id: "other", message: "Hello" });
    assert.equal(calls.filter(([name]) => name === "native").length, 0);
    const conversation = await hub.conversation({ sessionId: "other" });
    assert.equal(conversation.available, false);
    assert.deepEqual(conversation.links, []);
});
test("uncertain native sends are not repeated automatically", async () => {
    const { hub, session } = fixture();
    let attempts = 0;
    session.send = async () => { attempts++; throw new Error("Connection interrupted"); };
    const input = { sessionId: "current", message: "Hello", requestId: "three" };
    await assert.rejects(hub.send(input), /interrupted/);
    await assert.rejects(hub.send(input), /interrupted/);
    assert.equal(attempts, 1);
});
test("missing sessions and denied tools surface errors", async () => {
    const { hub, session } = fixture();
    await assert.rejects(hub.send({ sessionId: "missing", message: "Hi", requestId: "missing" }), /no longer available/);
    session.rpc.tools.execute = async () => ({ resultType: "denied", textResultForLlm: "Permission denied" });
    await assert.rejects(hub.rename({ title: "New title" }), /Permission denied/);
});
test("preferences and session-keyed drafts survive a fresh hub and are isolated by target", async () => {
    const { hub, session } = fixture();
    await hub.preferences({ playful: false, selectedId: "other" });
    await hub.draft({ sessionId: "current", message: "Keep my draft" });
    await hub.draft({ sessionId: "other", message: "Different draft" });
    const reopened = createHub(session);
    assert.equal((await reopened.preferences()).playful, false);
    assert.equal((await reopened.draft({ sessionId: "current" })).message, "Keep my draft");
    assert.equal((await reopened.draft({ sessionId: "other" })).message, "Different draft");
    await reopened.draft({ sessionId: "current", message: "" });
    assert.equal((await reopened.draft({ sessionId: "current" })).message, "");
});
test("conversation catch-up follows pages and extracts links", async () => {
    const { hub, session } = fixture();
    let reads = 0;
    session.rpc.eventLog.read = async input => {
        reads++;
        if (!input.cursor) return { cursor: "next", hasMore: true, cursorStatus: "ok", events: [{ id: "a", type: "user.message", data: { content: "https://example.com/a" } }] };
        return { cursor: "tail", hasMore: false, cursorStatus: "ok", events: [{ id: "b", type: "assistant.message", data: { content: "https://example.com/b" } }] };
    };
    const result = await hub.conversation({ sessionId: "current" });
    assert.equal(result.messages.length, 2);
    assert.equal(result.links.length, 2);
    await hub.conversation({ sessionId: "current" });
    assert.equal(reads, 2);
});
test("other conversations expose chronological indexed history and safe links, never pretend it is live", async () => {
    const { session, calls } = fixture();
    const original = session.rpc.tools.execute;
    session.rpc.tools.execute = async input => input.name === "session_store_sql"
        ? { resultType: "success", textResultForLlm: `1 row(s) returned:\n| payload |\n| --- |\n| ${JSON.stringify([
            { sessionId: "other", turn: 2, timestamp: "2026-12-07T10:01:00Z", user: "Question", assistant: "See https://example.com/result" },
            { sessionId: "other", turn: 1, timestamp: "2026-12-07T10:00:00Z", user: "Start", assistant: "Working" },
        ])} |` }
        : original(input);
    const result = await createHub(session).conversation({ sessionId: "other" });
    assert.equal(result.source, "indexed");
    assert.equal(result.available, true);
    assert.equal(result.messages[0].content, "Start");
    assert.equal(result.links[0].url, "https://example.com/result");
    assert.match(result.note, /not a live transcript/);
    assert.equal(calls.some(([name]) => name === "native"), false);
});

test("an absent indexed tool can display the selected session's saved exchange without resuming or sending", async () => {
    const { session, calls } = fixture();
    const original = session.rpc.tools.execute;
    const tool = async (name, args) => {
        if (name === "session_store_sql") throw new FocusError("history_unavailable", "Not registered");
        const { decodeTool } = await import("./model.mjs");
        return decodeTool(await original({ name, arguments: args }));
    };
    const hub = createHub(session, tool, async ids => {
        assert.deepEqual(ids, ["other"]);
        return { source: "persisted", failures: [], rows: [{ sessionId: "other", turn: "request",
            timestamp: "2026-12-09T10:00:00Z", user: "Show the plan.", assistant: "Plan: https://example.com/plan", requestSource: "agent-parent" }] };
    });
    const result = await hub.conversation({ sessionId: "other" });
    assert.equal(result.source, "persisted");
    assert.equal(result.available, true);
    assert.equal(result.messages[0].source, "agent-parent");
    assert.match(result.note, /Latest saved exchange, not a live transcript/);
    assert.equal(result.links[0].url, "https://example.com/plan");
    assert.equal(calls.some(([name]) => name === "native"), false);
});

test("the hosting conversation reads and sends natively without any desktop tools", async () => {
    const { session, calls } = fixture();
    session.rpc.tools.getCurrentMetadata = async () => ({ tools: [] });
    const hub = createHub(session);
    const conversation = await hub.conversation({ sessionId: "current" });
    assert.equal(conversation.source, "live");
    assert.equal(conversation.messages.length, 1);
    assert.equal(conversation.canSend, true);
    assert.equal((await hub.send({ sessionId: "current", message: "Hello", requestId: "native-no-roster" })).delivery, "native");
    assert.deepEqual(calls.map(([name]) => name), ["native"]);
});

test("a fresh shared family enables read-only saved history, never desktop controls or unrelated session reads", async () => {
    const { session, calls } = fixture();
    const metadata = session.rpc.tools.getCurrentMetadata;
    session.rpc.tools.getCurrentMetadata = async () => ({ tools: [] });
    const fresh = { stale: false, family: [{ id: "other", appUrl: "ghapp://sessions/other" }] };
    let shared = fresh, reads = 0;
    const hub = createHub(session, undefined, async ids => {
        reads++;
        assert.deepEqual(ids, ["other"]);
        return { source: "persisted", failures: [], rows: [{ sessionId: "other", turn: "request",
            timestamp: "2026-12-10T10:00:00Z", user: "Show my result.", assistant: "Result: https://example.com/result" }] };
    }, async () => shared);
    const result = await hub.conversation({ sessionId: "other" });
    assert.equal(result.available, true);
    assert.equal(result.canSend, false);
    assert.equal(result.source, "persisted");
    assert.equal(result.messages.length, 2);
    assert.equal(result.chatUrl, "ghapp://sessions/other");
    assert.equal(result.links[0].url, "https://example.com/result");
    await assert.rejects(hub.send({ sessionId: "other", message: "Do not send", requestId: "no-control" }), { code: "app_tools_unavailable" });
    await assert.rejects(hub.openChat({ sessionId: "other" }), { code: "app_tools_unavailable" });
    for (shared of [{ ...fresh, stale: true }, { ...fresh, settingsPending: true }, { ...fresh, family: [] }, null]) {
        await assert.rejects(hub.conversation({ sessionId: "other" }), { code: "stale_selection" });
    }
    shared = fresh;
    await assert.rejects(hub.conversation({ sessionId: "unrelated" }), { code: "stale_selection" });
    assert.equal(reads, 1);
    assert.deepEqual(calls, []);
    session.rpc.tools.getCurrentMetadata = metadata;
    assert.equal((await hub.conversation({ sessionId: "other" })).canSend, true);
});

test("read-only shared-family access uses indexed history when available and never falls back past access denials", async () => {
    const { session } = fixture();
    const metadata = session.rpc.tools.getCurrentMetadata;
    session.rpc.tools.getCurrentMetadata = async () => ({ tools: [{ name: "session_store_sql" }] });
    session.rpc.tools.execute = async () => ({ resultType: "success", textResultForLlm: JSON.stringify([
        { sessionId: "other", turn: 1, timestamp: "2026-12-10T10:00:00Z", user: "Question", assistant: "Answer" },
    ]) });
    let sharedReads = 0, persistedReads = 0;
    const hub = createHub(session, undefined, async () => { persistedReads++; throw new Error("Unexpected persisted read"); }, async () => {
        sharedReads++;
        return { stale: false, family: [{ id: "other" }] };
    });
    const result = await hub.conversation({ sessionId: "other" });
    assert.equal(result.source, "indexed");
    assert.equal(result.canSend, false);
    assert.equal(result.messages[1].content, "Answer");
    session.rpc.tools.execute = async () => ({ resultType: "denied", textResultForLlm: "Permission denied" });
    await assert.rejects(hub.conversation({ sessionId: "other" }), { code: "tool_access_denied" });
    assert.equal(persistedReads, 0);
    const before = sharedReads;
    session.rpc.tools.getCurrentMetadata = metadata;
    await assert.rejects(hub.conversation({ sessionId: "other" }), { code: "tool_access_denied" });
    assert.equal(sharedReads, before);
    assert.equal(persistedReads, 0);
});
