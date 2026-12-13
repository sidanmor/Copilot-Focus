import { createServer, createConnection } from "node:net";

export async function acquireSettingsLock(port) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
        const server = createServer(socket => socket.end("focus-settings-v1\n"));
        const acquired = await new Promise((resolve, reject) => {
            server.once("error", error => error.code === "EADDRINUSE" ? resolve(false) : reject(error));
            server.listen(port, "127.0.0.1", () => resolve(true));
        });
        if (acquired) return () => new Promise(resolve => server.close(resolve));
        await new Promise((resolve, reject) => {
            const socket = createConnection({ port, host: "127.0.0.1" });
            let banner = "";
            socket.setTimeout(500, () => socket.destroy(new Error("Settings lock timed out.")));
            socket.on("data", chunk => {
                banner += chunk.toString();
                if (banner.length > 100) socket.destroy(new Error("Settings lock belongs to another service."));
            });
            // A releasing owner can disappear before sending its banner. Retry the bind, not ownership.
            socket.once("error", error => error.code === "ECONNREFUSED" ||
                (error.code === "ECONNRESET" && !banner) ? resolve() : reject(error));
            socket.once("end", () => !banner || banner === "focus-settings-v1\n" ? resolve() :
                reject(new Error("Settings lock belongs to another service.")));
        });
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Object.assign(new Error("Settings are busy. Nothing was changed; try again."), { code: "settings_busy" });
}
