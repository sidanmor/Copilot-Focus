import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./windows-speech.ps1", import.meta.url));

function run(request, signal) {
    return new Promise((resolve, reject) => {
        const child = execFile("powershell.exe", [
            "-NoProfile", "-NonInteractive", "-File", script,
        ], { windowsHide: true, timeout: 90000, maxBuffer: 128 * 1024 * 1024, signal }, (error, stdout) => {
            if (error) return reject(new Error("Local Windows speech did not complete."));
            try { resolve(JSON.parse(stdout)); }
            catch { reject(new Error("Local Windows speech returned invalid data.")); }
        });
        child.stdin.on("error", reject);
        child.stdin.end(JSON.stringify(request), "utf8");
    });
}

export const localSpeech = process.platform === "win32" ? {
    voices: signal => run({ list: true }, signal),
    render: (voice, text, signal) => run({ voice, text }, signal),
} : undefined;
