import { createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import { createAnswerStore, readLatestResponseEvents } from "./answer.mjs";
import { AutoOpenController } from "./auto-open.mjs";
import { ReadAloudSettings } from "./preferences.mjs";
import { startReadAloudServer } from "./server.mjs";

const canvasId = "read-aloud";
const instanceId = "read-aloud-panel";
const settings = new ReadAloudSettings();
let runtime;
let initializing;

async function createRuntime(session) {
    const store = createAnswerStore();
    const autoOpen = new AutoOpenController({
        readSettings: () => settings.read(),
        openCanvas: () => session.rpc.canvas.open({ canvasId, instanceId, input: {} }),
    });
    const pending = [];
    let initialized = false;
    function observe(event) {
        if (event.type === "user.message" && !event.agentId && !event.checkpoint &&
            !event.data?.isAutopilotContinuation && !event.data?.source?.startsWith("agent")) {
            autoOpen.requestStarted(store.snapshot().revision);
        }
        if (initialized) store.observe(event);
        else pending.push(event);
    }
    const unsubscribes = ["user.message", "assistant.message"].map(type => session.on(type, observe));
    let server;
    try {
        const events = await readLatestResponseEvents(input => session.rpc.eventLog.read(input));
        const recorded = new Set(events.map(event => event.id).filter(Boolean));
        events.forEach(event => store.observe(event));
        pending.forEach(event => {
            if (!recorded.has(event.id)) store.observe(event);
        });
        pending.length = 0;
        initialized = true;
        server = await startReadAloudServer(store, undefined, settings);
    } catch (error) {
        unsubscribes.forEach(unsubscribe => unsubscribe?.());
        throw error;
    }
    const value = { sessionId: session.sessionId, store, server, autoOpen };

    session.on("session.shutdown", async () => {
        try {
            unsubscribes.forEach(unsubscribe => unsubscribe?.());
            await server.close();
        } catch (error) {
            await session.log(`Read aloud server shutdown: ${error.message}`, { level: "warning" });
        } finally {
            if (runtime === value) runtime = undefined;
            if (runtime === undefined) initializing = undefined;
        }
    });
    return value;
}

async function getRuntime(session) {
    if (runtime) {
        if (runtime.sessionId !== session.sessionId) {
            throw new Error("Read aloud belongs to a different conversation.");
        }
        return runtime;
    }
    if (!initializing) {
        const pending = createRuntime(session);
        initializing = pending;
        try {
            runtime = await pending;
        } catch (error) {
            initializing = undefined;
            throw error;
        }
        if (initializing === pending) initializing = undefined;
        return runtime;
    }
    const value = await initializing;
    if (value.sessionId !== session.sessionId) {
        throw new Error("Read aloud belongs to a different conversation.");
    }
    return value;
}

const canvas = createCanvas({
    id: canvasId,
    displayName: "Read aloud",
    description: "Read the current chat's latest completed answer aloud with synchronized word highlighting, seeking, speed and local or opt-in online voices.",
    open: async ({ sessionId, session }) => {
        if (sessionId !== session.sessionId) {
            throw new Error("Read aloud belongs to a different conversation.");
        }
        const value = await getRuntime(session);
        value.autoOpen.markOpened();
        return { title: "Read aloud", url: value.server.url };
    },
    onClose: async ({ sessionId }) => {
        if (runtime?.sessionId === sessionId) runtime.autoOpen.markOpened();
    },
});

const session = await joinSession({
    canvases: { definitions: [canvas] },
    hooks: { handlers: {
        onAgentStop: async () => {
            const value = await getRuntime(session);
            try {
                await value.autoOpen.onAgentStop(value.store.snapshot().revision);
            } catch (error) {
                await session.log(`Read aloud could not open automatically: ${error.message}`, { level: "warning" });
            }
        },
    } },
});

await getRuntime(session);
