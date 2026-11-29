import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';

const cwd = process.cwd();
const scratch = await mkdtemp(join(tmpdir(), 'joy-dispatch-test-'));
process.chdir(scratch);
const { dispatchCommand, rebuildPluginIndex, checkPermissionGuards } = await import('../function/core/handler/dispatcher.js');
const { updateActiveConfig } = await import('../function/events/cooldown.js');
updateActiveConfig({ enabled: false });
after(async () => { process.chdir(cwd); await rm(scratch, { recursive: true, force: true }); });
let sequence = 0;

function fixture(plugins, limit = 1, privileges = {}) {
    const sender = `review-${++sequence}@lid`;
    const userDb = { limit, exp: 0 };
    const saved = [];
    global.db = { data: { users: { [sender]: userDb }, chats: {} } };
    global.saveData = () => saved.push(userDb.limit);
    global.dFail = () => {};
    const index = rebuildPluginIndex(plugins);
    const context = {
        isCommand: true, defaultMatch: [], defaultUsedPrefix: '.',
        chatData: {}, pluginsDir: cwd + '/plugins', senderLID: sender,
        userDb, isRegister: true, ...privileges
    };
    const run = command => dispatchCommand({}, {
        text: '.' + command, sender, chat: sender, isGroup: false, reply: async () => {}
    }, index, context);
    return { run, userDb, saved };
}
const plugin = (command, run, extra = {}) => Object.assign(run, { command, limit: 1, ...extra });
function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
}

test('different plugins cannot spend the same remaining limit', async () => {
    const gate = deferred();
    let started = 0;
    const run = async () => { started++; await gate.promise; };
    const f = fixture({ 'a.js': plugin('a', run.bind(null)), 'b.js': plugin('b', run.bind(null)) });
    const jobs = [f.run('a'), f.run('b')];
    await turn();
    const during = f.userDb.limit;
    gate.resolve();
    await Promise.all(jobs);
    assert.equal(started, 1);
    assert.equal(during, 0);
    assert.equal(f.userDb.limit, 0);
    assert.ok(f.saved.includes(0));
});

test('failed execution refunds its reservation', async t => {
    t.mock.method(console, 'log', () => {});
    const f = fixture({ 'fail.js': plugin('fail', async () => { throw new Error('expected failure'); }) });
    await f.run('fail');
    assert.equal(f.userDb.limit, 1);
    assert.deepEqual(f.saved, [0, 1]);
});

test('timeout holds limit until the underlying task settles, then refunds once', async t => {
    t.mock.method(console, 'log', () => {});
    const gate = deferred();
    let otherRuns = 0;
    const f = fixture({
        'slow.js': plugin('slow', () => gate.promise, { timeout: 5 }),
        'other.js': plugin('other', async () => { otherRuns++; })
    });
    await f.run('slow');
    const held = f.userDb.limit;
    await f.run('other');
    gate.resolve();
    await turn();
    assert.equal(held, 0);
    assert.equal(otherRuns, 0);
    assert.equal(f.userDb.limit, 1);
    assert.deepEqual(f.saved, [0, 1]);
});

test('premium and owner commands do not reserve limits', async () => {
    for (const flags of [{ isPremium: true }, { isOwner: true }]) {
        const f = fixture({ 'a.js': plugin('a', async () => {}) }, 0, flags);
        await f.run('a');
        assert.equal(f.userDb.limit, 0);
        assert.deepEqual(f.saved, []);
    }
});

test('owner-only guard rejects an ordinary user', () => {
    assert.equal(checkPermissionGuards({ rowner: true }, {}, {}, {}).passed, false);
});

test('two remaining limits allow two different plugins and charge exactly twice', async () => {
    const gate = deferred();
    let started = 0;
    const work = async () => { started++; await gate.promise; };
    const f = fixture({ 'a.js': plugin('a', work.bind(null)), 'b.js': plugin('b', work.bind(null)) }, 2);
    const jobs = [f.run('a'), f.run('b')];
    await turn();
    const reserved = f.userDb.limit;
    gate.resolve();
    await Promise.all(jobs);
    assert.equal(started, 2);
    assert.equal(reserved, 0);
    assert.equal(f.userDb.limit, 0);
    assert.deepEqual(f.saved, [1, 0]);
});

test('a timed-out plugin remains locked until its late rejection refunds once', async t => {
    t.mock.method(console, 'log', () => {});
    let reject;
    const pending = new Promise((_, r) => { reject = r; });
    let started = 0;
    const f = fixture({ 'slow.js': plugin('slow', () => { started++; return pending; }, { timeout: 5 }) }, 2);
    await f.run('slow');
    await f.run('slow');
    assert.equal(started, 1);
    assert.equal(f.userDb.limit, 1);
    reject(new Error('late failure'));
    await turn();
    assert.equal(f.userDb.limit, 2);
    assert.deepEqual(f.saved, [1, 2]);
});
