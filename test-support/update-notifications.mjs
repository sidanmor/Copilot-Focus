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
        const response = await fetch(new URL("/fixture", fixture.url), {
            method: "POST", body: JSON.stringify(value),
        });
        assert.equal(response.status, 200);
    };
    const nativeUrl = (await state()).nativeUrl;
    browser = await chromium.launch({ headless: true,
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
    for (const width of [900, 320]) {
        await configure({ updateVersion: null, resetUpdateDismissal: true, failUpdateDismiss: false, failUpdateRead: false });
        const context = await browser.newContext({ viewport: { width, height: 1000 } });
        await context.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
            configurable: true, value: { writeText: async value => { window.copiedUpdateCommand = value; } },
        }));
        const pages = [await context.newPage(), await context.newPage()];
        const errors = [];
        for (const [index, page] of pages.entries()) {
            page.on("pageerror", error => errors.push(error.message));
            await page.goto(index === 0 ? fixture.url : nativeUrl);
            const card = page.locator(index === 0 ? ".prompt-card" : ".card").first();
            await card.waitFor();
            await card.getByRole("button", { name: /Edit/ }).click();
            await card.locator("textarea").fill(`Keep the ${index} prompt draft.`);
            assert.equal(await page.locator("#plugin-updates").isVisible(), false);
        }
        const original = await state();
        await configure({ updateVersion: "1.2.0" });
        for (const page of pages) {
            const banner = page.getByRole("region", { name: "Plugin updates" });
            await banner.getByText("Focus v1.2.0 is available", { exact: true }).waitFor();
            assert.equal(await banner.getByRole("link", { name: "Release notes" }).getAttribute("href"),
                "https://github.com/sidanmor/Copilot-Focus/releases/tag/v1.2.0");
            assert.match(await banner.textContent(), /reload extensions in existing sessions or restart/);
            await banner.getByRole("button", { name: "Copy update command" }).click();
            await banner.getByText("Update command copied.", { exact: true }).waitFor();
            assert.equal(await page.evaluate(() => window.copiedUpdateCommand),
                "copilot plugin update focus@sidanmor-focus");
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
                "the update command and actions wrap without horizontal overflow");
        }
        await pages[0].getByRole("button", { name: "Dismiss update notification" }).click();
        for (const page of pages) await page.locator("#plugin-updates").waitFor({ state: "hidden" });
        await configure({ updateVersion: "1.3.0", failUpdateDismiss: true });
        for (const page of pages) await page.getByText("Focus v1.3.0 is available", { exact: true }).waitFor();
        await pages[1].getByRole("button", { name: "Dismiss update notification" }).click();
        await pages[1].getByText(/Plugin update notification: Synthetic update dismissal unavailable/).waitFor();
        assert.equal(await pages[1].getByText("Focus v1.3.0 is available", { exact: true }).isVisible(), true);
        await pages[0].evaluate(() => {
            navigator.clipboard.writeText = async () => { throw new Error("Synthetic clipboard unavailable"); };
        });
        await pages[0].getByRole("button", { name: "Copy update command" }).click();
        await pages[0].getByText(/Select the command above to copy it manually/).waitFor();
        await configure({ failUpdateDismiss: false });
        await pages[1].getByRole("button", { name: "Dismiss update notification" }).click();
        for (const [index, page] of pages.entries()) {
            await page.locator("#plugin-updates").waitFor({ state: "hidden" });
            assert.equal(await page.locator(index === 0 ? ".prompt-editor textarea" : ".editor textarea").first().inputValue(),
                `Keep the ${index} prompt draft.`);
        }
        const after = await state();
        assert.deepEqual(after.actions, [], "copying and dismissing never send prompts or execute commands");
        assert.deepEqual(after.suggestionSettings, original.suggestionSettings);
        assert.deepEqual(after.suggestions, original.suggestions, "update notifications never regenerate suggestions");
        await pages[1].reload();
        await pages[1].locator(".card").first().waitFor();
        assert.equal(await pages[1].locator("#plugin-updates").isVisible(), false, "shared dismissal survives reopening a view");
        await configure({ failUpdateRead: true });
        for (const page of pages) await page.getByText(/Plugin update notification: Synthetic update state unavailable/).waitFor();
        assert.equal(await pages[1].getByRole("button", { name: "Regenerate", exact: true }).isEnabled(), true,
            "update state failures do not disable normal suggestion controls");
        assert.deepEqual(errors, []);
        console.log(`Both canvases ${width}px: shared notifications, copy/fallback, dismissal/new releases, errors, wrapping and retained drafts passed`);
        await context.close();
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
