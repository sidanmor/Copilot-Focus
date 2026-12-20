import test from "node:test";
import assert from "node:assert/strict";
import { AutoOpenController } from "./auto-open.mjs";

test("auto-opens only after a new reply when enabled, and never reopens after dismissal", async () => {
    let enabled = false;
    const opens = [];
    const controller = new AutoOpenController({
        readSettings: async () => ({ openAutomatically: enabled }),
        openCanvas: async () => { opens.push("opened"); },
    });

    controller.requestStarted(2);
    assert.equal(await controller.onAgentStop(2), false);
    assert.deepEqual(opens, []);

    enabled = true;
    controller.requestStarted(2);
    assert.equal(await controller.onAgentStop(3), true);
    assert.deepEqual(opens, ["opened"]);

    controller.requestStarted(3);
    assert.equal(await controller.onAgentStop(4), false);
    assert.deepEqual(opens, ["opened"]);
});

test("manual opening prevents a later automatic reopen", async () => {
    const opens = [];
    const controller = new AutoOpenController({
        readSettings: async () => ({ openAutomatically: true }),
        openCanvas: async () => { opens.push("opened"); },
    });

    controller.markOpened();
    controller.requestStarted(0);
    assert.equal(await controller.onAgentStop(1), false);
    assert.deepEqual(opens, []);
});
