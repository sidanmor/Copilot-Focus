import test from "node:test";
import assert from "node:assert/strict";
import { createAnswerStore } from "./answer.mjs";
import { startReadAloudServer } from "./server.mjs";

test("serves protected session state and streams answer changes", async t => {
    const store = createAnswerStore({ id: "initial", text: "Initial answer" });
    const server = await startReadAloudServer(store);
    t.after(() => server.close());
    const url = new URL(server.url);
    const token = url.searchParams.get("token");

    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
    assert.match(await page.text(), /Read aloud/);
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
