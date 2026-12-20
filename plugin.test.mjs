import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { readProvider } from "./provider/registry.mjs";
import { pluginVersion } from "./provider/updates.mjs";

const root = dirname(fileURLToPath(import.meta.url));

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "focus-package-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = join(directory, "plugin");
    await cp(root, source, { recursive: true, filter: path => {
        const parts = relative(root, path).split(sep);
        return !parts.some(part => part === ".git" || part === "test-support" || part.endsWith(".test.mjs"));
    } });
    return { directory, source };
}

test("the marketplace plugin loads all canvases from a self-contained copy", async t => {
    const { directory, source } = await fixture(t);
    const manifest = JSON.parse(await readFile(join(source, "plugin.json"), "utf8"));
    const marketplace = JSON.parse(await readFile(join(source, ".github", "plugin", "marketplace.json"), "utf8"));
    assert.equal(marketplace.plugins[0].name, manifest.name);
    assert.equal(marketplace.plugins[0].source, "./");
    assert.equal(manifest.version, pluginVersion);
    assert.equal(marketplace.plugins[0].version, pluginVersion);
    assert.equal(marketplace.metadata.version, pluginVersion);
    const extensions = join(source, manifest.extensions);
    assert.deepEqual((await readdir(extensions)).sort(), ["focus-arcade", "next-prompt-suggestions", "read-aloud"]);
    const previousHome = process.env.COPILOT_HOME;
    process.env.COPILOT_HOME = join(directory, "home");
    const originalFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url, options) => {
        if (String(url) === "https://api.github.com/repos/sidanmor/Copilot-Focus/releases/latest") {
            return Promise.resolve(Response.json({ tag_name: "v9.0.0", draft: false, prerelease: false }));
        }
        assert.equal(new URL(url).hostname, "127.0.0.1", "tests must not make external requests");
        return originalFetch(url, options);
    });
    const definitions = [], shutdown = [], notices = [], eventHandlers = new Map();
    const session = {
        sessionId: "isolated-plugin-session",
        rpc: {
            metadata: { activity: async () => ({ hasActiveWork: false, abortable: false }) },
            mode: { get: async () => "interactive" },
            eventLog: { read: async () => ({ events: [], hasMore: false }) },
        },
        on: (type, handler) => {
            const handlers = eventHandlers.get(type) || [];
            handlers.push(handler);
            eventHandlers.set(type, handlers);
            if (type === "session.shutdown") shutdown.push(handler);
        },
        log: async message => { notices.push(message); },
        send: async () => { assert.fail("loading or opening must never send"); },
    };
    globalThis.__focusPackageTest = async options => {
        definitions.push(...options.canvases.definitions);
        return session;
    };
    const hooks = registerHooks({
        resolve(specifier, context, next) {
            if (specifier === "@microsoft/copilot-sdk/extension") return { url: "test:focus-package-sdk", shortCircuit: true };
            if (specifier === "./monitor.mjs" && context.parentURL === pathToFileURL(join(source, "extension.mjs")).href) {
                return { url: "test:focus-package-monitor", shortCircuit: true };
            }
            return next(specifier, context);
        },
        load(url, context, next) {
            if (url === "test:focus-package-sdk") return {
                format: "module", shortCircuit: true,
                source: "export const createCanvas = x => x; export class CanvasError extends Error {}; export const joinSession = x => globalThis.__focusPackageTest(x);",
            };
            if (url === "test:focus-package-monitor") return {
                format: "module", shortCircuit: true,
                source: "export class FocusMonitor { start() {} async stop() {} }",
            };
            return next(url, context);
        },
    });
    let focus;
    t.after(async () => {
        await focus?.onClose({ instanceId: "package-focus" });
        await Promise.all(shutdown.map(handler => handler()));
        hooks.deregister();
        delete globalThis.__focusPackageTest;
        if (previousHome === undefined) delete process.env.COPILOT_HOME;
        else process.env.COPILOT_HOME = previousHome;
    });
    for (const name of (await readdir(extensions)).sort()) {
        await import(pathToFileURL(join(extensions, name, "extension.mjs")).href);
    }
    assert.deepEqual(definitions.map(value => value.id).sort(), ["focus-arcade", "next-prompt-suggestions", "read-aloud"]);
    focus = definitions.find(value => value.id === "focus-arcade");
    const focusPanel = await focus.open({ instanceId: "package-focus", session, sessionId: session.sessionId });
    const prompts = definitions.find(value => value.id === "next-prompt-suggestions");
    const promptPanel = await prompts.open({ instanceId: "package-prompts", session, sessionId: session.sessionId });
    const readAloud = definitions.find(value => value.id === "read-aloud");
    const readPanel = await readAloud.open({ instanceId: "package-read-aloud", session, sessionId: session.sessionId });
    for (const [url, asset] of [[focusPanel.url, "app.js"], [promptPanel.url, "ui.js"], [readPanel.url, "ui.js"]]) {
        assert.equal((await fetch(url)).status, 200);
        assert.equal((await fetch(new URL(asset, url))).status, 200);
    }
    assert.match((await fetch(focusPanel.url)).headers.get("content-security-policy"), /media-src blob:/);
    const readStateResponse = await fetch(new URL("/api/state", readPanel.url), {
        headers: { "x-read-aloud-token": new URL(readPanel.url).searchParams.get("token") },
    });
    assert.equal(readStateResponse.status, 200);
    assert.deepEqual(await readStateResponse.json(), { revision: 0 });
    const readAloudListener = eventHandlers.get("assistant.message").at(-1);
    readAloudListener({ type: "assistant.message", id: "first-update", data: {
        messageId: "first-update", content: "## First update", phase: "commentary",
    } });
    readAloudListener({ type: "assistant.message", id: "latest-answer", data: {
        messageId: "latest-answer", content: "A **new** answer.", phase: "final",
    } });
    const updatedReadState = await fetch(new URL("/api/state", readPanel.url), {
        headers: { "x-read-aloud-token": new URL(readPanel.url).searchParams.get("token") },
    });
    assert.deepEqual(await updatedReadState.json(), {
        answer: { messages: [
            { id: "first-update", text: "## First update" },
            { id: "latest-answer", text: "A **new** answer." },
        ] },
        revision: 2,
    });
    assert.equal((await fetch(new URL("statistics-ui.js", focusPanel.url))).status, 200);
    for (const asset of ["/focus-read-aloud.js", "/extensions/read-aloud/answer.mjs"]) {
        const response = await fetch(new URL(asset, focusPanel.url));
        assert.equal(response.status, 200, asset);
        assert.match(response.headers.get("content-type"), /^text\/javascript\b/);
    }
    for (const name of ["settings-ui.js", "settings-popover.js", "preferences-schema.js", "settings.css", "update-ui.js"]) {
        assert.equal((await fetch(new URL(`provider/${name}`, focusPanel.url))).status, 200);
        assert.equal((await fetch(new URL(name, promptPanel.url))).status, 200);
    }
    const focusUrl = new URL(focusPanel.url), promptUrl = new URL(promptPanel.url);
    const focusRequest = async (action, input) => {
        const response = await fetch(new URL("/api", focusUrl), {
            method: "POST", headers: { "Content-Type": "application/json", Origin: focusUrl.origin,
                "x-focus-token": focusUrl.hash.slice(1) },
            body: JSON.stringify({ action, input }),
        });
        assert.equal(response.status, 200);
        return response.json();
    };
    const focusSettingsRequest = input => focusRequest("suggestion_settings", input);
    const readAloudSettings = await focusRequest("read_aloud_settings", {});
    assert.equal(readAloudSettings.speed, 1);
    assert.equal(readAloudSettings.openAutomatically, false);
    const oversizedSpeech = await fetch(new URL("/api", focusUrl), {
        method: "POST", headers: { "Content-Type": "application/json", Origin: focusUrl.origin,
            "x-focus-token": focusUrl.hash.slice(1) },
        body: JSON.stringify({ action: "read_aloud_audio", input: { voice: "local", text: "x".repeat(100_000) } }),
    });
    assert.equal(oversizedSpeech.status, 400);
    assert.match((await oversizedSpeech.json()).error, /too long to prepare seekable audio/);
    const updateDeadline = Date.now() + 2000;
    while (!(await focusRequest("plugin_update", {})).update) {
        assert.ok(Date.now() < updateDeadline, "background release check completes without blocking canvas opening");
        await delay(10);
    }
    const updateResponse = await fetch(new URL("/api/update", promptUrl), {
        headers: { "x-suggestions-token": promptUrl.searchParams.get("token") },
    });
    assert.equal((await updateResponse.json()).update.version, "9.0.0");
    assert.equal((await focusRequest("dismiss_plugin_update", { version: "9.0.0" })).update, null);
    assert.equal((await (await fetch(new URL("/api/update", promptUrl), {
        headers: { "x-suggestions-token": promptUrl.searchParams.get("token") },
    })).json()).update, null, "Focus dismissal is shared with the standalone provider");
    const initialSettings = await focusSettingsRequest({});
    const savedSettings = await focusSettingsRequest({ ...initialSettings, topics: [], guidance: "Small steps.",
        generateAutomatically: false, openAutomatically: false });
    const providerSettings = await (await fetch(new URL("/api/settings", promptUrl), {
        headers: { "x-suggestions-token": promptUrl.searchParams.get("token") },
    })).json();
    for (const [key, value] of Object.entries(savedSettings)) assert.deepEqual(providerSettings[key], value);
    assert.equal(savedSettings.revision, initialSettings.revision + 1);
    assert.ok(await readProvider(session.sessionId));
    await prompts.onClose({ instanceId: "package-prompts" });
    assert.ok(await readProvider(session.sessionId), "the native provider survives closing its panel");
    await Promise.all(shutdown.splice(0).map(handler => handler()));
    const deadline = Date.now() + 2000;
    while (await readProvider(session.sessionId)) {
        assert.ok(Date.now() < deadline, "provider shutdown should remove its lease");
        await delay(10);
    }
    assert.deepEqual(notices, []);
});

test("isolated installer preview and repeated upgrades preserve runtime data", {
    skip: process.platform !== "win32" && "The user-extension installer requires PowerShell.",
}, async t => {
    const { directory, source } = await fixture(t);
    const home = join(directory, "copilot-home");
    const install = (...args) => execFileSync("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", join(source, "install.ps1"), "-CopilotHome", home, ...args,
    ], { encoding: "utf8" });
    install("-WhatIf");
    await assert.rejects(readdir(home), { code: "ENOENT" });
    const preserved = [
        ["extensions", "focus-arcade", "artifacts", "focus-settings.json"],
        ["extensions", "focus-arcade", "artifacts", "preferences.json"],
        ["extensions", "focus-arcade", "artifacts", "monitor.lock"],
        ["extensions", "next-prompt-suggestions", "artifacts", "draft.json"],
        ["extension-data", "next-prompt-suggestions", "providers", "existing.json"],
        ["extension-data", "next-prompt-suggestions", "settings.json"],
        ["session-state", "existing", "files", "focus-arcade-drafts.json"],
    ].map(parts => join(home, ...parts));
    for (const path of preserved) {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, "preserved runtime state");
    }
    const provider = join(home, "extensions", "next-prompt-suggestions");
    await writeFile(join(provider, "extension.mjs"), "old provider source");
    for (let pass = 0; pass < 2; pass++) {
        install();
        for (const [sourceDir, target] of [
            [source, join(home, "extensions", "focus-arcade")],
            [join(source, "provider"), provider],
        ]) {
            for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
                if (!entry.isFile() || !/\.(mjs|js|html|css)$/.test(entry.name)) continue;
                assert.equal(await readFile(join(target, entry.name), "utf8"),
                    await readFile(join(sourceDir, entry.name), "utf8"));
            }
            assert.equal((await readdir(target)).some(name => name.endsWith(".test.mjs")), false);
        }
        for (const file of ["answer.mjs", "local-speech.mjs", "preferences.mjs", "windows-speech.ps1"]) {
            assert.equal(await readFile(join(home, "extensions", "focus-arcade", "extensions", "read-aloud", file), "utf8"),
                await readFile(join(source, "extensions", "read-aloud", file), "utf8"));
        }
        for (const path of preserved) assert.equal(await readFile(path, "utf8"), "preserved runtime state");
        for (const file of await readdir(join(source, "provider"))) {
            if (!/\.(mjs|js|html|css)$/.test(file)) continue;
            assert.equal(await readFile(join(home, "extensions", "focus-arcade", "provider", file), "utf8"),
                await readFile(join(source, "provider", file), "utf8"));
        }
        assert.equal(await readFile(join(home, "extensions", "focus-arcade", "provider", "LICENSE"), "utf8"),
            await readFile(join(source, "provider", "LICENSE"), "utf8"));
    }
});
