import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAnswerStore } from "./answer.mjs";
import { ReadAloudSettings } from "./preferences.mjs";
import { startReadAloudServer } from "./server.mjs";

test("serves the renderer's imported JavaScript module without an API token", async t => {
    const server = await startReadAloudServer(createAnswerStore());
    t.after(() => server.close());
    const script = await fetch(new URL("/ui.js", server.url));
    assert.equal(script.status, 200);
    const imports = [...(await script.text()).matchAll(/from "(\.\/[^"]+)"/g)];
    assert.ok(imports.length > 0);
    for (const [, path] of imports) {
        const module = await fetch(new URL(path, script.url));
        assert.equal(module.status, 200, path);
        assert.match(module.headers.get("content-type"), /^text\/javascript\b/);
        await module.text();
    }
});

test("serves protected session state and streams answer changes", async t => {
    const store = createAnswerStore({ id: "initial", text: "Initial answer" });
    const server = await startReadAloudServer(store);
    t.after(() => server.close());
    const url = new URL(server.url);
    const token = url.searchParams.get("token");

    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
    const html = await page.text();
    assert.match(html, /Read aloud/);
    assert.match(html, /id="playback-settings"[^>]*popover="auto"/);
    assert.match(html, /Open after the first completed reply in each chat/);
    assert.equal((await fetch(new URL("/settings.css", url))).status, 200);
    assert.match(html, /<select id="speed">[\s\S]*?<option value="1" selected>/);
    assert.match(html, /id="stop"[\s\S]*?id="speed"[\s\S]*?id="voice"/);
    const onlineVoiceToggle = html.match(/<input id="include-online-voices" type="checkbox">/)?.[0];
    assert.ok(onlineVoiceToggle);
    assert.doesNotMatch(onlineVoiceToggle, /\bchecked\b/);
    assert.match(html, /answer text may leave your device/);
    assert.match(html, /id="play"[^>]*aria-label="Read aloud"[^>]*>\s*<svg/);
    assert.match(html, /id="stop"[^>]*aria-label="Stop"[^>]*>\s*<svg/);
    assert.match(html, /id="back"[^>]*aria-label="Back 10 seconds"[^>]*>\s*<svg/);
    assert.match(html, /id="forward"[^>]*aria-label="Forward 10 seconds"[^>]*>\s*<svg/);
    assert.match(html, /<input id="position" type="range"/);
    assert.equal((await fetch(new URL("/api/state", url))).status, 403);
    assert.equal((await fetch(new URL("/api/state", url), {
        headers: { "x-read-aloud-token": "0".repeat(64) },
    })).status, 403);
    const stateResponse = await fetch(new URL("/api/state", url), {
        headers: { "x-read-aloud-token": token },
    });

    assert.equal(stateResponse.status, 200);
    assert.deepEqual(await stateResponse.json(), {
        answer: { id: "initial", text: "Initial answer" },
        revision: 0,
    });

    const eventsUrl = new URL("/events", url);
    eventsUrl.searchParams.set("token", token);
    const events = await fetch(eventsUrl);
    assert.equal(events.status, 200);
    const reader = events.body.getReader();
    const decoder = new TextDecoder();
    assert.match(decoder.decode((await reader.read()).value), /Initial answer/);
    store.set({ id: "next", text: "A newer answer" });
    assert.match(decoder.decode((await reader.read()).value), /A newer answer/);
    await reader.cancel();
});

test("settings are protected, persisted, and checked against stale drafts", async t => {
    const directory = await mkdtemp(join(tmpdir(), "read-aloud-settings-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const settings = new ReadAloudSettings(directory);
    const server = await startReadAloudServer(createAnswerStore(), undefined, settings);
    t.after(() => server.close());
    const url = new URL(server.url);
    const token = url.searchParams.get("token");
    const headers = { "x-read-aloud-token": token };

    assert.equal((await fetch(new URL("/api/settings", url))).status, 403);
    const initialResponse = await fetch(new URL("/api/settings", url), { headers });
    assert.equal(initialResponse.status, 200);
    const initial = await initialResponse.json();
    assert.equal(initial.voiceName, "Microsoft Mark - English (United States)");
    assert.equal(initial.voiceLang, "en-US");
    assert.equal(initial.openAutomatically, false);

    const savedResponse = await fetch(new URL("/api/settings", url), {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ...initial, speed: 1.5, openAutomatically: true }),
    });
    assert.equal(savedResponse.status, 200);
    const saved = await savedResponse.json();
    assert.equal(saved.revision, 1);
    assert.equal(saved.speed, 1.5);
    assert.equal((await new ReadAloudSettings(directory).read()).openAutomatically, true);

    const staleResponse = await fetch(new URL("/api/settings", url), {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(initial),
    });
    assert.equal(staleResponse.status, 409);
});

test("local audio synthesis requires the canvas token and provides word timestamps", async t => {
    const calls = [];
    const speech = {
        voices: async () => [{
            id: "sapi:Local", name: "Local", lang: "en-US", engine: "windows-sapi",
        }],
        render: async (voice, text) => {
            calls.push([voice, text]);
            return { audio: "V0FWRQ==", marks: [[0, 0.1], [6, 0.5]] };
        },
    };
    const server = await startReadAloudServer(createAnswerStore(), speech);
    t.after(() => server.close());
    const url = new URL(server.url);
    const token = url.searchParams.get("token");
    const endpoint = new URL("/api/audio", url);
    const headers = { "Content-Type": "application/json" };
    const body = JSON.stringify({ voice: "sapi:Local", text: "Hello world" });
    const voicesResponse = await fetch(new URL("/api/voices", url), {
        headers: { "x-read-aloud-token": token },
    });
    assert.deepEqual(await voicesResponse.json(), {
        voices: [{
            id: "sapi:Local", name: "Local", lang: "en-US", engine: "windows-sapi",
        }],
    });
    const unauthorized = await fetch(endpoint, { method: "POST", headers, body });
    assert.equal(unauthorized.status, 403);
    assert.deepEqual(calls, []);
    const response = await fetch(endpoint, {
        method: "POST", headers: { ...headers, "x-read-aloud-token": token }, body,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { audio: "V0FWRQ==", marks: [[0, 0.1], [6, 0.5]] });
    assert.deepEqual(calls, [["sapi:Local", "Hello world"]]);
});
