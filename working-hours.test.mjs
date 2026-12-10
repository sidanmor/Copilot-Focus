import test from "node:test";
import assert from "node:assert/strict";
import { parseWorkingHours, workingWindow } from "./working-hours.mjs";
import { calendarAvailability, chooseAttention } from "./attention.mjs";

const settings = (extra = {}) => ({ timeZone: "Israel Standard Time", workingHours: {
    daysOfWeek: ["sunday", "monday", "tuesday", "wednesday", "thursday"], startTime: "09:00:00", endTime: "18:00:00",
    timeZone: { name: "GTB Standard Time" }, ...extra,
} });
const hours = parseWorkingHours(settings());
const at = value => Date.parse(value);
const calendar = (start, end) => ({ value: start ? [{ start: { dateTime: start, timeZone: "UTC" },
    end: { dateTime: end, timeZone: "UTC" }, showAs: "busy" }] : [] });

test("mailbox settings accept Graph times and connector objects, prefer the working-hours zone, and discard unrelated settings", () => {
    const raw = settings({ startTime: { hour: 9, minute: 0, second: 0, dateTime: "2026-12-10T09:00:00" }, endTime: { hour: 18, minute: 0, second: 0 } });
    const parsed = parseWorkingHours(`Mailbox settings retrieved successfully. ${JSON.stringify(raw)}CorrelationId: example, TimeStamp: not data`);
    assert.deepEqual(parsed, hours);
    assert.equal(parsed.timeZone, "Europe/Bucharest", "Working-hours zone must override the mailbox zone, not the machine zone.");
    assert.equal(Object.keys(parsed).length, 4);
    for (const invalid of [{}, settings({ daysOfWeek: [] }), settings({ startTime: "28:00" }),
        settings({ endTime: "09:00" }), settings({ timeZone: { name: "Unknown/Zone" } })]) {
        assert.throws(() => parseWorkingHours(invalid), /Working|working|time zone/);
    }
});

test("today's budget ends at the earlier of the next busy event or workday end", () => {
    const now = at("2026-12-10T10:00:00Z");
    const nextMeeting = calendarAvailability(calendar("2026-12-10T11:00:00Z", "2026-12-10T12:00:00Z"), now, hours);
    assert.equal(nextMeeting.freeUntil, at("2026-12-10T11:00:00Z"));
    assert.equal(nextMeeting.limitReason, "meeting");
    const eveningMeeting = calendarAvailability(calendar("2026-12-10T19:00:00Z", "2026-12-10T20:00:00Z"), now, hours);
    assert.equal(eveningMeeting.freeUntil, at("2026-12-10T16:00:00Z"));
    assert.equal(eveningMeeting.limitReason, "workday_end");
    const clear = calendarAvailability(calendar(), now, hours);
    assert.equal(clear.freeUntil, eveningMeeting.freeUntil);
    assert.equal(clear.noBusyEventInWindow, true, "No events is not 24 hours of working time.");
});

test("after hours, before work, and the Friday/Saturday weekend never become available working minutes", () => {
    for (const timestamp of ["2026-12-10T16:00:00Z", "2026-12-11T10:00:00Z", "2026-12-12T10:00:00Z"]) {
        const now = at(timestamp), result = calendarAvailability(calendar(), now, hours);
        assert.equal(result.outsideWorkingHours, true);
        assert.equal(result.freeUntil, now);
        assert.equal(result.nextWorkStartsAt, at("2026-12-13T07:00:00Z"));
        const choice = chooseAttention({ sessions: [{ id: "waiting", status: "attention", attentionKind: "input" }],
            histories: [], calendar: result, now });
        assert.equal(choice.availableMinutes, 0);
        assert.equal(choice.choice.sessionId, "waiting", "Outside hours must not hide waiting sessions.");
        assert.equal(choice.choice.fits, false);
    }
    const before = workingWindow(hours, at("2026-12-10T06:59:59Z"));
    assert.equal(before.nextWorkStartsAt, at("2026-12-10T07:00:00Z"));
    assert.equal(workingWindow(hours, at("2026-12-10T07:00:00Z")).outsideWorkingHours, false);
});

test("time-zone conversion follows daylight saving, not a hardcoded offset or the mailbox time zone", () => {
    const summer = workingWindow(hours, at("2026-07-06T09:00:00Z"));
    assert.equal(summer.workEndsAt, at("2026-07-06T15:00:00Z"));
    const dstDifference = at("2026-03-27T06:30:00Z");
    const allDays = { daysOfWeek: ["friday"] };
    const gtb = workingWindow(parseWorkingHours(settings(allDays)), dstDifference);
    const israel = workingWindow(parseWorkingHours(settings({ ...allDays, timeZone: { name: "Israel Standard Time" } })), dstDifference);
    assert.equal(gtb.outsideWorkingHours, true);
    assert.equal(israel.outsideWorkingHours, false);
});

test("overnight shifts inherit their starting workday and the bounded lookup crosses year end", () => {
    const overnight = parseWorkingHours(settings({ daysOfWeek: ["thursday"], startTime: "22:00", endTime: "06:00", timeZone: { name: "UTC" } }));
    assert.equal(workingWindow(overnight, at("2026-12-11T02:00:00Z")).workEndsAt, at("2026-12-11T06:00:00Z"));
    assert.equal(workingWindow(overnight, at("2026-12-11T06:00:00Z")).outsideWorkingHours, true);
    const monday = parseWorkingHours(settings({ daysOfWeek: ["monday"], timeZone: { name: "UTC" } }));
    assert.equal(workingWindow(monday, at("2026-12-31T23:00:00Z")).nextWorkStartsAt, at("2027-01-04T09:00:00Z"));
});

test("busy events remain authoritative during working hours and breaks are not counted as free time", () => {
    const now = at("2026-12-10T10:00:00Z");
    const result = calendarAvailability(calendar("2026-12-10T09:00:00Z", "2026-12-10T11:00:00Z"), now, hours);
    assert.equal(result.inMeeting, true);
    assert.equal(result.freeUntil, null);
    assert.equal(result.busyUntil, at("2026-12-10T11:00:00Z"));
});

test("IANA zones preserve fractional offsets and daylight-saving gaps never inflate a work window", () => {
    const nepal = parseWorkingHours(settings({ daysOfWeek: ["thursday"], timeZone: "Asia/Kathmandu" }));
    assert.equal(workingWindow(nepal, at("2026-12-10T05:00:00Z")).workEndsAt, at("2026-12-10T12:15:00Z"));
    const gap = parseWorkingHours(settings({ daysOfWeek: ["sunday"], startTime: "02:30", endTime: "06:00", timeZone: "Europe/Berlin" }));
    assert.throws(() => workingWindow(gap, at("2026-03-29T00:00:00Z")), /daylight-saving gap/);
    const overlap = parseWorkingHours(settings({ daysOfWeek: ["sunday"], startTime: "02:30", endTime: "04:00", timeZone: "Europe/Berlin" }));
    assert.equal(workingWindow(overlap, at("2026-10-25T01:45:00Z")).workEndsAt, at("2026-10-25T03:00:00Z"));
    assert.equal(workingWindow(overlap, at("2026-10-25T00:45:00Z")).outsideWorkingHours, true, "Ambiguous starts must not overstate the current window.");
});
