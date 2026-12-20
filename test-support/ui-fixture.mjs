// Synthetic browser fixture: no SDK connection, real AI, desktop access or native sends.
import { createServer } from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SuggestionController } from "../provider/suggestions.mjs";
import { FocusSettings, isIncluded, selectionTree, descendantIds, statistics } from "../settings.mjs";
import { evidenceFor } from "../attention.mjs";
import { SuggestionSettings } from "../provider/preferences.mjs";
import { startSuggestionServer } from "../provider/server.mjs";
import { canvasContentSecurityPolicy } from "../provider/canvas-security.mjs";
import { createAnswerStore } from "../extensions/read-aloud/answer.mjs";
import { ReadAloudSettings } from "../extensions/read-aloud/preferences.mjs";
import { startReadAloudServer } from "../extensions/read-aloud/server.mjs";

const directory = await mkdtemp(join(tmpdir(), "focus-browser-fixture-"));
const store = new FocusSettings(directory);
const suggestionStore = new SuggestionSettings(join(directory, "suggestions"));
const models = async () => {
    if (failModels) throw new Error("Synthetic model discovery unavailable.");
    return [{ id: "fixture-model", name: "Fixture model" }];
};
const roster = [
    { id: "root", name: "Release planning", parentId: null, status: "idle", appUrl: "ghapp://sessions/root", workspaceName: "demo/release-tools" },
    { id: "child", name: "Nested implementation", parentId: "root", status: "idle", appUrl: "ghapp://sessions/child", workspaceName: "Plan notes" },
    { id: "other", name: "Quick decision", parentId: null, status: "attention", attentionKind: "input", appUrl: "ghapp://sessions/other" },
    { id: "working", name: "Build running", parentId: null, status: "busy", appUrl: "ghapp://sessions/working", workspaceName: "demo/build-tools" },
];
await store.reconcile(roster);
const actions = [], drafts = new Map(), controllers = new Map();
let choice = "root", stale = false, failPrompts = false, blockConversation = false, noCalendar = false, outsideHours = false, hoursMissing = false, draftPrompts = false, readOnly = false, draftUnavailable = false;
let sequence = 0;
let failModels = false;
let legacyStatistics = false;
let updateVersion = null, dismissedUpdate = null, failUpdateDismiss = false, failUpdateRead = false;
const updates = {
    async status() {
        if (failUpdateRead) throw new Error("Synthetic update state unavailable.");
        return { installedVersion: "1.1.0", error: null,
            update: updateVersion && updateVersion !== dismissedUpdate ? {
                version: updateVersion, url: `https://github.com/sidanmor/Copilot-Focus/releases/tag/v${updateVersion}`,
                command: "copilot plugin update focus@sidanmor-focus",
            } : null };
    },
    async dismiss(version) {
        if (failUpdateDismiss) throw new Error("Synthetic update dismissal unavailable.");
        if (version !== updateVersion) throw new Error("Stale update version.");
        dismissedUpdate = version;
        return this.status();
    },
};
const providerId = "11111111-1111-4111-8111-111111111111";
for (const item of roster) {
    const controller = new SuggestionController({
        sessionId: item.id,
        readSettings: () => suggestionStore.read(),
        readContext: async () => [
            { type: "user.message", data: { content: "Present a plan, without implementation." } },
            { type: "assistant.message", data: { content: "Here is the requested plan." } },
        ],
        generate: async () => ({ suggestions: Array.from({ length: 3 }, () => ({
            label: `Option ${++sequence}`, prompt: `Compare approach ${sequence} for ${item.name}. Do not implement.`,
        })) }),
        send: async prompt => { actions.push({ action: "native-send", sessionId: item.id, prompt }); return "fixture-message"; },
        notify: async () => {},
    });
    await controller.complete();
    controllers.set(item.id, controller);
}
const native = await startSuggestionServer({ controller: controllers.get("root"), settings: suggestionStore, listModels: models, updates });
const readAloudSettings = new ReadAloudSettings(join(directory, "read-aloud"));
const previewWave = Buffer.alloc(44 + 40 * 16000);
previewWave.write("RIFF", 0);
previewWave.writeUInt32LE(previewWave.length - 8, 4);
previewWave.write("WAVEfmt ", 8);
previewWave.writeUInt32LE(16, 16);
previewWave.writeUInt16LE(1, 20);
previewWave.writeUInt16LE(1, 22);
previewWave.writeUInt32LE(8000, 24);
previewWave.writeUInt32LE(16000, 28);
previewWave.writeUInt16LE(2, 32);
previewWave.writeUInt16LE(16, 34);
previewWave.write("data", 36);
previewWave.writeUInt32LE(previewWave.length - 44, 40);
const previewSpeech = {
    voices: async () => [
        { id: "mark", name: "Microsoft Mark - English (United States)", lang: "en-US", engine: "windows-modern" },
        { id: "fixture", name: "Fixture Voice", lang: "en-US", engine: "windows-sapi" },
    ],
    render: async () => ({ audio: previewWave.toString("base64"), marks: [] }),
};
const readAloud = await startReadAloudServer(createAnswerStore({ messages: [{ id: "sample", text: "A sample answer." }] }),
    previewSpeech, readAloudSettings);
const histories = roster.map(item => ({ sessionId: item.id, user: "Prepare this for review.", assistant: "Here is the requested deliverable.", timestamp: new Date().toISOString() }));
const assessments = roster.map(item => ({ sessionId: item.id, needsAttention: true, confidence: "high",
    evidence: evidenceFor(item, histories.find(row => row.sessionId === item.id)) }));

async function snapshot() {
    const settings = await store.read();
    const item = roster.find(value => value.id === choice && isIncluded(settings, value.id)) ||
        roster.find(value => isIncluded(settings, value.id));
    const family = item?.id === "root" || item?.id === "child" ? roster.slice(0, 2) : item ? [item] : [];
    const makeChoice = value => ({ sessionId: value.id, rootId: value.parentId || value.id, evidence: `fixture-${value.id}`, minutes: 2,
        effort: "low", confidence: "high", reason: "Synthetic fixture result.", nextAction: `Review ${value.name}.`,
        readingMinutes: 1, actionMinutes: 1, switchMinutes: 0, fits: noCalendar || hoursMissing ? null : !outsideHours, explicit: !!value.attentionKind });
    const ranked = item ? [item, ...roster.filter(value => value.id !== item.id && value.status !== "busy" && isIncluded(settings, value.id))].map(makeChoice) : [];
    const families = Object.fromEntries([...new Set(ranked.map(value => value.rootId))].map(id => [id,
        (id === "root" ? roster.slice(0, 2) : roster.filter(value => value.id === id)).map(value => ({ ...value, depth: value.parentId ? 1 : 0 }))]));
    return {
        monitorVersion: 5, canEditSettings: !stale, phase: "ready", stale, monitoredCount: roster.length, historyCount: roster.length,
        hostSessionId: "root", updatedAt: Date.now(), sourceUpdatedAt: Date.now(), settings,
        errors: noCalendar ? { calendar: "Calendar tool not registered." } : {},
        historySource: noCalendar ? "persisted" : "indexed", rankingMode: noCalendar ? "no_calendar" : "calendar",
        calendar: noCalendar ? { known: false, availableMinutes: null }
            : hoursMissing ? { known: false, unavailableReason: "working_hours", availableMinutes: null }
            : { known: true, inMeeting: false, freeUntil: Date.now() + (outsideHours ? 0 : 30 * 60000), checkedAt: Date.now(),
                workingHoursKnown: true, workingTimeZone: "Europe/Bucharest", outsideWorkingHours: outsideHours,
                nextWorkStartsAt: Date.now() + 12 * 3600000, limitReason: "workday_end" },
        roster: selectionTree(roster).map(value => {
            const ids = [...descendantIds(value.id, roster)], count = ids.filter(id => isIncluded(settings, id)).length;
            return { ...value, included: isIncluded(settings, value.id), checked: count === ids.length, mixed: count > 0 && count < ids.length };
        }),
        statistics: { ...statistics(roster, histories, assessments, {}, { child: Date.now() + 600000 }, settings),
            ...(legacyStatistics ? { sessionIds: undefined } : {}) },
        family: family.map(value => ({ ...value, depth: value.parentId ? 1 : 0 })),
        ranked, families, choice: ranked[0] || null,
    };
}
const mime = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" };
mime[".mjs"] = "text/javascript";
const server = createServer(async (req, res) => {
    const json = (value, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
    try {
        if (req.url === "/fixture") {
            if (req.method === "GET") return json({ actions, settings: await store.read(),
                suggestionSettings: await suggestionStore.read(), nativeUrl: native.url,
                suggestions: Object.fromEntries([...controllers].map(([id, value]) => [id, value.snapshot()])) });
            let body = ""; for await (const chunk of req) body += chunk;
            const input = JSON.parse(body);
            if (input.choice) choice = input.choice;
            if (input.stale !== undefined) stale = input.stale;
            if (input.workingStatus !== undefined) roster.find(item => item.id === "working").status = input.workingStatus;
            if (input.parentName !== undefined) roster.find(item => item.id === "root").name = input.parentName;
            if (input.workspaceName !== undefined) roster.find(item => item.id === "working").workspaceName = input.workspaceName;
            if (input.legacyStatistics !== undefined) legacyStatistics = input.legacyStatistics;
            if (input.failPrompts !== undefined) failPrompts = input.failPrompts;
            if (input.failModels !== undefined) failModels = input.failModels;
            if (input.updateVersion !== undefined) updateVersion = input.updateVersion;
            if (input.resetUpdateDismissal) dismissedUpdate = null;
            if (input.failUpdateDismiss !== undefined) failUpdateDismiss = input.failUpdateDismiss;
            if (input.failUpdateRead !== undefined) failUpdateRead = input.failUpdateRead;
            if (input.blockConversation !== undefined) blockConversation = input.blockConversation;
            if (input.noCalendar !== undefined) noCalendar = input.noCalendar;
            if (input.outsideHours !== undefined) outsideHours = input.outsideHours;
            if (input.hoursMissing !== undefined) hoursMissing = input.hoursMissing;
            if (input.draftPrompts !== undefined) draftPrompts = input.draftPrompts;
            if (input.readOnly !== undefined) readOnly = input.readOnly;
            if (input.draftUnavailable !== undefined) draftUnavailable = input.draftUnavailable;
            if (input.complete) await controllers.get(input.complete).complete();
            if (input.resetActions) actions.length = 0;
            return json({ ok: true });
        }
        if (req.method === "GET") {
            const file = req.url === "/" ? "index.html" : req.url.slice(1);
            if (!["index.html", "app.js", "conversation.js", "prompts.js", "settings-ui.js", "statistics-ui.js", "focus-read-aloud.js",
                "extensions/read-aloud/answer.mjs", "selection.mjs", "navigation.mjs", "style.css",
                "provider/settings-ui.js", "provider/settings-popover.js", "provider/preferences-schema.js", "provider/settings.css", "provider/update-ui.js"].includes(file)) return json({ error: "Not found" }, 404);
            const body = await readFile(new URL(`../${file}`, import.meta.url));
            const type = mime[file.slice(file.lastIndexOf("."))];
            res.writeHead(200, { "Content-Type": type, "Content-Security-Policy": `${canvasContentSecurityPolicy}; media-src blob:` });
            return res.end(body);
        }
        let body = ""; for await (const chunk of req) body += chunk;
        const { action, input = {} } = JSON.parse(body);
        if (action === "read_aloud_settings") return json(await readAloudSettings.read());
        if (action === "read_aloud_voices") return json({ voices: await previewSpeech.voices() });
        if (action === "read_aloud_audio") return json(await previewSpeech.render(input.voice, input.text));
        if (action === "plugin_update") return json(await updates.status());
        if (action === "dismiss_plugin_update") return json(await updates.dismiss(input.version));
        if (action === "focus_state") return json(await snapshot());
        if (action === "suggestion_models") return json({ models: await models() });
        if (action === "suggestion_settings") {
            if (!Object.keys(input).length) return json(await suggestionStore.read());
            const saved = await suggestionStore.update(input, models);
            await Promise.all([...controllers.values()].map(value => value.syncSettings()));
            return json(saved);
        }
        if (action === "settings") return json(await store.update(input, roster));
        if (action === "draft") {
            if (draftUnavailable) return json({ error: "Draft persistence is unavailable.", code: "draft_storage_unavailable" }, 503);
            if (input.message !== undefined) drafts.set(input.sessionId, input.message);
            return json({ message: drafts.get(input.sessionId) || "" });
        }
        if (action === "conversation") {
            if (blockConversation) return;
            return json({ available: true, canSend: !readOnly, source: noCalendar ? "persisted" : "live", messages: [
                { id: "u1", role: "user", content: "Compare **these options**, without implementation." },
                { id: "m1", role: "assistant",
                content: "## Requested result\n\n**Plan** with `code` and [reference](https://example.com/plan).\n\n- First option\n- Second option\n\n```js\nconst safe = '<script>not executed</script>';\nconsole.log(safe);\n```\n\n<script>throw 'not executed'</script>\n[unsafe](javascript:alert(1))", timestamp: new Date().toISOString() }],
                links: [{ url: "https://example.com/plan", label: "Plan", source: "assistant" }], note: "Synthetic fixture." });
        }
        if (action === "prompts") {
            if (failPrompts) return json({ error: "Synthetic provider unavailable." }, 503);
            const controller = controllers.get(input.sessionId);
            await controller.syncSettings();
            const operation = input.action || "state";
            if (operation === "enabled") controller.setEnabled(input.enabled);
            if (operation === "more") await controller.moreIdeas(input);
            if (operation === "regenerate") await controller.regenerate(input);
            if (operation === "select") {
                if (draftPrompts) {
                    const state = controller.snapshot(), card = state.suggestions.find(value => value.id === input.id);
                    if (!card || input.revision !== state.revision) throw new Error("Stale draft");
                    return json({ sessionId: input.sessionId, providerId, delivery: "draft", prompt: input.prompt ?? card.prompt });
                }
                return json({ ...await controller.select(input), sessionId: input.sessionId, providerId });
            }
            return json({ ...controller.snapshot(), available: true, providerId, delivery: draftPrompts ? "draft" : "native" });
        }
        if (action === "send_message") { actions.push({ action: "composer", ...input }); return json({ delivery: input.sessionId === "root" ? "native" : "relay" }); }
        return json({ error: `Unexpected fixture action ${action}` }, 400);
    } catch (error) { json({ error: error.message, code: error.code }, 400); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/#fixture`, readAloudUrl: readAloud.url, directory }));
async function close() {
    await Promise.all([native.close(), readAloud.close()]);
    for (const controller of controllers.values()) controller.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
}
process.once("SIGINT", () => { void close(); });
process.once("SIGTERM", () => { void close(); });
