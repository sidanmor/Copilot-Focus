import test from "node:test";
import assert from "node:assert/strict";
import {
    answerFromEvent, createAnswerStore, readLatestResponseEvents, skipTime, wordIndexAtOffset, wordIndexAtTime, wordRanges,
} from "./answer.mjs";

test("loads all visible messages for the latest answered request across history pages", async () => {
    const calls = [];
    const pages = [
        {
            events: [
                { type: "assistant.message", data: { content: "tool output", toolRequests: [{}] } },
                { type: "assistant.message", agentId: "child", data: { content: "child answer" } },
                { type: "assistant.message", id: "final", data: { content: "**The answer.**", phase: "final" } },
                { type: "user.message", id: "pending", data: {} },
            ],
            hasMore: true,
            cursor: "older",
        },
        {
            events: [
                { type: "assistant.message", id: "older", data: { content: "Older answer" } },
                { type: "user.message", id: "request", data: {} },
                { type: "assistant.message", id: "update", data: {
                    content: "## First update", phase: "commentary", toolRequests: [{}],
                } },
                { type: "assistant.message", id: "draft", data: { content: "unfinished", phase: "analysis" } },
            ],
            hasMore: false,
        },
    ];
    const events = await readLatestResponseEvents(async input => {
        calls.push(input);
        return pages.shift();
    });
    const store = createAnswerStore();
    events.forEach(event => store.observe(event));
    assert.deepEqual(store.snapshot().answer.messages, [
        { id: "update", text: "## First update" },
        { id: "final", text: "**The answer.**" },
    ]);
    store.observe({ type: "assistant.message", id: "new", data: { content: "New answer" } });
    assert.deepEqual(store.snapshot().answer.messages, [{ id: "new", text: "New answer" }]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].agentScope, "primary");
    assert.equal(calls[1].cursor, "older");
});

test("preserves source Markdown and ignores hidden analysis messages", () => {
    assert.equal(answerFromEvent({ type: "assistant.message", data: { content: "hidden", phase: "analysis" } }), undefined);
    const markdown = "# **Title**\n\n- [Open](https://example.test) `now`";
    assert.equal(answerFromEvent({ type: "assistant.message", data: { content: markdown, phase: "final_answer" } }).text, markdown);
});

test("inserts a late update before the final reply without reordering simultaneous messages", () => {
    const store = createAnswerStore();
    const deliver = (id, phase, seconds) => store.observe({
        type: "assistant.message",
        id,
        timestamp: `2026-12-19T14:29:${seconds}Z`,
        data: { phase, content: `**${id}**` },
    });
    deliver("update-one", "commentary", "17.500");
    deliver("final", "final_answer", "18.514");
    deliver("update-two", "commentary", "18.327");
    deliver("update-three", "commentary", "18.327");
    deliver("update-two", "commentary", "19.000");
    assert.deepEqual(store.snapshot().answer.messages, ["update-one", "update-two", "update-three", "final"]
        .map(id => ({ id, text: `**${id}**` })));
});

test("does not return an answer from an expired history cursor", async () => {
    await assert.rejects(readLatestResponseEvents(async () => ({
        events: [],
        hasMore: false,
        cursorStatus: "expired",
    })), /history changed/);
});

test("word ranges preserve Unicode offsets and map speech boundaries to a word", () => {
    const text = "Hi, café שלום!";
    const ranges = wordRanges(text);
    assert.deepEqual(ranges.map(range => text.slice(range.start, range.end)), ["Hi", "café", "שלום"]);
    assert.equal(wordIndexAtOffset(ranges, 0), 0);
    assert.equal(wordIndexAtOffset(ranges, text.indexOf("café")), 1);
    assert.equal(wordIndexAtOffset(ranges, text.indexOf("שלום")), 2);
    assert.equal(wordIndexAtOffset(ranges, text.indexOf(",")), -1);
    assert.equal(wordIndexAtOffset(ranges, text.length), -1);
    assert.equal(wordIndexAtOffset([], 0), -1);
});

test("word markers follow media time before the first sound and after seeking backward", () => {
    const marks = [{ time: 0.1, word: 0 }, { time: 0.4, word: 1 }, { time: 1.2, word: 2 }];
    assert.equal(wordIndexAtTime(marks, 0), -1);
    assert.equal(wordIndexAtTime(marks, 0.1), 0);
    assert.equal(wordIndexAtTime(marks, 1.3), 2);
    assert.equal(wordIndexAtTime(marks, 0.7), 1);
});

test("answer store publishes monotonic revisions only for changed answers", () => {
    const store = createAnswerStore();
    const updates = [];
    const unsubscribe = store.subscribe(state => updates.push(state));
    assert.equal(store.set({ id: "one", text: "First" }), true);
    assert.equal(store.set({ id: "one", text: "First" }), false);
    assert.equal(store.set({ id: "two", text: "Second" }), true);
    unsubscribe();
    assert.deepEqual(updates.map(state => state.revision), [1, 2]);
    assert.deepEqual(store.snapshot(), { answer: { id: "two", text: "Second" }, revision: 2 });
});

test("skip moves exactly ten audio seconds except at the clip boundaries", () => {
    assert.equal(skipTime(12.5, 40, 10), 22.5);
    assert.equal(skipTime(12.5, 40, -10), 2.5);
    assert.equal(skipTime(4, 40, -10), 0);
    assert.equal(skipTime(34, 40, 10), 40);
});
