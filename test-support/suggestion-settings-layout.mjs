import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Use an existing Playwright installation without adding a runtime dependency.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const fixtureProcess = spawn(process.execPath, [fileURLToPath(new URL("./ui-fixture.mjs", import.meta.url))], {
    cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "pipe"],
});
let browser, fixture, stderr = "";
fixtureProcess.stderr.on("data", chunk => { stderr += chunk; });
try {
    fixture = await new Promise((resolve, reject) => {
        let output = "";
        fixtureProcess.stdout.on("data", chunk => {
            output += chunk;
            if (output.includes("\n")) resolve(JSON.parse(output.split("\n")[0]));
        });
        fixtureProcess.once("exit", code => reject(new Error(`Fixture exited ${code}: ${stderr}`)));
    });
    const state = async () => (await fetch(new URL("/fixture", fixture.url))).json();
    const nativeUrl = (await state()).nativeUrl;
    browser = await chromium.launch({
        headless: true,
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    });
    const evidence = [];
    for (const width of [900, 320]) {
        for (const view of ["Focus", "Next prompts"]) {
            const page = await browser.newPage({ viewport: { width, height: 1000 } });
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            const focus = view === "Focus";
            await page.goto(focus ? fixture.url : nativeUrl);
            await page.locator(focus ? "#prompt-cards .prompt-card" : "#suggestions .card").first().waitFor();
            const triggerId = focus ? "prompt-settings-toggle" : "suggestion-settings-toggle";
            const trigger = page.locator(`#${triggerId}`);
            const container = page.locator(focus ? "#prompt-settings" : "#suggestion-settings");
            const form = container.locator("form");
            const auto = page.locator(focus ? "#prompt-auto" : "#enabled").locator("..");
            const autoBox = await auto.boundingBox(), triggerBox = await trigger.boundingBox();
            assert.ok(Math.abs(autoBox.y + autoBox.height / 2 - triggerBox.y - triggerBox.height / 2) <= 1,
                `${view} ${width}px: settings and Auto share a row`);
            assert.ok(triggerBox.x >= autoBox.x + autoBox.width, `${view}: settings follows Auto`);
            assert.ok(triggerBox.x + triggerBox.width <= width, `${view}: controls fit the narrow viewport`);
            assert.equal(await trigger.getAttribute("aria-controls"), await container.getAttribute("id"));
            assert.equal(await trigger.getAttribute("aria-expanded"), "false");
            assert.equal(await form.isVisible(), false);
            const originalCards = (await state()).suggestions.root.suggestions;
            await trigger.focus();
            await trigger.press("Enter");
            await form.waitFor({ state: "visible" });
            await page.waitForFunction(id => document.getElementById(id).getAttribute("aria-expanded") === "true", triggerId);
            await page.waitForFunction(id => !document.getElementById(id).querySelector('button[name="save"]').disabled,
                await container.getAttribute("id"));
            assert.equal(await container.locator("summary").isVisible(), false, "only the external trigger is exposed");
            const formBox = await form.boundingBox(), containerBox = await container.boundingBox();
            assert.ok(formBox.y >= triggerBox.y + triggerBox.height, `${view}: expanded form stays below controls`);
            assert.ok(Math.abs(formBox.width - containerBox.width) <= 2, `${view}: form uses the full content width`);
            assert.ok(formBox.x >= 0 && formBox.x + formBox.width <= width, `${view}: form is not clipped`);
            const guidance = `${view} at ${width}px: keep this settings draft.`;
            await form.getByLabel("Additional guidance").fill(guidance);
            await trigger.press("Space");
            await form.waitFor({ state: "hidden" });
            assert.equal(await trigger.getAttribute("aria-expanded"), "false");
            await trigger.click();
            await form.waitFor({ state: "visible" });
            assert.equal(await form.getByLabel("Additional guidance").inputValue(), guidance, "toggling preserves drafts");
            await form.getByRole("button", { name: "Save", exact: true }).click();
            await form.locator(".save-status").filter({ hasText: "Saved." }).waitFor();
            const saved = await state();
            assert.equal(saved.suggestionSettings.guidance, guidance, "the existing save path still persists");
            assert.deepEqual(saved.suggestions.root.suggestions, originalCards, "opening and saving do not regenerate");
            assert.deepEqual(saved.actions, [], "settings never send");
            assert.deepEqual(errors, []);
            evidence.push(`${view} ${width}px: same-row trigger, full-width form, keyboard toggle, draft retained, saved without sending`);
            await page.close();
        }
    }
    console.log(evidence.join("\n"));
} finally {
    await browser?.close();
    if (fixtureProcess.exitCode === null) {
        const exited = once(fixtureProcess, "exit");
        fixtureProcess.kill();
        await exited;
    }
    if (fixture?.directory) await rm(fixture.directory, { recursive: true, force: true });
}
