import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startSuggestionServer } from "./server.mjs";
import { readProvider } from "./registry.mjs";
import { PromptBridge } from "../prompt-bridge.mjs";
import { SuggestionSettings } from "./preferences.mjs";

for (const [retained, autoOpen] of [[false, true], [true, true], [false, false]]) {
    test(`${retained ? "retained" : autoOpen ? "automatic" : "manual-only"} panel shares recovery, cards and sends with Focus`, async t => {
        const home = await mkdtemp(join(tmpdir(), "focus-extension-"));
        const previousHome = process.env.COPILOT_HOME;
        process.env.COPILOT_HOME = home;
        const originalFetch = globalThis.fetch;
        t.mock.method(globalThis, "fetch", (url, options) => {
            if (String(url) === "https://api.github.com/repos/sidanmor/Copilot-Focus/releases/latest") {
                return Promise.resolve(new Response(null, { status: 404 }));
            }
            assert.equal(new URL(url).hostname, "127.0.0.1", "tests must not make external requests");
            return originalFetch(url, options);
        });
        if (!autoOpen) {
            const store = new SuggestionSettings();
            await store.update({ ...await store.read(), openAutomatically: false });
        }
        let canvas, url, provider, options, generations = 0, opens = 0;
        let release;
        const generationGate = new Promise(resolve => { release = resolve; });
        const handlers = new Map(), sent = [], notices = [];
        const session = {
            sessionId: `session-${retained}`,
            rpc: {
                metadata: { activity: async () => ({ hasActiveWork: false, abortable: false }) },
                mode: { get: async () => "interactive" },
                eventLog: { read: async () => ({ hasMore: false, events: [
                    { type: "user.message", data: { content: "Plan the cache.", messageId: "request" } },
                    { type: "assistant.turn_start", data: { agentMode: "interactive", turnId: "turn" } },
                    { type: "assistant.message", data: { content: "Compare local and shared caches.",
                        phase: "final_answer", originatingMessageId: "request", turnId: "turn" } },
                    { type: "assistant.turn_end", data: { turnId: "turn" } },
                ] }) },
                canvas: { open: async input => {
                    opens++;
                    assert.equal(input.canvasId, "next-prompt-suggestions");
                    assert.equal(input.instanceId, "next-prompts-panel");
                    assert.deepEqual(Object.keys(input).sort(), ["canvasId", "input", "instanceId"]);
                    ({ url } = await canvas.open({ ...input, sessionId: session.sessionId, session }));
                } },
            },
            on: (type, handler) => { handlers.set(type, handler); },
            log: async message => { notices.push(message); },
            send: async input => { sent.push(input); return "sent-message"; },
        };
        globalThis.__focusProviderTest = {
            joinSession: async input => {
                options = input;
                canvas = input.canvases.definitions[0];
                if (retained) ({ url } = await canvas.open({ instanceId: "retained", sessionId: session.sessionId, session }));
                return session;
            },
            startServer: async input => {
                assert.equal(provider, undefined, "one server/controller for both views");
                const server = await startSuggestionServer(input);
                let closing;
                provider = { ...server, close: () => closing ??= server.close() };
                return provider;
            },
            generate: async () => {
                generations++;
                await generationGate;
                return { suggestions: [{ label: "Compare", prompt: `Compare the alternatives (${generations}).` }] };
            },
        };
        const hooks = registerHooks({
            resolve(specifier, context, next) {
                const target = specifier === "@microsoft/copilot-sdk/extension" ? "sdk" :
                    context.parentURL?.includes("provider/extension.mjs") && specifier === "./generate.mjs" ? "generate" :
                    context.parentURL?.includes("provider/extension.mjs") && specifier === "./server.mjs" ? "server" : null;
                return target ? { url: `test:focus-${target}`, shortCircuit: true } : next(specifier, context);
            },
            load(url, context, next) {
                const sources = {
                    "test:focus-sdk": "export const createCanvas = x => x; export const joinSession = x => globalThis.__focusProviderTest.joinSession(x);",
                    "test:focus-generate": "export const generateSuggestions = (...args) => globalThis.__focusProviderTest.generate(...args); export const generateFeatures = async () => ({ mission: '', features: [] });",
                    "test:focus-server": "export const startSuggestionServer = x => globalThis.__focusProviderTest.startServer(x);",
                };
                return sources[url] ? { format: "module", shortCircuit: true, source: sources[url] } : next(url, context);
            },
        });
        t.after(async () => {
            release();
            handlers.get("session.shutdown")?.();
            await provider?.close();
            hooks.deregister();
            delete globalThis.__focusProviderTest;
            if (previousHome === undefined) delete process.env.COPILOT_HOME;
            else process.env.COPILOT_HOME = previousHome;
            await rm(home, { recursive: true, force: true });
        });
        await import(`./extension.mjs?retained=${retained}&autoOpen=${autoOpen}`);
        const bridge = new PromptBridge({ authorize: async id => assert.equal(id, session.sessionId) });
        // A Focus poll before recovery finishes must not suppress the native panel.
        await bridge.invoke({ sessionId: session.sessionId });
        release();
        async function ready() {
            const deadline = Date.now() + 2000;
            for (;;) {
                const state = await bridge.invoke({ sessionId: session.sessionId });
                if (state.status === "ready" && (retained || !autoOpen || opens)) return state;
                assert.notEqual(state.status, "error", state.message);
                assert.ok(Date.now() < deadline, state.message);
                await delay(10);
            }
        }
        const recovered = await ready();
        assert.equal(generations, 1);
        assert.equal(opens, retained || !autoOpen ? 0 : 1);
        if (!autoOpen) {
            await options.interaction.commands[0].handler({ args: "open" });
            assert.equal(opens, 1, "manual /next-prompts open ignores the automatic-opening preference");
        }
        const token = new URL(url).searchParams.get("token");
        const native = await (await fetch(new URL("/api/state", url), {
            headers: { "x-suggestions-token": token },
        })).json();
        assert.deepEqual(native.suggestions, recovered.suggestions);
        assert.equal(native.providerId, recovered.providerId);
        assert.deepEqual(sent, []);
        await assert.rejects(canvas.open({ sessionId: "another-session", session }), /different conversation/);
        await assert.rejects(canvas.open({
            sessionId: "another-session", session: { ...session, sessionId: "another-session" },
        }), /different conversation/);
        await canvas.onClose({ instanceId: retained ? "retained" : "next-prompts-panel" });
        assert.ok(await readProvider(session.sessionId), "closing the panel keeps Focus's provider alive");
        const before = url;
        await options.interaction.commands[0].handler({ args: "open" });
        assert.equal(url, before);
        await canvas.onClose({ instanceId: "next-prompts-panel" });
        const opensBeforeCompletion = opens;
        handlers.get("user.message")({ type: "user.message", data: { messageId: "new-request" } });
        handlers.get("assistant.turn_start")({ type: "assistant.turn_start", data: {} });
        handlers.get("session.idle")({ type: "session.idle", data: { mode: "interactive" } });
        options.hooks.handlers.onAgentStop();
        const fresh = await ready();
        assert.equal(generations, 2);
        assert.equal(opens, opensBeforeCompletion, "explicit close still suppresses automatic reopening");
        assert.notEqual(fresh.suggestions[0].id, recovered.suggestions[0].id);
        const input = { sessionId: session.sessionId, action: "select", providerId: fresh.providerId,
            revision: fresh.revision, id: fresh.suggestions[0].id, prompt: "  Compare options.\nDo not implement.  " };
        await bridge.invoke(input);
        await assert.rejects(bridge.invoke(input), /no longer current/);
        assert.deepEqual(sent, [{ prompt: input.prompt }]);
        assert.deepEqual(notices, []);
    });
}
