import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { createQueue, withTimeout } from '../function/core/queue.js';

function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
}

test('queue rejects overflow while preserving FIFO and concurrency', async () => {
    const queue = createQueue(1, { maxPending: 1 });
    const gate = deferred();
    const order = [];
    const first = queue(async () => { order.push(1); await gate.promise; });
    const second = queue(() => { order.push(2); return 2; });
    const overflow = queue(() => { order.push(3); });
    const rejected = assert.rejects(overflow, { name: 'QueueFullError' });
    gate.resolve();
    await Promise.all([first, second, rejected]);
    assert.deepEqual(order, [1, 2]);
});

test('expired waiting tasks are removed and never executed', async () => {
    const queue = createQueue(1, { waitTimeoutMs: 15 });
    const gate = deferred();
    const first = queue(() => gate.promise);
    let ran = false;
    const waiting = queue(() => { ran = true; });
    const result = await Promise.race([
        waiting.then(() => 'ran', e => e.name),
        new Promise(r => setTimeout(() => r('still queued'), 80))
    ]);
    const pending = queue.pendingCount;
    gate.resolve();
    await Promise.all([first, waiting.catch(() => {})]);
    assert.equal(result, 'QueueTimeoutError');
    assert.equal(pending, 0);
    assert.equal(ran, false);
});

test('aborting a waiting task frees capacity without running it', async () => {
    const queue = createQueue(1, { maxPending: 1 });
    const gate = deferred();
    const first = queue(() => gate.promise);
    const ctrl = new AbortController();
    let ran = false;
    const waiting = queue(() => { ran = true; }, { signal: ctrl.signal });
    ctrl.abort();
    const result = await Promise.race([
        waiting.then(() => 'ran', e => e.name),
        new Promise(r => setTimeout(() => r('still queued'), 80))
    ]);
    const pending = queue.pendingCount;
    gate.resolve();
    await Promise.all([first, waiting.catch(() => {})]);
    assert.equal(result, 'AbortError');
    assert.equal(pending, 0);
    assert.equal(ran, false);
});

test('a rejected active task does not stall later tasks', async () => {
    const queue = createQueue(1);
    const first = queue(() => { throw new Error('conversion failed'); });
    const second = queue(() => 42);
    await assert.rejects(first, /conversion failed/);
    assert.equal(await second, 42);
    await turn();
    assert.equal(queue.activeCount, 0);
});

test('timeout invokes cancellation once and preserves successful values', async () => {
    let cancelled = 0;
    await assert.rejects(withTimeout(new Promise(() => {}), 5, 'expired', {
        onTimeout: () => cancelled++
    }), { name: 'TimeoutError' });
    assert.equal(cancelled, 1);
    assert.equal(await withTimeout(Promise.resolve(7), 100), 7);
});

test('configured concurrency permits two tasks but keeps a third waiting', async () => {
    const queue = createQueue(2);
    const gate = deferred();
    let started = 0;
    const work = async () => { started++; await gate.promise; };
    const jobs = [queue(work), queue(work), queue(work)];
    await turn();
    const running = started;
    const pending = queue.pendingCount;
    gate.resolve();
    await Promise.all(jobs);
    assert.equal(running, 2);
    assert.equal(pending, 1);
    assert.equal(started, 3);
});

test('a pre-aborted task is rejected without occupying a slot', async () => {
    const queue = createQueue(1);
    const ctrl = new AbortController();
    ctrl.abort();
    let ran = false;
    await assert.rejects(queue(() => { ran = true; }, { signal: ctrl.signal }), { name: 'AbortError' });
    assert.equal(ran, false);
    assert.equal(queue.activeCount, 0);
    assert.equal(queue.pendingCount, 0);
});

test('cancellation frees the slot for a replacement waiting task', async () => {
    const queue = createQueue(1, { maxPending: 1 });
    const gate = deferred();
    const first = queue(() => gate.promise);
    const ctrl = new AbortController();
    const cancelled = queue(() => 'cancelled', { signal: ctrl.signal });
    const rejected = assert.rejects(cancelled, { name: 'AbortError' });
    ctrl.abort();
    const replacement = queue(() => 'replacement');
    gate.resolve();
    await Promise.all([first, rejected]);
    assert.equal(await replacement, 'replacement');
});
