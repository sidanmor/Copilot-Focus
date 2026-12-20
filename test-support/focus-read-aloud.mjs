import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const child = spawn(process.execPath, [fileURLToPath(new URL("./ui-fixture.mjs", import.meta.url))], {
    stdio: ["ignore", "pipe", "inherit"],
});
let browser, fixture;
const output = createInterface({ input: child.stdout });
try {
    fixture = JSON.parse(await Promise.race([
        once(output, "line").then(([line]) => line),
        once(child, "exit").then(([code]) => { throw new Error(`Fixture exited ${code}`); }),
    ]));
    browser = await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    });
    const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
    await page.addInitScript(() => {
        const NativeAudio = window.Audio;
        window.Audio = class extends NativeAudio {
            constructor(...args) {
                super(...args);
                window.focusAudio = this;
            }
        };
        const voice = { voiceURI: "fixture-browser", name: "Fixture Browser", lang: "en-US", localService: true };
        window.speechSynthesis.getVoices = () => [voice];
        window.speechSynthesis.speak = utterance => { window.focusUtterance = utterance; };
        window.SpeechSynthesisUtterance = class {
            constructor(text) { this.text = text; }
        };
    });
    await page.goto(fixture.url);
    const message = page.locator(".message.assistant").first();
    const play = message.locator(".read-aloud-play");
    const back = message.getByRole("button", { name: "Back 10 seconds" });
    const forward = message.getByRole("button", { name: "Forward 10 seconds" });
    await play.waitFor();
    assert.ok(await back.isVisible() && await forward.isVisible(), "Skip controls are visible with the menu closed");
    assert.ok(await back.isDisabled() && await forward.isDisabled(), "Skips require seekable audio");
    for (const button of [back, forward]) {
        const { x, width } = await button.boundingBox();
        assert.ok(x >= 0 && x + width <= 320, "Skip controls fit the narrow canvas");
    }

    await message.locator(".read-aloud-word").filter({ hasText: /^First$/ }).click();
    await page.waitForFunction(() => focusAudio.duration === 40 && !focusAudio.paused &&
        document.querySelector(".read-aloud-word.active")?.textContent === "First");
    const firstTime = await page.evaluate(() => focusAudio.currentTime);
    assert.ok(firstTime > 0, "Clicking a word while idle starts audio at that word");
    await message.locator(".read-aloud-word").filter({ hasText: /^Second$/ }).click();
    await page.waitForFunction(time => focusAudio.currentTime > time && !focusAudio.paused &&
        document.querySelector(".read-aloud-word.active")?.textContent === "Second", firstTime);

    await play.click();
    const stoppedAt = await page.evaluate(() => focusAudio.currentTime);
    await back.press("Enter");
    const skippedBack = Math.max(0, stoppedAt - 10);
    await page.waitForFunction(time => focusAudio.paused && Math.abs(focusAudio.currentTime - time) < .01, skippedBack);
    await forward.click();
    const skippedForward = skippedBack + 10;
    await page.waitForFunction(time => focusAudio.paused && Math.abs(focusAudio.currentTime - time) < .01, skippedForward);
    await play.press("Enter");
    await page.waitForFunction(time => !focusAudio.paused && focusAudio.currentTime >= time, skippedForward);
    await play.click();

    await message.getByRole("button", { name: "More playback controls" }).click();
    await page.getByRole("combobox", { name: "Voice" }).selectOption("browser:fixture-browser");
    await page.keyboard.press("Escape");
    await page.locator(".read-aloud-control-panel:popover-open").waitFor({ state: "hidden" });
    await message.locator(".read-aloud-word").filter({ hasText: /^Second$/ }).click();
    assert.match(await page.evaluate(() => window.focusUtterance?.text || ""), /^Second option/,
        await message.locator(".read-aloud-status").textContent());
    assert.ok(await back.isDisabled() && await forward.isDisabled(), "Browser speech has no timed audio to skip");
    console.log("Focus read aloud: visible skips, click-to-read on both engines, keyboard skip, and resume");
} finally {
    output.close();
    await browser?.close();
    if (child.exitCode === null && !child.killed) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
    }
    if (fixture?.directory) await rm(fixture.directory, { recursive: true, force: true });
}
