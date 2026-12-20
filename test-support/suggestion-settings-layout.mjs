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
            const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: width === 320 ? "dark" : "light" });
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            const focus = view === "Focus";
            await page.goto(focus ? fixture.url : nativeUrl);
            const firstCard = page.locator(focus ? "#prompt-cards .prompt-card" : "#suggestions .card").first();
            await firstCard.waitFor();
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
            const cardBefore = await firstCard.boundingBox();
            const originalCards = (await state()).suggestions.root.suggestions;
            await trigger.focus();
            await trigger.press("Enter");
            await form.waitFor({ state: "visible" });
            await page.waitForFunction(id => document.getElementById(id).getAttribute("aria-expanded") === "true", triggerId);
            await page.waitForFunction(id => !document.getElementById(id).querySelector('button[name="save"]').disabled,
                await container.getAttribute("id"));
            const popoverBox = await container.boundingBox(), cardAfter = await firstCard.boundingBox();
            assert.deepEqual(cardAfter, cardBefore, `${view}: opening the floating window does not shift cards`);
            assert.ok(Math.abs(popoverBox.y - triggerBox.y - triggerBox.height - 6) <= 1 ||
                Math.abs(popoverBox.y + popoverBox.height - triggerBox.y + 6) <= 1, `${view}: window anchors beside the trigger`);
            assert.ok(popoverBox.x >= 14 && popoverBox.x + popoverBox.width <= width - 14, `${view}: window fits the viewport`);
            assert.ok(popoverBox.y >= 14 && popoverBox.y + popoverBox.height <= 986,
                `${view} ${width}px: window fits vertically (${JSON.stringify(popoverBox)})`);
            assert.ok(popoverBox.width <= 420, `${view}: window stays compact on desktop`);
            const appearance = await container.evaluate(element => {
                const style = getComputedStyle(element);
                return { background: style.backgroundColor, radius: style.borderRadius, shadow: style.boxShadow,
                    padding: style.padding, overflow: style.overflowY, topLayer: element.matches(":popover-open") };
            });
            assert.notEqual(appearance.background, "rgba(0, 0, 0, 0)", `${view}: opaque themed window`);
            assert.equal(appearance.radius, "8px");
            assert.equal(appearance.padding, "14px");
            assert.notEqual(appearance.shadow, "none");
            assert.equal(appearance.overflow, "auto");
            assert.equal(appearance.topLayer, true, "native top layer avoids ancestor clipping");
            const guidance = `${view} at ${width}px: keep this settings draft.`;
            await form.getByLabel("Additional guidance").fill(guidance);
            await page.keyboard.press("Escape");
            await form.waitFor({ state: "hidden" });
            assert.equal(await trigger.getAttribute("aria-expanded"), "false");
            assert.equal(await trigger.evaluate(element => element === document.activeElement), true, "Escape returns focus to trigger");
            await trigger.click();
            await form.waitFor({ state: "visible" });
            assert.equal(await form.getByLabel("Additional guidance").inputValue(), guidance, "toggling preserves drafts");
            await form.getByLabel("Additional guidance").focus();
            await page.mouse.click(2, 2);
            await form.waitFor({ state: "hidden" });
            assert.equal(await trigger.getAttribute("aria-expanded"), "false", "outside click dismisses the window");
            await page.waitForFunction(id => document.activeElement === document.getElementById(id), triggerId);
            assert.equal(await trigger.evaluate(element => element === document.activeElement), true, "outside dismissal returns focus from the form");
            await trigger.focus();
            await trigger.press("Space");
            await form.waitFor({ state: "visible" });
            assert.equal(await form.getByLabel("Additional guidance").inputValue(), guidance, "outside dismissal preserves drafts");
            await trigger.click();
            await form.waitFor({ state: "hidden" });
            await trigger.click();
            await form.waitFor({ state: "visible" });
            await form.getByRole("button", { name: "Save", exact: true }).click();
            await form.locator(".save-status").filter({ hasText: "Saved." }).waitFor();
            const saved = await state();
            assert.equal(saved.suggestionSettings.guidance, guidance, "the existing save path still persists");
            assert.deepEqual(saved.suggestions.root.suggestions, originalCards, "opening and saving do not regenerate");
            assert.deepEqual(saved.actions, [], "settings never send");
            await page.setViewportSize({ width: 320, height: 480 });
            await page.waitForFunction(() => {
                const panel = document.querySelector(":popover-open");
                const box = panel.getBoundingClientRect();
                return box.x >= 14 && box.right <= innerWidth - 14 && box.y >= 14 && box.bottom <= innerHeight - 14;
            });
            assert.ok(await container.evaluate(element => element.scrollHeight > element.clientHeight), "short viewports scroll inside the window");
            assert.deepEqual(errors, []);
            evidence.push(`${view} ${width}px: Focus-style top-layer window, no layout shift, viewport fit, Escape/outside dismissal, draft retained, saved without sending`);
            await page.close();
        }
    }
    const context = await browser.newContext({ viewport: { width: 320, height: 480 }, colorScheme: "dark" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(fixture.readAloudUrl);
    const trigger = page.getByRole("button", { name: "Playback settings" });
    const panel = page.getByRole("dialog", { name: "Playback settings" });
    const answer = page.getByRole("article", { name: "Current chat answer" });
    await answer.getByText("sample", { exact: true }).waitFor();
    const answerBox = await answer.boundingBox();
    await trigger.press("Enter");
    await panel.waitFor();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await answer.boundingBox(), answerBox, "opening does not move the answer");
    const anchor = await trigger.boundingBox(), box = await panel.boundingBox();
    assert.ok(Math.abs(box.y - anchor.y - anchor.height - 6) <= 1, "the popover opens below the toggle");
    assert.ok(box.x >= 14 && box.x + box.width <= 306 && box.y + box.height <= 466);
    assert.equal(await panel.evaluate(element => getComputedStyle(element).borderRadius), "8px");
    const voice = panel.getByLabel("Default voice"), speed = panel.getByLabel("Default speed");
    const automatic = panel.getByLabel("Open panel automatically");
    await voice.locator('option[value="fixture"]').waitFor({ state: "attached" });
    assert.equal(await voice.inputValue(), "mark");
    await voice.selectOption("fixture");
    await speed.selectOption("1.5");
    await automatic.check();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    await page.waitForFunction(() => document.activeElement.id === "open-settings");
    await trigger.click();
    await page.mouse.click(2, 2);
    await panel.waitFor({ state: "hidden" });
    await trigger.click();
    assert.deepEqual([await voice.inputValue(), await speed.inputValue(), await automatic.isChecked()], ["fixture", "1.5", true]);
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await panel.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    assert.equal(await panel.isVisible(), true, "saving keeps the popover open");
    assert.equal(await page.locator("#voice").inputValue(), "fixture");
    assert.equal(await page.locator("#speed").inputValue(), "1.5");
    await speed.selectOption("2");
    await panel.getByRole("button", { name: "Reset draft" }).click();
    assert.equal(await speed.inputValue(), "1.5");
    await panel.getByRole("button", { name: "Reset to defaults" }).click();
    assert.deepEqual([await voice.inputValue(), await speed.inputValue(), await automatic.isChecked()], ["mark", "1", false]);
    await page.reload();
    await trigger.click();
    await page.waitForFunction(() => !document.querySelector("#save-settings").disabled);
    await voice.locator('option[value="fixture"]').waitFor({ state: "attached" });
    assert.deepEqual([await voice.inputValue(), await speed.inputValue(), await automatic.isChecked()], ["fixture", "1.5", true]);
    assert.deepEqual(errors, []);
    evidence.push("Read aloud 320px: anchored settings, no layout shift, draft retention, save and reset");
    await context.close();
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
