import { acquireSettingsLock } from "./provider/settings-lock.mjs";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { digest, evidenceFor } from "./attention.mjs";
import { FocusError } from "./model.mjs";
import { isIncluded, selectionTree, descendantIds } from "./selection.mjs";
export { isIncluded, selectionTree, descendantIds } from "./selection.mjs";

export const defaultSettings = () => ({ revision: 0, defaultIncluded: true, statisticsScope: "all", guidance: "", sessions: {} });
export function statistics(sessions, histories, assessments, reviewed, snoozed, settings, now = Date.now()) {
    const history = new Map(histories.map(item => [item.sessionId, item]));
    const estimates = new Map(assessments.map(item => [item.sessionId, item]));
    const count = items => {
        const ids = { working: [], waiting: [], review: [], postponed: [], idle: [], unknown: [] };
        for (const item of items) {
            if (item.status === "busy") ids.working.push(item.id);
            if (item.attentionKind) ids.waiting.push(item.id);
            if (item.status === "idle") ids.idle.push(item.id);
            if (item.status === "unknown") ids.unknown.push(item.id);
            if ((snoozed[item.id] || 0) > now) ids.postponed.push(item.id);
            const estimate = estimates.get(item.id);
            const evidence = evidenceFor(item, history.get(item.id));
            if (isIncluded(settings, item.id) && !item.attentionKind && item.status !== "busy" &&
                history.get(item.id)?.assistant?.trim() && estimate?.needsAttention && estimate.confidence !== "low" &&
                estimate.evidence === evidence && reviewed[item.id] !== evidence) ids.review.push(item.id);
        }
        return { counts: { total: items.length, ...Object.fromEntries(Object.entries(ids).map(([key, values]) => [key, values.length])) }, ids };
    };
    const all = count(sessions), included = count(sessions.filter(item => isIncluded(settings, item.id)));
    return { all: all.counts, included: included.counts, sessionIds: { all: all.ids, included: included.ids } };
}

export class FocusSettings {
    constructor(directory) {
        this.directory = directory;
        this.path = join(directory, "focus-settings.json");
        // Stay outside the ephemeral range used by the canvas HTTP servers.
        this.port = 20000 + parseInt(digest(this.path).slice(0, 8), 16) % 10000;
    }

    async read() {
        let value;
        try { value = JSON.parse(await readFile(this.path, "utf8")); }
        catch (error) { if (error.code === "ENOENT") return defaultSettings(); throw error; }
        if (!value || !Number.isInteger(value.revision) || value.revision < 0 ||
            typeof value.defaultIncluded !== "boolean" || !["all", "included"].includes(value.statisticsScope) ||
            typeof value.guidance !== "string" || value.guidance.length > 2000 ||
            !value.sessions || typeof value.sessions !== "object" || Array.isArray(value.sessions) ||
            Object.values(value.sessions).some(item => typeof item?.included !== "boolean")) {
            throw new FocusError("invalid_settings", "Stored Focus settings are invalid. They were not reset.");
        }
        return value;
    }

    async acquire() {
        try { return await acquireSettingsLock(this.port); }
        catch (error) {
            if (error.code === "settings_busy") throw new FocusError("settings_busy", "Focus settings are busy. Nothing was changed; try again.");
            throw error;
        }
    }

    async transaction(change) {
        const release = await this.acquire();
        try {
            const settings = await this.read();
            if (change(settings)) {
                settings.revision++;
                await mkdir(this.directory, { recursive: true });
                const temporary = `${this.path}.${randomUUID()}.tmp`;
                await writeFile(temporary, JSON.stringify(settings), { mode: 0o600 });
                await rename(temporary, this.path);
            }
            return settings;
        } finally { await release(); }
    }

    reconcile(sessions) {
        return this.transaction(settings => {
            let changed = false;
            for (const item of selectionTree(sessions)) {
                if (Object.hasOwn(settings.sessions, item.id)) continue;
                const inherited = settings.sessions[item.parentId]?.included ?? settings.defaultIncluded;
                Object.defineProperty(settings.sessions, item.id, { value: { included: inherited },
                    enumerable: true, configurable: true, writable: true });
                changed = true;
            }
            return changed;
        });
    }

    async update(input, sessions) {
        if (!input || !Number.isInteger(input.revision) || !["include", "save", "scope"].includes(input.action) ||
            Object.keys(input).some(key => !["revision", "action", "sessionId", "included", "defaultIncluded", "guidance", "statisticsScope"].includes(key))) {
            throw new FocusError("invalid_settings", "Choose valid Focus settings and their current revision.");
        }
        return this.transaction(settings => {
            if (settings.revision !== input.revision) throw new FocusError("stale_settings", "Settings changed in another view. Refresh and review your changes before saving.");
            if (input.action === "include") {
                if (typeof input.included !== "boolean" || !sessions.some(item => item.id === input.sessionId)) {
                    throw new FocusError("invalid_settings", "Choose a session from the current roster.");
                }
                for (const id of descendantIds(input.sessionId, sessions)) settings.sessions[id] = { included: input.included };
            } else if (input.action === "save") {
                if (typeof input.defaultIncluded !== "boolean" || typeof input.guidance !== "string" || input.guidance.length > 2000) {
                    throw new FocusError("invalid_settings", "Guidance must contain at most 2,000 characters and the new-session default must be on or off.");
                }
                settings.defaultIncluded = input.defaultIncluded;
                settings.guidance = input.guidance;
            } else {
                if (!["all", "included"].includes(input.statisticsScope)) throw new FocusError("invalid_settings", "Choose All or Included statistics.");
                settings.statisticsScope = input.statisticsScope;
            }
            return true;
        });
    }
}
