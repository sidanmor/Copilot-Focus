import { createServer, createConnection } from "node:net";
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
        const value = { total: items.length, working: 0, waiting: 0, review: 0, postponed: 0, idle: 0, unknown: 0 };
        for (const item of items) {
            if (item.status === "busy") value.working++;
            if (item.attentionKind) value.waiting++;
            if (item.status === "idle") value.idle++;
            if (item.status === "unknown") value.unknown++;
            if ((snoozed[item.id] || 0) > now) value.postponed++;
            const estimate = estimates.get(item.id);
            const evidence = evidenceFor(item, history.get(item.id));
            if (isIncluded(settings, item.id) && !item.attentionKind && item.status !== "busy" &&
                history.get(item.id)?.assistant?.trim() && estimate?.needsAttention && estimate.confidence !== "low" &&
                estimate.evidence === evidence && reviewed[item.id] !== evidence) value.review++;
        }
        return value;
    };
    return { all: count(sessions), included: count(sessions.filter(item => isIncluded(settings, item.id))) };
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
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
            const server = createServer(socket => socket.end("focus-settings-v1\n"));
            const acquired = await new Promise((resolve, reject) => {
                server.once("error", error => error.code === "EADDRINUSE" ? resolve(false) : reject(error));
                server.listen(this.port, "127.0.0.1", () => resolve(true));
            });
            if (acquired) return () => new Promise(resolve => server.close(resolve));
            await new Promise((resolve, reject) => {
                const socket = createConnection({ port: this.port, host: "127.0.0.1" });
                let banner = "";
                socket.setTimeout(500, () => socket.destroy(new Error("Settings lock timed out.")));
                socket.on("data", chunk => {
                    banner += chunk.toString();
                    if (banner.length > 100) socket.destroy(new Error("Settings lock belongs to another service."));
                });
                socket.once("error", error => error.code === "ECONNREFUSED" ? resolve() : reject(error));
                socket.once("end", () => banner === "focus-settings-v1\n" ? resolve() : reject(new Error("Settings lock belongs to another service.")));
            });
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new FocusError("settings_busy", "Focus settings are busy. Nothing was changed; try again.");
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
