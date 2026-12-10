import test from "node:test";
import assert from "node:assert/strict";
import { createToolBridge, decodeNativeResult } from "./tools.mjs";
import { writeFile, rm, mkdtemp, truncate } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRows } from "./attention.mjs";

function fixture(initial) {
    let tools = initial;
    const calls = [];
    const session = { rpc: { tools: {
        getCurrentMetadata: async () => ({ tools }),
        initializeAndValidate: async () => { calls.push("initialize"); tools = [{ name: "list_sessions_and_chats" }]; },
        execute: async input => {
            calls.push(input);
            return { resultType: "success", textResultForLlm: "[]" };
        },
    } } };
    return { session, calls, bridge: createToolBridge(session), setTools: value => { tools = value; } };
}
test("initializes a not-yet-built tool set before invoking app tools", async () => {
    const { bridge, calls } = fixture(null);
    assert.deepEqual(await bridge.execute("list_sessions_and_chats", {}), []);
    assert.equal(calls[0], "initialize");
    assert.equal(calls[1].name, "list_sessions_and_chats");
});
test("resolves registered app and calendar names rather than assuming unqualified names", async () => {
    const { bridge, calls } = fixture([
        { name: "functions.list_sessions_and_chats" },
        { name: "mcp_calendar_view", mcpServerName: "calendar", mcpToolName: "ListCalendarView" },
        { name: "mcp_mailbox_settings", mcpServerName: "calendar", mcpToolName: "GetUserDateAndTimeZoneSettings" },
    ]);
    await bridge.execute("list_sessions_and_chats", {});
    await bridge.execute("calendar-ListCalendarView", {});
    await bridge.execute("calendar-GetUserDateAndTimeZoneSettings", { userIdentifier: "me" });
    assert.deepEqual(calls.map(call => call.name), ["functions.list_sessions_and_chats", "mcp_calendar_view", "mcp_mailbox_settings"]);
});
test("missing app tools are not invoked, and later registration recovers without caching the failure", async () => {
    const { bridge, calls, setTools } = fixture([]);
    await assert.rejects(bridge.execute("list_sessions_and_chats", {}), { code: "app_tools_unavailable" });
    assert.equal(calls.length, 0);
    setTools([{ name: "list_sessions_and_chats" }]);
    await bridge.execute("list_sessions_and_chats", {});
    assert.equal(calls.length, 1);
});
test("monitor eligibility checks registration without executing desktop controls", async () => {
    const { bridge, calls, setTools } = fixture([]);
    const names = ["list_sessions_and_chats", "get_sessions_status"];
    assert.deepEqual(await bridge.availability(names), { available: false, missing: names });
    await assert.rejects(bridge.execute("session_store_sql", {}), { code: "history_unavailable" });
    await assert.rejects(bridge.execute("calendar-GetUserDateAndTimeZoneSettings", {}), { code: "working_hours_unavailable" });
    setTools([{ name: "functions.list_sessions_and_chats" }, { name: "functions.get_sessions_status" }]);
    assert.deepEqual(await bridge.availability(names), { available: true, missing: [] });
    assert.equal(calls.length, 0);
});
test("a disappearing tool is classified as unavailable without retrying its execution", async () => {
    const { session, bridge } = fixture([{ name: "list_sessions_and_chats" }]);
    let executions = 0;
    session.rpc.tools.execute = async () => {
        executions++;
        return { resultType: "failure", textResultForLlm: "Tool 'list_sessions_and_chats' does not exist." };
    };
    await assert.rejects(bridge.execute("list_sessions_and_chats", {}), { code: "app_tools_unavailable" });
    assert.equal(executions, 1);
});
test("permission denials are preserved and ambiguous names never cause an invocation", async () => {
    const { session, bridge, calls, setTools } = fixture([{ name: "send_session_message" }]);
    session.rpc.tools.execute = async () => ({ resultType: "denied", textResultForLlm: "Permission denied" });
    await assert.rejects(bridge.execute("send_session_message", {}), /Permission denied/);
    setTools([{ name: "one.list_sessions_and_chats" }, { name: "two.list_sessions_and_chats" }]);
    await assert.rejects(bridge.execute("list_sessions_and_chats", {}), { code: "ambiguous_tool" });
    assert.equal(calls.length, 0);
});

const outputName = () => `${Date.now()}-copilot-tool-output-${randomBytes(16).toString("hex")}.txt`;
const savedResult = path => ({ resultType: "success",
    textResultForLlm: `Output too large to read at once (32 KB). Saved to: ${path}\nConsider using tools like view.\n\nPreview (first 500 chars):\n| payload |\n| --- |\n| [{"partial":true` });

test("large native history and JSON results are read completely, never parsed from their preview", async t => {
    const path = join(tmpdir(), outputName());
    t.after(() => rm(path, { force: true }));
    const rows = [{ sessionId: "one", user: "Review this.", assistant: "long answer | \n".repeat(3000) }];
    await writeFile(path, `1 row(s) returned:\n\n| payload |\n| --- |\n| ${JSON.stringify(rows)} |`);
    const { session, bridge } = fixture([{ name: "session_store_sql" }]);
    session.rpc.tools.execute = async () => savedResult(path);
    assert.deepEqual(parseRows(await bridge.execute("session_store_sql", {})), rows);
    await writeFile(path, JSON.stringify(rows));
    assert.deepEqual(await decodeNativeResult(savedResult(path)), rows);
    await assert.rejects(decodeNativeResult({ ...savedResult(path), resultType: "denied", textResultForLlm: "Permission denied" }), /Permission denied/);
});

test("saved-output paths are restricted to native temporary files, with explicit missing/oversized failures", async t => {
    const directory = await mkdtemp(join(tmpdir(), "focus-output-test-"));
    const path = join(tmpdir(), outputName());
    t.after(async () => { await rm(directory, { recursive: true, force: true }); await rm(path, { force: true }); });
    await assert.rejects(decodeNativeResult(savedResult(join(tmpdir(), "arbitrary.txt"))), { code: "invalid_tool_output" });
    const outside = join(directory, outputName());
    await writeFile(outside, "[]");
    await assert.rejects(decodeNativeResult(savedResult(outside)), { code: "invalid_tool_output" });
    await assert.rejects(decodeNativeResult(savedResult(path)), { code: "ENOENT" });
    await writeFile(path, "");
    await truncate(path, 8 * 1024 * 1024 + 1);
    await assert.rejects(decodeNativeResult(savedResult(path)), /bounded read limit/);
    assert.deepEqual(await decodeNativeResult({ ...savedResult(path), structuredContent: [] }), []);
});
