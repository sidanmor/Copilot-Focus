import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { acquireSettingsLock } from "../../provider/settings-lock.mjs";

export const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function defaultReadAloudSettings() {
    return {
        revision: 0,
        voiceId: "",
        voiceName: "Microsoft Mark - English (United States)",
        voiceLang: "en-US",
        speed: 1,
        openAutomatically: false,
    };
}

export function validateReadAloudSettings(value) {
    const keys = ["revision", "voiceId", "voiceName", "voiceLang", "speed", "openAutomatically"];
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)) ||
        !Number.isInteger(value.revision) || value.revision < 0 ||
        typeof value.voiceId !== "string" || value.voiceId.length > 300 ||
        typeof value.voiceName !== "string" || !value.voiceName.trim() || value.voiceName.length > 200 ||
        typeof value.voiceLang !== "string" || value.voiceLang.length > 35 ||
        (value.voiceLang !== "" && !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value.voiceLang)) ||
        !speedOptions.includes(value.speed) || typeof value.openAutomatically !== "boolean") {
        throw new Error("Choose valid Read aloud settings.");
    }
    return value;
}

export class ReadAloudSettings {
    constructor(directory = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"),
        "extension-data", "read-aloud")) {
        this.directory = directory;
        this.path = join(directory, "settings.json");
        this.lockPort = 20000 + parseInt(createHash("sha256").update(this.path).digest("hex").slice(0, 8), 16) % 10000;
    }

    async read() {
        let text;
        try { text = await readFile(this.path, "utf8"); }
        catch (error) { if (error.code === "ENOENT") return defaultReadAloudSettings(); throw error; }
        if (text.length > 16384) throw new Error("Stored Read aloud settings are oversized. They were not reset.");
        return validateReadAloudSettings(JSON.parse(text));
    }

    async update(input) {
        validateReadAloudSettings(input);
        const release = await acquireSettingsLock(this.lockPort);
        try {
            const current = await this.read();
            if (current.revision !== input.revision) {
                throw Object.assign(new Error("Read aloud settings changed in another view. Reload and review before saving."),
                    { status: 409 });
            }
            const value = { ...input, revision: current.revision + 1 };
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
