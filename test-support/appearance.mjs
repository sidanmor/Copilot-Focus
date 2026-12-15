import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Emulate the documented create-canvas "App theme tokens" DOM contract, not
// private host messages. These are renderer regressions, not Desktop transitions.
const themes = {
    light: { bg: "#fffdfa", fg: "#242124", muted: "#655e65", border: "#b7afb7", accent: "#7542a0", error: "#ad202e" },
    dark: { bg: "#18141c", fg: "#f3edf6", muted: "#bbb0c2", border: "#706377", accent: "#d0a6f2", error: "#ff939c" },
};
const tokens = {
    bg: "--background-color-default", fg: "--text-color-default", muted: "--text-color-muted",
    border: "--border-color-default", accent: "--true-color-blue", error: "--true-color-red",
};
// Type ramp captured from the actual Desktop theme, including rem and em values.
function typographyDefaults(scale = 1) {
    const roles = {
        "body-large": [1, 1.5], "body-medium": [.875, 1.4285], "body-small": [.75, 1.6666],
        "body-ui": [.8125, "1.25rem"], caption: [.75, 1.3333], badge: [.6875, "1.25rem"],
        "title-large": [2, 1.5], "title-medium": [1.25, 1.6], "title-small": [1, 1.5],
        "code-block": [.75, 1.6667],
    };
    return Object.entries(roles).map(([role, [size, leading]]) =>
        `--text-${role}: ${size * scale}rem; --leading-${role}: ${typeof leading === "number" ? leading : `${parseFloat(leading) * scale}rem`};`)
        .join(" ") + " --text-code-inline: .9285em; --font-sans: Arial, sans-serif; --font-mono: monospace;";
}
function hostDefaults(mode, partial = false, theme = themes[mode], typeScale = 1) {
    return `:where(:root, body) { ${Object.entries(theme)
        .filter(([key]) => !partial || key === "bg" || key === "fg")
        .map(([key, value]) => `${tokens[key]}: ${value};`).join(" ")}
        ${partial ? "" : `--color-focus-outline: ${theme.accent}; --true-color-blue: #0969da; --true-color-blue-muted: #ddf4ff;`}
        ${typographyDefaults(typeScale)}
    }`;
}
const rgb = hex => `rgb(${hex.slice(1).match(/../g).map(value => parseInt(value, 16)).join(", ")})`;
function contrast(foreground, background) {
    const luminance = color => color.match(/\d+/g).slice(0, 3).map(Number).map(value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const a = luminance(foreground), b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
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
    const nativeUrl = (await state()).nativeUrl;
    browser = await chromium.launch({ headless: true,
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
    for (const width of [900, 320]) {
        for (const focus of [true, false]) {
            for (const initialMode of ["light", "dark"]) {
                const page = await browser.newPage({ viewport: { width, height: 1000 },
                    colorScheme: initialMode === "light" ? "dark" : "light" });
                const errors = [];
                page.on("pageerror", error => errors.push(error.message));
                await page.route("**/*", async route => {
                    if (route.request().resourceType() !== "document") return route.continue();
                    const response = await route.fetch();
                    const body = (await response.text())
                        .replace("<html lang=\"en\">", `<html lang="en" data-color-mode="${initialMode}" data-theme-source="user">`)
                        .replace("<body>", `<body data-color-mode="${initialMode}" data-theme-source="user">`)
                        .replace("<head>", `<head><style id="fixture-host-theme">${hostDefaults(initialMode)}</style><script>window.inlineThemeScriptRan = true;</script>`);
                    await route.fulfill({ response, body });
                });
                await page.goto(focus ? fixture.url : nativeUrl);
                const card = page.locator(focus ? ".prompt-card" : ".card").first();
                await card.waitFor();
                const styles = async (selector, pseudo) => page.locator(selector).first().evaluate((element, pseudo) => {
                    const s = getComputedStyle(element, pseudo);
                    return { bg: s.backgroundColor, fg: s.color, border: s.borderTopColor, outline: s.outlineColor,
                        scheme: s.colorScheme, opacity: s.opacity, accent: s.accentColor };
                }, pseudo);
                const buttonAppearance = async selector => page.locator(selector).evaluate(element => {
                    const style = getComputedStyle(element);
                    return Object.fromEntries(["backgroundColor", "color", "border", "borderRadius", "padding",
                        "fontFamily", "fontSize", "fontWeight", "lineHeight", "minHeight", "opacity", "textDecorationLine"]
                        .map(property => [property, style[property]]));
                });
                if (focus) {
                    assert.equal(await page.locator("#open-recommended").getAttribute("href"), "ghapp://sessions/root");
                    assert.equal(await page.locator("#open-recommended").getAttribute("target"), "_blank");
                    assert.equal(await page.locator("#open-recommended").getAttribute("rel"), "noopener noreferrer");
                    assert.deepEqual(await buttonAppearance("#open-recommended"), await buttonAppearance("#reviewed"),
                        "Open chat shares the normal action-button appearance");
                    await page.locator("#open-recommended").hover();
                    const openHover = await buttonAppearance("#open-recommended");
                    await page.locator("#reviewed").hover();
                    assert.deepEqual(openHover, await buttonAppearance("#reviewed"),
                        "Open chat shares the action-button hover appearance");
                    await page.mouse.move(0, 0);
                }
                const initial = await styles("body");
                assert.equal(initial.bg, rgb(themes[initialMode].bg), "host wins over opposite OS on mount");
                assert.equal(initial.scheme, initialMode, "native controls follow host on mount");
                assert.equal(await page.evaluate(() => window.inlineThemeScriptRan), undefined, "inline scripts remain blocked");
                assert.equal(await page.evaluate(() => !!document.getElementById("fixture-host-theme").sheet), true,
                    "host inline stylesheet is admitted by unchanged production CSP");
                assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "16px",
                    "canvas does not shrink the rem base used by the app type ramp");
                await card.getByRole("button", { name: /Edit/ }).click();
                const edit = card.locator("textarea");
                await edit.fill("Retain my edited prompt.");
                if (focus) {
                    await page.locator("#message").fill("Retain my composer draft.");
                    await page.locator("#settings-summary").click();
                    await page.locator("#selection-guidance").fill("Retain my ranking draft.");
                }
                const toggle = page.locator(focus ? "#prompt-settings-toggle" : "#suggestion-settings-toggle");
                const panel = page.locator(focus ? "#prompt-settings" : "#suggestion-settings");
                await toggle.focus();
                const before = await card.boundingBox();
                await toggle.press("Enter");
                await panel.getByRole("button", { name: "Save", exact: true }).waitFor();
                await page.waitForFunction(id => !document.getElementById(id).querySelector('[name="save"]').disabled,
                    await panel.getAttribute("id"));
                const guidance = panel.getByLabel("Additional guidance");
                await guidance.fill("Retain my shared settings draft.");
                const original = await state();
                const cards = await card.locator("textarea").count();
                const documentIdentity = await page.evaluate(() => {
                    window.appearanceDocument = crypto.randomUUID();
                    return window.appearanceDocument;
                });
                const deliver = async (mode, partial = false, source = "user") => {
                    await page.evaluate(({ mode, css, source }) => {
                        for (const element of [document.documentElement, document.body]) {
                            element.dataset.colorMode = mode;
                            element.dataset.themeSource = source;
                        }
                        document.getElementById("fixture-host-theme").textContent = css;
                    }, { mode, css: hostDefaults(mode, partial), source });
                };
                for (const mode of ["light", "dark", "light"]) {
                    await deliver(mode);
                    const theme = themes[mode];
                    await page.waitForFunction(({ selector, border }) =>
                        getComputedStyle(document.querySelector(selector)).borderTopColor === border,
                    { selector: focus ? ".recommendation" : ".card", border: rgb(theme.border) });
                    for (const selector of ["body", focus ? ".recommendation" : ".card", `#${await panel.getAttribute("id")}`,
                        ".suggestion-settings textarea", ".suggestion-settings select", ".suggestion-settings button"]) {
                        const actual = await styles(selector);
                        // Focus recommendation cards intentionally use their opaque parent background.
                        if (selector !== ".recommendation") assert.equal(actual.bg, rgb(theme.bg), `${selector}: background`);
                        assert.equal(actual.fg, rgb(theme.fg), `${selector}: foreground`);
                        assert.equal(actual.scheme, mode, `${selector}: native scheme`);
                        if (!["body", ".recommendation"].includes(selector)) assert.equal(actual.border, rgb(theme.border), `${selector}: border`);
                    }
                    assert.equal((await styles(focus ? ".muted" : "#status")).fg, rgb(theme.muted), "muted/loading text");
                    assert.equal((await styles(focus ? "#prompt-error" : "#error")).fg, rgb(theme.error), "error text");
                    for (const selector of ["body", focus ? ".muted" : "#status", ".suggestion-settings textarea",
                        focus ? "#prompt-error" : "#error"]) {
                        assert.ok(contrast((await styles(selector)).fg, rgb(theme.bg)) >= 4.5,
                            `${selector}: normal-text contrast against opaque canvas`);
                    }
                    assert.equal((await styles(focus ? "#open-recommended" : "#more-ideas")).fg,
                        rgb(theme.fg), "main button foreground follows theme instead of named blue");
                    assert.equal((await styles(focus ? "#open-recommended" : "#more-ideas")).border,
                        rgb(focus ? theme.border : theme.fg), "main button border");
                    if (focus) assert.deepEqual(await buttonAppearance("#open-recommended"), await buttonAppearance("#reviewed"),
                        "Open chat matches neighboring action buttons after theme changes");
                    assert.equal((await styles(focus ? ".prompt-card" : ".card")).border, rgb(theme.border), "suggestion card border");
                    assert.equal((await styles(focus ? ".prompt-editor textarea" : ".editor textarea")).fg,
                        rgb(theme.fg), "edited prompt foreground");
                    assert.equal((await styles(".suggestion-settings input")).accent, rgb(theme.fg), "native checkbox");
                    const disabled = panel.locator('[name="useDefault"]');
                    assert.equal(await disabled.isDisabled(), true);
                    assert.equal((await styles(".suggestion-settings [name='useDefault']")).opacity, "0.5");
                    await panel.locator('[name="save"]').hover();
                    assert.notEqual((await styles(".suggestion-settings [name='save']")).bg,
                        rgb("#ddf4ff"), "hover does not force the named blue palette");
                    assert.notEqual((await styles(".suggestion-settings [name='save']")).bg,
                        rgb(theme.bg), "hover remains visible");
                    await panel.locator('[name="save"]').focus();
                    assert.equal((await styles(".suggestion-settings [name='save']")).outline, rgb(theme.accent), "focus outline");
                    await guidance.focus();
                    assert.equal(await panel.evaluate(element => element.matches(":popover-open")), true);
                    assert.equal(await guidance.inputValue(), "Retain my shared settings draft.");
                    assert.equal(await edit.inputValue(), "Retain my edited prompt.");
                    assert.deepEqual(await card.boundingBox(), before, "theme and floating window cause no layout shift");
                    assert.equal(await card.locator("textarea").count(), cards);
                    if (focus) {
                        assert.equal(await page.locator("#message").inputValue(), "Retain my composer draft.");
                        assert.equal(await page.locator("#selection-guidance").inputValue(), "Retain my ranking draft.");
                        assert.equal((await styles("#selection-guidance")).fg, rgb(theme.fg));
                        assert.equal((await styles("#statistics-scope")).bg, rgb(theme.bg));
                    }
                    assert.equal(await page.evaluate(() => window.appearanceDocument), documentIdentity, "no reload");
                    assert.ok(await panel.evaluate(element => {
                        const box = element.getBoundingClientRect();
                        return box.x >= 14 && box.right <= innerWidth - 14 && box.y >= 14 && box.bottom <= innerHeight - 14;
                    }), "popover fits viewport");
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal overflow");
                }
                // Fox values captured from the real Desktop canvas after admitting its theme stylesheet.
                const externalThemes = [
                    { ...themes.dark, bg: "#262626", fg: "#ffcb83", muted: "#be925b", border: "#79654b", accent: "#ba6c02" },
                    { ...themes.dark, bg: "#18141c", fg: "#f3edf6", muted: "#bbb0c2", border: "#706377", accent: "#d0a6f2" },
                ];
                await page.emulateMedia({ colorScheme: "light" });
                for (const theme of externalThemes) {
                    await page.evaluate(css => {
                        for (const element of [document.documentElement, document.body]) {
                            element.removeAttribute("data-color-mode");
                            element.dataset.themeSource = "external";
                            element.dataset.themeTone = "dark";
                        }
                        document.getElementById("fixture-host-theme").textContent = css;
                    }, hostDefaults("dark", false, theme));
                    assert.equal((await styles("body")).bg, rgb(theme.bg), "same-tone external theme background updates");
                    assert.equal((await styles("body")).fg, rgb(theme.fg), "same-tone external theme foreground updates");
                    assert.equal((await styles("body")).scheme, "dark", "external tone overrides opposite OS");
                    assert.equal((await styles(focus ? "#open-recommended" : "#more-ideas")).fg,
                        rgb(theme.fg), "external action color does not follow named blue");
                    assert.equal((await styles(".suggestion-settings textarea")).bg, rgb(theme.bg));
                    assert.equal(await guidance.inputValue(), "Retain my shared settings draft.");
                    assert.equal(await edit.inputValue(), "Retain my edited prompt.");
                    assert.equal(await page.evaluate(() => window.appearanceDocument), documentIdentity);
                }
                await page.evaluate(() => {
                    for (const element of [document.documentElement, document.body]) element.removeAttribute("data-theme-tone");
                });
                const textRoles = [
                    ["body", 14, 14 * 1.4285],
                    ["h1", 16, 24],
                    [focus ? ".prompt-send strong" : ".card strong", 14, 14 * 1.4285],
                    [focus ? ".prompt-preview" : ".card .prompt", 14, 14 * 1.4285],
                    [focus ? ".prompt-editor textarea" : ".editor textarea", 14, 14 * 1.4285],
                    [focus ? "#prompt-auto" : "#enabled", 13, 20, true],
                    [focus ? "#prompt-settings-toggle" : "#suggestion-settings-toggle", 13, 20],
                    [focus ? "#prompt-more" : "#more-ideas", 13, 20],
                    [focus ? "#prompt-settings" : "#suggestion-settings", 14, 14 * 1.4285],
                    [".suggestion-settings textarea", 14, 14 * 1.4285],
                    [".suggestion-settings select", 14, null],
                    [".suggestion-settings button", 14, 14 * 1.4285],
                ];
                if (focus) textRoles.push(
                    ["#open-recommended", 13, 20],
                    ["#reviewed", 13, 20],
                    [".message-content", 14, 14 * 1.4285],
                    [".message-content h3", 20, 32],
                    [".message-content p code", 14 * .9285, 14 * .9285 * 1.4285],
                    [".code-block pre", 12, 12 * 1.6667],
                    [".code-block code", 12, 12 * 1.6667],
                    ["#message", 14, 14 * 1.4285],
                    ["#next-action", 14, 14 * 1.4285],
                    ["#selection-guidance", 14, 14 * 1.4285],
                );
                for (const scale of [1, 1.25, 1]) {
                    await page.evaluate(css => { document.getElementById("fixture-host-theme").textContent = css; },
                        hostDefaults("dark", false, themes.dark, scale));
                    for (const [selector, size, leading, parent] of textRoles) {
                        const actual = await page.locator(selector).first().evaluate((element, parent) => {
                            const style = getComputedStyle(parent ? element.parentElement : element);
                            return { size: parseFloat(style.fontSize), leading: parseFloat(style.lineHeight), family: style.fontFamily };
                        }, parent);
                        assert.ok(Math.abs(actual.size - size * scale) < .05,
                            `${selector}: chat role size ${size * scale}px, got ${actual.size}px`);
                        if (leading !== null) assert.ok(Math.abs(actual.leading - leading * scale) < .05,
                            `${selector}: chat role line height ${leading * scale}px, got ${actual.leading}px`);
                        if (!selector.includes("code")) assert.equal(actual.family, "Arial, sans-serif");
                    }
                    for (const selector of ["h1", focus ? ".prompt-send strong" : ".card strong",
                        ...(focus ? [".message-content strong", ".message-content h3"] : [])]) {
                        assert.equal(await page.locator(selector).first().evaluate(element => getComputedStyle(element).fontWeight),
                            "600", `${selector}: native chat semibold rather than browser-default bold`);
                    }
                    assert.equal(await page.locator("h1").evaluate(element => getComputedStyle(element).letterSpacing),
                        "normal", "canvas titles use the same unmodified tracking");
                    const textGap = await page.locator(focus ? ".prompt-send:visible" : ".card-send:visible").first().evaluate(element => {
                        const title = element.querySelector("strong").getBoundingClientRect();
                        const preview = element.querySelector(".prompt-preview, .prompt").getBoundingClientRect();
                        return preview.top - title.bottom;
                    });
                    assert.ok(Math.abs(textGap - 14 * 1.4285 * scale / 2) < .1,
                        `both suggestion views separate title and text by half a chat line, got ${textGap}px`);
                    if (focus) {
                        const paragraphGap = await page.locator(".message.assistant .message-content p").first().evaluate(element =>
                            parseFloat(getComputedStyle(element).marginBottom));
                        assert.ok(Math.abs(paragraphGap - 14 * 1.4285 * scale / 2) < .1,
                            `paragraph spacing follows the chat line height, got ${paragraphGap}px`);
                        for (const leading of [1.6667, 1.25]) {
                            const linePitch = await page.locator(".code-block code").first().evaluate((element, leading) => {
                                document.body.style.setProperty("--leading-code-block", String(leading));
                                const text = element.firstChild;
                                const range = document.createRange();
                                range.setStart(text, 0); range.setEnd(text, 1);
                                const firstTop = range.getBoundingClientRect().top;
                                const second = text.textContent.indexOf("\n") + 1;
                                if (second === 0) throw new Error("Expected a multiline code fixture.");
                                range.setStart(text, second); range.setEnd(text, second + 1);
                                return range.getBoundingClientRect().top - firstTop;
                            }, leading);
                            assert.ok(Math.abs(linePitch - 12 * scale * leading) < .1,
                                `rendered code line pitch follows code leading, not the body strut: ${linePitch}px`);
                        }
                        await page.evaluate(() => document.body.style.removeProperty("--leading-code-block"));
                    }
                    assert.equal(await guidance.inputValue(), "Retain my shared settings draft.");
                    assert.equal(await edit.inputValue(), "Retain my edited prompt.");
                    assert.equal(await page.evaluate(() => window.appearanceDocument), documentIdentity, "type scale changes without reloading");
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
                        "larger chat type does not cause horizontal overflow");
                    await page.waitForFunction(() => {
                        const box = document.querySelector(":popover-open").getBoundingClientRect();
                        return box.x >= 14 && box.right <= innerWidth - 14 && box.y >= 14 && box.bottom <= innerHeight - 14;
                    });
                }
                await deliver("dark", true);
                assert.equal((await styles("body")).bg, rgb(themes.dark.bg), "partial theme keeps supplied background");
                assert.equal((await styles(".suggestion-settings textarea")).border, rgb("#30363d"), "missing token uses matching dark fallback");
                assert.equal((await styles(focus ? "#prompt-error" : "#error")).fg, rgb("#f85149"));
                // System is host-resolved too: emulate OS, then deliver its resolved appearance.
                for (const mode of ["dark", "light"]) {
                    await page.emulateMedia({ colorScheme: mode });
                    await deliver(mode, false, "system");
                    assert.equal((await styles("body")).bg, rgb(themes[mode].bg));
                }
                await page.evaluate(() => {
                    document.getElementById("fixture-host-theme").remove();
                    for (const element of [document.documentElement, document.body]) {
                        element.removeAttribute("data-color-mode");
                        element.removeAttribute("data-theme-source");
                        element.removeAttribute("data-theme-tone");
                    }
                });
                for (const mode of ["dark", "light"]) {
                    await page.emulateMedia({ colorScheme: mode });
                    assert.equal((await styles("body")).bg, rgb(mode === "dark" ? "#0d1117" : "#ffffff"), "standalone OS fallback");
                }
                const finalState = await state();
                assert.deepEqual(finalState.actions, []);
                assert.deepEqual(finalState.suggestionSettings, original.suggestionSettings, "no persisted theme/settings writes");
                assert.deepEqual(finalState.suggestions, original.suggestions, "no regeneration or card loss");
                assert.deepEqual(errors, []);
                console.log(`${focus ? "Focus" : "Next prompts"} ${width}px, initial host ${initialMode}: appearance, chat typography at 100%/125%, open popover, retained drafts and fallbacks passed`);
                await page.close();
            }
        }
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
