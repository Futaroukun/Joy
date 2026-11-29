import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { useAtomicAuthState } from '../function/core/auth.js';

test('auth writes at most 30 keys concurrently and persists every key', async t => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'joy-auth-test-'));
    const { state } = await useAtomicAuthState(folder);
    const original = fs.writeFile;
    let release;
    const gate = new Promise(r => { release = r; });
    let active = 0, peak = 0;
    t.mock.method(fs, 'writeFile', async (...args) => {
        active++;
        peak = Math.max(peak, active);
        try { await gate; return await original(...args); }
        finally { active--; }
    });
    syncBuiltinESMExports();
    try {
        const keys = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [String(i), { value: i }]));
        const pending = state.keys.set({ review: keys });
        await turn();
        const blockedPeak = peak;
        release();
        await pending;
        assert.deepEqual(await state.keys.get('review', Object.keys(keys)), keys);
        assert.equal((await fs.readdir(folder)).filter(f => f.endsWith('.json')).length, 65);
        assert.ok(blockedPeak <= 30, `started ${blockedPeak} writes before first batch finished`);
        assert.ok(peak <= 30, `peak ${peak}`);
        await state.keys.set({ review: { '0': null } });
        assert.equal((await state.keys.get('review', ['0']))['0'], null);
    } finally {
        release();
        t.mock.restoreAll();
        syncBuiltinESMExports();
        await fs.rm(folder, { recursive: true, force: true });
    }
});
