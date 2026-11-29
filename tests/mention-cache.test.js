import test from 'node:test';
import assert from 'node:assert/strict';
import { createMentionCache } from '../function/core/mention-cache.js';

test('mention cache evicts oldest entries and preserves indexed access', () => {
    const cache = createMentionCache({ maxSize: 2 });
    cache.a = ['1@lid'];
    cache.b = ['2@lid'];
    cache.c = ['3@lid'];
    assert.equal(cache.a, undefined);
    assert.deepEqual(cache.b, ['2@lid']);
    assert.deepEqual(Object.keys(cache), ['b', 'c']);
});

test('mention cache expires entries on reads and enumeration', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const cache = createMentionCache({ ttlMs: 100 });
    cache.a = ['1@lid'];
    t.mock.timers.tick(100);
    assert.equal(cache.a, undefined);
    assert.equal('a' in cache, false);
    assert.deepEqual(Object.keys(cache), []);
});

test('replacing an entry refreshes its age and eviction order', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const cache = createMentionCache({ maxSize: 2, ttlMs: 100 });
    cache.a = ['old@lid'];
    t.mock.timers.tick(50);
    cache.b = [];
    cache.a = ['new@lid'];
    t.mock.timers.tick(50);
    assert.deepEqual(cache.a, ['new@lid']);
    cache.c = [];
    assert.equal(cache.b, undefined);
    delete cache.a;
    assert.deepEqual(Object.keys(cache), ['c']);
});
