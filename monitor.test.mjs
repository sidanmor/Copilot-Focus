import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { FocusMonitor } from "./monitor.mjs";
import { evidenceFor } from "./attention.mjs";
import { FocusError } from "./model.mjs";
import { createAttentionHistoryReader } from "./history.mjs";

const root = await mkdtemp(join(tmpdir(), "focus-monitor-tests-"));
let monitors;
let port;
test.beforeEach(async () => {
    process.env.COPILOT_HOME = await mkdtemp(join(root, "case-"));
    const reservation = createServer();
    await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
    port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    monitors = [];
});
test.afterEach(async () => { await Promise.all(monitors.map(monitor => monitor.stop())); });
test.after(() => rm(root, { recursive: true, force: true }));
function fixture(assess, canMonitor = async () => true) {
    let items = [{ id: "one", name: "One", status: "idle", parentId: null }];
    let rows = [{ sessionId: "one", turn: 1, user: "Show me the result.", assistant: "Here is the result you asked to review.", timestamp: new Date().toISOString() }];
    let failCalendar = false;
    const calls = [];
    const monitor = new FocusMonitor({
        canMonitor,
        ownerId: "owner", hub: { snapshot: async () => ({ sessions: items.map(item => ({ ...item })) }) },
        tool: async (name, args) => {
            calls.push([name, args]);
            if (name === "session_store_sql") return rows;
            if (name === "calendar-GetUserDateAndTimeZoneSettings") return { workingHours: {
                daysOfWeek: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"],
                startTime: "00:00:00", endTime: "23:59:59", timeZone: { name: "UTC" },
            } };
            if (name === "calendar-ListCalendarView") {
                if (failCalendar) throw new Error("Calendar denied");
                return { value: [] };
            }
            if (name === "get_session") return {};
            throw new Error(`Unexpected tool: ${name}`);
        },
        assess: assess || (async ({ sessions }) => ({ assessments: sessions.map(item => ({
            sessionId: item.id, needsAttention: true, priority: 3, actionMinutes: 1,
            effort: "low", confidence: "high", reason: "Requested review is ready.", nextAction: "Read the result.",
        })) })),
    });
    monitor.readHistory = createAttentionHistoryReader((...args) => monitor.tool(...args));
    monitor.port = port;
    monitors.push(monitor);
    return { monitor, calls, setItems: value => { items = value; }, setRows: value => { rows = value; }, failCalendar: () => { failCalendar = true; monitor.lastCalendar = 0; } };
}
async function settled(monitor) {
    await Promise.all([...monitor.sources.values()]);
    if (monitor.analysis) await monitor.analysis;
    await monitor.publishQueue;
    await monitor.historyCacheWrite;
}
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};
test("monitor assesses evidence, persists exact reviewed acknowledgments and exposes calendar failures", async () => {
    const { monitor, failCalendar, calls } = fixture();
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    let state = await monitor.readState();
    assert.equal(state.choice.sessionId, "one");
    assert.equal(state.choice.source, "AI estimate");
    assert.equal(state.calendar.known, true);
    assert.equal(state.canEditSettings, true);
    await monitor.feedback({ sessionId: "one", evidence: state.choice.evidence, action: "reviewed" });
    state = await monitor.readState();
    assert.equal(state.choice, null);
    failCalendar();
    await monitor.refresh();
    await settled(monitor);
    state = await monitor.readState();
    assert.equal(state.calendar.known, false);
    assert.match(state.errors.calendar, /denied/);
    assert.equal(calls.filter(([name]) => name === "calendar-ListCalendarView").length, 2);
    await monitor.stop();
});
test("ranked candidates publish their families and exact-evidence feedback works for a browsed secondary session", async () => {
    const { monitor, setItems, setRows } = fixture();
    setItems([{ id: "one", name: "One", status: "idle", parentId: null },
        { id: "two", name: "Two", status: "idle", parentId: null },
        { id: "child", name: "Child", status: "busy", parentId: "two" }]);
    setRows(["one", "two"].map(sessionId => ({ sessionId, turn: 1, user: "Show my result.", assistant: "Here is the result.",
        timestamp: new Date().toISOString() })));
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.deepEqual(state.ranked.map(item => item.sessionId), ["one", "two"]);
    assert.deepEqual(state.families.two.map(item => item.id), ["two", "child"]);
    const secondary = state.ranked[1];
    await monitor.feedback({ sessionId: secondary.sessionId, evidence: secondary.evidence, action: "reviewed" });
    assert.deepEqual((await monitor.readState()).ranked.map(item => item.sessionId), ["one"]);
    await assert.rejects(monitor.feedback({ sessionId: secondary.sessionId, evidence: secondary.evidence, action: "reviewed" }), /changed/);
});
test("new waiting evidence is visible immediately and delayed AI cannot revive stale work", async () => {
    let finish;
    const { monitor, setItems, setRows } = fixture(() => new Promise(resolve => { finish = resolve; }));
    await monitor.acquire();
    await monitor.refresh();
    assert.equal((await monitor.readState()).phase, "analyzing");
    const waiting = { id: "one", name: "One", status: "attention", attentionKind: "input", question: "Approve option A?", parentId: null };
    setItems([waiting]);
    setRows([]);
    await monitor.refresh();
    assert.equal((await monitor.readState()).choice.explicit, true);
    finish({ assessments: [{ sessionId: "one", needsAttention: true, priority: 5, actionMinutes: .25, effort: "low", confidence: "high", reason: "Old evidence", nextAction: "Old action" }] });
    await monitor.analysis;
    const state = await monitor.readState();
    assert.equal(state.choice.source, "Live waiting state");
    assert.notEqual(state.choice.reason, "Old evidence");
    await assert.rejects(monitor.feedback({ sessionId: "one", evidence: "old", action: "reviewed" }), /changed/);
    await assert.rejects(monitor.feedback({ sessionId: "one", evidence: evidenceFor(waiting), action: "reviewed" }), /live waiting request/);
    await monitor.stop();
});
test("one live monitor owns the lock and a follower takes over after release", async () => {
    const first = fixture().monitor, second = fixture().monitor;
    try {
        assert.equal(await first.acquire(), true);
        assert.equal(await second.acquire(), false);
        await first.stop();
        assert.equal(await second.acquire(), true);
    } finally { await second.stop(); }
});
test("an updated follower promptly takes over when an older monitor reloads", { timeout: 3000 }, async () => {
    const previous = fixture().monitor, next = fixture().monitor;
    await previous.acquire();
    await previous.refresh();
    await settled(previous);
    const oldState = JSON.parse(await readFile(previous.statePath, "utf8"));
    delete oldState.monitorVersion;
    await writeFile(previous.statePath, JSON.stringify(oldState));
    next.start();
    for (let attempt = 0; !next.upgradePending && attempt < 50; attempt++) await wait(10);
    assert.equal(next.upgradePending, true);
    const started = performance.now();
    await previous.stop();
    for (let attempt = 0; !next.lock && attempt < 100; attempt++) await wait(10);
    assert.ok(next.lock, "An updated follower should acquire the released lock without a fifteen-second pause.");
    assert.ok(performance.now() - started < 1500);
    await next.refresh();
    assert.equal((await next.readState()).monitorVersion, 5);
});
test("an unrelated service on the lock port is reported rather than mistaken for a healthy monitor", async () => {
    const monitor = fixture().monitor;
    const other = createServer(socket => socket.end("not-focus\n"));
    await new Promise(resolve => other.listen(monitor.port, "127.0.0.1", resolve));
    try { await assert.rejects(monitor.acquire(), /another service/); }
    finally { await new Promise(resolve => other.close(resolve)); await monitor.stop(); }
});
test("a canvas-only runtime cannot claim monitoring and follows another runtime's fresh state", async () => {
    const standalone = fixture(undefined, async () => false).monitor;
    const desktop = fixture().monitor;
    standalone.ownerId = "standalone";
    desktop.ownerId = "desktop";
    standalone.hub.snapshot = async () => { assert.fail("A canvas-only runtime must not execute desktop reads."); };
    try {
        await standalone.loop();
        assert.equal(standalone.lock, null);
        assert.equal(await desktop.acquire(), true);
        await desktop.refresh();
        await settled(desktop);
        const state = await standalone.readState();
        assert.equal(state.ownerSessionId, "desktop");
        assert.equal(state.hostSessionId, "standalone");
        assert.equal(state.stale, false);
        assert.equal(state.phase, "ready");
        assert.equal(state.errors.monitor, undefined);
        assert.equal(state.sourceUpdatedAt, desktop.sourceUpdatedAt);
    } finally { await standalone.stop(); await desktop.stop(); }
});
test("without any app-connected monitor a standalone canvas cannot present a current recommendation", async () => {
    const { monitor, calls } = fixture(async () => { assert.fail("There is no live evidence to assess."); }, async () => false);
    monitor.hub.snapshot = async () => { assert.fail("Desktop controls are unavailable."); };
    await monitor.loop();
    const state = await monitor.readState();
    assert.equal(monitor.lock, null);
    assert.equal(state.phase, "waiting_for_app");
    assert.equal(state.stale, true);
    assert.equal(state.monitoredCount, 0);
    assert.equal(state.choice, null);
    assert.deepEqual(state.family, []);
    assert.deepEqual(calls, []);
});
test("the monitor publishes one current recommendation with its complete nested family", async () => {
    const { monitor, setItems, setRows } = fixture();
    setItems([
        { id: "root", name: "Root", status: "idle", parentId: null, workspaceName: "demo/tools" },
        { id: "child", name: "Child", status: "attention", attentionKind: "input", question: "Choose option A?", parentId: "root", workspaceName: "Plan notes" },
        { id: "grandchild", name: "Grandchild", status: "idle", parentId: "child" },
        { id: "sibling", name: "Sibling", status: "busy", parentId: "root" },
        { id: "unrelated", name: "Unrelated", status: "idle", parentId: null },
    ]);
    setRows([]);
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.equal(state.stale, false);
    assert.equal(state.monitoredCount, 5);
    assert.equal(state.roster.find(item => item.id === "root").workspaceName, "demo/tools");
    assert.equal(state.roster.find(item => item.id === "child").workspaceName, "Plan notes");
    assert.equal(state.roster.find(item => item.id === "unrelated").workspaceName, undefined);
    assert.equal(state.choice.sessionId, "child");
    assert.equal(state.choice.explicit, true);
    assert.equal(state.choice.rootId, "root");
    assert.deepEqual(state.family.map(item => [item.id, item.depth]), [
        ["root", 0], ["child", 1], ["grandchild", 2], ["sibling", 1],
    ]);
});
test("losing desktop access releases leadership and fences a late AI result from the next owner", async () => {
    let capable = true;
    const started = deferred(), result = deferred();
    const previous = fixture(() => { started.resolve(); return result.promise; }, async () => capable).monitor;
    const { monitor: next, setRows } = fixture();
    const lateResult = { assessments: [{ sessionId: "one", needsAttention: true, priority: 5, actionMinutes: 1,
        effort: "high", confidence: "high", reason: "Late result from the former leader.", nextAction: "Do not publish." }] };
    let oldAnalysis;
    try {
        await previous.acquire();
        await previous.refresh();
        await started.promise;
        oldAnalysis = previous.analysis;
        // A handover observes the same exchange, not a new fixture timestamp requiring another assessment.
        setRows(previous.histories);
        const oldLease = previous.lease;
        capable = false;
        await previous.loop();
        assert.equal(previous.lock, null);
        assert.equal((await previous.readState()).phase, "waiting_for_app");
        assert.equal(await next.acquire(), true);
        await next.refresh();
        await settled(next);
        const before = await next.readState();
        result.resolve(lateResult);
        await oldAnalysis;
        await previous.publish(oldLease);
        assert.deepEqual(await next.readState(), before);
        // Distinct instances may join the same session; lease identity, not session ID, determines the writer.
        const follower = await previous.readState();
        assert.equal(follower.stale, false);
        assert.equal(follower.phase, "ready");
        assert.equal(follower.errors.monitor, undefined);
    } finally {
        const pending = [oldAnalysis, previous.analysis, next.analysis, ...previous.sources.values(), ...next.sources.values()];
        await previous.stop();
        await next.stop();
        result.resolve(lateResult);
        await Promise.all(pending);
    }
});
test("tools disappearing during a read pause freshness, release leadership and recover", async () => {
    const { monitor } = fixture();
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const before = await monitor.readState();
    const original = monitor.hub.snapshot;
    monitor.hub.snapshot = async () => { throw new FocusError("app_tools_unavailable", "Desktop controls disconnected."); };
    await monitor.loop();
    assert.equal(monitor.lock, null);
    const paused = await monitor.readState();
    assert.equal(paused.phase, "waiting_for_app");
    assert.equal(paused.stale, true);
    assert.equal(paused.sourceUpdatedAt, before.sourceUpdatedAt);
    assert.deepEqual(paused.choice, before.choice);
    monitor.hub.snapshot = original;
    await monitor.acquire();
    await monitor.refresh();
    const recovered = await monitor.readState();
    assert.equal(recovered.phase, "ready");
    assert.equal(recovered.stale, false);
    await monitor.stop();
});
test("live requests and subsequent polls do not wait for blocked history, calendar or detail reads", { timeout: 1500 }, async () => {
    const { monitor, setItems } = fixture(async () => { assert.fail("Unloaded history must not be sent to AI."); });
    monitor.tool = () => new Promise(() => {});
    setItems([{ id: "one", name: "One", status: "attention", attentionKind: "input", parentId: null }]);
    await monitor.acquire();
    const started = performance.now();
    await monitor.refresh();
    let state = await monitor.readState();
    assert.equal(state.choice.sessionId, "one");
    assert.equal(state.choice.source, "Live waiting state");
    assert.equal(state.calendar.known, false);
    assert.equal(monitor.sources.size, 4);
    setItems([{ id: "two", name: "Two", status: "attention", attentionKind: "input", question: "Choose A?", parentId: null }]);
    await monitor.refresh();
    state = await monitor.readState();
    assert.equal(state.choice.sessionId, "two");
    assert.equal(state.monitoredCount, 1);
    assert.equal(state.stale, false);
    assert.ok(performance.now() - started < 500, "Both live publications must complete within 500ms while sources remain blocked.");
});
test("AI assesses only changed readable work and preserves the other sessions' valid assessments", async () => {
    const batches = [];
    const { monitor, setItems, setRows } = fixture(async ({ sessions }) => {
        batches.push(sessions.map(item => item.id));
        return { assessments: sessions.map(item => ({
            sessionId: item.id, needsAttention: true, priority: 3, actionMinutes: 1,
            effort: "low", confidence: "high", reason: "Requested result is ready.", nextAction: "Review the result.",
        })) };
    });

    const items = ["one", "two", "blank", "working"].map(id => ({ id, name: id, status: id === "working" ? "busy" : "idle", parentId: null }));
    const rows = ["one", "two", "working"].map(sessionId => ({ sessionId, turn: 1, user: "Implement this.", assistant: "Here is the requested implementation.", timestamp: new Date().toISOString() }));
    setItems(items);
    setRows(rows);
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    assert.deepEqual(batches, [["one", "two"]]);
    const other = monitor.assessments.find(item => item.sessionId === "two");
    setRows(rows.map(row => row.sessionId === "one" ? { ...row, turn: 2, assistant: "Updated implementation for review." } : row));
    monitor.lastHistory = 0;
    monitor.lastAssessment = 0;
    await monitor.refresh();
    await settled(monitor);
    assert.deepEqual(batches, [["one", "two"], ["one"]]);
    assert.deepEqual(monitor.assessments.find(item => item.sessionId === "two"), other);
    await monitor.refresh();
    await settled(monitor);
    assert.equal(batches.length, 2);
    assert.equal((await monitor.readState()).monitoredCount, 4);
});
test("brief history failures retain verified unchanged work, but changed evidence, expiry and denial never revive it", async () => {
    const { monitor, setItems } = fixture();
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const chosen = (await monitor.readState()).choice;
    monitor.readHistory = async () => { throw new Error("Temporary history read failed"); };
    monitor.lastHistory = 0;
    await monitor.refresh();
    await settled(monitor);
    let state = await monitor.readState();
    assert.equal(state.choice.evidence, chosen.evidence);
    assert.match(state.errors.history, /Temporary/);
    setItems([{ id: "one", name: "One", status: "idle", parentId: null, updatedAt: new Date().toISOString() }]);
    await monitor.refresh();
    assert.equal((await monitor.readState()).choice, null, "A fresh request or status change cannot reuse an old recommendation.");
    setItems([{ id: "one", name: "One", status: "idle", parentId: null }]);
    monitor.historyCheckedAt = Date.now() - 60001;
    await monitor.publish();
    assert.equal((await monitor.readState()).choice, null, "Read failures cannot keep old evidence current indefinitely.");
    monitor.historyCheckedAt = Date.now();
    monitor.readHistory = async () => { throw new FocusError("tool_access_denied", "History access denied"); };
    monitor.lastHistory = 0;
    await monitor.refresh();
    await settled(monitor);
    state = await monitor.readState();
    assert.equal(state.choice, null);
    assert.equal(state.historyCount, 0);
    const cache = JSON.parse(await readFile(join(monitor.directory, "attention-history.json"), "utf8"));
    assert.deepEqual(cache.rows, [], "Revoked access also clears reusable stored evidence.");
});
test("a fresh roster validates warm evidence and restores a ranked session within 500ms while sources remain blocked", async () => {
    const first = fixture().monitor;
    await first.acquire();
    await first.refresh();
    await settled(first);
    const chosen = (await first.readState()).choice;
    await first.stop();
    const { monitor, setItems } = fixture(() => { assert.fail("Unchanged verified work must not wait for another model call."); });
    monitor.readHistory = () => new Promise(() => {});
    await monitor.acquire();
    const started = performance.now();
    await monitor.refresh();
    let state = await monitor.readState();
    assert.equal(state.choice.evidence, chosen.evidence);
    assert.ok(performance.now() - started < 500);
    assert.equal(state.stale, false);
    setItems([{ id: "one", name: "One", status: "busy", parentId: null }]);
    await monitor.refresh();
    state = await monitor.readState();
    assert.equal(state.choice, null, "The warm cache is never shown before validating current live status.");
});
test("a changed session cannot discard another session's valid result from the same in-flight batch", async () => {
    const started = deferred(), result = deferred();
    const { monitor, setItems, setRows } = fixture(() => { started.resolve(); return result.promise; });
    setItems(["one", "two"].map(id => ({ id, name: id, status: "idle", parentId: null })));
    const rows = ["one", "two"].map(sessionId => ({ sessionId, turn: 1, user: "Show the requested result.", assistant: "The result is ready.", timestamp: new Date().toISOString() }));
    setRows(rows);
    const batchResult = { assessments: ["one", "two"].map(sessionId => ({
        sessionId, needsAttention: true, priority: 3, actionMinutes: 1,
        effort: "low", confidence: "high", reason: "Requested review is ready.", nextAction: "Review the result.",
    })) };
    let first;
    try {
        await monitor.acquire();
        await monitor.refresh();
        await started.promise;
        first = monitor.analysis;
        await Promise.all([...monitor.sources.values()]);
        setRows(rows.map(row => row.sessionId === "one" ? { ...row, turn: 2, assistant: "" } : row));
        monitor.lastHistory = 0;
        await monitor.refresh();
        await Promise.all([...monitor.sources.values()]);
        result.resolve(batchResult);
        await first;
        const state = await monitor.readState();
        assert.equal(state.choice.sessionId, "two");
        assert.deepEqual(monitor.assessments.map(item => item.sessionId), ["two"]);
    } finally {
        const pending = [first, monitor.analysis, ...monitor.sources.values()];
        await monitor.stop();
        result.resolve(batchResult);
        await Promise.all(pending);
    }
});
test("missing replies and genuine no-action results remain distinct without invented tasks", async () => {
    let calls = 0;
    const { monitor, setRows } = fixture(async ({ sessions }) => {
        calls++;
        return { assessments: sessions.map(item => ({
            sessionId: item.id, needsAttention: false, priority: 1, actionMinutes: .25,
            effort: "low", confidence: "high", reason: "Only a push confirmation.", nextAction: "No action needed.",
        })) };
    });
    setRows([]);
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    let state = await monitor.readState();
    assert.equal(state.choice, null);
    assert.equal(state.missingReplyCount, 1);
    assert.equal(calls, 0);
    setRows([{ sessionId: "one", turn: 1, user: "Push it.", assistant: "Pushed.", timestamp: new Date().toISOString() }]);
    monitor.lastHistory = 0;
    await monitor.refresh();
    await settled(monitor);
    state = await monitor.readState();
    assert.equal(state.choice, null);
    assert.equal(state.missingReplyCount, 0);
    assert.equal(state.ai.pendingCount, 0);
    assert.equal(state.phase, "ready");
    assert.equal(calls, 1);
});
test("large rosters produce bounded incremental batches without hiding the already ranked family", async () => {
    const batches = [];
    const { monitor, setItems, setRows } = fixture(async ({ sessions }) => {
        batches.push(sessions.map(item => item.id));
        return { assessments: sessions.map(item => ({
            sessionId: item.id, needsAttention: true, priority: 3, actionMinutes: 1,
            effort: "low", confidence: "high", reason: "Requested deliverable is ready.", nextAction: "Review the deliverable.",
        })) };
    });
    setItems(Array.from({ length: 7 }, (_, index) => ({ id: `s${index}`, name: `S${index}`, status: "idle", parentId: null })));
    setRows(Array.from({ length: 7 }, (_, index) => ({ sessionId: `s${index}`, turn: 1, user: "Prepare this for review.", assistant: "Here is the requested result.", timestamp: new Date().toISOString() })));
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    let state = await monitor.readState();
    assert.equal(batches[0].length, 6);
    assert.equal(state.monitoredCount, 7);
    assert.equal(state.ai.pendingCount, 1);
    assert.ok(state.choice);
    assert.equal(state.family.length, 1);
    clearTimeout(monitor.analysisTimer);
    monitor.analysisTimer = null;
    monitor.lastAssessment = 0;
    monitor.startAnalysis(monitor.lease);
    await settled(monitor);
    state = await monitor.readState();
    assert.equal(batches[1].length, 1);
    assert.equal(state.ai.pendingCount, 0);
    assert.equal(state.candidateCount, 7);
});
test("an AI failure backs off instead of reviving outdated work or retrying each poll", async () => {
    const { monitor, setRows } = fixture();
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const chosen = (await monitor.readState()).choice;
    let attempts = 0;
    monitor.assess = async () => { attempts++; throw new Error("Model unavailable"); };
    setRows([{ sessionId: "one", turn: 2, user: "Review the revision.", assistant: "Updated result.", timestamp: new Date().toISOString() }]);
    monitor.lastHistory = 0;
    monitor.lastAssessment = 0;
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.equal(state.choice, null);
    assert.match(state.errors.ai, /Model unavailable/);
    assert.equal(state.ai.pendingCount, 1);
    await monitor.refresh();
    await settled(monitor);
    assert.equal(attempts, 1);
    assert.notEqual(chosen.evidence, evidenceFor(monitor.sessions[0], monitor.histories[0]));
});

test("inclusion gates both history queries and AI while preserving excluded ancestors as family context", async () => {
    const contexts = [];
    const { monitor, calls, setItems, setRows } = fixture(async context => {
        contexts.push(context);
        return { assessments: context.sessions.map(item => ({
            sessionId: item.id, needsAttention: true, priority: 4, actionMinutes: 1,
            effort: "low", confidence: "high", reason: "Requested result is ready.", nextAction: "Review the result.",
        })) };
    });
    const items = [{ id: "one", name: "Excluded parent", status: "idle", parentId: null },
        { id: "child", name: "Included child", status: "idle", parentId: "one" }];
    setItems(items);
    setRows(items.map(item => ({ sessionId: item.id, turn: 1, user: "Prepare the result.", assistant: "Here is the requested result.", timestamp: new Date().toISOString() })));
    let settings = await monitor.settingsStore.reconcile(items);
    settings = await monitor.settingsStore.update({ action: "include", sessionId: "one", included: false, revision: settings.revision }, items);
    settings = await monitor.settingsStore.update({ action: "include", sessionId: "child", included: true, revision: settings.revision }, items);
    await monitor.settingsStore.update({ action: "save", defaultIncluded: true, guidance: "Prefer the current project.", revision: settings.revision }, items);
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.deepEqual(contexts[0].sessions.map(item => item.id), ["child"]);
    assert.equal(contexts[0].selectionGuidance, "Prefer the current project.");
    assert.match(calls.find(([name]) => name === "session_store_sql")[1].query, /'child'/);
    assert.doesNotMatch(calls.find(([name]) => name === "session_store_sql")[1].query, /'one'/);
    assert.equal(state.choice.sessionId, "child");
    assert.equal(state.choice.rootId, "one");
    assert.equal(state.family.length, 2);
    assert.equal(state.statistics.all.total, 2);
    assert.equal(state.statistics.included.total, 1);
    assert.equal(state.roster.find(item => item.id === "one").mixed, true);
    assert.equal(state.roster.find(item => item.id === "one").included, false);
});

test("guidance changes fence in-flight estimates and hide old recommendations until settings are applied", async () => {
    let finish;
    const { monitor } = fixture(() => new Promise(resolve => { finish = resolve; }));
    await monitor.acquire();
    await monitor.refresh();
    await Promise.all([...monitor.sources.values()]);
    const analysis = monitor.analysis;
    const before = await monitor.readState();
    await monitor.settingsStore.update({ action: "save", defaultIncluded: true,
        guidance: "Prefer careful review.", revision: before.settings.revision }, monitor.sessions);
    finish({ assessments: [{ sessionId: "one", needsAttention: true, priority: 5, actionMinutes: 1,
        effort: "low", confidence: "high", reason: "Obsolete ranking preferences.", nextAction: "Old action." }] });
    await analysis;
    assert.equal(monitor.assessments.length, 0);
    const pending = await monitor.readState();
    assert.equal(pending.settingsPending, true);
    assert.equal(pending.choice, null);
    monitor.assess = async ({ sessions, selectionGuidance }) => {
        assert.equal(selectionGuidance, "Prefer careful review.");
        return { assessments: sessions.map(item => ({ sessionId: item.id, needsAttention: false, priority: 1,
            actionMinutes: 1, effort: "low", confidence: "high", reason: "No further action.", nextAction: "No action needed." })) };
    };
    clearTimeout(monitor.analysisTimer);
    monitor.analysisTimer = null;
    monitor.lastAssessment = 0;
    await monitor.refresh();
    await settled(monitor);
    assert.equal((await monitor.readState()).settingsPending, undefined);
    assert.equal((await monitor.readState()).choice, null);
    assert.equal(monitor.assessments[0].needsAttention, false);
});

test("excluding every session removes candidates and makes no further Focus AI calls", async () => {
    const { monitor } = fixture();
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const before = await monitor.readState();
    await monitor.updateSettings({ action: "include", sessionId: "one", included: false, revision: before.settings.revision });
    monitor.assess = async () => assert.fail("Excluded sessions must not be sent to AI.");
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.equal(state.choice, null);
    assert.equal(state.ai.pendingCount, 0);
    assert.equal(state.statistics.included.total, 0);
});

test("an older monitor cannot present recommendations that ignore the new selection settings", async () => {
    const { monitor } = fixture();
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const previous = JSON.parse(await readFile(monitor.statePath, "utf8"));
    previous.monitorVersion = 2;
    delete previous.settings;
    await writeFile(monitor.statePath, JSON.stringify(previous));
    const state = await monitor.readState();
    assert.equal(state.settingsPending, true);
    assert.equal(state.choice, null);
    assert.deepEqual(state.family, []);
    assert.match(state.errors.settings, /restart Copilot/);
    await assert.rejects(monitor.updateSettings({ action: "scope", statisticsScope: "included", revision: state.settings.revision }),
        /updated monitor/);
});

test("missing calendar and indexed-history tools still produce an AI-ranked saved-reply recommendation and full family", async () => {
    const contexts = [];
    const { monitor, setItems } = fixture(async context => {
        contexts.push(context);
        assert.equal(context.calendar.known, false);
        return { assessments: context.sessions.map(item => ({
            sessionId: item.id, needsAttention: true, priority: 4, actionMinutes: 45,
            effort: "medium", confidence: "high", reason: "The requested deliverable needs review.", nextAction: "Review the implementation.",
        })) };
    });
    setItems([{ id: "parent", name: "Parent", status: "busy", parentId: null },
        { id: "child", name: "Child", status: "idle", parentId: "parent" }]);
    const tool = async name => {
        if (name === "session_store_sql") throw new FocusError("history_unavailable", "History tool not registered");
        if (name === "calendar-ListCalendarView") throw new FocusError("calendar_unavailable", "Calendar tool not registered");
        throw new Error(`Unexpected tool: ${name}`);
    };
    monitor.tool = tool;
    monitor.readHistory = createAttentionHistoryReader(tool, async ids => ({
        rows: ids.filter(id => id === "child").map(sessionId => ({ sessionId, turn: "u1",
            user: "Implement the feature.", assistant: "Here is the requested implementation.", timestamp: new Date().toISOString(), source: "persisted" })),
        source: "persisted", failures: [{ sessionId: "parent", message: "No local journal" }],
    }));
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.equal(state.rankingMode, "no_calendar");
    assert.equal(state.calendar.known, false);
    assert.equal(state.calendar.availableMinutes, null);
    assert.equal(state.historySource, "persisted");
    assert.equal(state.historyCount, 1);
    assert.equal(state.choice.sessionId, "child");
    assert.equal(state.choice.fits, null);
    assert.equal(state.choice.actionMinutes, 45, "No invented time window should exclude a longer action.");
    assert.deepEqual(state.family.map(item => item.id), ["parent", "child"]);
    assert.equal(contexts.length, 1);
    assert.equal(state.errors.history, undefined);
    assert.match(state.errors.calendar, /not registered/);
    assert.equal(state.historyReadFailures.length, 1);
});

test("missing history and calendar never hide a live waiting request or fabricate idle work", async () => {
    const { monitor, setItems } = fixture(async () => assert.fail("Missing evidence must not be sent to AI."));
    setItems([{ id: "one", name: "Waiting", status: "attention", attentionKind: "input", question: "Choose an approach?" },
        { id: "idle", name: "Idle", status: "idle" }]);
    monitor.readHistory = async () => { throw new Error("Saved history unavailable"); };
    monitor.tool = async () => { throw new FocusError("calendar_unavailable", "Calendar not registered"); };
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    const state = await monitor.readState();
    assert.equal(state.choice.sessionId, "one");
    assert.equal(state.choice.source, "Live waiting state");
    assert.equal(state.choice.fits, null);
    assert.equal(state.candidateCount, 1);
    assert.equal(state.historySource, "unavailable");
    assert.match(state.errors.history, /unavailable/);
});

test("working hours are an independent optional source, failures cannot turn evenings into a time budget", async () => {
    const { monitor, calls } = fixture();
    const tool = monitor.tool;
    let fail = true;
    monitor.tool = async (name, args) => {
        if (name === "calendar-GetUserDateAndTimeZoneSettings" && fail) throw new Error("Working hours denied");
        return tool(name, args);
    };
    await monitor.acquire();
    await monitor.refresh();
    await settled(monitor);
    let state = await monitor.readState();
    assert.equal(state.calendar.known, false);
    assert.equal(state.calendar.availableMinutes, null);
    assert.equal(state.calendar.unavailableReason, "working_hours");
    assert.match(state.errors.workingHours, /denied/);
    assert.equal(state.choice.sessionId, "one");
    fail = false;
    monitor.lastWorkingHours = 0;
    await monitor.refresh();
    await settled(monitor);
    state = await monitor.readState();
    assert.equal(state.calendar.known, true);
    assert.equal(state.calendar.workingHoursKnown, true);
    assert.equal(state.errors.workingHours, undefined);
    assert.equal(calls.filter(([name]) => name === "calendar-ListCalendarView").length, 1, "Recover settings without refetching calendar or blocking the roster.");
    monitor.workingHoursCheckedAt = Date.now() - 7 * 60000;
    monitor.lastWorkingHours = Date.now();
    await monitor.publish();
    state = await monitor.readState();
    assert.equal(state.calendar.known, false, "A new refresh attempt cannot renew old working-hours evidence.");
    assert.equal(state.calendar.availableMinutes, null);
});
