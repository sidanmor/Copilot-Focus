import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { acquireSettingsLock } from "./settings-lock.mjs";

// Legacy installs copy this directory without the plugin manifest; plugin.test checks version alignment.
export const pluginVersion = "1.1.0";
export const updateCommand = "copilot plugin update focus@sidanmor-focus";
const releaseApi = "https://api.github.com/repos/sidanmor/Copilot-Focus/releases/latest";
const releaseBase = "https://github.com/sidanmor/Copilot-Focus/releases/tag/";
const day = 24 * 60 * 60 * 1000;

function versionParts(value) {
    if (typeof value !== "string" || value.length > 128) throw new Error("Invalid semantic version.");
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
    if (!match || match[0] !== value || match[4]?.split(".").some(part => /^\d+$/.test(part) && /^0\d/.test(part))) {
        throw new Error("Invalid semantic version.");
    }
    return { core: match.slice(1, 4).map(BigInt), pre: match[4]?.split(".") || [] };
}

export function compareVersions(left, right) {
    const a = versionParts(left), b = versionParts(right);
    for (let index = 0; index < 3; index++) {
        if (a.core[index] !== b.core[index]) return a.core[index] > b.core[index] ? 1 : -1;
    }
    if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
    for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index++) {
        const x = a.pre[index], y = b.pre[index];
        if (x === y) continue;
        if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
        const numericX = /^\d+$/.test(x), numericY = /^\d+$/.test(y);
        if (numericX && numericY) return BigInt(x) > BigInt(y) ? 1 : -1;
        if (numericX !== numericY) return numericX ? -1 : 1;
        return x > y ? 1 : -1;
    }
    return 0;
}

function releaseInfo(tag) {
    const version = typeof tag === "string" ? tag.replace(/^v/, "") : "";
    if (versionParts(version).pre.length) throw new Error("Expected a stable release version.");
    return { version, tag, url: releaseBase + encodeURIComponent(tag) };
}

export class PluginUpdates {
    constructor({ directory = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"),
        "extension-data", "focus", "updates"), installedVersion = pluginVersion,
        fetchRelease = globalThis.fetch, now = Date.now, timeoutMs = 5000 } = {}) {
        versionParts(installedVersion);
        this.directory = directory;
        this.path = join(directory, "state.json");
        this.port = 30000 + parseInt(createHash("sha256").update(this.path).digest("hex").slice(0, 8), 16) % 10000;
        this.installedVersion = installedVersion;
        this.fetchRelease = fetchRelease;
        this.now = now;
        this.timeoutMs = timeoutMs;
    }

    async read() {
        let text;
        try { text = await readFile(this.path, "utf8"); }
        catch (error) {
            if (error.code === "ENOENT") return { schemaVersion: 1, checkedAt: null, release: null, dismissedVersion: null, error: null };
            throw error;
        }
        if (text.length > 8192) throw new Error("Stored update state is oversized. It was not reset.");
        const state = JSON.parse(text);
        if (!state || state.schemaVersion !== 1 ||
            !(state.checkedAt === null || Number.isSafeInteger(state.checkedAt) && state.checkedAt >= 0) ||
            !(state.error === null || typeof state.error === "string" && state.error.length <= 500) ||
            !(state.dismissedVersion === null || typeof state.dismissedVersion === "string") ||
            !(state.release === null || typeof state.release?.tag === "string")) {
            throw new Error("Invalid stored update state. It was not reset.");
        }
        if (state.dismissedVersion !== null) versionParts(state.dismissedVersion);
        if (state.release) state.release = releaseInfo(state.release.tag);
        return state;
    }

    async write(state) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const temporary = `${this.path}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
            await rename(temporary, this.path);
        } finally {
            try { await unlink(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
        }
    }

    async locked(action) {
        const release = await acquireSettingsLock(this.port);
        try { return await action(await this.read()); }
        finally { await release(); }
    }

    async status() {
        const state = await this.read();
        return {
            installedVersion: this.installedVersion,
            update: state.release && compareVersions(state.release.version, this.installedVersion) > 0 &&
                state.dismissedVersion !== state.release.version ? { ...state.release, command: updateCommand } : null,
            error: state.error,
        };
    }

    async dismiss(version) {
        await this.locked(async state => {
            if (typeof version !== "string" || version !== state.release?.version) {
                throw Object.assign(new Error("This update notification changed. Refresh and try again."),
                    { code: "stale_update", status: 409 });
            }
            await this.write({ ...state, dismissedVersion: version });
        });
        return this.status();
    }

    check() {
        if (!this.checking) this.checking = this.checkRelease().finally(() => { this.checking = null; });
        return this.checking;
    }

    async checkRelease() {
        const checkedAt = this.now();
        const reserved = await this.locked(async state => {
            if (state.checkedAt !== null && checkedAt >= state.checkedAt && checkedAt - state.checkedAt < day) return false;
            // Reserve before HTTP, then release the lock so other sessions and dismissal never wait on GitHub.
            await this.write({ ...state, checkedAt });
            return true;
        });
        if (!reserved) return;
        let release, failure;
        try {
            const response = await this.fetchRelease(releaseApi, {
                method: "GET", redirect: "error", signal: AbortSignal.timeout(this.timeoutMs),
                headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
                    "User-Agent": `Copilot-Focus/${this.installedVersion}` },
            });
            if (response.status === 404) {
                await response.body?.cancel();
                release = null;
            } else {
                if (!response.ok) {
                    await response.body?.cancel();
                    throw new Error(`GitHub release check returned HTTP ${response.status}.`);
                }
                const chunks = [];
                let bytes = 0;
                for await (const chunk of response.body) {
                    bytes += chunk.length;
                    if (bytes > 262144) throw new Error("GitHub release metadata is too large.");
                    chunks.push(chunk);
                }
                const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                if (value.draft !== false || value.prerelease !== false) throw new Error("GitHub did not return a stable public release.");
                release = releaseInfo(value.tag_name);
            }
        } catch (error) {
            failure = error;
        }
        await this.locked(async state => {
            if (state.checkedAt !== checkedAt) return;
            await this.write({ ...state, ...(failure ? {} : { release }),
                error: failure ? "Could not check GitHub for plugin updates. The next automatic attempt is in about 24 hours." : null });
        });
        if (failure) throw failure;
    }

    start(log) {
        if (this.timer) return;
        const check = () => { void this.check().catch(error => log(`Plugin update check: ${error.message}`)); };
        this.timer = setInterval(check, 60 * 60 * 1000);
        this.timer.unref();
        check();
    }

    stop() { clearInterval(this.timer); this.timer = null; }
}
