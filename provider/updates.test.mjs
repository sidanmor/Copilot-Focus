import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PluginUpdates, compareVersions, updateCommand } from "./updates.mjs";

const day = 86400000;
const installedVersion = "1.1.0";
const release = (tag = "v1.2.0") => Response.json({
    tag_name: tag, draft: false, prerelease: false, html_url: "https://example.invalid/untrusted",
});
async function fixture(t, options = {}) {
    const directory = await mkdtemp(join(tmpdir(), "focus-updates-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return new PluginUpdates({ directory, installedVersion, ...options });
}

test("semantic version ordering handles numeric identifiers, prereleases and build metadata", () => {
    for (const [a, b, order] of [
        ["1.10.0", "1.2.0", 1], ["2.0.0", "10.0.0", -1], ["1.2.0", "1.2.0", 0],
        ["1.2.0+build.2", "1.2.0+other", 0], ["1.2.0-beta.2", "1.2.0", -1],
        ["1.2.0-beta.10", "1.2.0-beta.2", 1], ["1.2.0-1", "1.2.0-alpha", -1],
        ["1.2.0-beta", "1.2.0-beta.1", -1], ["9007199254740993.0.0", "9007199254740992.0.0", 1],
    ]) assert.equal(compareVersions(a, b), order, `${a} vs ${b}`);
    for (const invalid of ["1.2", "01.2.3", "1.2.3-beta.01", "v1.2.3", "1.2.3\n", null]) {
        assert.throws(() => compareVersions(invalid, "1.0.0"), /semantic version/);
    }
});

test("independent sessions share a daily reservation, cache, persistent dismissal and new-release notification", async t => {
    let calls = 0, clock = 100000, tag = "v1.2.0", unblock;
    const gate = new Promise(resolve => { unblock = resolve; });
    t.after(() => unblock());
    const first = await fixture(t, {
        now: () => clock,
        fetchRelease: async (url, options) => {
            calls++;
            assert.equal(url, "https://api.github.com/repos/sidanmor/Copilot-Focus/releases/latest");
            assert.equal(options.method, "GET");
            assert.equal(options.redirect, "error");
            assert.equal(options.headers.Authorization, undefined);
            assert.equal(options.body, undefined);
            await gate;
            return release(tag);
        },
    });
    const second = new PluginUpdates({ directory: first.directory, installedVersion, now: () => clock,
        fetchRelease: () => { assert.fail("A second session must not fetch within the shared daily window."); } });
    const checking = first.check();
    while (!calls) await delay(5);
    await second.check();
    assert.equal(calls, 1, "other sessions do not wait for or duplicate the HTTP request");
    unblock();
    await checking;
    const available = await second.status();
    assert.equal(available.update.version, "1.2.0");
    assert.equal(available.update.command, updateCommand);
    assert.equal(available.update.url, "https://github.com/sidanmor/Copilot-Focus/releases/tag/v1.2.0");
    await second.dismiss("1.2.0");
    assert.equal((await first.status()).update, null);
    assert.equal((await new PluginUpdates({ directory: first.directory, installedVersion }).status()).update, null);
    await first.check();
    assert.equal(calls, 1);
    clock += day;
    tag = "1.3.0";
    await first.check();
    assert.equal(calls, 2);
    assert.equal((await second.status()).update.version, "1.3.0", "dismissal does not hide future versions");
    await assert.rejects(second.dismiss("1.2.0"), { code: "stale_update", status: 409 });
    const newerInstall = new PluginUpdates({ directory: first.directory, installedVersion: "1.4.0" });
    assert.equal((await newerInstall.status()).update, null, "never offer a downgrade");
    assert.equal((await new PluginUpdates({ directory: first.directory, installedVersion: "1.3.0+local" }).status()).update, null);
    assert.equal((await new PluginUpdates({ directory: first.directory, installedVersion: "1.3.0-beta.1" }).status()).update.version, "1.3.0");
});

test("dismissal stays responsive during a check and is not overwritten by its result", async t => {
    let clock = 100000, unblock;
    const updates = await fixture(t, { now: () => clock, fetchRelease: async () => release() });
    await updates.check();
    clock += day;
    let requested;
    const requestStarted = new Promise(resolve => { requested = resolve; });
    updates.fetchRelease = async () => {
        requested();
        await new Promise(resolve => { unblock = resolve; });
        return release();
    };
    const checking = updates.check();
    await requestStarted;
    t.after(() => unblock());
    const other = new PluginUpdates({ directory: updates.directory, installedVersion });
    await other.dismiss("1.2.0");
    unblock();
    await checking;
    assert.equal((await updates.status()).update, null);
});

test("a repository without releases is cached normally without an update or error", async t => {
    let calls = 0;
    const updates = await fixture(t, { fetchRelease: async () => { calls++; return new Response(null, { status: 404 }); } });
    await updates.check();
    await updates.check();
    assert.equal(calls, 1);
    assert.deepEqual(await updates.status(), { installedVersion, update: null, error: null });
});

test("activation starts checks without waiting for HTTP and logs failures independently", async t => {
    const logs = [];
    let unblock, requested;
    const started = new Promise(resolve => { requested = resolve; });
    const updates = await fixture(t, { fetchRelease: async () => {
        requested();
        await new Promise(resolve => { unblock = resolve; });
        throw new Error("Synthetic offline check");
    } });
    t.after(() => { updates.stop(); unblock?.(); });
    assert.equal(updates.start(message => logs.push(message)), undefined);
    await started;
    assert.equal((await updates.status()).update, null, "local state remains readable while HTTP is pending");
    const checking = updates.check();
    unblock();
    await assert.rejects(checking, /Synthetic offline/);
    assert.match(logs[0], /Plugin update check: Synthetic offline/);
    updates.stop();
});

test("network, rate-limit, timeout and invalid metadata failures stay explicit and are rate limited", async t => {
    const cases = [
        async () => { throw new Error("Offline"); },
        async () => new Response(null, { status: 403 }),
        async () => new Response("{"),
        async () => new Response(" ".repeat(262145)),
        async () => Response.json({ tag_name: "v1.2.0-beta.1", draft: false, prerelease: true }),
        async () => Response.json({ tag_name: "v1.2.0", draft: true, prerelease: false }),
        async () => release("not-semver"),
        async (_, { signal }) => { await delay(1000, null, { signal }); return release(); },
    ];
    for (const failure of cases) {
        let calls = 0, clock = 100000;
        const updates = await fixture(t, { now: () => clock, timeoutMs: 10,
            fetchRelease: (...args) => { calls++; return failure(...args); } });
        await assert.rejects(updates.check());
        const failed = await updates.status();
        assert.equal(failed.update, null);
        assert.match(failed.error, /Could not check GitHub/);
        await updates.check();
        assert.equal(calls, 1);
        clock += day;
        updates.fetchRelease = async () => release();
        await updates.check();
        assert.equal((await updates.status()).error, null);
        assert.equal((await updates.status()).update.version, "1.2.0");
    }
});

test("failed refresh retains a known release and corrupt storage is never silently reset", async t => {
    let clock = 100000;
    const updates = await fixture(t, { now: () => clock, fetchRelease: async () => release() });
    await updates.check();
    clock += day;
    updates.fetchRelease = async () => { throw new Error("Offline"); };
    await assert.rejects(updates.check(), /Offline/);
    assert.equal((await updates.status()).update.version, "1.2.0");
    await writeFile(updates.path, "{broken");
    await assert.rejects(updates.status());
    await assert.rejects(updates.check());
    assert.equal(await readFile(updates.path, "utf8"), "{broken");
});
