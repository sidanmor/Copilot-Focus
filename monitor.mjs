import { createServer, createConnection } from "node:net";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { digest, calendarAvailability, evidenceFor, familyOf, chooseAttention, validateAssessments } from "./attention.mjs";
import { FocusError } from "./model.mjs";
import { FocusSettings, defaultSettings, isIncluded, statistics, selectionTree, descendantIds } from "./settings.mjs";
import { createAttentionHistoryReader } from "./history.mjs";
import { parseWorkingHours } from "./working-hours.mjs";

const assessmentVersion = 5;
const pollInterval = 5000;
const historyInterval = 10000;
const historyLifetime = 60000;
const assessmentInterval = 5000;

async function optionalJson(path) {
    try { return JSON.parse(await readFile(path, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function atomicJson(path, value) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value), "utf8");
    await rename(temporary, path);
}

export class FocusMonitor {
    constructor({ hub, tool, assess, ownerId, canMonitor, readHistory, log = async () => {} }) {
        this.hub = hub;
        this.tool = tool;
        this.assess = assess;
        this.ownerId = ownerId;
        this.canMonitor = canMonitor;
        this.readHistory = readHistory || createAttentionHistoryReader(tool);
        this.lease = null;
        this.log = log;
        this.directory = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "extensions", "focus-arcade", "artifacts");
        this.statePath = join(this.directory, "attention-state.json");
        this.settingsStore = new FocusSettings(this.directory);
        this.settings = defaultSettings();
        this.port = 40000 + (parseInt(digest(this.directory).slice(0, 8), 16) % 12000);
        this.assessments = [];
        this.histories = [];
        this.calendar = { known: false };
        this.reviewed = {};
        this.snoozed = {};
        this.switches = [];
        this.errors = {};
        this.lastCalendar = 0;
        this.lastWorkingHours = 0;
        this.lastHistory = 0;
        this.lastAssessment = 0;
        this.historyHash = "";
        this.sources = new Map();
        this.sourceKeys = new Map();
        this.historyKeys = new Map();
        this.historyCheckedAt = 0;
        this.details = new Map();
        this.electionUntil = Date.now() + 30000;
        this.abort = new AbortController();
        this.sourceAbort = new AbortController();
    }

    start() {
        this.timer = setTimeout(() => { void this.loop(); }, 0);
    }

    async acquire() {
        if (!await this.canMonitor()) throw new FocusError("app_tools_unavailable",
            "This runtime cannot monitor desktop sessions. Focus is looking for an app-connected monitor; an idle chat is sufficient.");
        if (this.lock) return true;
        const server = createServer(socket => socket.end("focus-attention-v1\n"));
        const acquired = await new Promise((resolve, reject) => {
            server.once("error", error => error.code === "EADDRINUSE" ? resolve(false) : reject(error));
            server.listen(this.port, "127.0.0.1", () => resolve(true));
        });
        if (!acquired) {
            await new Promise((resolve, reject) => {
                const socket = createConnection({ port: this.port, host: "127.0.0.1" });
                let banner = "";
                socket.setTimeout(1500, () => socket.destroy(new Error("Focus monitor lock verification timed out.")));
                socket.on("data", chunk => {
                    banner += chunk.toString();
                    if (banner.length > 100) socket.destroy(new Error("Focus lock port belongs to another service."));
                });
                socket.once("error", reject);
                socket.once("end", () => banner === "focus-attention-v1\n" ? resolve() : reject(new Error("Focus lock port belongs to another service.")));
            });
            const state = await optionalJson(this.statePath);
            this.upgradePending = state?.monitorVersion !== assessmentVersion;
            delete this.errors.monitor;
        } else {
            this.upgradePending = false;
            this.lock = server;
            this.lease = randomUUID();
            this.sourceAbort = new AbortController();
            const previous = await optionalJson(this.statePath);
            this.choice = previous?.choice || null;
            this.switches = previous?.switches || [];
            const cached = await optionalJson(join(this.directory, "attention-assessments.json"));
            if (cached?.version === assessmentVersion) {
                if (!Array.isArray(cached.assessments) || typeof cached.hash !== "string") throw new Error("Stored attention assessments are invalid.");
                this.assessments = cached.assessments;
                this.guidanceKey = cached.guidanceKey;
                this.lastAssessment = previous?.ai?.lastAttemptAt || 0;
                this.lastAssessmentCompleted = cached.updatedAt;
            }
            try {
                const history = await optionalJson(join(this.directory, "attention-history.json"));
                if (history?.version === 1) {
                    if (!Number.isFinite(history.checkedAt) || history.checkedAt > Date.now()
                        || !Array.isArray(history.keys) || history.keys.some(key => !Array.isArray(key)
                            || key.length !== 2 || key.some(value => typeof value !== "string"))
                        || !Array.isArray(history.rows) || history.rows.some(row => !row
                            || typeof row.sessionId !== "string" || typeof row.user !== "string" || typeof row.assistant !== "string")
                        || !["indexed", "persisted", "none", "unavailable"].includes(history.source)) {
                        throw new Error("Stored history evidence is invalid; reading fresh session context.");
                    }
                    if (Date.now() - history.checkedAt <= historyLifetime) {
                        this.histories = history.rows;
                        this.historyKeys = new Map(history.keys);
                        this.historyCheckedAt = history.checkedAt;
                        this.historySource = history.source;
                    }
                }
            } catch (error) { this.errors.historyCache = error.message; }
        }
        return acquired;
    }

    async loop() {
        if (this.abort.signal.aborted) return;
        this.wakeRequested = false;
        try {
            if (await this.acquire()) await this.refresh();
        } catch (error) {
            const changed = this.errors.monitor !== error.message;
            this.errors.monitor = error.message;
            this.monitorErrorCode = error.code;
            if (error.code === "app_tools_unavailable") {
                this.runtimeUnavailable = error.message;
                try { if (this.lock) await this.publish(); }
                finally { await this.release(); }
                const state = await this.readState();
                if (!state.stale && !["starting", "waiting_for_app"].includes(state.phase)) {
                    delete this.errors.monitor;
                    return;
                }
            }
            if (changed) await this.log(`Focus monitoring: ${error.message}`);
        } finally {
            if (!this.abort.signal.aborted) {
                clearTimeout(this.timer);
                const interval = this.lock ? pollInterval : this.upgradePending && Date.now() < this.electionUntil ? 200 : 15000;
                this.timer = setTimeout(() => { void this.loop(); }, this.wakeRequested ? 100 : interval);
                this.wakeRequested = false;
            }
        }
    }

    wake() {
        this.lastHistory = 0;
        if (this.abort.signal.aborted) return;
        this.wakeRequested = true;
        if (this.refreshPending) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => { void this.loop(); }, 100);
    }

    async readState() {
        const state = await optionalJson(this.statePath);
        const settings = await this.settingsStore.read();
        if (!state) return { phase: this.runtimeUnavailable ? "waiting_for_app" : "starting",
            stale: !!this.runtimeUnavailable, monitoredCount: 0, roster: [], settings, family: [], choice: null, errors: this.errors };
        const stale = state.phase === "waiting_for_app" || Date.now() - (state.sourceUpdatedAt || state.updatedAt) > 60000;
        const ownsState = state.ownerLease ? state.ownerLease === this.lease : state.ownerSessionId === this.ownerId;
        const errors = { ...this.errors };
        // A canvas-only follower's missing tools do not invalidate another monitor's live data.
        if (!stale && !ownsState && this.monitorErrorCode === "app_tools_unavailable") delete errors.monitor;
        const settingsPending = state.settings?.revision !== settings.revision;
        if (state.monitorVersion !== assessmentVersion) errors.settings = "Reload the app-connected monitor's extensions or restart Copilot to activate the updated Focus algorithm.";
        return { ...state,
            phase: this.runtimeUnavailable && (stale || ownsState) ? "waiting_for_app" : state.phase,
            stale: stale || !!(this.runtimeUnavailable && ownsState),
            errors: { ...state.errors, ...errors },
            hostSessionId: this.ownerId, settings,
            canEditSettings: !stale && state.monitorVersion === assessmentVersion && Array.isArray(state.roster),
            ...(settingsPending ? { settingsPending: true, phase: "updating_settings", choice: null, family: [] } : {}) };
    }

    async refresh() {
        if (!this.lock) throw new FocusError("not_monitor_leader", "Only the elected monitor can refresh desktop session sources.");
        if (this.refreshPending) return this.refreshPending;
        this.refreshPending = this.scan().catch(error => {
            if (error.code === "app_tools_unavailable") this.runtimeUnavailable = error.message;
            throw error;
        }).finally(() => { this.refreshPending = null; });
        return this.refreshPending;
    }

    async scan() {
        const lease = this.lease;
        const started = Date.now();
        await mkdir(this.directory, { recursive: true });
        const snapshot = await this.hub.snapshot(true);
        if (lease !== this.lease || this.abort.signal.aborted) return;
        const settings = await this.settingsStore.reconcile(snapshot.sessions);
        if (lease !== this.lease || this.abort.signal.aborted) return;
        const guidanceKey = digest(settings.guidance);
        if (this.guidanceKey !== guidanceKey) {
            this.analysisAbort?.abort(new Error("Focus ranking guidance changed."));
            this.assessments = [];
            this.guidanceKey = guidanceKey;
            this.analysisRetryAt = 0;
        }
        this.settings = settings;
        this.sourceKeys = new Map(snapshot.sessions.map(item => [item.id, digest([
            item.status, item.attentionKind, item.question, item.error, item.updatedAt, item.parentId,
        ])]));
        this.sessions = snapshot.sessions.map(item => {
            const detail = this.details.get(item.id);
            return !item.question && detail?.key === this.sourceKeys.get(item.id) ? { ...item, question: detail.question } : item;
        });
        this.assessments = this.assessments.filter(item => this.sourceKeys.has(item.sessionId));
        this.assessments = this.assessments.filter(item => isIncluded(settings, item.sessionId));
        for (const id of this.details.keys()) if (!this.sourceKeys.has(id)) this.details.delete(id);
        this.sourceUpdatedAt = Date.now();
        this.runtimeUnavailable = null;
        delete this.errors.monitor;
        this.lastRosterDuration = Date.now() - started;
        const feedback = await Promise.all(this.sessions.map(item => optionalJson(join(this.directory, `feedback-${digest(item.id)}.json`))));
        if (lease !== this.lease || this.abort.signal.aborted) return;
        for (const [index, item] of this.sessions.entries()) {
            if (feedback[index]?.reviewed) this.reviewed[item.id] = feedback[index].reviewed;
            if (feedback[index]?.snoozedUntil) this.snoozed[item.id] = feedback[index].snoozedUntil;
        }
        // Context tools and AI must not block live waiting-state publication or the next poll.
        this.startSources(lease);
        this.startAnalysis(lease);
        await this.publish(lease);
    }

    startSources(lease) {
        const now = Date.now();
        const included = this.sessions.filter(item => isIncluded(this.settings, item.id));
        const keys = new Map(included.map(item => [item.id, this.sourceKeys.get(item.id)]));
        const sourceHash = digest([...keys]);
        if (now - this.lastHistory >= historyInterval || this.historyHash !== sourceHash) {
            if (!this.sources.has("history")) {
                this.lastHistory = now;
                this.historyHash = sourceHash;
                const signal = this.sourceAbort.signal;
                this.runSource("history", lease, () => this.readHistory(included.map(item => item.id), signal), result => {
                    this.histories = result.rows;
                    this.historySource = result.source;
                    this.historyFailures = result.failures || [];
                    this.historyKeys = keys;
                    this.historyCheckedAt = Date.now();
                    this.saveHistory(lease);
                }, error => {
                    if (error.code === "tool_access_denied") {
                        this.histories = [];
                        this.historyKeys.clear();
                        this.historyCheckedAt = 0;
                        this.historySource = "unavailable";
                        this.saveHistory(lease);
                    }
                    if (!this.currentHistories().length) this.historySource = "unavailable";
                });
            }
        }
        if (now - this.lastCalendar >= 5 * 60000) {
            if (!this.sources.has("calendar")) {
                this.lastCalendar = now;
                this.runSource("calendar", lease, () => this.tool("calendar-ListCalendarView", {
                    userIdentifier: "me", timeZone: "UTC", top: 150, orderby: "start/dateTime",
                    startDateTime: new Date(now - 24 * 3600000).toISOString(),
                    endDateTime: new Date(now + 24 * 3600000).toISOString(),
                    select: "start,end,showAs,isCancelled,responseStatus",
                }), result => {
                    calendarAvailability(result, now);
                    this.calendarSource = result;
                    this.updateCalendar(Date.now());
                }, () => {
                    this.calendarSource = null;
                    this.calendar = { known: false };
                });
            }
        }
        if (now - this.lastWorkingHours >= 5 * 60000 && !this.sources.has("workingHours")) {
            this.lastWorkingHours = now;
            this.runSource("workingHours", lease, () => this.tool("calendar-GetUserDateAndTimeZoneSettings", { userIdentifier: "me" }), result => {
                this.workingHours = parseWorkingHours(result);
                this.workingHoursCheckedAt = Date.now();
                if (this.calendarSource) this.updateCalendar(Date.now());
            }, () => {
                this.workingHours = null;
                if (this.calendarSource) this.updateCalendar(Date.now());
            });
        }
        for (const item of included.filter(value => value.attentionKind && !value.question).slice(0, 4)) {
            const key = this.sourceKeys.get(item.id);
            if (this.details.get(item.id)?.key === key) continue;
            this.runSource(`details:${item.id}`, lease, () => this.tool("get_session", { project_session_id: item.id }), detail => {
                const pending = detail.awaiting_input || detail.session?.awaiting_input;
                const plan = detail.pending_plan || detail.session?.pending_plan;
                const question = pending?.prompt || pending?.questions?.map(question => question.question || question.prompt || "").join("\n")
                    || plan?.summary || plan?.plan_summary || "";
                if (key !== this.sourceKeys.get(item.id)) return;
                this.details.set(item.id, { key, question });
                const current = this.sessions.find(value => value.id === item.id);
                if (current) current.question = question;
            });
        }
    }

    runSource(name, lease, read, apply, failed = () => {}) {
        if (this.sources.has(name)) return;
        const task = Promise.resolve().then(read).then(value => {
            if (lease !== this.lease || this.abort.signal.aborted) return;
            apply(value);
            delete this.errors[name];
        }).catch(error => {
            if (lease !== this.lease || this.abort.signal.aborted) return;
            failed(error);
            this.errors[name] = error.message;
        }).finally(async () => {
            if (this.sources.get(name) === task) this.sources.delete(name);
            if (lease !== this.lease || this.abort.signal.aborted) return;
            this.startAnalysis(lease);
            try { await this.publish(lease); }
            catch (error) { this.errors.monitor = error.message; await this.log(`Focus state: ${error.message}`); }
        });
        this.sources.set(name, task);
    }

    saveHistory(lease) {
        const snapshot = { version: 1, checkedAt: this.historyCheckedAt, rows: this.currentHistories(),
            keys: [...this.historyKeys], source: this.historySource };
        this.historyCacheWrite = (this.historyCacheWrite || Promise.resolve()).then(() => {
            if (lease === this.lease) return atomicJson(join(this.directory, "attention-history.json"), snapshot);
        }).then(() => {
            if (lease === this.lease) delete this.errors.historyCache;
        }, error => {
            if (lease === this.lease) this.errors.historyCache = error.message;
        });
    }

    currentHistories() {
        if (Date.now() - this.historyCheckedAt > historyLifetime) return [];
        return this.histories.filter(item => this.sourceKeys.has(item.sessionId)
            && isIncluded(this.settings, item.sessionId)
            && this.historyKeys.get(item.sessionId) === this.sourceKeys.get(item.sessionId));
    }

    analysisCandidates() {
        const historyById = new Map(this.currentHistories().map(item => [item.sessionId, item]));
        const assessed = new Map(this.assessments.map(item => [item.sessionId, item]));
        const now = Date.now();
        return (this.sessions || []).flatMap(item => {
            if (!isIncluded(this.settings, item.id)) return [];
            if (item.status === "busy" && !item.attentionKind) return [];
            if (Date.now() - this.historyCheckedAt > historyLifetime
                || this.historyKeys.get(item.id) !== this.sourceKeys.get(item.id)) return [];
            const history = historyById.get(item.id);
            if (!item.attentionKind && !history?.assistant?.trim()) return [];
            const evidence = evidenceFor(item, history);
            if (assessed.get(item.id)?.evidence === evidence || this.reviewed[item.id] === evidence || (this.snoozed[item.id] || 0) > now) return [];
            return [{
                ...item, appUrl: undefined, evidence,
                history: history ? { ...history, user: history.user.slice(0, 2000),
                    assistant: history.assistant.length > 5000
                        ? `${history.assistant.slice(0, 2000)}\n[Middle omitted]\n${history.assistant.slice(-3000)}` : history.assistant } : null,
            }];
        });
    }

    startAnalysis(lease) {
        if (lease !== this.lease || this.abort.signal.aborted || this.analysis || this.analysisTimer) return;
        const candidates = this.analysisCandidates();
        if (!candidates.length) return;
        const delay = Math.max(0, this.lastAssessment + assessmentInterval - Date.now(), (this.analysisRetryAt || 0) - Date.now());
        if (delay) {
            this.analysisTimer = setTimeout(() => {
                this.analysisTimer = null;
                this.startAnalysis(lease);
            }, delay);
            return;
        }
        const modelSessions = candidates.sort((a, b) => Number(!!b.attentionKind) - Number(!!a.attentionKind)).slice(0, 6);
        this.lastAssessment = Date.now();
        this.lastBatchSize = modelSessions.length;
        this.analyzing = true;
        this.analysisAbort = new AbortController();
        const signal = this.analysisAbort.signal;
        const guidanceKey = this.guidanceKey;
        const analysis = Promise.resolve().then(async () => {
            const settings = await this.settingsStore.read();
            if (lease !== this.lease || signal.aborted) return null;
            if (digest(settings.guidance) !== guidanceKey || modelSessions.some(item => !isIncluded(settings, item.id))) {
                this.analysisRetryAt = Date.now() + 1000;
                this.wake();
                return null;
            }
            return this.assess({ sessions: modelSessions, calendar: this.calendar,
                recentContextSwitches: this.switches.length, selectionGuidance: settings.guidance }, signal);
        })
            .then(async result => {
                if (!result || lease !== this.lease) return;
                const latestSettings = await this.settingsStore.read();
                if (lease !== this.lease || signal.aborted || digest(latestSettings.guidance) !== guidanceKey) return;
                const latestHistory = new Map(this.currentHistories().map(item => [item.sessionId, item]));
                const merged = new Map(this.assessments.map(item => [item.sessionId, item]));
                for (const item of validateAssessments(result, modelSessions)) {
                    const submitted = modelSessions.find(source => source.id === item.sessionId);
                    const current = this.sessions.find(source => source.id === item.sessionId);
                    if (current && isIncluded(latestSettings, current.id) && submitted.evidence === evidenceFor(current, latestHistory.get(item.sessionId))) {
                        merged.set(item.sessionId, { ...item, evidence: submitted.evidence });
                    }
                }
                this.assessments = [...merged.values()].filter(item => this.sourceKeys.has(item.sessionId));
                this.lastAssessmentCompleted = Date.now();
                this.lastAssessmentDuration = this.lastAssessmentCompleted - this.lastAssessment;
                this.cacheWrite = atomicJson(join(this.directory, "attention-assessments.json"), {
                    version: assessmentVersion, assessments: this.assessments,
                    guidanceKey,
                    hash: digest(this.assessments), updatedAt: this.lastAssessmentCompleted,
                });
                await this.cacheWrite;
                if (lease === this.lease) {
                    delete this.errors.ai;
                    this.analysisRetryAt = 0;
                }
            })
            .catch(error => {
                if (lease !== this.lease || signal.aborted) return;
                this.errors.ai = error.message;
                this.analysisRetryAt = Date.now() + 30000;
            })
            .finally(async () => {
                if (lease !== this.lease) return;
                this.analyzing = false;
                if (this.analysis === analysis) this.analysis = null;
                this.startAnalysis(lease);
                if (!this.abort.signal.aborted) {
                    try { await this.publish(lease); }
                    catch (error) { this.errors.monitor = error.message; await this.log(`Focus state: ${error.message}`); }
                }
            });
        this.analysis = analysis;
    }

    async publish(lease = this.lease) {
        const operation = (this.publishQueue || Promise.resolve()).then(() => {
            if (lease && lease === this.lease && this.lock) return this.writeState();
        });
        this.publishQueue = operation.catch(() => {});
        return operation;
    }

    async writeState() {
        if (!this.sessions) return;
        const latestSettings = await this.settingsStore.read();
        if (this.settings.revision !== latestSettings.revision) {
            this.wake();
            return;
        }
        const now = Date.now();
        if (this.calendarSource) this.updateCalendar(now);
        if (this.calendar.known && now - this.calendar.checkedAt > 6 * 60000) this.calendar = { known: false };
        const result = this.runtimeUnavailable ? {
            choice: this.choice || null, candidateCount: this.lastCandidateCount || 0,
            availableMinutes: null, recentSwitches: this.switches.length,
        } : chooseAttention({
            sessions: this.sessions, eligibleIds: new Set(this.sessions.filter(item => isIncluded(this.settings, item.id)).map(item => item.id)),
            histories: this.currentHistories(), assessments: this.assessments,
            calendar: this.calendar, reviewed: this.reviewed, snoozed: this.snoozed,
            current: this.choice, switches: this.switches, now,
        });
        if (result.choice?.rootId && this.choice?.rootId && result.choice.rootId !== this.choice.rootId) this.switches.push(now);
        this.switches = this.switches.filter(time => time > now - 30 * 60000);
        this.choice = result.choice;
        this.lastCandidateCount = result.candidateCount;
        const histories = this.currentHistories();
        const pending = this.analysisCandidates().length;
        const missingReplies = this.sessions.filter(item => isIncluded(this.settings, item.id) && !item.attentionKind && item.status !== "busy"
            && !histories.some(history => history.sessionId === item.id && history.assistant?.trim())).length;
        const ranked = result.ranked || (this.choice ? [this.choice] : []);
        const next = {
            monitorVersion: assessmentVersion,
            phase: this.runtimeUnavailable ? "waiting_for_app" : this.analyzing || pending || this.sources.has("history") ? "analyzing" : "ready",
            ownerSessionId: this.ownerId, ownerLease: this.lease, updatedAt: now,
            sourceUpdatedAt: this.sourceUpdatedAt,
            monitoredCount: this.sessions.length, historyCount: histories.length,
            historySource: this.historySource || "pending",
            historyReadFailures: this.historyFailures || [],
            rankingMode: this.calendar.known ? "calendar" : "no_calendar",
            settings: this.settings,
            roster: selectionTree(this.sessions).map(({ id, name, parentId, status, attentionKind, appUrl, depth, workspaceName }) => {
                const descendants = [...descendantIds(id, this.sessions)];
                const checked = descendants.filter(value => isIncluded(this.settings, value)).length;
                return { id, name, parentId, status, attentionKind, appUrl, depth, workspaceName,
                    included: isIncluded(this.settings, id), checked: checked === descendants.length,
                    mixed: checked > 0 && checked < descendants.length };
            }),
            statistics: statistics(this.sessions, histories, this.assessments, this.reviewed, this.snoozed, this.settings, now),
            missingReplyCount: missingReplies, historyRefreshing: this.sources.has("history"),
            refreshIntervalMs: pollInterval, rosterDurationMs: this.lastRosterDuration,
            ai: { lastAttemptAt: this.lastAssessment, lastCompletedAt: this.lastAssessmentCompleted || null,
                pendingCount: pending, lastBatchSize: this.lastBatchSize || 0, lastDurationMs: this.lastAssessmentDuration || null,
                assessedCount: this.assessments.length, needsAttentionCount: this.assessments.filter(item => item.needsAttention).length },
            candidateCount: result.candidateCount, choice: this.choice,
            ranked,
            families: Object.fromEntries([...new Set(ranked.map(item => item.rootId))].map(id => [id, familyOf(id, this.sessions)])),
            family: this.choice ? familyOf(this.choice.sessionId, this.sessions) : [],
            calendar: { ...this.calendar, availableMinutes: result.availableMinutes },
            recentContextSwitches: result.recentSwitches,
            switches: this.switches,
            errors: this.errors,
            estimationNote: "Priority, reading/action time and effort are estimates. Calendar does not reveal your energy. Context-switch cost uses recent changes in this focus view.",
        };
        await atomicJson(this.statePath, next);
    }

    updateCalendar(now) {
        if (!this.workingHours || now - this.workingHoursCheckedAt > 6 * 60000) {
            this.calendar = { known: false, unavailableReason: "working_hours" };
            return;
        }
        try {
            this.calendar = calendarAvailability(this.calendarSource, now, this.workingHours);
            delete this.errors.workingTime;
        } catch (error) {
            this.calendar = { known: false, unavailableReason: "working_hours" };
            this.errors.workingTime = error.message;
            return;
        }
        this.calendar.checkedAt = this.lastCalendar;
        this.calendar.horizonEnd = this.lastCalendar + 24 * 3600000;
        if (this.calendar.noBusyEventInWindow && !this.calendar.inMeeting && !this.calendar.outsideWorkingHours) {
            this.calendar.freeUntil = Math.min(this.calendar.freeUntil, this.calendar.horizonEnd);
        }
    }

    async feedback(input) {
        const state = await this.readState();
        const choice = (state.ranked || (state.choice ? [state.choice] : []))
            .find(item => item.sessionId === input?.sessionId && item.evidence === input?.evidence);
        if (state.stale || state.settingsPending || !choice) {
            throw new FocusError("stale_selection", "The recommendation changed. Review the current item before marking it.");
        }

        if (!["reviewed", "snooze"].includes(input.action)) throw new FocusError("invalid_feedback", "Unknown focus action.");
        if (input.action === "reviewed" && choice.explicit) throw new FocusError("still_waiting", "This is a live waiting request. Resolve it in the native chat; reading it does not approve it.");
        await mkdir(this.directory, { recursive: true });
        await atomicJson(join(this.directory, `feedback-${digest(input.sessionId)}.json`), input.action === "reviewed"
            ? { reviewed: input.evidence } : { snoozedUntil: Date.now() + 10 * 60000 });
        if (this.lock) await this.refresh();
        return { recorded: true };
    }

    async updateSettings(input) {
        const state = await this.readState();
        if (state.stale || !Array.isArray(state.roster) || state.monitorVersion !== assessmentVersion) {
            throw new FocusError("settings_unavailable", "A current, updated monitor is required to change Focus settings.");
        }
        const settings = await this.settingsStore.update(input, state.roster);
        this.wake();
        return settings;
    }

    async release() {
        this.lease = null;
        this.sourceAbort.abort(new Error("Focus history reader handed over."));
        clearTimeout(this.analysisTimer);
        this.analysisTimer = null;
        this.sources.clear();
        this.analysisAbort?.abort(new Error("Focus monitor handed over."));
        this.analysis = null;
        this.analyzing = false;
        await this.publishQueue;
        await this.cacheWrite?.catch(() => {});
        await this.historyCacheWrite;
        const lock = this.lock;
        this.lock = null;
        if (lock) await new Promise(resolve => lock.close(resolve));
    }

    async stop() {
        clearTimeout(this.timer);
        this.abort.abort();
        await this.release();
    }
}
