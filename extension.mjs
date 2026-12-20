import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { joinSession, createCanvas, CanvasError } from "@microsoft/copilot-sdk/extension";
import { createHub } from "./hub.mjs";
import { FocusError } from "./model.mjs";
import { createToolBridge } from "./tools.mjs";
import { FocusMonitor } from "./monitor.mjs";
import { assessSessions } from "./assess.mjs";
import { PromptBridge } from "./prompt-bridge.mjs";
import { FocusSuggestions } from "./focus-prompts.mjs";
import { focusSession } from "./navigation.mjs";
import { SuggestionSettings } from "./provider/preferences.mjs";
import { listSuggestionModels } from "./provider/generate.mjs";
import { canvasContentSecurityPolicy } from "./provider/canvas-security.mjs";
import { PluginUpdates } from "./provider/updates.mjs";
import { localSpeech } from "./extensions/read-aloud/local-speech.mjs";
import { ReadAloudSettings } from "./extensions/read-aloud/preferences.mjs";

const servers = new Map();
let hub;
let monitor;
let bridge;
let prompts;
const suggestionSettings = new SuggestionSettings();
const readAloudSettings = new ReadAloudSettings();
const updates = new PluginUpdates();
const desktopSources = ["list_sessions_and_chats", "get_sessions_status"];
const maxSpeechRequestBytes = 96 * 1024;

async function startServer() {
    const token = randomBytes(32).toString("hex");
    const assets = new Map(await Promise.all(
        [["/", "index.html", "text/html"], ["/app.js", "app.js", "text/javascript"], ["/conversation.js", "conversation.js", "text/javascript"], ["/prompts.js", "prompts.js", "text/javascript"], ["/settings-ui.js", "settings-ui.js", "text/javascript"], ["/statistics-ui.js", "statistics-ui.js", "text/javascript"], ["/focus-read-aloud.js", "focus-read-aloud.js", "text/javascript"], ["/extensions/read-aloud/answer.mjs", "extensions/read-aloud/answer.mjs", "text/javascript"], ["/selection.mjs", "selection.mjs", "text/javascript"], ["/navigation.mjs", "navigation.mjs", "text/javascript"], ["/style.css", "style.css", "text/css"]]
            .map(async ([route, file, type]) => [route, { body: await readFile(new URL(file, import.meta.url)), type }]),
    ));
    for (const file of ["settings-ui.js", "settings-popover.js", "preferences-schema.js", "settings.css", "update-ui.js"]) {
        assets.set(`/provider/${file}`, { body: await readFile(new URL(`provider/${file}`, import.meta.url)),
            type: file.endsWith(".css") ? "text/css" : "text/javascript" });
    }
    const server = createServer(async (req, res) => {
        const origin = `http://127.0.0.1:${server.address().port}`;
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", `${canvasContentSecurityPolicy}; media-src blob:`);
        const json = (status, data) => {
            res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify(data));
        };
        try {
            if (req.headers.host !== new URL(origin).host) return json(403, { error: "Unexpected host." });
            const url = new URL(req.url, origin);
            if (req.method === "GET" && assets.has(url.pathname)) {
                const asset = assets.get(url.pathname);
                res.writeHead(200, { "Content-Type": `${asset.type}; charset=utf-8` });
                return res.end(asset.body);
            }
            if (req.method !== "POST" || url.pathname !== "/api") return json(404, { error: "Not found." });
            if (req.headers.origin !== origin || req.headers["x-focus-token"] !== token) return json(403, { error: "Request not authorized." });
            if (!req.headers["content-type"]?.startsWith("application/json")) return json(415, { error: "JSON required." });
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 140000) return json(413, { error: "Message too large." });
                chunks.push(chunk);
            }
            const body = Buffer.concat(chunks).toString("utf8");
            let input;
            try { input = JSON.parse(body); } catch { return json(400, { error: "Invalid JSON." }); }
            if (!input || typeof input !== "object" || Array.isArray(input)) return json(400, { error: "Invalid request." });
            const controller = new AbortController();
            res.once("close", () => controller.abort());
            const result = await dispatch(input.action, input.input, controller.signal);
            return json(200, result);
        } catch (error) {
            return json(error.status || (error instanceof CanvasError || error instanceof FocusError ? 400 : 500), { error: error.message, code: error.code });
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return { server, url: `http://127.0.0.1:${server.address().port}/#${token}` };
}

async function dispatch(action, input = {}, signal) {
    switch (action) {
        case "snapshot": return hub.snapshot();
        case "conversation": return hub.conversation(input);
        case "preferences": return hub.preferences(input);
        case "draft": return hub.draft(input);
        case "send_message": return hub.send(input);
        case "rename_current": return hub.rename(input);
        case "open_chat": return hub.openChat(input);
        case "focus_state": return monitor.readState();
        case "plugin_update": return updates.status();
        case "dismiss_plugin_update": return updates.dismiss(input?.version);
        case "read_aloud_settings": return readAloudSettings.read();
        case "read_aloud_voices": return { voices: localSpeech ? await localSpeech.voices(signal) : [] };
        case "read_aloud_audio": {
            if (!input || typeof input.voice !== "string" || !input.voice.trim() ||
                typeof input.text !== "string" || !input.text.trim()) {
                throw new FocusError("invalid_speech", "A voice and answer text are required.");
            }
            if (Buffer.byteLength(JSON.stringify(input)) > maxSpeechRequestBytes) {
                throw new FocusError("speech_too_long", "This answer is too long to prepare seekable audio.");
            }
            if (!localSpeech) throw new FocusError("speech_unavailable", "Local Windows speech is unavailable in this runtime.");
            return localSpeech.render(input.voice, input.text, signal);
        }
        case "focus_feedback": return monitor.feedback(input);
        case "prompts": return prompts.invoke(input);
        case "suggestion_models": return { models: await listSuggestionModels() };
        case "suggestion_settings": {
            if (!input || typeof input !== "object" || Array.isArray(input)) {
                throw new FocusError("invalid_settings", "Choose valid suggestion settings.");
            }
            if (!Object.keys(input).length) return suggestionSettings.read();
            const saved = await suggestionSettings.update(input, listSuggestionModels);
            await draftSuggestions.syncSettings();
            return saved;
        }
        case "settings": return monitor.updateSettings(input);
        case "diagnostics": return {
            hostingSessionId: session.sessionId,
            desktop: await bridge.availability(desktopSources),
            monitorLeader: !!monitor.lock,
            monitor: await monitor.readState(),
        };
        default: throw new CanvasError("unknown_action", "Unknown Focus action.");
    }
}

const noInput = { type: "object", properties: {}, additionalProperties: false };
const session = await joinSession({
    canvases: { definitions: [createCanvas({
        id: "focus-arcade",
        displayName: "Focus",
        description: "Automatically shows the one session family that needs your attention, using calendar availability and AI triage.",
        inputSchema: noInput,
        actions: [
            { name: "focus_state", description: "Read continuous attention selection, the selected session family, calendar availability and source limitations.", inputSchema: noInput, handler: () => dispatch("focus_state") },
            { name: "diagnostics", description: "Read this runtime's desktop-tool availability and shared monitor ownership without executing desktop controls.", inputSchema: noInput, handler: () => dispatch("diagnostics") },
            { name: "focus_feedback", description: "Mark an indexed review as read, or snooze the current recommendation for ten minutes. Does not approve any request.", inputSchema: { type: "object", properties: { sessionId: { type: "string", minLength: 1 }, evidence: { type: "string", minLength: 1 }, action: { type: "string", enum: ["reviewed", "snooze"] } }, required: ["sessionId", "evidence", "action"], additionalProperties: false }, handler: ctx => dispatch("focus_feedback", ctx.input) },
            { name: "snapshot", description: "Read live sessions and supported capabilities.", inputSchema: noInput, handler: () => dispatch("snapshot") },
            { name: "open_chat", description: "Navigate to a session's native chat.", inputSchema: { type: "object", properties: { sessionId: { type: "string", minLength: 1 } }, required: ["sessionId"], additionalProperties: false }, handler: ctx => dispatch("open_chat", ctx.input) },
            { name: "conversation", description: "Read this session's live conversation or another session's indexed history or latest saved exchange. Native chat remains authoritative.", inputSchema: { type: "object", properties: { sessionId: { type: "string", minLength: 1 }, cursor: { type: "string" } }, required: ["sessionId"], additionalProperties: false }, handler: ctx => dispatch("conversation", ctx.input) },
            { name: "preferences", description: "Read or save legacy local preferences.", inputSchema: { type: "object", properties: { selectedId: { type: "string" }, playful: { type: "boolean" } }, additionalProperties: false }, handler: ctx => dispatch("preferences", ctx.input) },
            { name: "draft", description: "Read or save a composer draft in the hosting session's workspace.", inputSchema: { type: "object", properties: { sessionId: { type: "string", minLength: 1 }, message: { type: "string", maxLength: 32000 } }, required: ["sessionId"], additionalProperties: false }, handler: ctx => dispatch("draft", ctx.input) },
            { name: "send_message", description: "Send a user-written message. Other sessions receive an agent-to-agent message, not a native human chat message.", inputSchema: { type: "object", properties: { sessionId: { type: "string", minLength: 1 }, message: { type: "string", minLength: 1, maxLength: 32000 }, requestId: { type: "string", minLength: 1, maxLength: 128 } }, required: ["sessionId", "message", "requestId"], additionalProperties: false }, handler: ctx => dispatch("send_message", ctx.input) },
            { name: "rename_current", description: "Rename only the conversation hosting this canvas, when explicitly requested.", inputSchema: { type: "object", properties: { title: { type: "string", minLength: 1, maxLength: 40 } }, required: ["title"], additionalProperties: false }, handler: ctx => dispatch("rename_current", ctx.input) },
        ],
        open: async ctx => {
            let entry = servers.get(ctx.instanceId);
            if (!entry) {
                entry = await startServer();
                servers.set(ctx.instanceId, entry);
            }
            return { title: "Focus", url: entry.url };
        },
        onClose: async ctx => {
            const entry = servers.get(ctx.instanceId);
            if (!entry) return;
            servers.delete(ctx.instanceId);
            entry.server.closeAllConnections();
            await new Promise((resolve, reject) => entry.server.close(error => error ? reject(error) : resolve()));
        },
    })] },
});
bridge = createToolBridge(session);
hub = createHub(session, bridge.execute, undefined, () => monitor.readState());
monitor = new FocusMonitor({
    hub, ownerId: session.sessionId, assess: assessSessions,
    tool: bridge.execute,
    canMonitor: async () => (await bridge.availability(desktopSources)).available,
    log: message => session.log(message, { level: "warning" }),
});
const draftSuggestions = new FocusSuggestions({
    readState: () => monitor.readState(),
    readConversation: id => hub.conversation({ sessionId: id }),
    readSettings: () => suggestionSettings.read(),
});
const suggestionSettingsTimer = setInterval(() => {
    void draftSuggestions.syncSettings().catch(error =>
        session.log(`Suggestion settings unavailable: ${error.message}`, { level: "error" }));
}, 1000);
suggestionSettingsTimer.unref();
prompts = new PromptBridge({
    fallback: draftSuggestions,
    authorize: async id => {
        const state = await monitor.readState();
        if (id === session.sessionId || focusSession(state, id)) return;
        throw new FocusError("stale_selection", "Select a session in the current Focus family.");
    },
});
monitor.start();
updates.start(message => session.log(message, { level: "warning" }));
// Live event observation requires eager activation, rather than a dormant manifest.
session.on("user.message", () => { hub.invalidateConversation(); monitor.wake(); });
session.on("assistant.message", () => { hub.invalidateConversation(); monitor.wake(); });
session.on("session.shutdown", () => { updates.stop(); clearInterval(suggestionSettingsTimer); draftSuggestions.dispose(); void monitor.stop(); });
