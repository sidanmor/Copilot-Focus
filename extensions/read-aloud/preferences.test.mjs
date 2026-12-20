import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    defaultReadAloudSettings, ReadAloudSettings, validateReadAloudSettings,
} from "./preferences.mjs";

test("Read aloud preferences persist with the selected defaults", async t => {
    const directory = await mkdtemp(join(tmpdir(), "read-aloud-settings-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const settings = new ReadAloudSettings(directory);
    const defaults = await settings.read();
    assert.deepEqual(defaults, defaultReadAloudSettings());

    const saved = await settings.update({
        ...defaults,
        voiceId: "sapi:Microsoft Mark",
        speed: 1.25,
        openAutomatically: true,
    });
    assert.equal(saved.revision, 1);
    assert.deepEqual(await new ReadAloudSettings(directory).read(), saved);
});

test("Read aloud preferences reject invalid values and stale revisions", async t => {
    const directory = await mkdtemp(join(tmpdir(), "read-aloud-settings-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const settings = new ReadAloudSettings(directory);
    const defaults = await settings.read();
    assert.throws(() => validateReadAloudSettings({ ...defaults, speed: 9 }));
    await settings.update({ ...defaults, speed: 0.75 });
    await assert.rejects(settings.update({ ...defaults, speed: 1.5 }), { status: 409 });
});
