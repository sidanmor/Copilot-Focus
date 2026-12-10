import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SuggestionController } from "./provider/suggestions.mjs";
import { startSuggestionServer } from "./provider/server.mjs";
import { publishProvider, readProvider } from "./provider/registry.mjs";
import { PromptBridge } from "./prompt-bridge.mjs";
import { FocusSuggestions } from "./focus-prompts.mjs";

async function fixture(t, id = "target") {
    const directory = await mkdtemp(join(tmpdir(), "focus-prompts-"));
    const sent = [];
    let generations = 0;
    const controller = new SuggestionController({
        sessionId: id,
        readContext: async () => [
            { type: "user.message", data: { content: "Plan the implementation. Do not edit." } },
            { type: "assistant.message", data: { content: "The plan is ready." } },
        ],
        generate: async () => ({ suggestions: [{ label: "Review plan", prompt: `Compare approach ${++generations}. Do not edit.` }] }),
        send: async value => { sent.push(value); return "native-message-id"; },
        notify: async () => {},
    });
    await controller.complete();
    const server = await startSuggestionServer({ controller, advertise: true, registryDirectory: directory });
    t.after(async () => { controller.dispose(); await server.close(); await rm(directory, { recursive: true, force: true }); });
    const bridge = new PromptBridge({ directory, authorize: async value => assert.equal(value, id) });
    return { directory, controller, bridge, sent, server, generations: () => generations };
}

test("Focus reuses the owning session's generator and native send, with revisions and exact edited text", async t => {
    const f = await fixture(t);
    const state = await f.bridge.invoke({ sessionId: "target" });
    const registration = await readProvider("target", f.directory);
    assert.equal(JSON.stringify(state).includes(registration.token), false);
    assert.equal(Object.hasOwn(state, "token"), false);
    await f.bridge.invoke({ sessionId: "target" });
    assert.equal(f.generations(), 1);
    assert.equal(state.suggestions.length, 1);
    const more = await f.bridge.invoke({ sessionId: "target", action: "more", providerId: state.providerId, revision: state.revision });
    assert.equal(more.suggestions[0].id, state.suggestions[0].id);
    assert.equal(more.suggestions.length, 2);
    await assert.rejects(f.bridge.invoke({ sessionId: "target", action: "select", providerId: state.providerId,
        revision: state.revision, id: state.suggestions[0].id }), /no longer current/);
    const input = { sessionId: "target", action: "select", providerId: more.providerId, revision: more.revision,
        id: more.suggestions[0].id, prompt: "  Compare options.\nDo not implement.  " };
    const result = await f.bridge.invoke(input);
    assert.equal(result.messageId, "native-message-id");
    await assert.rejects(f.bridge.invoke(input), /no longer current/);
    assert.deepEqual(f.sent, [input.prompt]);
});

test("Auto and manual regeneration are session-local and never submit a message", async t => {
    const f = await fixture(t);
    const state = await f.bridge.invoke({ sessionId: "target" });
    const disabled = await f.bridge.invoke({ sessionId: "target", action: "enabled", enabled: false, providerId: state.providerId });
    assert.equal(disabled.enabled, false);
    const regenerated = await f.bridge.invoke({ sessionId: "target", action: "regenerate",
        providerId: state.providerId, revision: disabled.revision });
    assert.equal(regenerated.status, "ready");
    assert.deepEqual(f.sent, []);
});

test("unknown, unauthorized and reloaded providers never fall back to another conversation", async t => {
    const f = await fixture(t);
    const state = await f.bridge.invoke({ sessionId: "target" });
    await assert.rejects(f.bridge.invoke({ sessionId: "other" }), /other/);
    await assert.rejects(f.bridge.invoke({ sessionId: "target", action: "select", providerId: "old",
        revision: state.revision, id: state.suggestions[0].id }), /provider changed/);
    const absent = new PromptBridge({ directory: f.directory, authorize: async () => {} });
    assert.equal((await absent.invoke({ sessionId: "missing" })).available, false);
    assert.deepEqual(f.sent, []);
});

test("the owning server rejects session and provider mismatches before submitting", async t => {
    const f = await fixture(t);
    const registration = await readProvider("target", f.directory);
    const state = f.controller.snapshot();
    const response = await fetch(`${registration.origin}/api/select`, { method: "POST",
        headers: { "Content-Type": "application/json", "x-suggestions-token": registration.token,
            "x-suggestions-session": "wrong-session" },
        body: JSON.stringify({ revision: state.revision, id: state.suggestions[0].id }) });
    assert.equal(response.status, 409);
    assert.deepEqual(f.sent, []);
});

test("provider cleanup cannot unregister its replacement and credentials never leave the server", async t => {
    const f = await fixture(t);
    const first = await readProvider("target", f.directory);
    const secondId = "11111111-1111-4111-8111-111111111111";
    const cleanup = await publishProvider({ sessionId: "target", providerId: secondId,
        url: `${first.origin}/?token=${first.token}`, directory: f.directory });
    await f.server.close();
    // The test fixture closes its server once more; closing an already closed server is not required.
    f.server.close = async () => {};
    assert.equal((await readProvider("target", f.directory)).providerId, secondId);
    await cleanup();
    assert.equal(await readProvider("target", f.directory), null);
});

test("network-uncertain submissions are not retried and non-loopback registrations are rejected", async t => {
    const f = await fixture(t);
    const state = await f.bridge.invoke({ sessionId: "target" });
    let calls = 0;
    const failing = new PromptBridge({ directory: f.directory, authorize: async () => {},
        request: async () => { calls++; throw new Error("Connection interrupted"); } });
    await assert.rejects(failing.invoke({ sessionId: "target", action: "select", providerId: state.providerId,
        revision: state.revision, id: state.suggestions[0].id }), /not confirmed/);
    assert.equal(calls, 1);
    const path = (await readdir(f.directory)).find(name => name.endsWith(".json"));
    await writeFile(join(f.directory, path), JSON.stringify({ version: 1, sessionId: "target",
        providerId: state.providerId, token: "0".repeat(64), origin: "https://example.com" }));
    await assert.rejects(f.bridge.invoke({ sessionId: "target" }), /Invalid.*registration/);
    assert.deepEqual(f.sent, []);
});

test("missing and cold providers offer only selected-session drafts; native actions never silently reroute", async t => {
    const f = await fixture(t);
    const drafts = new FocusSuggestions({
        readState: async () => ({ stale: false, family: [{ id: "target", status: "idle" }] }),
        readConversation: async () => ({ available: true, messages: [
            { role: "user", content: "Plan only." }, { role: "assistant", content: "Two approaches are ready." },
        ] }),
        generate: async () => ({ suggestions: [{ label: "Compare", prompt: "Compare the approaches. Do not edit." }] }),
    });
    t.after(() => drafts.dispose());
    const bridge = new PromptBridge({ directory: f.directory, authorize: async id => assert.equal(id, "target"), fallback: drafts });
    assert.equal((await bridge.invoke({ sessionId: "target" })).delivery, "native");
    assert.equal(drafts.entries.size, 0);
    f.controller.invalidate();
    const state = await bridge.invoke({ sessionId: "target" });
    assert.equal(state.delivery, "draft");
    assert.equal(state.enabled, true);
    await drafts.entries.get("target").work;
    const ready = await bridge.invoke({ sessionId: "target" });
    const result = await bridge.invoke({ sessionId: "target", action: "select", providerId: ready.providerId,
        revision: ready.revision, id: ready.suggestions[0].id });
    assert.equal(result.delivery, "draft");
    assert.deepEqual(f.sent, []);
    const disabled = await bridge.invoke({ sessionId: "target", action: "enabled", enabled: false, providerId: ready.providerId });
    assert.equal(disabled.enabled, false);
    assert.equal(f.controller.enabled, false);
    const offline = new PromptBridge({ directory: f.directory, authorize: async () => {}, fallback: drafts,
        request: async () => { throw new Error("Connection refused"); } });
    assert.equal((await offline.invoke({ sessionId: "target" })).delivery, "draft");
    await assert.rejects(offline.invoke({ sessionId: "target", action: "select", providerId: "native-provider",
        revision: 1, id: "old" }), /provider changed/);
    const forbidden = new PromptBridge({ directory: f.directory, authorize: async () => {}, fallback: drafts,
        request: async () => new Response(JSON.stringify({ error: "Permission denied" }), { status: 403 }) });
    await assert.rejects(forbidden.invoke({ sessionId: "target" }), /Permission denied/);
    const missing = new PromptBridge({ directory: join(f.directory, "missing"), authorize: async () => {}, fallback: drafts });
    assert.equal((await missing.invoke({ sessionId: "target" })).delivery, "draft");
});
