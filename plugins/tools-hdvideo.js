import { reserveFeatureLimit } from '../function/core/feature-limit.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, writeFile, stat, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const execAsync = promisify(execFile);
const MAX_BYTES = 80 * 1024 * 1024;
const MAX_SECONDS = 120;
let processing = false;

function formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

async function getVideoInfo(filePath, signal) {
    const { stdout } = await execAsync('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,sample_aspect_ratio,duration:stream_side_data=rotation:format=duration',
        '-of', 'json', filePath
    ], { signal, timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
    const info = JSON.parse(stdout);
    const video = info.streams?.[0];
    if (!video?.width || !video?.height) throw new Error('Video tidak valid.');
    const [num, den] = (video.sample_aspect_ratio || '1:1').split(':').map(Number);
    let width = video.width * (num > 0 && den > 0 ? num / den : 1);
    let height = video.height;
    const rotation = Number(video.side_data_list?.find(item => item.rotation !== undefined)?.rotation || 0);
    if (Math.abs(rotation % 180) === 90) [width, height] = [height, width];
    return { width, height, pixels: video.width * video.height, duration: Number(info.format?.duration || video.duration) };
}

let handler = async (m, { conn, text, usedPrefix, command, signal }) => {
    signal?.throwIfAborted();
    const q = m.quoted || m;
    const media = q.msg || q;
    const mime = media.mimetype || q.mediaType || '';
    const opt = (text || '').trim().toLowerCase();

    if (!/video/.test(mime)) {
        return m.reply(
            `╭── ✦ *HD VIDEO ENHANCER* ✦\n` +
            `• Kurangi noise dan tingkatkan resolusi video.\n\n` +
            `*Cara Pakai:*\n` +
            `› Balas atau kirim video dengan \`${usedPrefix + command} <opsi>\`\n\n` +
            `*Pilihan Skala:*\n` +
            `• \`${usedPrefix + command} 720\` — HD (default)\n` +
            `• \`${usedPrefix + command} 1080\` — Full HD\n` +
            `• \`${usedPrefix + command} 2x\` — skala 2x, maksimal Full HD\n` +
            `• Mendukung portrait dan landscape.\n` +
            `• Batas: 80 MB, 2 menit; satu proses dalam satu waktu.\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━`
        );
    }
    if (!['', '720', '720p', '1080', '1080p', '2', '2x'].includes(opt)) {
        return m.reply('Pilihan tidak valid. Gunakan 720, 1080, atau 2x.');
    }
    if (Number(media.fileLength) > MAX_BYTES) return m.reply('Ukuran video maksimal 80 MB.');
    if (Number(media.seconds) > MAX_SECONDS) return m.reply('Durasi video maksimal 2 menit.');
    if (processing) return m.reply('Video lain sedang diproses. Coba lagi setelah selesai.');
    processing = true;
    let tempDir;
    let statusMsg;

    try {
        reserveFeatureLimit(m);
        await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } });
        signal?.throwIfAborted();
        statusMsg = await m.reply('_Sedang memproses peningkatan kualitas video..._');
        signal?.throwIfAborted();
        let videoBuffer = await q.download();
        signal?.throwIfAborted();
        if (!Buffer.isBuffer(videoBuffer) || !videoBuffer.length) throw new Error('Gagal mengunduh video.');
        if (videoBuffer.length > MAX_BYTES) throw new Error('Ukuran video maksimal 80 MB.');
        const beforeSize = videoBuffer.length;
        tempDir = await mkdtemp(join(tmpdir(), 'joy-hdvideo-'));
        const tempIn = join(tempDir, 'input.mp4');
        const tempOut = join(tempDir, 'output.mp4');
        await writeFile(tempIn, videoBuffer);
        videoBuffer = null;
        signal?.throwIfAborted();

        let before;
        try { before = await getVideoInfo(tempIn, signal); }
        catch (error) {
            if (signal?.aborted) throw signal.reason;
            if (error.code === 'ENOENT') throw error;
            throw new Error('Video tidak valid atau metadata tidak dapat dibaca.');
        }
        if (!Number.isFinite(before.duration) || before.duration <= 0) throw new Error('Durasi video tidak valid.');
        if (before.duration > MAX_SECONDS) throw new Error('Durasi video maksimal 2 menit.');
        if (before.pixels > 4096 * 2160) throw new Error('Resolusi input maksimal 4K.');

        const double = opt === '2' || opt === '2x';
        const shortSide = double || opt.startsWith('1080') ? 1080 : 720;
        const factor = Math.min(
            shortSide / Math.min(before.width, before.height),
            shortSide * 16 / 9 / Math.max(before.width, before.height),
            double ? 2 : Infinity
        );
        const width = Math.max(2, Math.floor(before.width * factor / 2) * 2);
        const height = Math.max(2, Math.floor(before.height * factor / 2) * 2);
        const vf = `hqdn3d=1.2:1.2:3:3,scale=${width}:${height}:flags=lanczos,setsar=1,unsharp=3:3:0.35:3:3:0`;

        await execAsync('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
            '-threads', '2', '-filter_threads', '1', '-i', tempIn,
            '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
            '-vf', vf, '-c:v', 'libx264', '-threads', '2', '-crf', '20', '-preset', 'veryfast',
            '-pix_fmt', 'yuv420p', '-fpsmax', '30', '-c:a', 'aac', '-b:a', '128k',
            '-ac', '2', '-movflags', '+faststart', tempOut
        ], { signal, timeout: 300000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });

        signal?.throwIfAborted();
        const afterSize = (await stat(tempOut)).size;
        if (!afterSize) throw new Error('Hasil pemrosesan video kosong.');
        if (afterSize > MAX_BYTES) throw new Error('Hasil melebihi 80 MB. Coba opsi 720.');
        const after = await getVideoInfo(tempOut, signal);
        const caption =
            `╭── ✦ *HD VIDEO ENHANCER* ✦\n` +
            `• Sebelum: *${Math.round(before.width)}x${Math.round(before.height)}* (${formatBytes(beforeSize)})\n` +
            `• Sesudah: *${after.width}x${after.height}* (${formatBytes(afterSize)})\n` +
            `• Preset: *Denoise ringan + Lanczos + Sharpen*\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━`;
        signal?.throwIfAborted();
        await conn.sendMessage(m.chat, { video: { url: tempOut }, mimetype: 'video/mp4', caption }, { quoted: m });
        signal?.throwIfAborted();
        await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (err) {
        if (signal?.aborted) return;
        console.error('[HDVIDEO]', err);
        const message = err.code === 'ENOENT' ? 'FFmpeg/FFprobe belum tersedia di server.'
            : err.killed ? 'Proses melewati batas waktu. Coba video lebih pendek atau opsi 720.'
            : typeof err.code === 'number' || err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                ? 'Video gagal dikonversi. Coba video lain atau opsi 720.' : err.message;
        await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
        await m.reply(`Gagal memproses video: ${message}`);
    } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(error => console.error('[HDVIDEO] Cleanup:', error));
        processing = false;
        if (statusMsg?.key) await conn.sendMessage(m.chat, { delete: statusMsg.key }).catch(() => {});
    }
};

handler.timeout = 480_000;
handler.help = ['hdvideo [720|1080|2x]'];
handler.tags = ['tools'];
handler.command = /^(hdvid|hdvideo|vhd|upscalevid)$/i;
handler.limit = 1;
handler.limitOnSuccess = true;

export default handler;
