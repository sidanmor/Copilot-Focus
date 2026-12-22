import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProjectDigest } from "./project.mjs";

test("project digest reads docs, manifests and entry sources while skipping secrets, tests and dependencies", async t => {
    const root = await mkdtemp(join(tmpdir(), "focus-project-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const files = {
        "README.md": "# Trail Planner\nHelps hikers plan multi-day routes.",
        "package.json": '{"name":"trail-planner"}',
        "docs/architecture.md": "Routes are scored by elevation.",
        "src/index.mjs": "export function planRoute() {}",
        "src/index.test.mjs": "test('route')",
        "node_modules/dep/index.js": "dependency",
        ".env": "API_KEY=do-not-read",
        "config/secrets.json": '{"token":"do-not-read"}',
        "assets/logo.bin": "PNG\u0000binary",
    };
    for (const [path, content] of Object.entries(files)) {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), content);
    }
    const digest = await readProjectDigest(root);
    const serialized = JSON.stringify(digest);
    assert.equal(digest.documents[0].path, "README.md");
    assert.ok(digest.documents.some(item => item.path === "docs/architecture.md"));
    assert.deepEqual(digest.manifests.map(item => item.path), ["package.json"]);
    assert.deepEqual(digest.sources.map(item => item.path), ["src/index.mjs"]);
    assert.ok(digest.tree.includes("src/index.test.mjs"), "tests stay visible in the tree");
    assert.doesNotMatch(serialized, /do-not-read|node_modules|\.env|secrets\.json|binary/);
    await assert.rejects(readProjectDigest(""), /No project directory/);
});
