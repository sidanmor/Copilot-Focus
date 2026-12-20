// Isolated recording fixture: real renderer, synthetic state, no SDK or inference.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const roster = [
    { id: "cache", name: "API cache plan", parentId: null, depth: 0 },
    { id: "tests", name: "Validation checklist", parentId: "cache", depth: 1 },
    { id: "notes", name: "Release notes", parentId: null, depth: 0 },
].map(item => ({ ...item, status: "idle", appUrl: `ghapp://sessions/demo-${item.id}`, included: true }));
let settings = { revision: 1, defaultIncluded: true, statisticsScope: "all", guidance: "", sessions: {} };
const choice = {
    sessionId: "cache", rootId: "cache", evidence: "demo-cache", minutes: 4,
    readingMinutes: 2, actionMinutes: 2, switchMinutes: 0, effort: "low",
    confidence: "high", source: "AI estimate", fits: true, explicit: false,
    reason: "The requested cache comparison is ready for your decision. Its estimated four-minute review fits the available window; staying in this project avoids a context switch.",
    nextAction: "Review the cache tradeoffs and choose the next question.",
};
const files = new Set([
    "index.html", "app.js", "style.css", "conversation.js", "prompts.js",
    "settings-ui.js", "selection.mjs", "navigation.mjs",
    "provider/settings-ui.js", "provider/settings-popover.js", "provider/preferences-schema.js", "provider/settings.css",
]);
function state() {
    const counts = { total: 3, working: 0, waiting: 0, review: 2, postponed: 0, idle: 3, unknown: 0 };
    return {
        monitorVersion: 5, canEditSettings: true, phase: "ready", stale: false,
        hostSessionId: "cache", monitoredCount: 3, historyCount: 3, updatedAt: Date.now(),
        sourceUpdatedAt: Date.now(), errors: {}, settings, historySource: "indexed",
        calendar: { known: true, workingHoursKnown: true, workingTimeZone: "UTC", inMeeting: false,
            freeUntil: Date.now() + 30 * 60000, checkedAt: Date.now(), limitReason: "meeting" },
        roster, family: roster.slice(0, 2), choice, ranked: [choice],
        families: { cache: roster.slice(0, 2) }, statistics: { all: counts, included: counts },
    };
}
const shell = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Why Focus</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f0f3f8;color:#182435;font-family:Segoe UI,system-ui,sans-serif}
header{height:104px;padding:20px 46px;display:flex;justify-content:space-between;align-items:center}
h1{font-size:30px;margin:0 0 5px;letter-spacing:-.7px}.sub{color:#596a80;font-size:16px}
.tag{font-size:14px;color:#51647c;border:1px solid #ccd5e2;border-radius:20px;padding:8px 14px;background:white}
iframe{display:block;width:1508px;height:754px;margin:0 46px;border:1px solid #cdd7e4;border-radius:14px;background:#0d1117}
footer{height:142px;padding:19px 46px;display:flex;gap:20px;align-items:center}
.step{background:#0969da;color:white;border-radius:12px;width:50px;height:50px;display:grid;place-items:center;font-size:24px;flex-shrink:0}
#caption{font-size:24px;line-height:1.4;font-weight:600;max-width:1400px}#detail{font-size:16px;color:#596a80;margin-top:6px}
</style><header><div><h1>Focus: the right session for your next window</h1>
<div class="sub">A recommendation for your attention, not another task list</div></div>
<div class="tag">Synthetic demo &middot; real Focus renderer</div></header>
<iframe id="canvas" title="Focus canvas" src="/"></iframe>
<footer><div class="step" id="step">1</div><div><div id="caption">Choose where your attention helps next.</div>
<div id="detail">Illustrative sessions and calendar. No live data, model calls, sends or approvals.</div></div></footer></html>`;
const server = createServer(async (req, res) => {
    const json = (value, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
    try {
        if (req.method === "GET") {
            if (req.url === "/demo") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end(shell); }
            const file = req.url === "/" ? "index.html" : req.url.slice(1);
            if (!files.has(file)) return json({ error: "Not found" }, 404);
            res.writeHead(200, { "Content-Type": file.endsWith(".css") ? "text/css" : file.endsWith(".html") ? "text/html" : "text/javascript" });
            return res.end(await readFile(new URL(file, root)));
        }
        let body = ""; for await (const chunk of req) body += chunk;
        const { action, input = {} } = JSON.parse(body);
        if (action === "focus_state") return json(state());
        if (action === "draft") return json({ message: "" });
        if (action === "conversation") return json({ available: true, canSend: true, source: "live", links: [], messages: [
            { id: "u", role: "user", content: "Compare local and shared caching. Do not edit files." },
            { id: "a", role: "assistant", content: "## Ready for your decision\n\nA **bounded local cache** is simplest for one instance. A shared cache supports multiple instances, with additional operational cost.\n\n- Define expiry and invalidation.\n- Measure memory use and stale reads.\n- Keep the first rollout reversible.\n\nChoose the approach before implementation." },
        ] });
        if (action === "prompts") return json({ sessionId: input.sessionId, providerId: "demo-provider", delivery: "native",
            available: true, revision: 1, enabled: true, status: "ready", message: "", canAddMore: true, canRegenerate: true,
            suggestions: [{ id: "compare", label: "Compare the tradeoffs", prompt: "Compare consistency, latency and operational cost. Do not edit files." }] });
        if (action === "settings") {
            if (input.action !== "save") throw new Error("This recording only demonstrates guidance drafts.");
            settings = { ...settings, revision: settings.revision + 1, guidance: input.guidance, defaultIncluded: input.defaultIncluded };
            return json(settings);
        }
        throw new Error(`Unsupported recording action: ${action}`);
    } catch (error) { json({ error: error.message }, 400); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
console.log(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/demo` }));
setTimeout(() => { server.closeAllConnections(); server.close(); }, 180000).unref();
