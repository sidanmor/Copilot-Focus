import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, unlink, access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function providerDirectory() {
    return join(process.env.COPILOT_HOME || join(homedir(), ".copilot"),
        "extension-data", "next-prompt-suggestions", "providers");
}

function providerPath(directory, sessionId) {
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256) throw new Error("Invalid suggestions session.");
    return join(directory, `${createHash("sha256").update(sessionId).digest("hex")}.json`);
}

export async function readProvider(sessionId, directory = providerDirectory()) {
    let text;
    try { text = await readFile(providerPath(directory, sessionId), "utf8"); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (text.length > 4096) throw new Error("Suggestion provider registration is oversized.");
    const value = JSON.parse(text);
    if (value?.version !== 1 || value.sessionId !== sessionId ||
        typeof value.providerId !== "string" || !/^[0-9a-f-]{36}$/.test(value.providerId) ||
        typeof value.token !== "string" || !/^[0-9a-f]{64}$/.test(value.token) ||
        typeof value.origin !== "string" || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value.origin) ||
        new URL(value.origin).origin !== value.origin) {
        throw new Error("Invalid session-scoped suggestion provider registration.");
    }
    try { await access(`${providerPath(directory, sessionId)}.${value.providerId}.lease`); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    return value;
}

export async function publishProvider({ sessionId, providerId, url, directory = providerDirectory() }) {
    const address = new URL(url);
    const path = providerPath(directory, sessionId);
    const value = { version: 1, sessionId, providerId, origin: address.origin,
        token: address.searchParams.get("token") };
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const lease = `${path}.${providerId}.lease`;
    await writeFile(lease, "", { mode: 0o600 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, path);
    return async () => {
        try { await unlink(lease); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
    };
}
