import test from "node:test";
import assert from "node:assert/strict";
import { createAttentionHistoryReader, readPersistedLatest, readPersistedHistories } from "./history.mjs";
import { FocusError } from "./model.mjs";

const user = (content = "Prepare a plan.", id = "u1") =>
    ({ id, type: "user.message", timestamp: "2026-12-09T12:00:00Z", data: { content, messageId: id } });
const answer = (content = "The requested plan is ready.", id = "a1") =>
    ({ id, type: "assistant.message", timestamp: "2026-12-09T12:01:00Z", data: { content, phase: "final", originatingMessageId: "u1" } });
const page = (events, more = false, cursor = "next") => ({ events, hasMore: more, cursor, cursorStatus: "ok" });

test("the documented backward reader pages past tools and extracts bounded primary request/final-answer evidence", async () => {
    const calls = [];
    const pages = [
        page([answer("x".repeat(20000)), { ...answer("Hidden child"), agentId: "subagent" }], true, "older"),
        page([{ type: "tool.execution_complete", data: { content: "not conversation" } }], true, "oldest"),
        page([user("u".repeat(7000)), { ...answer("Not final"), data: { content: "Working", phase: "commentary" } }]),
    ];
    const row = await readPersistedLatest(async input => { calls.push(input); return pages.shift(); }, "session");
    assert.deepEqual(calls.map(call => call.cursor), [undefined, "older", "oldest"]);
    assert.ok(calls.every(call => call.sessionId === "session" && call.direction === "backward"));
    assert.equal(row.sessionId, "session");
    assert.equal(row.turn, "u1");
    assert.equal(row.source, "persisted");
    assert.equal(row.assistantCharacters, 20000);
    assert.ok(row.assistant.length <= 16000);
    assert.ok(row.user.length <= 6000);
    assert.doesNotMatch(row.assistant, /Hidden child|Working/);
});

test("a new unanswered request never revives a final answer from the previous request", async () => {
    const row = await readPersistedLatest(async () => page([user(), answer(), user("Now change the approach.", "u2")]), "session");
    assert.equal(row.user, "Now change the approach.");
    assert.equal(row.assistant, "");
    const mismatch = await readPersistedLatest(async () => page([user("New request", "u2"), answer("Old late answer")]), "session");
    assert.equal(mismatch.assistant, "");
});

test("agent-relay requests supersede older human replies without being attributed to the human", async () => {
    const relay = { ...user("Follow-up assignment", "relay"), data: { content: "Follow-up assignment", messageId: "relay", source: "agent-parent" } };
    const row = await readPersistedLatest(async () => page([user(), answer(), relay]), "session");
    assert.equal(row.requestSource, "agent-parent");
    assert.equal(row.assistant, "");
    assert.equal(row.user, "Follow-up assignment");
});

test("expired or nonadvancing cursors and read limits fail explicitly without accepting unrelated old history", async () => {
    await assert.rejects(readPersistedLatest(async () => ({ ...page([]), cursorStatus: "expired" }), "session"), /expired/);
    await assert.rejects(readPersistedLatest(async () => page([], true), "session"), /did not advance/);
    let pages = 0;
    await assert.rejects(readPersistedLatest(async () => page([], true, `cursor-${pages++}`), "session"), /bounded history/);
    assert.equal(pages, 40);
    const signal = AbortSignal.abort(new Error("Reader cancelled"));
    await assert.rejects(readPersistedLatest(async () => assert.fail("Cancelled reads must not start"), "session", signal), /cancelled/);
});

test("the indexed source remains preferred and absence alone enables the persisted source", async () => {
    const ids = ["included"];
    let fallbackCalls = 0;
    const fallback = async values => { fallbackCalls++; assert.deepEqual(values, ids); return { rows: [{ sessionId: "included" }], source: "persisted", failures: [] }; };
    const indexed = createAttentionHistoryReader(async () => [], fallback);
    assert.equal((await indexed(ids)).source, "indexed");
    assert.equal(fallbackCalls, 0);
    const missing = createAttentionHistoryReader(async () => { throw new FocusError("history_unavailable", "Not registered"); }, fallback);
    assert.equal((await missing(ids)).source, "persisted");
    assert.equal(fallbackCalls, 1);
    for (const error of [new Error("Permission denied"), new FocusError("tool_failed", "Malformed indexed result")]) {
        await assert.rejects(createAttentionHistoryReader(async () => { throw error; }, fallback)(ids), error);
    }
    assert.equal(fallbackCalls, 1);
});

test("one unreadable session does not discard other evidence and every batch closes its SDK reader", async () => {
    let closes = 0, active = 0, maximum = 0;
    const ids = ["one", "two", "bad", "three", "four", "five"];
    const result = await readPersistedHistories(ids, { createClient: async () => ({
        rpc: { sessions: { readPersistedEvents: async input => {
            active++; maximum = Math.max(active, maximum);
            await new Promise(resolve => setImmediate(resolve));
            active--;
            if (input.sessionId === "bad") throw new Error("Persisted journal is unavailable");
            return page([user(), answer()]);
        } } },
        forceStop: async () => { closes++; },
    }) });
    assert.equal(result.source, "persisted");
    assert.deepEqual(result.rows.map(row => row.sessionId).sort(), ids.filter(id => id !== "bad").sort());
    assert.deepEqual(result.failures, [{ sessionId: "bad", message: "Persisted journal is unavailable" }]);
    assert.ok(maximum <= 4);
    assert.equal(closes, 1);
});

test("aborting a batch terminates its reader and cannot return success-shaped partial results", async () => {
    const abort = new AbortController();
    let closes = 0;
    await assert.rejects(readPersistedHistories(["one"], { signal: abort.signal, createClient: async () => ({
        rpc: { sessions: { readPersistedEvents: async () => { abort.abort(new Error("Leadership changed")); return page([user(), answer()]); } } },
        forceStop: async () => { closes++; },
    }) }), /Leadership changed/);
    assert.equal(closes, 1);
    assert.deepEqual(await readPersistedHistories([], { createClient: async () => assert.fail("No sessions means no reader process.") }),
        { rows: [], source: "persisted", failures: [] });
});

test("the read deadline closes pinned snapshots and rejects partial results", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let finish, closes = 0;
    const pending = readPersistedHistories(["one"], { createClient: async () => ({
        rpc: { sessions: { readPersistedEvents: () => new Promise(resolve => { finish = resolve; }) } },
        forceStop: async () => { closes++; finish(page([user(), answer()])); },
    }) });
    const rejected = assert.rejects(pending, /timed out/);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(20001);
    await rejected;
    assert.equal(closes, 1);
});
