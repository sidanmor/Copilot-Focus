import test from "node:test";
import assert from "node:assert/strict";
import { SuggestionController } from "./suggestions.mjs";
import { startSuggestionServer } from "./server.mjs";
import { PluginUpdates } from "./updates.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function fixture(t, options = {}) {
    const sent = [];
    const controller = new SuggestionController({
        sessionId: "conversation",
        readContext: async () => [
            { type: "user.message", data: { content: "Plan the feature." } },
            { type: "assistant.message", data: { content: "Choose an approach." } },
        ],
        generate: async () => ({ suggestions: [{ label: "<script>not html</script>", prompt: "Compare the approaches." }] }),
        send: async (prompt) => { sent.push(prompt); return "message-id"; },
        notify: async () => {},
    });
    await controller.complete();
    const server = await startSuggestionServer({ controller, ...options });
    t.after(() => server.close());
    const url = new URL(server.url);
    const headers = { "x-suggestions-token": url.searchParams.get("token") };
    const post = (body, extra = {}) => ({
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", Origin: url.origin, ...extra },
        body: JSON.stringify(body),
    });
    return { controller, sent, url, headers, post };
}

test("loopback server authenticates state and rejects cross-origin submissions", async (t) => {
    const { url, headers, post, sent } = await fixture(t);
    assert.equal((await fetch(`${url.origin}/api/state`)).status, 403);
    assert.equal((await fetch(`${url.origin}/api/state`, { headers: { "x-suggestions-token": "0".repeat(64) } })).status, 403);
    const state = await (await fetch(`${url.origin}/api/state`, { headers })).json();
    assert.equal(state.sessionId, "conversation");
    const selected = { id: state.suggestions[0].id, revision: state.revision };
    assert.equal((await fetch(`${url.origin}/api/select`, post(selected, { Origin: "https://example.invalid" }))).status, 403);
    assert.equal((await fetch(`${url.origin}/api/select`, post(selected))).status, 200);
    assert.deepEqual(sent, ["Compare the approaches."]);
    assert.equal((await fetch(`${url.origin}/api/select`, post(selected))).status, 409);
});

test("validates request shape, body size, media type and malformed JSON", async (t) => {
    const { url, headers, post } = await fixture(t);
    const endpoint = `${url.origin}/api/select`;
    assert.equal((await fetch(endpoint, post({ id: 5, revision: "wrong" }))).status, 400);
    assert.equal((await fetch(endpoint, post(null))).status, 400);
    assert.equal((await fetch(endpoint, post({ text: "x".repeat(17000) }))).status, 413);
    assert.equal((await fetch(endpoint, { method: "POST", headers, body: "{}" })).status, 415);
    assert.equal((await fetch(endpoint, { ...post({}), body: "{" })).status, 400);
});

test("authenticated regeneration returns replacement cards without submitting anything", async (t) => {
    const { url, headers, post, sent } = await fixture(t);
    const state = await (await fetch(`${url.origin}/api/state`, { headers })).json();
    assert.equal((await fetch(`${url.origin}/api/regenerate`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: state.revision }),
    })).status, 403);
    assert.equal((await fetch(`${url.origin}/api/regenerate`, post({}))).status, 400);
    const response = await fetch(`${url.origin}/api/regenerate`, post({ revision: state.revision }));
    assert.equal(response.status, 200);
    const next = await response.json();
    assert.equal(next.status, "ready");
    assert.notEqual(next.suggestions[0].id, state.suggestions[0].id);
    assert.equal((await fetch(`${url.origin}/api/regenerate`, post({ revision: state.revision }))).status, 409);
    assert.deepEqual(sent, []);
});

test("authenticated more ideas appends cards, validates revisions and enforces the six-card cap without sending", async (t) => {
    const { controller, url, post, sent } = await fixture(t);
    const endpoint = `${url.origin}/api/more`;
    const original = controller.snapshot();
    const input = { revision: original.revision };
    assert.equal((await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    })).status, 403);
    assert.equal((await fetch(endpoint, post(input, { Origin: "https://example.invalid" }))).status, 403);
    for (const body of [{}, { revision: "wrong" }]) {
        assert.equal((await fetch(endpoint, post(body))).status, 400);
    }
    let ideas = 0;
    controller.generate = async () => ({ suggestions: Array.from({ length: 3 }, () => {
        ideas++;
        return { label: `Idea ${ideas}`, prompt: `Explore alternative ${ideas}.` };
    }) });
    for (const count of [4, 6]) {
        const previous = controller.snapshot();
        const response = await fetch(endpoint, post({ revision: previous.revision }));
        assert.equal(response.status, 200);
        const next = await response.json();
        assert.equal(next.suggestions.length, count);
        assert.deepEqual(next.suggestions.slice(0, previous.suggestions.length), previous.suggestions);
    }
    assert.equal(controller.snapshot().canAddMore, false);
    assert.equal((await fetch(endpoint, post(input))).status, 409);
    assert.equal((await fetch(endpoint, post({ revision: controller.snapshot().revision }))).status, 409);
    assert.deepEqual(sent, []);
});

test("edited Unicode prompts pass through the HTTP endpoint exactly, with length validation", async (t) => {
    const { controller, url, post, sent } = await fixture(t);
    const state = controller.snapshot();
    const input = { id: state.suggestions[0].id, revision: state.revision };
    for (const prompt of ["", " ".repeat(5), "x".repeat(1501)]) {
        assert.equal((await fetch(`${url.origin}/api/select`, post({ ...input, prompt }))).status, 400);
    }
    const prompt = "\u4e2d".repeat(1400);
    const response = await fetch(`${url.origin}/api/select`, post({ ...input, prompt }));
    assert.equal(response.status, 200);
    assert.deepEqual(sent, [prompt]);
});

test("feature endpoints require authentication, start generation without sending and 404 when absent", async t => {
    const { FeatureController } = await import("./features.mjs");
    const sentFeatures = [];
    const features = new FeatureController({
        readProject: async () => ({ name: "demo" }),
        generate: async () => ({ mission: "Demo.", features: [{ title: "Idea", pitch: "P", value: "V", prompt: "Build idea." }] }),
        send: async prompt => { sentFeatures.push(prompt); return "id"; },
        readActivity: async () => ({ hasActiveWork: false }),
    });
    const { url, headers, post, sent } = await fixture(t, { features });
    assert.equal((await fetch(`${url.origin}/api/features`)).status, 403);
    const initial = await (await fetch(`${url.origin}/api/features`, { headers })).json();
    assert.equal(initial.status, "idle");
    assert.equal((await fetch(`${url.origin}/api/features/generate`, post({ revision: initial.revision }, { Origin: "https://example.invalid" }))).status, 403);
    assert.equal((await fetch(`${url.origin}/api/features/generate`, post({ revision: initial.revision, append: "yes" }))).status, 400);
    const started = await (await fetch(`${url.origin}/api/features/generate`, post({ revision: initial.revision }))).json();
    assert.equal(started.status, "reading");
    await features.generation;
    const ready = await (await fetch(`${url.origin}/api/features`, { headers })).json();
    assert.equal(ready.features[0].title, "Idea");
    assert.equal((await fetch(`${url.origin}/api/features/select`, post({ id: 1 }))).status, 400);
    assert.equal((await fetch(`${url.origin}/api/features/select`, post({ id: ready.features[0].id, revision: ready.revision }))).status, 200);
    assert.deepEqual(sentFeatures, ["Build idea."]);
    assert.deepEqual(sent, [], "feature requests never select prompt cards");
    const other = await fixture(t);
    assert.equal((await fetch(`${other.url.origin}/api/features`, { headers: other.headers })).status, 404);
});

test("serves protected canvas with CSP and allows session-local enable/disable", async (t) => {
    const { url, headers, post, controller } = await fixture(t);
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
    assert.match(page.headers.get("content-security-policy"), /style-src 'self' 'unsafe-inline'/);
    assert.doesNotMatch(page.headers.get("content-security-policy"), /script-src[^;]*'unsafe-inline'/);
    assert.match(await page.text(), /Next prompts/);
    assert.equal((await fetch(`${url.origin}/api/enabled`, post({ enabled: false }))).status, 200);
    assert.equal(controller.snapshot().enabled, false);
    assert.equal((await fetch(`${url.origin}/api/enabled`, post({ enabled: "yes" }))).status, 400);
    const state = await fetch(`${url.origin}/api/state`, { headers });
    assert.equal(state.headers.get("cache-control"), "no-store");
});

test("update endpoints require authentication, reject stale dismissal and never affect suggestions", async t => {
    const directory = await mkdtemp(join(tmpdir(), "focus-update-api-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const updates = new PluginUpdates({ directory, installedVersion: "1.1.0", fetchRelease: async () =>
        Response.json({ tag_name: "v1.2.0", draft: false, prerelease: false }) });
    await updates.check();
    const { url, headers, post, controller, sent } = await fixture(t, { updates });
    const before = controller.snapshot();
    assert.equal((await fetch(new URL("/api/update", url))).status, 403);
    assert.equal((await fetch(new URL("/api/update/dismiss", url), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    })).status, 403);
    assert.equal((await fetch(new URL("/api/update/dismiss", url), post({ version: "1.2.0" },
        { Origin: "https://example.invalid" }))).status, 403);
    const state = await (await fetch(new URL("/api/update", url), { headers })).json();
    assert.equal(state.update.version, "1.2.0");
    assert.equal((await fetch(new URL("/api/update/dismiss", url), post({ version: "1.0.0" }))).status, 409);
    const dismissed = await fetch(new URL("/api/update/dismiss", url), post({ version: "1.2.0" }));
    assert.equal(dismissed.status, 200);
    assert.equal((await dismissed.json()).update, null);
    assert.deepEqual(controller.snapshot(), before);
    assert.deepEqual(sent, []);
});
