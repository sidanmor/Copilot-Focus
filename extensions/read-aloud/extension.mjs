import { createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { answerFromEvent, createAnswerStore, readLatestAnswer } from "./answer.mjs";
import { startReadAloudServer } from "./server.mjs";

let runtime;
let initializing;

async function createRuntime(session) {
    const answer = await readLatestAnswer(input => session.rpc.eventLog.read(input));
    const store = createAnswerStore(answer);
    const server = await startReadAloudServer(store);
    const value = { sessionId: session.sessionId, store, server };

    session.on("assistant.message", event => {
        const latest = answerFromEvent(event);
        if (latest) store.set(latest);
    });
    session.on("session.shutdown", async () => {
        try {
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
