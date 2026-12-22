import { createServer } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { SuggestionError } from "./suggestions.mjs";
import { publishProvider } from "./registry.mjs";
import { SuggestionSettings } from "./preferences.mjs";
import { listSuggestionModels } from "./generate.mjs";
import { canvasContentSecurityPolicy } from "./canvas-security.mjs";
import { PluginUpdates } from "./updates.mjs";

export async function startSuggestionServer({ controller, features, advertise = false, registryDirectory,
    settings = new SuggestionSettings(), listModels = listSuggestionModels, updates = new PluginUpdates() }) {
    const providerId = randomUUID();
    const token = randomBytes(32).toString("hex");
    const assets = new Map(await Promise.all([
        ["/", "ui.html", "text/html; charset=utf-8"],
        ["/ui.js", "ui.js", "text/javascript; charset=utf-8"],
        ["/ui.css", "ui.css", "text/css; charset=utf-8"],
        ["/settings-ui.js", "settings-ui.js", "text/javascript; charset=utf-8"],
        ["/settings-popover.js", "settings-popover.js", "text/javascript; charset=utf-8"],
        ["/preferences-schema.js", "preferences-schema.js", "text/javascript; charset=utf-8"],
        ["/settings.css", "settings.css", "text/css; charset=utf-8"],
        ["/update-ui.js", "update-ui.js", "text/javascript; charset=utf-8"],
        ["/features-ui.js", "features-ui.js", "text/javascript; charset=utf-8"],
    ].map(async ([route, file, type]) =>
        [route, { type, body: await readFile(new URL(file, import.meta.url)) }])));
    let origin;
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", canvasContentSecurityPolicy);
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
            if (req.method === "GET" && url.pathname !== "/" && assets.has(url.pathname)) {
                const asset = assets.get(url.pathname);
                res.writeHead(200, { "Content-Type": asset.type });
                return res.end(asset.body);
            }
            const supplied = req.headers["x-suggestions-token"] || url.searchParams.get("token");
            if (typeof supplied !== "string" || !/^[0-9a-f]{64}$/.test(supplied) ||
                !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
                return json(403, { error: "Invalid access token." });
            }
            if ((req.headers["x-suggestions-session"] && req.headers["x-suggestions-session"] !== controller.sessionId) ||
                (req.headers["x-suggestions-provider"] && req.headers["x-suggestions-provider"] !== providerId)) {
                return json(409, { error: "This suggestion provider belongs to a different session or was reloaded." });
            }
            const apiResult = (value) => json(200, { ...value, sessionId: controller.sessionId, providerId });
            if (req.method === "GET" && url.pathname === "/") {
                res.writeHead(200, { "Content-Type": assets.get("/").type });
                return res.end(assets.get("/").body);
            }
            if (req.method === "GET" && url.pathname === "/api/settings") return apiResult(await settings.read());
            if (req.method === "GET" && url.pathname === "/api/models") return apiResult({ models: await listModels() });
            if (req.method === "GET" && url.pathname === "/api/update") return apiResult(await updates.status());
            if (req.method === "GET" && url.pathname === "/api/state") {
                await controller.syncSettings();
                return apiResult(controller.snapshot());
            }
            const featureRoutes = ["/api/features/generate", "/api/features/select"];
            if (url.pathname === "/api/features" || featureRoutes.includes(url.pathname)) {
                if (!features) return json(404, { error: "Feature suggestions are unavailable." });
                if (req.method === "GET" && url.pathname === "/api/features") return apiResult(features.snapshot());
            }
            if (req.method === "POST" && ["/api/select", "/api/enabled", "/api/regenerate", "/api/more", "/api/settings", "/api/update/dismiss", ...featureRoutes].includes(url.pathname)) {
                if (req.headers["content-type"] !== "application/json") return json(415, { error: "JSON required." });
                const chunks = [];
                let bytes = 0;
                for await (const chunk of req) {
                    bytes += chunk.length;
                    if (bytes > 16384) return json(413, { error: "Request too large." });
                    chunks.push(chunk);
                }
                let input;
                try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
                catch (error) {
                    if (!(error instanceof SyntaxError)) throw error;
                    return json(400, { error: "Invalid JSON." });
                }
                if (!input || typeof input !== "object" || Array.isArray(input)) return json(400, { error: "Object required." });
                if (url.pathname === "/api/update/dismiss") return apiResult(await updates.dismiss(input.version));
                if (url.pathname === "/api/features/generate") {
                    if (!Number.isInteger(input.revision) || (input.append !== undefined && typeof input.append !== "boolean")) {
                        return json(400, { error: "Feature revision required; append must be boolean." });
                    }
                    return apiResult(features.start(input));
                }
                if (url.pathname === "/api/features/select") {
                    if (typeof input.id !== "string" || !Number.isInteger(input.revision)) {
                        return json(400, { error: "Feature ID and revision required." });
                    }
                    return apiResult(await features.select(input));
                }
                if (url.pathname === "/api/settings") {
                    const saved = await settings.update(input, listModels);
                    await controller.syncSettings();
                    return apiResult(saved);
                }
                await controller.syncSettings();
                if (url.pathname === "/api/enabled") {
                    if (input.enabled !== null && typeof input.enabled !== "boolean") return json(400, { error: "Boolean enabled or null (saved default) required." });
                    controller.setEnabled(input.enabled);
                    return apiResult(controller.snapshot());
                }
                if (["/api/regenerate", "/api/more"].includes(url.pathname)) {
                    if (!Number.isInteger(input.revision)) return json(400, { error: "Revision required." });
                    return apiResult(await (url.pathname === "/api/more" ?
                        controller.moreIdeas(input) : controller.regenerate(input)));
                }
                if (typeof input.id !== "string" || !Number.isInteger(input.revision)) {
                    return json(400, { error: "Suggestion ID and revision required." });
                }
                return apiResult(await controller.select(input));
            }
            json(404, { error: "Not found." });
        } catch (error) {
            json(error instanceof SuggestionError ? error.status : error.status || 500, { error: error.message, code: error.code });
        }
    });
    server.requestTimeout = 15000;
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    const url = `${origin}/?token=${token}`;
    let unpublish;
    try {
        if (advertise) unpublish = await publishProvider({ sessionId: controller.sessionId, providerId, url, directory: registryDirectory });
    } catch (error) {
        await new Promise(resolve => server.close(resolve));
        throw error;
    }
    return {
        url,
        close: async () => {
            try { await unpublish?.(); }
            finally {
                await new Promise((resolve, reject) => {
                    server.close((error) => error ? reject(error) : resolve());
                    server.closeAllConnections();
                });
            }
        },
    };
}
