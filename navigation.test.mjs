import test from "node:test";
import assert from "node:assert/strict";
import { focusSession, priorityView, rankedChoices } from "./navigation.mjs";

const first = { sessionId: "first", rootId: "first", evidence: "a" };
const second = { sessionId: "second", rootId: "second", evidence: "b" };
const state = { stale: false, choice: first, ranked: [first, second], family: [{ id: "first" }],
    families: { first: [{ id: "first" }], second: [{ id: "second" }, { id: "child", parentId: "second" }],
        unrelated: [{ id: "unrelated" }] } };

test("priority browsing changes only the displayed choice and family, not the shared recommendation or order", () => {
    const selected = priorityView(state, "second");
    assert.equal(selected.choice, second);
    assert.deepEqual(selected.family.map(item => item.id), ["second", "child"]);
    assert.equal(state.choice, first);
    assert.deepEqual(rankedChoices(selected), [first, second]);
    assert.equal(priorityView(state, "removed"), state);
    assert.deepEqual(rankedChoices({ choice: first }), [first]);
    assert.deepEqual(rankedChoices({ choice: null }), []);
});
test("history and prompts can access ranked families, never unranked, stale or pending shared families", () => {
    assert.equal(focusSession(state, "child").parentId, "second");
    assert.equal(focusSession(state, "first").id, "first");
    assert.equal(focusSession(state, "unrelated"), undefined);
    assert.equal(focusSession({ ...state, ranked: [first] }, "second"), undefined);
    for (const blocked of [{ ...state, stale: true }, { ...state, settingsPending: true }, null]) {
        assert.equal(focusSession(blocked, "first"), undefined);
        assert.equal(focusSession(blocked, "child"), undefined);
    }
});
