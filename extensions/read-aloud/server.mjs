import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { canvasContentSecurityPolicy } from "../../provider/canvas-security.mjs";
import { localSpeech } from "./local-speech.mjs";
import { ReadAloudSettings } from "./preferences.mjs";

const maxSpeechRequestBytes = 96 * 1024;
const maxSettingsRequestBytes = 16 * 1024;

export async function startReadAloudServer(store, speech = localSpeech, settings = new ReadAloudSettings()) {
    const token = randomBytes(32).toString("hex");
    const assets = new Map(await Promise.all([
        ["/", "ui.html", "text/html; charset=utf-8"],
        ["/ui.js", "ui.js", "text/javascript; charset=utf-8"],
        ["/answer.mjs", "answer.mjs", "text/javascript; charset=utf-8"],
        ["/ui.css", "ui.css", "text/css; charset=utf-8"],
        ["/settings.css", "../../provider/settings.css", "text/css; charset=utf-8"],
        ["/settings-popover.js", "../../provider/settings-popover.js", "text/javascript; charset=utf-8"],
        ["/conversation.js", "../../conversation.js", "text/javascript; charset=utf-8"],
    ].map(async ([route, file, type]) =>
        [route, { type, body: await readFile(new URL(file, import.meta.url)) }])));
    let origin;
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", `${canvasContentSecurityPolicy}; media-src blob:`);
        const json = (status, data) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(data));
        };
        try {
            if (req.headers.host !== new URL(origin).host ||
                (req.headers.origin && req.headers.origin !== origin)) {
                return json(403, { error: "Invalid request origin." });
            }
            const url = new URL(req.url, origin);
            if (req.method === "GET" && url.pathname === "/favicon.ico") {
                res.writeHead(204);
                return res.end();
            }
            if (req.method === "GET" && assets.has(url.pathname)) {
                const asset = assets.get(url.pathname);
                res.writeHead(200, { "Content-Type": asset.type });
                return res.end(asset.body);
            }
            const supplied = req.headers["x-read-aloud-token"] || url.searchParams.get("token");
            if (typeof supplied !== "string" || !/^[0-9a-f]{64}$/.test(supplied) ||
                !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
                return json(403, { error: "Invalid access token." });
            }
            if (req.method === "GET" && url.pathname === "/api/state") {
                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify(store.snapshot()));
            }
            if (req.method === "GET" && url.pathname === "/api/settings") {
                return json(200, await settings.read());
            }
            if (req.method === "POST" && url.pathname === "/api/settings") {
                if (req.headers["content-type"] !== "application/json") {
                    return json(415, { error: "JSON required." });
                }
                if (!/^\d+$/.test(req.headers["content-length"] ?? "") ||
                    Number(req.headers["content-length"]) > maxSettingsRequestBytes) {
                    return json(413, { error: "Settings request is too large." });
                }
                const chunks = [];
                let size = 0;
                for await (const chunk of req) {
                    size += chunk.length;
                    if (size > maxSettingsRequestBytes) return json(413, { error: "Settings request is too large." });
                    chunks.push(chunk);
                }
                let input;
                try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
                catch { return json(400, { error: "Invalid JSON." }); }
                try { return json(200, await settings.update(input)); }
                catch (error) {
                    if (error.status) return json(error.status, { error: error.message });
                    throw error;
                }
            }
            if (req.method === "GET" && url.pathname === "/api/voices") {
                return json(200, { voices: speech ? await speech.voices() : [] });
            }
            if (req.method === "POST" && url.pathname === "/api/audio" && speech) {
                if (req.headers["content-type"] !== "application/json") {
                    return json(415, { error: "JSON required." });
                }
                if (!/^\d+$/.test(req.headers["content-length"] ?? "") ||
                    Number(req.headers["content-length"]) > maxSpeechRequestBytes) {
                    return json(413, { error: "This answer is too long to prepare seekable audio." });
                }
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                let input;
                try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
                catch { return json(400, { error: "Invalid JSON." }); }
                if (typeof input?.voice !== "string" || !input.voice.trim() ||
                    typeof input?.text !== "string" || !input.text.trim()) {
                    return json(400, { error: "A voice and answer text are required." });
                }
                const controller = new AbortController();
                res.once("close", () => controller.abort());
                const audio = await speech.render(input.voice, input.text, controller.signal);
                return json(200, audio);
            }
            if (req.method === "GET" && url.pathname === "/events") {
                res.writeHead(200, {
                    "Content-Type": "text/event-stream; charset=utf-8",
                    "Connection": "keep-alive",
                });
                const send = state => res.write(`data: ${JSON.stringify(state)}\n\n`);
                send(store.snapshot());
                const unsubscribe = store.subscribe(send);
                const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 20000);
                heartbeat.unref();
                res.on("close", () => {
                    clearInterval(heartbeat);
                    unsubscribe();
                });
                return;
            }
            json(404, { error: "Not found." });
        } catch (error) {
            if (res.destroyed) return;
            if (res.headersSent) return res.end();
            json(500, { error: error.message });
        }
    });
    server.requestTimeout = 15000;
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    return {
        url: `${origin}/?token=${token}`,
        close: async () => {
            await new Promise((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
                server.closeAllConnections();
            });
        },
    };
}
