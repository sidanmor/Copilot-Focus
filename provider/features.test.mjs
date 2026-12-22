import test from "node:test";
import assert from "node:assert/strict";
import { FeatureController, parseFeatures } from "./features.mjs";

const feature = (n) => ({ title: `Feature ${n}`, pitch: `Does ${n}.`, value: `Helps ${n}.`, prompt: `Build feature ${n}.` });

function fixture(overrides = {}) {
    const sent = [], requests = [];
    let reads = 0, ideas = 0;
    const controller = new FeatureController({
        readProject: async () => { reads++; return { name: "demo", tree: ["README.md"] }; },
        generate: async (project, signal, timeout, options) => {
            requests.push(options);
            return { mission: "Help demo users.", features: Array.from({ length: options.maxFeatures }, () => feature(++ideas)) };
        },
        send: async prompt => { sent.push(prompt); return "message"; },
        readActivity: async () => ({ hasActiveWork: false, abortable: false }),
        ...overrides,
    });
    return { controller, sent, requests, reads: () => reads };
}

test("parseFeatures validates shape and bounds while truncating long missions", () => {
    assert.equal(parseFeatures({ mission: "x".repeat(400), features: [] }).mission.length, 300);
    assert.throws(() => parseFeatures({ mission: "m", features: [{ ...feature(1), title: "" }] }), /short title/);
    assert.throws(() => parseFeatures({ mission: "m", features: [{ ...feature(1), prompt: "x".repeat(1501) }] }), /short title/);
    assert.throws(() => parseFeatures({ mission: "m", features: [feature(1), feature(2), feature(3), feature(4)] }), /zero to three/);
    assert.throws(() => parseFeatures({ mission: "m", features: [], extra: true }), /zero to three/);
});

test("feature ideas generate on demand, append distinct ideas up to six and reuse the project digest", async () => {
    const { controller, requests, reads } = fixture();
    assert.equal(controller.snapshot().canAddMore, false);
    const started = controller.start({ revision: 0 });
    assert.equal(started.status, "reading");
    assert.throws(() => controller.start({ revision: started.revision }), /already being generated/);
    await controller.generation;
    let state = controller.snapshot();
    assert.equal(state.status, "ready");
    assert.equal(state.mission, "Help demo users.");
    assert.equal(state.features.length, 3);
    controller.start({ revision: state.revision, append: true });
    await controller.generation;
    state = controller.snapshot();
    assert.equal(state.features.length, 6);
    assert.deepEqual(requests[1].existingFeatures.map(item => item.title), ["Feature 1", "Feature 2", "Feature 3"]);
    assert.equal(reads(), 1, "More features reuses the digest");
    assert.equal(state.canAddMore, false);
    assert.throws(() => controller.start({ revision: state.revision, append: true }), /fewer than 6/);
    controller.start({ revision: state.revision });
    await controller.generation;
    assert.equal(reads(), 2, "New ideas rereads the project");
    assert.deepEqual(controller.snapshot().features.map(item => item.title), ["Feature 7", "Feature 8", "Feature 9"]);
});

test("feature errors keep existing ideas and sending waits for an idle agent", async () => {
    let active = true;
    const { controller, sent } = fixture({ readActivity: async () => ({ hasActiveWork: active }) });
    controller.start({ revision: 0 });
    await controller.generation;
    const ready = controller.snapshot();
    controller.generate = async () => { throw new Error("model offline"); };
    controller.start({ revision: ready.revision, append: true });
    await controller.generation;
    const failed = controller.snapshot();
    assert.equal(failed.status, "error");
    assert.match(failed.message, /model offline/);
    assert.deepEqual(failed.features, ready.features);
    const input = { id: failed.features[0].id, revision: failed.revision };
    await assert.rejects(controller.select(input), /Wait for the agent to finish/);
    active = false;
    await assert.rejects(controller.select({ ...input, prompt: " " }), /1 to 1500/);
    await controller.select({ ...input, prompt: "Build it my way." });
    assert.deepEqual(sent, ["Build it my way."]);
    await assert.rejects(controller.select(input), /changed/);
    assert.equal(controller.snapshot().features.length, 3, "sending keeps the feature list");
});
