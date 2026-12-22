import { joinSession, createCanvas } from "@microsoft/copilot-sdk/extension";
import { SuggestionController, readConversationEvents } from "./suggestions.mjs";
import { generateFeatures, generateSuggestions } from "./generate.mjs";
import { startSuggestionServer } from "./server.mjs";
import { SuggestionSettings } from "./preferences.mjs";
import { PluginUpdates } from "./updates.mjs";
import { FeatureController } from "./features.mjs";
import { readProjectDigest } from "./project.mjs";

const canvasId = "next-prompt-suggestions";
const instanceId = "next-prompts-panel";
let controller;
let features;
let provider;
let autoOpen = true;
let opened = false;
const settings = new SuggestionSettings();
const updates = new PluginUpdates();
let settingsTimer;

async function openPanel(session) {
    await session.rpc.canvas.open({ canvasId, instanceId, input: {} });
}

function initializeController(session) {
    if (controller) {
        if (controller.sessionId !== session.sessionId) throw new Error("This provider belongs to a different conversation.");
        return;
    }
    controller = new SuggestionController({
        sessionId: session.sessionId,
        readContext: (signal, options) => readConversationEvents(
            (input) => session.rpc.eventLog.read(input), signal, options),
        readActivity: async () => {
            const [activity, mode] = await Promise.all([session.rpc.metadata.activity(), session.rpc.mode.get()]);
            return { ...activity, mode };
        },
        generate: generateSuggestions,
        readSettings: () => settings.read(),
        send: (prompt) => session.send({ prompt }),
        notify: (message) => session.log(message, { level: "warning" }),
        onReady: async () => {
            if (autoOpen && !opened) {
                opened = true;
                await openPanel(session);
            }
        },
    });
    features = new FeatureController({
        readProject: async (signal) => {
            const snapshot = await session.rpc.metadata.snapshot();
            if (snapshot.isRemote) throw new Error("Feature ideas need a local project folder.");
            let root = snapshot.workingDirectory;
            try { root = (await session.rpc.metadata.getWorkingDirectoryContext({ cwd: root })).gitRoot || root; }
            catch { /* Not a Git repository or Git is unavailable: use the working directory. */ }
            return readProjectDigest(root, { signal });
        },
        generate: generateFeatures,
        readSettings: () => settings.read(),
        readActivity: () => session.rpc.metadata.activity(),
        send: (prompt) => session.send({ prompt }),
        notify: (message) => session.log(message, { level: "warning" }),
    });
    // Both canvases use this provider, including retained panels reopened during join.
    provider = startSuggestionServer({ controller, features, advertise: true, settings, updates });
    updates.start(message => session.log(message, { level: "warning" }));
    settingsTimer = setInterval(() => {
        void controller.syncSettings().catch(error =>
            session.log(`Suggestion settings unavailable: ${error.message}`, { level: "error" }));
    }, 1000);
    settingsTimer.unref();
}

const canvas = createCanvas({
    id: canvasId,
    displayName: "Next prompt suggestions",
    description: "Contextual follow-up prompts for this conversation, with user-operated click-to-send cards.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    actions: [{
        name: "status",
        description: "Read suggestion state without submitting a prompt.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: async () => { await controller.syncSettings(); return controller.snapshot(); },
    }],
    open: async ({ sessionId, session }) => {
        if (sessionId !== session.sessionId) throw new Error("This panel belongs to a different conversation.");
        initializeController(session);
        opened = true;
        return { url: (await provider).url, title: "Next prompt suggestions" };
    },
    onClose: async ({ instanceId: panelId }) => {
        autoOpen = false;
    },
});

const session = await joinSession({
    canvases: { definitions: [canvas] },
    hooks: { handlers: {
        onUserPromptSubmitted: () => { controller?.invalidate(); },
        onAgentStop: () => {
            void controller?.markNaturalStop().catch((error) =>
                session.log(`Next prompt suggestions: ${error.message}`, { level: "error" }));
        },
    } },
    interaction: { commands: [{
        name: "next-prompts",
        description: "Next prompt suggestions: open, on, off, or status.",
        handler: async ({ args }) => {
            const action = args.trim().toLowerCase() || "open";
            if (action === "open") return openPanel(session);
            await controller.syncSettings();
            if (action === "on" || action === "off") controller.setEnabled(action === "on");
            else if (action !== "status") {
                await session.log("Usage: /next-prompts open|on|off|status");
                return;
            }
            const state = controller.snapshot();
            await session.log(`Next prompt suggestions ${state.enabled ? "on" : "off"}. ${state.message}`);
        },
    }] },
    tools: { definitions: [{
        name: "next_prompt_suggestions_status",
        description: "Read automatic next-prompt suggestion status. Does not generate or submit prompts.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        handler: async () => {
            await controller.syncSettings();
            return { textResultForLlm: JSON.stringify(controller.snapshot()), resultType: "success" };
        },
    }] },
});

// Keep the session-local provider available even when both views are closed.
initializeController(session);
for (const type of ["user.message", "assistant.turn_start", "assistant.message", "session.idle",
    "session.autopilot_stopped", "session.error"]) {
    session.on(type, (event) => {
        void controller.observe(event).catch((error) =>
            session.log(`Next prompt suggestions: ${error.message}`, { level: "error" }));
    });
}
session.on("session.shutdown", () => {
    updates.stop();
    clearInterval(settingsTimer);
    controller.dispose();
    features?.dispose();
    void provider.then(value => value.close()).catch(error =>
        session.log(`Next prompt provider shutdown: ${error.message}`, { level: "warning" }));
});
await provider;
// Recover only recorded completed exchanges, without blocking extension registration on inference.
void controller.recover().catch((error) =>
    session.log(`Next prompt suggestions recovery: ${error.message}`, { level: "error" }));
