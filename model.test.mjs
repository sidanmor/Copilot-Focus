import test from "node:test";
import assert from "node:assert/strict";
import { decodeTool, normalizeSessions, collectMessages, extractLinks, validateMessage } from "./model.mjs";

test("native tool results handle prefixed lists and reject failed or malformed results", () => {
    assert.deepEqual(decodeTool({ resultType: "success", textResultForLlm: 'Found 1 item(s):\n[{"id":"one"}]' }), [{ id: "one" }]);
    assert.throws(() => decodeTool({ resultType: "denied", textResultForLlm: "Permission denied" }), /Permission denied/);
    assert.throws(() => decodeTool({ resultType: "success", textResultForLlm: "Found 1 item(s):\n[broken" }));
    assert.equal(decodeTool({ resultType: "success", textResultForLlm: "Navigated" }), "Navigated");
});
test("roster preserves app links, unknown activity, attention, and current-session ordering", () => {
    const items = [
        { id: "other", name: "Quest", type: "session", app_url: "ghapp://sessions/other" },
        { id: "current", title: "Chat", type: "chat", app_url: "ghapp://sessions/current" },
        { id: "waiting", name: "Waiting", type: "chat", app_url: "ghapp://sessions/waiting" },
    ];
    const result = normalizeSessions(items, { sessions: [{ id: "waiting", awaiting_user_input: true, activity: { status: "busy" } }] }, "current");
    assert.equal(result[0].id, "current");
    assert.equal(result.find(item => item.id === "other").status, "unknown");
    assert.equal(result.find(item => item.id === "waiting").status, "attention");
    assert.throws(() => normalizeSessions([{ id: "x", app_url: "javascript:alert(1)" }], { sessions: [] }, "x"));
});
test("transcript excludes tools and subagents, and extracts distinct safe markdown URLs", () => {
    const events = [
        { id: "1", type: "user.message", data: { content: "[Docs](https://example.com/a_(b)) and https://example.com/a_(b)." } },
        { id: "2", type: "assistant.message", data: { content: 'Use ghapp://sessions/a or <script>alert("x")</script>' } },
        { id: "3", type: "assistant.message", data: { content: "tool noise", toolRequests: [{}] } },
        { id: "4", type: "assistant.message", agentId: "child", data: { content: "child" } },
        { id: "5", type: "tool.execution_complete", data: { content: "tool result" } },
    ];
    const messages = collectMessages(events);
    assert.equal(messages.length, 2);
    assert.deepEqual(extractLinks(messages).map(link => link.url), ["https://example.com/a_(b)", "ghapp://sessions/a"]);
});
test("messages reject empty, over-limit, missing identity and invalid replay IDs", () => {
    const valid = { sessionId: "one", message: "hello", requestId: "request" };
    assert.doesNotThrow(() => validateMessage(valid));
    for (const change of [{ message: "  " }, { message: "x".repeat(32001) }, { sessionId: "" }, { requestId: "" }, { requestId: "x".repeat(129) }]) {
        assert.throws(() => validateMessage({ ...valid, ...change }));
    }
});
