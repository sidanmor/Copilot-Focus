import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FocusSettings, isIncluded, selectionTree, descendantIds, statistics } from "./settings.mjs";
import { chooseAttention, evidenceFor } from "./attention.mjs";

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "focus-settings-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return new FocusSettings(directory);
}
const sessions = [
    { id: "child", parentId: "root", name: "Child", status: "idle" },
    { id: "root", parentId: null, name: "Root", status: "busy" },
    { id: "other", parentId: null, name: "Other", status: "attention", attentionKind: "input" },
];

test("new sessions default to included, inherit parents and retain their selections when the default changes", async t => {
    const store = await fixture(t);
    let value = await store.reconcile(sessions);
    assert.ok(sessions.every(item => isIncluded(value, item.id)));
    value = await store.update({ action: "include", sessionId: "root", included: false, revision: value.revision }, sessions);
    assert.equal(isIncluded(value, "root"), false);
    assert.equal(isIncluded(value, "child"), false);
    value = await store.update({ action: "include", sessionId: "child", included: true, revision: value.revision }, sessions);
    value = await store.update({ action: "save", defaultIncluded: false, guidance: "Prefer the current project.", revision: value.revision }, sessions);
    const expanded = [...sessions, { id: "new", parentId: null }, { id: "grandchild", parentId: "child" }, { id: "sibling", parentId: "root" }];
    value = await store.reconcile(expanded);
    assert.equal(isIncluded(value, "new"), false);
    assert.equal(isIncluded(value, "grandchild"), true);
    assert.equal(isIncluded(value, "sibling"), false);
    assert.equal(isIncluded(value, "other"), true);
    assert.equal((await new FocusSettings(store.directory).read()).guidance, "Prefer the current project.");
    assert.equal((await store.reconcile(expanded)).revision, value.revision);
});

test("concurrent writers are serialized and a stale writer cannot overwrite another view", async t => {
    const first = await fixture(t);
    const second = new FocusSettings(first.directory);
    const value = await first.reconcile(sessions);
    const attempts = await Promise.allSettled([
        first.update({ action: "scope", statisticsScope: "included", revision: value.revision }, sessions),
        second.update({ action: "include", sessionId: "other", included: false, revision: value.revision }, sessions),
    ]);
    assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1);
    assert.match(attempts.find(item => item.status === "rejected").reason.message, /another view/);
    assert.equal((await first.read()).revision, value.revision + 1);
});

test("invalid settings and unknown sessions cannot change the stored configuration", async t => {
    const store = await fixture(t);
    const value = await store.reconcile(sessions);
    for (const input of [
        { action: "include", sessionId: "missing", included: false },
        { action: "include", sessionId: "root", included: "no" },
        { action: "scope", statisticsScope: "none" },
        { action: "save", defaultIncluded: true, guidance: "x".repeat(2001) },
        { action: "save", defaultIncluded: true, guidance: "", unexpected: true },
    ]) await assert.rejects(store.update({ ...input, revision: value.revision }, sessions));
    assert.deepEqual(await store.read(), value);
    await writeFile(store.path, JSON.stringify({ revision: "broken" }));
    await assert.rejects(store.read(), /invalid/);
});

test("statistics distinguish native states and overlays without inventing reviews or treating exclusions as snoozes", async t => {
    const store = await fixture(t);
    const roster = [...sessions, { id: "unknown", status: "unknown" }];
    let settings = await store.reconcile(roster);
    const history = { sessionId: "child", assistant: "Requested result.", user: "Show me the result." };
    const evidence = evidenceFor(sessions[0], history);
    const estimate = { sessionId: "child", needsAttention: true, confidence: "high", evidence };
    const now = 1000;
    let result = statistics(roster, [history], [estimate], {}, { child: 2000 }, settings, now);
    assert.deepEqual(result.all, { total: 4, working: 1, waiting: 1, review: 1, postponed: 1, idle: 1, unknown: 1 });
    assert.deepEqual(result.sessionIds.all, { working: ["root"], waiting: ["other"], review: ["child"],
        postponed: ["child"], idle: ["child"], unknown: ["unknown"] });
    for (const scope of ["all", "included"]) {
        for (const [key, ids] of Object.entries(result.sessionIds[scope])) assert.equal(ids.length, result[scope][key]);
    }
    assert.equal(statistics(roster, [history], [estimate], { child: evidence }, {}, settings, now).all.review, 0);
    assert.equal(statistics(roster, [{ ...history, assistant: "New result" }], [estimate], {}, {}, settings, now).all.review, 0);
    settings = await store.update({ action: "include", sessionId: "child", included: false, revision: settings.revision }, roster);
    result = statistics(roster, [history], [estimate], {}, { child: 2000 }, settings, now);
    assert.equal(result.all.total, 4);
    assert.equal(result.all.review, 0);
    assert.equal(result.included.total, 3);
    assert.equal(result.included.postponed, 0);
    assert.deepEqual(result.sessionIds.all.review, []);
    assert.deepEqual(result.sessionIds.all.postponed, ["child"]);
    assert.deepEqual(result.sessionIds.included.postponed, []);
    assert.deepEqual(statistics(roster, [history], [estimate], {}, { child: now }, settings, now).sessionIds.all.postponed, []);
});

test("status lists retain overlapping native/waiting states and respect inherited scope exclusions", async t => {
    const store = await fixture(t);
    const roster = sessions.map(item => item.id === "root" ? { ...item, attentionKind: "input" } : item);
    let settings = await store.reconcile(roster);
    settings = await store.update({ action: "include", sessionId: "root", included: false, revision: settings.revision }, roster);
    const result = statistics(roster, [], [], {}, {}, settings);
    assert.deepEqual(result.sessionIds.all.working, ["root"]);
    assert.deepEqual(result.sessionIds.all.waiting, ["root", "other"]);
    assert.deepEqual(result.sessionIds.all.idle, ["child"]);
    assert.deepEqual(result.sessionIds.included.working, []);
    assert.deepEqual(result.sessionIds.included.waiting, ["other"]);
    assert.deepEqual(result.sessionIds.included.idle, []);
});

test("excluded parents remain family context without becoming candidates or adding artificial context-switch cost", () => {
    const result = chooseAttention({ sessions, histories: [], assessments: [],
        calendar: { known: false }, eligibleIds: new Set(["child", "other"]),
        current: { sessionId: "child", rootId: "root" } });
    assert.equal(result.choice.sessionId, "other");
    const waitingChild = sessions.map(item => item.id === "child" ? { ...item, attentionKind: "input" } : item);
    const chosen = chooseAttention({ sessions: waitingChild, histories: [], assessments: [], calendar: { known: false },
        eligibleIds: new Set(["child"]), current: { sessionId: "child", rootId: "root" } }).choice;
    assert.equal(chosen.rootId, "root");
    assert.equal(chosen.switchMinutes, 0);
    assert.equal(chooseAttention({ sessions, histories: [], calendar: { known: false }, eligibleIds: new Set() }).choice, null);
});

test("selection trees handle out-of-order children, missing ancestors and cycles", () => {
    assert.deepEqual(selectionTree(sessions).map(item => [item.id, item.depth]), [["root", 0], ["child", 1], ["other", 0]]);
    const cycle = [{ id: "a", parentId: "b" }, { id: "b", parentId: "a" }, { id: "orphan", parentId: "missing" }];
    assert.equal(selectionTree(cycle).length, 3);
    assert.deepEqual([...descendantIds("a", cycle)].sort(), ["a", "b"]);
});
