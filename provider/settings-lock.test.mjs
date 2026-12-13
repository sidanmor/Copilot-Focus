import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { setImmediate } from "node:timers/promises";
import { acquireSettingsLock } from "./settings-lock.mjs";

async function service(t, connected) {
    const sockets = new Set();
    let closing;
    const close = () => closing ??= new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve()));
    const server = createServer(socket => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        connected(socket, close);
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    t.after(async () => {
        for (const socket of sockets) socket.destroy();
        await close();
    });
    return server.address().port;
}

for (const reset of [false, true]) {
    test(`a releasing settings owner can ${reset ? "reset" : "close"} before its banner arrives`, async t => {
        let probes = 0;
        const port = await service(t, (socket, close) => {
            probes++;
            void close();
            if (reset) socket.resetAndDestroy();
            else socket.end();
        });
        const release = await acquireSettingsLock(port);
        try { assert.equal(probes, 1); }
        finally { await release(); }
    });
}

test("settings contenders hold the lock one at a time", async () => {
    const reservation = createServer();
    await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    let active = 0, completed = 0;
    const results = await Promise.allSettled(Array.from({ length: 8 }, async () => {
        const release = await acquireSettingsLock(port);
        try {
            active++;
            assert.equal(active, 1);
            await setImmediate();
            assert.equal(active, 1);
            completed++;
        } finally { active--; await release(); }
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    assert.equal(completed, 8);
    assert.equal(active, 0);
});

for (const banner of ["different-service\n", "focus-settings-v", "x".repeat(101)]) {
    test(`a nonempty invalid settings banner is rejected (${banner.length} characters)`, async t => {
        const port = await service(t, socket => socket.end(banner));
        await assert.rejects(acquireSettingsLock(port), /Settings lock belongs to another service/);
    });
}

test("a settings peer that never identifies itself still times out", async t => {
    const port = await service(t, () => {});
    await assert.rejects(acquireSettingsLock(port), /Settings lock timed out/);
});

test("an empty handshake cannot grant ownership while the listener remains bound", async t => {
    const port = await service(t, socket => socket.end());
    await assert.rejects(acquireSettingsLock(port), { code: "settings_busy" });
});
