import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SuggestionSettings } from "./preferences.mjs";
import { defaultSuggestionSettings } from "./preferences-schema.js";
import { SuggestionController } from "./suggestions.mjs";
import { startSuggestionServer } from "./server.mjs";
import { FocusSuggestions } from "../focus-prompts.mjs";

const output = { suggestions: [{ label: "Compare", prompt: "Compare the options without implementing." }] };
const events = [
    { type: "user.message", data: { content: "Plan only; do not implement." } },
    { type: "assistant.message", data: { content: "Here is the requested plan." } },
];
async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "suggestion-preferences-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return new SuggestionSettings(directory);
}
function controller(t, store, overrides = {}) {
    const value = new SuggestionController({
        sessionId: "target", readSettings: () => store.read(), readContext: async () => events,
        generate: async () => output,
        send: async () => assert.fail("settings and generation must never send"),
        notify: async () => {}, ...overrides,
    });
    t.after(() => value.dispose());
    return value;
}
const catalog = async () => [{ id: "fixture-model", name: "Fixture model" }];

test("separate loaded processes serialize writes and reject a stale revision without overwriting", async t => {
    const store = await fixture(t);
    const script = `
        import { SuggestionSettings } from ${JSON.stringify(new URL("./preferences.mjs", import.meta.url).href)};
        import { defaultSuggestionSettings } from ${JSON.stringify(new URL("./preferences-schema.js", import.meta.url).href)};
        try {
            const settings = await new SuggestionSettings(process.argv[1]).update(defaultSuggestionSettings());
            console.log(JSON.stringify({ revision: settings.revision }));
        } catch (error) {
            if (error.code !== "stale_settings") throw error;
            console.log(JSON.stringify({ code: error.code }));
        }`;
    const results = await Promise.all([0, 1].map(() => promisify(execFile)(process.execPath,
        ["--input-type=module", "-e", script, store.directory])));
    const values = results.map(result => JSON.parse(result.stdout));
    assert.equal(values.filter(value => value.revision === 1).length, 1);
    assert.equal(values.filter(value => value.code === "stale_settings").length, 1);
    assert.equal((await store.read()).revision, 1);
});

test("defaults persist separately from Focus; empty topics remain balanced and revision conflicts keep the winner", async t => {
    const store = await fixture(t);
    const defaults = await store.read();
    assert.deepEqual(defaults, defaultSuggestionSettings());
    const second = new SuggestionSettings(store.directory);
    const changes = await Promise.allSettled([
        store.update({ ...defaults, topics: [], guidance: "Small steps.", model: "fixture-model" }, catalog),
        second.update({ ...defaults, guidance: "Concurrent draft." }, catalog),
    ]);
    assert.equal(changes.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(changes.find(item => item.status === "rejected").reason.code, "stale_settings");
    const saved = await second.read();
    assert.equal(saved.revision, 1);
    const balanced = await store.update({ ...saved, topics: [], model: "auto" }, catalog);
    assert.deepEqual((await new SuggestionSettings(store.directory).read()).topics, []);
    assert.equal(JSON.parse(await readFile(store.path, "utf8")).revision, balanced.revision);
});

test("malformed, oversized and unavailable preferences cannot replace saved settings", async t => {
    const store = await fixture(t);
    await assert.rejects(store.update({}, catalog));
    for (const invalid of [null, [], { revision: -1 }, { revision: 1.5 }, { revision: Number.MAX_SAFE_INTEGER },
        { topics: ["unknown"] }, { topics: ["tests", "tests"] }, { topics: "tests" },
        { guidance: "x".repeat(2001) }, { guidance: 1 }, { model: "" }, { model: "x".repeat(201) },
        { model: "unavailable" }, { generateAutomatically: "true" }, { openAutomatically: 1 }, { transcript: "not settings" }]) {
        await assert.rejects(store.update(invalid === null || Array.isArray(invalid) ? invalid :
            { ...defaultSuggestionSettings(), ...invalid }, catalog));
    }
    assert.deepEqual(await store.read(), defaultSuggestionSettings());
    await writeFile(store.path, "{malformed");
    await assert.rejects(store.read(), SyntaxError);
    assert.equal(await readFile(store.path, "utf8"), "{malformed");
});

test("two views share persisted settings, reject stale saves, and expose model discovery errors without blocking Auto", async t => {
    const store = await fixture(t);
    const engines = [controller(t, store), controller(t, new SuggestionSettings(store.directory))];
    const servers = await Promise.all(engines.map(engine => startSuggestionServer({
        controller: engine, settings: new SuggestionSettings(store.directory),
        listModels: async () => { throw new Error("Account model discovery offline"); },
    })));
    t.after(async () => { await Promise.all(servers.map(server => server.close())); });
    async function request(index, path, body) {
        const url = new URL(servers[index].url);
        const response = await fetch(new URL(`/api/${path}`, url), {
            method: body === undefined ? "GET" : "POST",
            headers: { "x-suggestions-token": url.searchParams.get("token"),
                ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, data: await response.json() };
    }
    assert.equal((await request(0, "models")).status, 500);
    assert.match((await request(1, "models")).data.error, /discovery offline/);
    const input = { ...defaultSuggestionSettings(), guidance: "Prefer tests.", openAutomatically: false };
    const saved = await request(0, "settings", input);
    assert.equal(saved.status, 200);
    const shared = (await request(1, "settings")).data;
    assert.equal(shared.guidance, input.guidance);
    assert.equal(shared.revision, saved.data.revision);
    assert.equal((await request(1, "settings", input)).status, 409);
    assert.equal((await request(0, "settings", { ...input, revision: shared.revision, model: "fixture-model" })).status, 500);
    assert.equal((await store.read()).model, "auto");
    assert.equal((await request(1, "state")).data.generateDefault, true);
});

test("settings preserve cards, cancel and fence late work across controllers; only explicit regeneration uses new preferences", async t => {
    const store = await fixture(t);
    let calls = 0, release, signal;
    const seen = [];
    const engine = controller(t, store, {
        generate: async (_, abort, __, options) => {
            calls++; seen.push(options.preferences); signal = abort;
            if (calls === 2) await new Promise(resolve => { release = resolve; });
            return output;
        },
    });
    await engine.complete();
    const cards = engine.snapshot().suggestions;
    const pending = engine.moreIdeas({ revision: engine.revision });
    while (!release) await new Promise(resolve => setImmediate(resolve));
    const saved = await new SuggestionSettings(store.directory).update({
        ...await store.read(), topics: [], guidance: "Suggest tests only. Never grants access.", model: "fixture-model",
    }, catalog);
    await engine.syncSettings();
    assert.equal(signal.aborted, true);
    assert.deepEqual(engine.snapshot().suggestions, cards);
    release(); await pending;
    assert.equal(calls, 2);
    assert.deepEqual(engine.snapshot().suggestions, cards);
    await engine.regenerate({ revision: engine.revision });
    assert.deepEqual(seen.at(-1), saved);
    assert.equal(calls, 3);
    const kept = engine.snapshot().suggestions;
    await store.update({ ...saved, openAutomatically: false }, catalog);
    await engine.syncSettings();
    assert.deepEqual(engine.snapshot().suggestions, kept);
    assert.equal(calls, 3);
});

test("result publication rereads settings even without polling and concurrent regeneration stays fenced", async t => {
    const store = await fixture(t);
    let release, calls = 0;
    const engine = controller(t, store, { generate: async () => {
        calls++;
        if (calls > 1) await new Promise(resolve => { release = resolve; });
        return output;
    } });
    await engine.complete();
    const first = engine.regenerate({ revision: engine.revision });
    await assert.rejects(engine.regenerate({ revision: engine.revision }), /Wait for a completed/);
    while (!release) await new Promise(resolve => setImmediate(resolve));
    await store.update({ ...await store.read(), guidance: "Changed elsewhere." }, catalog);
    release(); await first;
    assert.equal(engine.snapshot().status, "ready");
    assert.match(engine.snapshot().message, /settings changed/);
    assert.equal(calls, 2);
});

test("a second settings save preserves cards while an older cancelled operation finishes behind a newer generation", async t => {
    const store = await fixture(t);
    let calls = 0;
    const releases = [];
    const engine = controller(t, store, { generate: async () => {
        calls++;
        if (calls > 1) await new Promise(resolve => releases.push(resolve));
        return output;
    } });
    await engine.complete();
    const cards = engine.snapshot().suggestions;
    const older = engine.regenerate({ revision: engine.revision });
    while (releases.length < 1) await new Promise(resolve => setImmediate(resolve));
    let saved = await store.update({ ...await store.read(), guidance: "First change." }, catalog);
    await engine.syncSettings();
    const newer = engine.regenerate({ revision: engine.revision });
    while (releases.length < 2) await new Promise(resolve => setImmediate(resolve));
    releases[0](); await older;
    await store.update({ ...saved, guidance: "Second change." }, catalog);
    await engine.syncSettings();
    assert.deepEqual(engine.snapshot().suggestions, cards);
    releases[1](); await newer;
    assert.deepEqual(engine.snapshot().suggestions, cards);
});

test("a new turn during asynchronous settings reads cannot complete the previous answer or resurrect its cards", async t => {
    const store = await fixture(t);
    let release, blocked = false, calls = 0;
    const engine = controller(t, store, {
        readSettings: async () => {
            if (blocked) await new Promise(resolve => { release = resolve; });
            return store.read();
        },
        generate: async () => { calls++; return output; },
    });
    blocked = true;
    const oldCompletion = engine.complete();
    engine.invalidate();
    blocked = false;
    release(); await oldCompletion;
    assert.equal(calls, 0);
    assert.equal(engine.completed, false);
    assert.deepEqual(engine.snapshot().suggestions, []);
});

test("an unreadable settings revision fences in-flight work and reports an error without resetting preferences", async t => {
    const store = await fixture(t);
    let release, signal;
    const engine = controller(t, store, { generate: async (_, abort) => {
        signal = abort;
        await new Promise(resolve => { release = resolve; });
        return output;
    } });
    const generation = engine.complete();
    while (!release) await new Promise(resolve => setImmediate(resolve));
    await writeFile(store.path, "{invalid");
    await assert.rejects(engine.syncSettings(), SyntaxError);
    assert.equal(signal.aborted, true);
    release(); await generation;
    assert.equal(engine.status, "error");
    assert.match(engine.message, /settings unavailable/);
    assert.deepEqual(engine.snapshot().suggestions, []);
    assert.equal(await readFile(store.path, "utf8"), "{invalid");
});

test("saved defaults, session overrides, manual generation and automatic opening are independent", async t => {
    const store = await fixture(t);
    let saved = await store.update({ ...await store.read(), generateAutomatically: false, openAutomatically: false }, catalog);
    let calls = 0, opens = 0;
    const engine = controller(t, store, {
        generate: async () => { calls++; return output; }, onReady: async () => { opens++; },
    });
    await engine.complete();
    assert.equal(calls, 0);
    assert.equal(engine.snapshot().canRegenerate, true);
    await engine.regenerate({ revision: engine.revision });
    assert.equal(calls, 1); assert.equal(opens, 0);
    engine.setEnabled(true);
    await engine.generation;
    assert.equal(engine.snapshot().enabledOverride, true);
    saved = await store.update({ ...saved, guidance: "Saved default stays off." }, catalog);
    await engine.syncSettings();
    assert.equal(engine.snapshot().enabled, true);
    engine.setEnabled(null);
    assert.equal(engine.snapshot().enabled, false);
    assert.equal(engine.snapshot().enabledOverride, null);
    await store.update({ ...saved, generateAutomatically: true, openAutomatically: true }, catalog);
    const before = calls;
    await engine.syncSettings();
    assert.equal(engine.enabled, true); assert.equal(calls, before);
    engine.invalidate(); await engine.complete();
    assert.equal(calls, before + 1); assert.equal(opens, 1);
});

test("Focus fallback passes the same saved topics, guidance and model to the real generation boundary", async t => {
    const store = await fixture(t);
    const saved = await store.update({ ...await store.read(), topics: ["documentation"],
        guidance: "Only document the agreed plan.", model: "fixture-model" }, catalog);
    const seen = [];
    const fallback = new FocusSuggestions({
        readState: async () => ({ stale: false, family: [{ id: "target", status: "idle", updatedAt: "first" }] }),
        readConversation: async () => ({ available: true, messages: events.map(event => ({
            role: event.type === "user.message" ? "user" : "assistant", content: event.data.content,
        })) }),
        readSettings: () => store.read(),
        generate: async (...args) => { seen.push(args[3].preferences); return output; },
    });
    t.after(() => fallback.dispose());
    await fallback.invoke({ sessionId: "target" });
    await fallback.entries.get("target").work;
    assert.deepEqual(seen, [saved]);
    const ready = await fallback.invoke({ sessionId: "target" });
    await store.update({ ...saved, topics: [] }, catalog);
    await fallback.syncSettings();
    assert.deepEqual(fallback.entries.get("target").controller.snapshot().suggestions, ready.suggestions);
    assert.equal(seen.length, 1);
});
