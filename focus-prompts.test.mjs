import test from "node:test";
import assert from "node:assert/strict";
import { FocusSuggestions } from "./focus-prompts.mjs";

const output = { suggestions: [{ label: "Compare the options", prompt: "Compare the two options in this plan. Do not implement." }] };
function fixture(generate = async () => output) {
    let state = { stale: false, choice: { sessionId: "target", evidence: "first" },
        family: [{ id: "target", status: "idle", updatedAt: "first" }] };
    let calls = 0;
    const suggestions = new FocusSuggestions({
        readState: async () => state,
        readConversation: async () => ({ available: true, messages: [
            { role: "user", content: "Propose two options without implementation." },
            { role: "assistant", content: "Here are the requested two options." },
        ] }),
        generate: async (...args) => { calls++; return generate(...args); },
    });
    return { suggestions, calls: () => calls, state: value => { state = value; } };
}
test("an unloaded native session gets automatic cached drafts without opening or sending to that session", async t => {
    const f = fixture();
    t.after(() => f.suggestions.dispose());
    const initial = await f.suggestions.invoke({ sessionId: "target" });
    assert.equal(initial.enabled, true);
    assert.equal(initial.delivery, "draft");
    assert.equal(initial.status, "generating");
    await f.suggestions.entries.get("target").work;
    const ready = await f.suggestions.invoke({ sessionId: "target" });
    assert.equal(ready.suggestions.length, 1);
    assert.equal(f.calls(), 1);
    const result = await f.suggestions.invoke({ sessionId: "target", action: "select", providerId: ready.providerId,
        revision: ready.revision, id: ready.suggestions[0].id, prompt: "  Compare only.\nDo not edit.  " });
    assert.equal(result.delivery, "draft");
    assert.equal(result.prompt, "  Compare only.\nDo not edit.  ");
    assert.equal(f.calls(), 1);
    await assert.rejects(f.suggestions.invoke({ sessionId: "other" }), /current Focus family/);
});
test("busy, changed and stale sessions cannot show or use obsolete drafts, including late model responses", async t => {
    let finish;
    const f = fixture(() => new Promise(resolve => { finish = resolve; }));
    t.after(() => f.suggestions.dispose());
    f.state({ stale: false, family: [{ id: "target", status: "busy" }] });
    assert.equal((await f.suggestions.invoke({ sessionId: "target" })).status, "waiting");
    assert.equal(f.calls(), 0);
    f.state({ stale: false, family: [{ id: "target", status: "idle", updatedAt: "one" }] });
    await f.suggestions.invoke({ sessionId: "target" });
    await new Promise(resolve => setImmediate(resolve));
    const work = f.suggestions.entries.get("target").work;
    f.state({ stale: false, family: [{ id: "target", status: "idle", updatedAt: "two" }] });
    finish(output);
    await work;
    assert.deepEqual(f.suggestions.entries.get("target").controller.snapshot().suggestions, []);
    f.state({ stale: true, family: [{ id: "target", status: "idle" }] });
    await assert.rejects(f.suggestions.invoke({ sessionId: "target" }), /current Focus family/);
});
test("Auto off is respected, enabling uses the existing completed answer, and generation errors stay explicit", async t => {
    const f = fixture();
    t.after(() => f.suggestions.dispose());
    const disabled = await f.suggestions.invoke({ sessionId: "target" }, { enabled: false });
    assert.equal(disabled.enabled, false);
    assert.equal(f.calls(), 0);
    await f.suggestions.invoke({ sessionId: "target", action: "enabled", enabled: true, providerId: disabled.providerId });
    await f.suggestions.entries.get("target").controller.generation;
    const ready = await f.suggestions.invoke({ sessionId: "target" });
    assert.equal(ready.status, "ready");
    assert.equal(f.calls(), 1);
    f.suggestions.generate = async () => { throw new Error("Model offline"); };
    const failed = await f.suggestions.invoke({ sessionId: "target", action: "regenerate", providerId: ready.providerId, revision: ready.revision });
    assert.equal(failed.status, "error");
    assert.match(failed.message, /Model offline/);
    assert.deepEqual(failed.suggestions, []);
});
test("temporarily unindexed history recovers automatically once messages are readable", async t => {
    const f = fixture();
    t.after(() => f.suggestions.dispose());
    const readable = f.suggestions.readConversation;
    f.suggestions.readConversation = async () => ({ available: false });
    await f.suggestions.invoke({ sessionId: "target" });
    const entry = f.suggestions.entries.get("target");
    await entry.work;
    assert.equal(entry.controller.status, "error");
    assert.equal(f.calls(), 0);
    f.suggestions.readConversation = readable;
    entry.lastAttempt = Date.now() - 10001;
    assert.equal((await f.suggestions.invoke({ sessionId: "target" })).status, "generating");
    await entry.work;
    assert.equal(entry.controller.status, "ready");
    assert.equal(f.calls(), 1);
});
