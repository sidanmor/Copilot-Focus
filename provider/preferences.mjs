import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { acquireSettingsLock } from "./settings-lock.mjs";
import { defaultSuggestionSettings, validateSuggestionSettings } from "./preferences-schema.js";

export class SuggestionSettings {
    constructor(directory = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"),
        "extension-data", "next-prompt-suggestions")) {
        this.directory = directory;
        this.path = join(directory, "settings.json");
        this.port = 20000 + parseInt(createHash("sha256").update(JSON.stringify(this.path)).digest("hex").slice(0, 8), 16) % 10000;
    }

    async read() {
        let text;
        try { text = await readFile(this.path, "utf8"); }
        catch (error) { if (error.code === "ENOENT") return defaultSuggestionSettings(); throw error; }
        if (text.length > 16384) throw new Error("Stored suggestion settings are oversized. They were not reset.");
        return validateSuggestionSettings(JSON.parse(text));
    }

    async update(input, listModels) {
        validateSuggestionSettings(input);
        const candidate = structuredClone(input);
        if (candidate.model !== "auto" && !(await listModels()).some(item => item.id === candidate.model)) {
            throw Object.assign(new Error("This suggestion model is unavailable. Refresh models or choose Auto."),
                { code: "invalid_model", status: 400 });
        }
        const release = await acquireSettingsLock(this.port);
        try {
            const current = await this.read();
            if (current.revision !== candidate.revision) {
                throw Object.assign(new Error("Suggestion settings changed in another view. Reset draft and review before saving."),
                    { code: "stale_settings", status: 409 });
            }
            const value = { ...candidate, revision: current.revision + 1 };
            const temporary = `${this.path}.${randomUUID()}.tmp`;
            await mkdir(this.directory, { recursive: true, mode: 0o700 });
            try {
                await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
                await rename(temporary, this.path);
            } finally {
                try { await unlink(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
            }
            return value;
        } finally { await release(); }
    }
}
