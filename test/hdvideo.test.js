import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'joy-hdvideo-test-'));
const { default: handler } = await import('../plugins/tools-hdvideo.js');

async function fixture(name, size, audio = false, fps = 10) {
    const path = join(root, name);
    await exec('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${fps}:d=0.2`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=duration=0.2', '-c:a', 'pcm_s16le'] : []), '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', path]);
    return readFile(path);
}

async function invoke(buffer, text = '', extra = {}) {
    const replies = [];
    let output;
    let caption;
    let outputPath;
    let downloaded = false;
    const m = { chat: 'test', key: { id: 'test' }, mimetype: 'video/mp4', download: async () => { downloaded = true; return buffer; }, reply: async s => { replies.push(s); return { key: { id: 'status' } }; }, ...extra };
    const conn = { sendMessage: async (_, data) => {
        if (data.video) { outputPath = data.video.url; if (extra.failSend) throw new Error('Pengiriman gagal.'); output = await readFile(data.video.url); caption = data.caption; }
        return { key: { id: 'sent' } };
    } };
    await handler(m, { conn, text, usedPrefix: '.', command: 'hdvideo' });
    if (outputPath) await assert.rejects(access(outputPath));
    return { output, caption, replies, downloaded };
}

async function probe(buffer) {
    assert.ok(buffer, 'video output expected');
    const path = join(root, 'result.mp4');
    await writeFile(path, buffer);
    const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path]);
    return JSON.parse(stdout).streams;
}

test('HD video upgrade', async t => {
    try {
        const portrait = await fixture('portrait.mp4', '180x320');
        await t.test('portrait 720p keeps orientation at 720x1280', async () => {
            const [v] = await probe((await invoke(portrait)).output);
            assert.deepEqual([v.width, v.height, v.pix_fmt], [720, 1280, 'yuv420p']);
        });
        await t.test('landscape 1080p and audio conversion', async () => {
            const [v, a] = await probe((await invoke(await fixture('audio.mov', '320x180', true), '1080')).output);
            assert.deepEqual([v.width, v.height, a.codec_name], [1920, 1080, 'aac']);
        });
        await t.test('2x uses twice the source dimensions', async () => {
            const [v] = await probe((await invoke(portrait, '2x')).output);
            assert.deepEqual([v.width, v.height], [360, 640]);
        });
        await t.test('2x is capped at Full HD', async () => {
            const [v] = await probe((await invoke(await fixture('large.mp4', '1280x720'), '2x')).output);
            assert.deepEqual([v.width, v.height], [1920, 1080]);
        });
        await t.test('phone rotation is applied once', async () => {
            await fixture('landscape.mp4', '320x180');
            const path = join(root, 'rotated.mp4');
            await exec('ffmpeg', ['-v', 'error', '-y', '-display_rotation:v:0', '90', '-i', join(root, 'landscape.mp4'), '-c', 'copy', path]);
            const [v] = await probe((await invoke(await readFile(path))).output);
            assert.deepEqual([v.width, v.height], [720, 1280]);
            assert.ok(!v.side_data_list?.some(data => data.rotation));
        });
        await t.test('non-square pixels preserve display aspect ratio', async () => {
            const path = join(root, 'sar.mp4');
            await exec('ffmpeg', ['-v', 'error', '-y', '-i', join(root, 'landscape.mp4'), '-vf', 'setsar=2', '-c:v', 'libx264', '-threads', '1', path]);
            const [v] = await probe((await invoke(await readFile(path))).output);
            assert.deepEqual([v.width, v.height, v.sample_aspect_ratio], [1280, 360, '1:1']);
        });
        await t.test('long input is rejected before downloading', async () => {
            const result = await invoke(portrait, '', { msg: { mimetype: 'video/mp4', seconds: 181 } });
            assert.equal(result.downloaded, false);
            assert.match(result.replies.join(' '), /3 menit/);
        });
        await t.test('high frame rate is capped at 30fps', async () => {
            const [v] = await probe((await invoke(await fixture('fast.mp4', '180x320', false, 60), '2x')).output);
            const [num, den] = v.avg_frame_rate.split('/').map(Number);
            assert.ok(num / den <= 30);
        });
        await t.test('failed delivery removes output and releases the lock', async t => {
            t.mock.method(console, 'error', () => {});
            const result = await invoke(portrait, '2x', { failSend: true });
            assert.match(result.replies.join(' '), /Pengiriman gagal/);
            assert.ok((await invoke(portrait, '2x')).output);
        });
        await t.test('unknown options are rejected before downloading', async () => {
            const result = await invoke(portrait, 'invalid');
            assert.equal(result.downloaded, false);
            assert.match(result.replies.join(' '), /opsi|pilihan/i);
        });
        await t.test('oversized input is rejected before downloading', async () => {
            const result = await invoke(portrait, '', { msg: { mimetype: 'video/mp4', fileLength: 81 * 1024 * 1024 } });
            assert.equal(result.downloaded, false);
            assert.match(result.replies.join(' '), /80 MB/);
        });
        await t.test('corrupt video gives a concise failure', async t => {
            t.mock.method(console, 'error', () => {});
            const result = await invoke(Buffer.from('not video'));
            assert.equal(result.output, undefined);
            assert.match(result.replies.join(' '), /gagal|valid/i);
            assert.ok(result.replies.join(' ').length < 600);
        });
        await t.test('concurrent requests are rejected without downloading', async () => {
            let release;
            let started;
            const ready = new Promise(resolve => { started = resolve; });
            const first = invoke(portrait, '', { download: () => { started(); return new Promise(resolve => { release = resolve; }); } });
            await ready;
            let second;
            try { second = await invoke(portrait); } finally { release(portrait); await first; }
            assert.equal(second.downloaded, false);
            assert.match(second.replies.join(' '), /diproses|sibuk|berjalan/i);
        });
    } finally { await rm(root, { recursive: true, force: true }); }
});
