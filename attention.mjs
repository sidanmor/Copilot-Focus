import { createHash } from "node:crypto";
import { FocusError } from "./model.mjs";
import { workingWindow } from "./working-hours.mjs";

export function digest(value) {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function parseRows(result) {
    if (Array.isArray(result)) return result;
    if (typeof result !== "string") throw new Error("History tool returned an unexpected result.");
    const rows = [...result.matchAll(/^\| (\[[^\n]*\]) \|(?: (?:cloud|local) \|)?$/gm)];
    if (!rows.length) throw new Error("History tool did not return its JSON payload.");
    return rows.flatMap(match => JSON.parse(match[1]));
}

export function historyQuery(ids, latestOnly = true) {
    if (!ids.length || ids.some(id => typeof id !== "string" || !/^[a-zA-Z0-9._-]+$/.test(id))) {
        throw new FocusError("invalid_session_ids", "Session identifiers cannot be used for a history query.");
    }
    return `SELECT json_group_array(json_object('sessionId',session_id,'turn',turn_index,'user',substr(COALESCE(user_message,''),1,6000),
'assistant',CASE WHEN length(COALESCE(assistant_response,'')) > 16000
THEN substr(assistant_response,1,7000)||char(10)||'[Middle text omitted from indexed excerpt]'||char(10)||substr(assistant_response,-9000)
ELSE COALESCE(assistant_response,'') END,
'assistantCharacters',length(COALESCE(assistant_response,'')),'timestamp',strftime('%Y-%m-%dT%H:%M:%fZ',timestamp))) AS payload FROM (
SELECT session_id,turn_index,user_message,assistant_response,timestamp,
ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY julianday(timestamp) DESC,turn_index DESC) AS position
FROM turns WHERE substr(timestamp,1,10) >= date('now','-30 days')
AND session_id IN (${ids.map(id => `'${id}'`).join(",")})
AND (length(COALESCE(user_message,'')) > 0 OR length(COALESCE(assistant_response,'')) > 0)
) WHERE position <= ${latestOnly ? 1 : 12}`;
}

export function familyRoot(id, sessions) {
    const byId = new Map(sessions.map(item => [item.id, item]));
    const seen = new Set([id]);
    let current = byId.get(id);
    while (current?.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
        seen.add(current.parentId);
        current = byId.get(current.parentId);
    }
    if (current?.parentId && seen.has(current.parentId)) return [...seen].sort()[0];
    return current?.id || id;
}

export function familyOf(id, sessions) {
    const rootId = familyRoot(id, sessions);
    const family = sessions.filter(item => familyRoot(item.id, sessions) === rootId);
    const result = [];
    function visit(parent, depth, seen) {
        if (seen.has(parent.id)) return;
        seen.add(parent.id);
        result.push({ ...parent, depth });
        for (const child of family.filter(item => item.parentId === parent.id)) visit(child, depth + 1, seen);
    }
    const seen = new Set();
    const root = family.find(item => item.id === rootId);
    if (root) visit(root, 0, seen);
    for (const item of family) if (!seen.has(item.id)) visit(item, 0, seen);
    return result;
}

function utc(value) {
    if (!value || typeof value.dateTime !== "string") return NaN;
    if (!value.timeZone || ["UTC", "Etc/UTC"].includes(value.timeZone)) {
        return Date.parse(/[Zz]$|[+-]\d\d:\d\d$/.test(value.dateTime) ? value.dateTime : `${value.dateTime}Z`);
    }
    return NaN;
}

export function calendarAvailability(calendar, now = Date.now(), workingHours) {
    if (!Array.isArray(calendar?.value)) throw new Error("Calendar response did not contain events.");
    if (calendar["@odata.nextLink"] || calendar.value.length >= 150) throw new Error("Calendar window is incomplete; availability is unknown.");
    const blocks = calendar.value.filter(event => !event.isCancelled
        && event.responseStatus?.response !== "declined" && event.showAs !== "free").map(event => {
        const start = utc(event.start), end = utc(event.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new Error("Calendar returned an invalid or non-UTC event.");
        return { start, end };
    }).filter(block => block.end > now).sort((a, b) => a.start - b.start);
    const merged = [];
    for (const block of blocks) {
        const previous = merged.at(-1);
        if (previous && block.start <= previous.end) previous.end = Math.max(previous.end, block.end);
        else merged.push({ ...block });
    }
    const current = merged.find(block => block.start <= now);
    const next = blocks.find(block => block.start > now);
    const work = workingHours ? workingWindow(workingHours, now) : null;
    const eventLimit = current ? null : next ? next.start : now + 24 * 60 * 60000;
    const freeUntil = work?.outsideWorkingHours ? now : work && !current ? Math.min(eventLimit, work.workEndsAt) : eventLimit;
    return {
        known: true, inMeeting: !!current,
        freeUntil,
        ...(work ? { ...work, workingHoursKnown: true, limitReason: work.outsideWorkingHours ? "outside_working_hours"
            : current ? "meeting" : freeUntil === work.workEndsAt ? "workday_end" : "meeting" } : {}),
        busyUntil: current?.end || null,
        checkedAt: now,
        horizonEnd: now + 24 * 60 * 60000,
        noBusyEventInWindow: !blocks.length,
    };
}

export function evidenceFor(item, history) {
    return digest([item.id, item.status, item.attentionKind, item.question, item.error, history?.turn, history?.timestamp, history?.user, history?.assistant]);
}

export function validateAssessments(response, sessions) {
    if (!response || !Array.isArray(response.assessments)) throw new Error("AI did not return attention assessments.");
    const ids = new Set(sessions.map(item => item.id));
    const seen = new Set();
    for (const item of response.assessments) {
        if (!item || typeof item !== "object") throw new Error("AI returned a non-object assessment.");
        const invalid = [
            !ids.has(item.sessionId) || seen.has(item.sessionId) ? "sessionId" : null,
            typeof item.needsAttention !== "boolean" ? "needsAttention" : null,
            !Number.isInteger(item.priority) || item.priority < 1 || item.priority > 5 ? "priority" : null,
            !Number.isFinite(item.actionMinutes) || item.actionMinutes < .25 || item.actionMinutes > 240 ? "actionMinutes" : null,
            !["low", "medium", "high"].includes(item.effort) ? "effort" : null,
            !["low", "medium", "high"].includes(item.confidence) ? "confidence" : null,
            typeof item.reason !== "string" || !item.reason || item.reason.length > 700 ? "reason" : null,
            typeof item.nextAction !== "string" || !item.nextAction || item.nextAction.length > 700 ? "nextAction" : null,
        ].filter(Boolean);
        if (invalid.length) throw new Error(`AI returned an invalid or ungrounded assessment: ${invalid.join(", ")}.`);
        seen.add(item.sessionId);
    }
    if (seen.size !== ids.size) throw new Error("AI did not assess every supplied session.");
    return response.assessments;
}

export function chooseAttention({ sessions, histories, assessments = [], calendar, reviewed = {}, snoozed = {}, current, switches = [], now = Date.now(), eligibleIds }) {
    const historyById = new Map(histories.map(item => [item.sessionId, item]));
    const assessmentById = new Map(assessments.map(item => [item.sessionId, item]));
    const available = calendar?.known && !calendar.inMeeting ? Math.max(0, (calendar.freeUntil - now) / 60000) : calendar?.inMeeting ? 0 : null;
    const candidates = [];
    for (const item of sessions) {
        if (eligibleIds && !eligibleIds.has(item.id)) continue;
        if (item.status === "busy" && !item.attentionKind) continue;
        if ((snoozed[item.id] || 0) > now) continue;
        const history = historyById.get(item.id);
        const evidence = evidenceFor(item, history);
        const proposed = assessmentById.get(item.id);
        const assessment = proposed?.evidence && proposed.evidence !== evidence ? undefined : proposed;
        const explicit = !!item.attentionKind;
        if (!explicit && (!history?.assistant?.trim() || !assessment?.needsAttention || assessment.confidence === "low" || reviewed[item.id] === evidence)) continue;
        const readingText = explicit && item.question ? item.question : history?.assistant || "";
        const excerptScale = explicit && item.question ? 1 : Math.max(1, (history?.assistantCharacters || 0) / (readingText.length || 1));
        const reading = Math.max(.25, readingText.split(/\s+/).filter(Boolean).length * excerptScale / 220);
        const actionMinutes = assessment?.actionMinutes ?? (item.attentionKind === "input" ? 1 : item.attentionKind === "plan" ? 3 : 5);
        const rootId = familyRoot(item.id, sessions);
        const previousRoot = current?.rootId;
        const recentSwitches = switches.filter(time => time > now - 30 * 60000).length;
        const switchMinutes = !previousRoot || previousRoot === rootId ? 0 : Math.min(4, 1 + recentSwitches * .5);
        const minutes = Math.round((reading + actionMinutes + switchMinutes) * 10) / 10;
        const fits = available === null ? null : minutes <= available;
        const ageHours = Math.max(0, (now - (Date.parse(history?.timestamp) || now)) / 3600000);
        const score = (explicit ? 100 : 0) + (assessment?.priority || 3) * 12
            + Math.min(15, ageHours / 4) + (rootId === previousRoot ? 8 : 0)
            - Math.min(30, minutes) - (fits === false ? 70 : 0);
        candidates.push({
            sessionId: item.id, rootId, evidence, explicit, minutes, readingMinutes: Math.round(reading * 10) / 10,
            actionMinutes, switchMinutes, fits, score,
            confidence: assessment?.confidence || "low", effort: assessment?.effort || "unknown",
            reason: assessment?.reason || "This session is explicitly waiting for your input. Time and effort are provisional.",
            nextAction: assessment?.nextAction || (item.attentionKind === "trust" ? "Open the session and review its repository trust request." : "Open the live chat and review the pending request."),
            source: assessment ? "AI estimate" : "Live waiting state",
        });
    }
    candidates.sort((a, b) => b.score - a.score || a.minutes - b.minutes || a.sessionId.localeCompare(b.sessionId));
    let choice = candidates[0] || null;
    const prior = candidates.find(item => item.sessionId === current?.sessionId);
    const quick = candidates.filter(item => item.explicit && item.fits !== false && item.minutes <= 2)
        .sort((a, b) => a.minutes - b.minutes || b.score - a.score)[0];
    if (prior && quick && quick.sessionId !== prior.sessionId && prior.minutes >= 3 && quick.minutes + .75 < prior.minutes) choice = quick;
    else if (prior && choice && choice.sessionId !== prior.sessionId && choice.score - prior.score < 12 && prior.fits !== false) choice = prior;
    const ranked = choice ? [choice, ...candidates.filter(item => item !== choice)] : [];
    return { choice, ranked, candidateCount: candidates.length, availableMinutes: available, recentSwitches: switches.filter(time => time > now - 30 * 60000).length };
}
