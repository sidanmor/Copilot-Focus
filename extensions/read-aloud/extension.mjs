import { createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { createAnswerStore, readLatestResponseEvents } from "./answer.mjs";
import { startReadAloudServer } from "./server.mjs";

let runtime;
let initializing;

async function createRuntime(session) {
    const store = createAnswerStore();
    const pending = [];
    let initialized = false;
    function observe(event) {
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
        server = await startReadAloudServer(store);
    } catch (error) {
        unsubscribes.forEach(unsubscribe => unsubscribe?.());
        throw error;
    }
    const value = { sessionId: session.sessionId, store, server };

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

const [declaration] = manifest.canvases;

await joinSession({
    canvases: { definitions: [createCanvas({
        ...declaration,
        open: async ({ sessionId, session }) => {
            if (sessionId !== session.sessionId) {
                throw new Error("Read aloud belongs to a different conversation.");
            }
            const value = await getRuntime(session);
            return { title: declaration.displayName, url: value.server.url };
        },
    })] },
});
