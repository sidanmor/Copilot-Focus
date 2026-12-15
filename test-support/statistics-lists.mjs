import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const child = spawn(process.execPath, [fileURLToPath(new URL("./ui-fixture.mjs", import.meta.url))], {
    cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "pipe"],
});
let browser, fixture, stderr = "";
child.stderr.on("data", chunk => { stderr += chunk; });
try {
    fixture = await new Promise((resolve, reject) => {
        let output = "";
        child.stdout.on("data", chunk => {
            output += chunk;
            if (output.includes("\n")) resolve(JSON.parse(output.split("\n")[0]));
        });
        child.once("exit", code => reject(new Error(`Fixture exited ${code}: ${stderr}`)));
    });
    const state = async () => (await fetch(new URL("/fixture", fixture.url))).json();
    const configure = async value => {
        const response = await fetch(new URL("/fixture", fixture.url), { method: "POST", body: JSON.stringify(value) });
        assert.equal(response.status, 200);
    };
    const assertRightAligned = async row => {
        const bounds = await row.evaluate(element => {
            const title = element.querySelector(".status-session-title").getBoundingClientRect();
            const name = element.querySelector("a").getBoundingClientRect();
            const label = element.querySelector(".status-session-workspace").getBoundingClientRect();
            return { rightGap: title.right - label.right, gap: label.left - name.right,
                topGap: Math.abs(name.top - label.top), overflowing: element.scrollWidth > element.clientWidth };
        });
        assert.ok(Math.abs(bounds.rightGap) < 1, "workspace label aligns to the row's right edge");
        assert.ok(bounds.gap >= 11, "workspace stays to the right of the session name");
        assert.ok(bounds.topGap <= 4, "workspace stays on the session name's first line");
        assert.equal(bounds.overflowing, false, "long names and labels fit the row");
    };
    browser = await chromium.launch({ headless: true,
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
    for (const width of [900, 320]) {
        const page = await browser.newPage({ viewport: { width, height: 1000 } });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(fixture.url);
        const button = key => page.locator(`[data-session-status="${key}"]`);
        const list = page.locator("#status-session-list");
        const panel = page.locator("#status-sessions");
        await page.waitForFunction(() => !document.querySelector('[data-session-status="working"]').disabled);
        assert.equal(await page.locator("[data-session-status]").first().getAttribute("data-session-status"), "review");
        await page.locator("#session-statistics").focus();
        await page.keyboard.press("Tab");
        assert.equal(await button("review").evaluate(element => element === document.activeElement), true,
            "Review is first in keyboard navigation as well as the displayed order");
        const card = page.locator(".prompt-card").first();
        await card.getByRole("button", { name: /Edit/ }).click();
        await card.locator("textarea").fill("Keep this prompt edit.");
        await page.locator("#message").fill("Keep this message draft.");
        const original = await state();
        const cases = {
            working: ["Build running"], waiting: ["Quick decision"], review: ["Release planning", "Nested implementation"],
            postponed: ["Nested implementation"], idle: ["Release planning", "Nested implementation"], unknown: [],
        };
        const workspaces = { "Build running": "demo/build-tools", "Release planning": "demo/release-tools",
            "Nested implementation": "Plan notes" };
        for (const [key, names] of Object.entries(cases)) {
            await button(key).click();
            assert.equal(await button(key).getAttribute("aria-expanded"), "true");
            assert.equal(await page.locator(`#count-${key}`).textContent(), String(names.length));
            assert.deepEqual(await list.locator("a").allTextContents(), names);
            assert.equal(await panel.locator("#status-sessions-scope").count(), 0, "scope is not repeated in the list");
            assert.equal(await panel.getByText("All sessions", { exact: true }).count(), 0);
            assert.equal(await page.locator('#session-statistics [aria-expanded="true"]').count(), 1);
            for (const anchor of await list.locator("a").all()) assert.match(await anchor.getAttribute("href"), /^ghapp:\/\/sessions\//);
            for (const row of await list.locator("li").all()) {
                const name = await row.locator("a").textContent();
                const workspace = row.locator(".status-session-workspace");
                if (workspaces[name]) {
                    assert.equal(await workspace.textContent(), workspaces[name]);
                    assert.equal(await workspace.getAttribute("title"), workspaces[name]);
                    await assertRightAligned(row);
                } else assert.equal(await workspace.count(), 0, "no placeholder is shown without repository/folder metadata");
            }
            if (key === "postponed") {
                assert.match(await list.textContent(), /Nested under Release planning/);
                await configure({ parentName: "Renamed parent" });
                await list.getByText("Nested under Renamed parent", { exact: true }).waitFor();
                assert.deepEqual(await list.locator("a").allTextContents(), ["Nested implementation"]);
                await configure({ parentName: "Release planning" });
                await list.getByText("Nested under Release planning", { exact: true }).waitFor();
            }
            if (!names.length) assert.match(await page.locator("#status-sessions-empty").textContent(), /No unknown sessions/);
        }
        await button("unknown").click();
        assert.equal(await panel.isVisible(), false, "clicking the same count closes its list");
        await button("working").focus();
        await button("working").press("Enter");
        assert.equal(await panel.isVisible(), true);
        await page.getByRole("button", { name: "Close session list" }).click();
        assert.equal(await button("working").evaluate(element => element === document.activeElement), true);
        await button("waiting").click();
        await list.getByRole("link", { name: "Quick decision" }).focus();
        for (let poll = 0; poll < 2; poll++) await page.waitForResponse(response => {
            const request = response.request();
            return request.method() === "POST" && request.url().endsWith("/api") && request.postDataJSON()?.action === "focus_state";
        });
        assert.equal(await list.getByRole("link", { name: "Quick decision" }).evaluate(element => element === document.activeElement),
            true, "ordinary monitor refresh preserves list keyboard focus");
        await button("working").click();
        await list.getByRole("link", { name: "Build running" }).focus();
        const longWorkspace = `example-organization/${"long-repository-name-".repeat(10)}`;
        await configure({ workspaceName: longWorkspace });
        await list.getByText(longWorkspace, { exact: true }).waitFor();
        await assertRightAligned(list.locator("li"));
        assert.equal(await list.getByRole("link", { name: "Build running" }).evaluate(element => element === document.activeElement),
            true, "metadata refresh preserves link focus");
        const clipped = await list.locator(".status-session-workspace").evaluate(element => element.scrollWidth > element.clientWidth);
        assert.equal(clipped, true, "long labels truncate while their full value remains in the tooltip");
        await configure({ workspaceName: null });
        await page.waitForFunction(() => !document.querySelector("#status-session-list .status-session-workspace"));
        assert.deepEqual(await list.locator("a").allTextContents(), ["Build running"]);
        await configure({ workspaceName: "demo/build-tools" });
        await list.getByText("demo/build-tools", { exact: true }).waitFor();
        await page.locator("#settings-summary").click();
        await page.locator('#session-options input[data-id="working"]').uncheck();
        await page.waitForFunction(() => !document.getElementById("statistics-scope").disabled);
        await page.locator("#settings-summary").click();
        assert.deepEqual(await list.locator("a").allTextContents(), ["Build running"], "All sessions retains excluded sessions");
        await page.locator("#statistics-scope").selectOption("included");
        await page.waitForFunction(() => document.getElementById("count-working").textContent === "0");
        assert.deepEqual(await list.locator("a").allTextContents(), []);
        assert.equal(await panel.getByText("Focus sessions", { exact: true }).count(), 0);
        assert.equal(await page.locator("#status-sessions-empty").textContent(), "No working sessions.");
        await page.locator("#statistics-scope").selectOption("all");
        await page.waitForFunction(() => document.getElementById("count-working").textContent === "1");
        await button("unknown").click();
        await configure({ workingStatus: "unknown" });
        await page.waitForFunction(() => document.getElementById("count-unknown").textContent === "1");
        assert.deepEqual(await list.locator("a").allTextContents(), ["Build running"], "an open list follows native status changes");
        await configure({ stale: true });
        await page.getByText("Session data is stale. Waiting for current monitor data.", { exact: true }).waitFor();
        assert.deepEqual(await list.locator("a").allTextContents(), []);
        assert.equal(await button("unknown").isDisabled(), true);
        await configure({ stale: false, legacyStatistics: true });
        await page.getByText(/Session lists need an updated monitor/).waitFor();
        assert.deepEqual(await list.locator("a").allTextContents(), [], "an old monitor cannot produce a fabricated empty/current list");
        await configure({ legacyStatistics: false });
        await list.getByRole("link", { name: "Build running" }).waitFor();
        assert.equal(await page.locator("#message").inputValue(), "Keep this message draft.");
        assert.equal(await card.locator("textarea").inputValue(), "Keep this prompt edit.");
        const after = await state();
        assert.deepEqual(after.actions, [], "filtering and browsing never send, mark reviewed or snooze");
        assert.deepEqual(after.suggestions, original.suggestions);
        assert.deepEqual(errors, []);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "buttons and lists fit the viewport");
        await configure({ workingStatus: "busy" });
        await page.locator("#settings-summary").click();
        await page.locator('#session-options input[data-id="working"]').check();
        await page.waitForFunction(() => !document.getElementById("statistics-scope").disabled);
        console.log(`Focus ${width}px: right-aligned repository/folder labels, optional/long/live metadata, compact scope, status lists and retained drafts passed`);
        await page.close();
    }
} finally {
    await browser?.close();
    if (child.exitCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
    }
    if (fixture?.directory) await rm(fixture.directory, { recursive: true, force: true });
}
