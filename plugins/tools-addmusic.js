import { reserveFeatureLimit } from '../function/core/feature-limit.js';
import { promises as fsPromises } from 'fs';
import { spawn, exec, execFile } from 'child_process';
import { promisify } from 'util';
import tmpManager from '../function/core/safe-tmp.js';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const sessions = new Map();
const activeSessions = new Set();
const sessionKey = m => JSON.stringify([m.chat, m.sender]);

function setSession(m, session) {
    const key = sessionKey(m);
    clearTimeout(sessions.get(key)?.timeout);
    const timeout = setTimeout(() => {
        if (sessions.get(key) === session && session.timeout === timeout) sessions.delete(key);
    }, 3 * 60 * 1000);
    timeout.unref?.();
    session.timeout = timeout;
    sessions.set(key, session);
}

async function withSessionLock(m, action) {
    const key = sessionKey(m);
    if (activeSessions.has(key)) {
        await m.reply('Media masih diproses. Tunggu sampai selesai.');
        return true;
    }
    activeSessions.add(key);
    clearTimeout(sessions.get(key)?.timeout);
    try {
        return await action();
    } catch (e) {
        if (e.code === 'FEATURE_LIMIT') throw e;
        await m.reply(`Gagal memproses addmusic: ${e.message}`);
        return true;
    } finally {
        activeSessions.delete(key);
        const session = sessions.get(key);
        if (session) setSession(m, session);
    }
}

async function downloadMedia(message) {
    if (typeof message?.download !== 'function') throw new Error('Media tidak bisa diunduh. Kirim ulang media.');
    let timeout;
    try {
        const buffer = await Promise.race([
            message.download(),
            new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new Error('Unduhan terlalu lama. Coba lagi.')), 60000);
            })
        ]);
        if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Media kosong atau gagal diunduh.');
        return buffer;
    } finally {
        clearTimeout(timeout);
    }
}

async function validateAudioStart(filename, startTime) {
    const { stdout } = await execFileAsync('ffprobe', [
        '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', filename
    ], { timeout: 15000 });
    const info = JSON.parse(stdout);
    if (!info.streams?.some(stream => stream.codec_type === 'audio')) throw new Error('File musik tidak memiliki audio.');
    const start = startTime.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    if (!Number.isFinite(start) || (Number(info.format?.duration) > 0 && start >= Number(info.format.duration))) {
        throw new Error('Waktu mulai musik melewati durasi audio. Gunakan waktu mulai yang lebih kecil.');
    }
}

function normalizeTime(str) {
    if (!str) return '00:00:00';
    str = str.trim();
    if (/^\d+(\.\d+)?$/.test(str)) {
        return str;
    }
    if (/^(?:(\d+):)?([0-5]?\d):([0-5]?\d)$/.test(str)) {
        return str;
    }
    return '00:00:00';
}

function parseModeAndStart(input = '') {
    if (!input) return { mode: null, start: '00:00:00', duration: null, hasStart: false };
    const parts = input.trim().split(/\s+/);
    let mode = null;
    let start = '00:00:00';
    let duration = null;
    let hasStart = false;

    for (let part of parts) {
        const p = part.toLowerCase();
        if (p === '1' || p === 'replace' || p === 'ganti' || p === 'full') {
            mode = 'replace';
        } else if (p === '2' || p === 'mix' || p === 'campur') {
            mode = 'mix';
        } else if (/^(\d+)s$/i.test(p)) {
            duration = parseInt(p, 10);
        } else if (/^(?:dur|durasi)[:=](\d+)$/i.test(p)) {
            const m = p.match(/^(?:dur|durasi)[:=](\d+)$/i);
            if (m) duration = parseInt(m[1], 10);
        } else if (/^\d+(\.\d+)?$/.test(p) || /^(?:(\d+):)?([0-5]?\d):([0-5]?\d)$/.test(p)) {
            if (!hasStart) {
                start = normalizeTime(p);
                hasStart = true;
            } else if (!duration) {
                duration = parseInt(p, 10);
            }
        }
    }

    if (duration !== null && (!Number.isSafeInteger(duration) || duration <= 0)) {
        throw new Error('Durasi harus berupa jumlah detik yang lebih dari 0.');
    }
    return { mode, start, duration, hasStart };
}

const runFfmpeg = (args) => new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-nostdin', '-hide_banner', ...args]);
    let stderr = '';
    let timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        proc.kill('SIGKILL');
    }, 5 * 60 * 1000);
    proc.stderr.on('data', d => stderr = (stderr + d.toString()).slice(-8192));
    proc.on('error', err => {
        clearTimeout(timeout);
        reject(new Error(`FFmpeg spawn error: ${err.message}`));
    });
    proc.on('close', code => {
        clearTimeout(timeout);
        if (timedOut) return reject(Object.assign(new Error('Proses FFmpeg melewati batas waktu. Coba media yang lebih pendek.'), { code: 'FFMPEG_TIMEOUT' }));
        if (code !== 0) {
            reject(new Error(`FFmpeg exit ${code}: ${stderr.slice(-300)}`));
        } else {
            resolve();
        }
    });
});

async function renderPhotoWithMusic(photoBuf, audioBuf, startTime = '00:00:00', duration = null) {
    let tmpImg = null;
    let tmpAud = null;
    let tmpOut = null;
    let thumbPath = null;

    try {
        tmpImg = await tmpManager.writeBuffer(photoBuf, '.jpg');
        tmpAud = await tmpManager.writeBuffer(audioBuf, '.mp3');
        tmpOut = tmpImg.replace(/\.[a-zA-Z0-9]+$/, '_out.mp4');

        const cleanStart = normalizeTime(startTime);
        await validateAudioStart(tmpAud, cleanStart);

        const ffmpegArgs = [
            '-y',
            '-loop', '1',
            '-i', tmpImg,
            '-ss', cleanStart,
            '-i', tmpAud,
            '-map', '0:v:0',
            '-map', '1:a:0',
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', '20',
            '-tune', 'stillimage',
            '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
            '-r', '25',
            '-c:a', 'aac',
            '-b:a', '192k',
            ...(duration ? ['-t', String(duration)] : []),
            '-shortest',
            '-avoid_negative_ts', 'make_zero',
            '-movflags', '+faststart',
            tmpOut
        ];

        await runFfmpeg(ffmpegArgs);

        let width = undefined;
        let height = undefined;
        let seconds = undefined;
        try {
            const { stdout: probeOut } = await execAsync(
                `ffprobe -v error -select_streams v:0 -show_entries stream=width,height -show_entries format=duration -of default=noprint_wrappers=1 "${tmpOut}"`, { timeout: 15000 }
            );
            const wMatch = probeOut.match(/width=(\d+)/);
            const hMatch = probeOut.match(/height=(\d+)/);
            const dMatch = probeOut.match(/duration=([\d.]+)/);
            if (wMatch) width = parseInt(wMatch[1], 10);
            if (hMatch) height = parseInt(hMatch[1], 10);
            if (dMatch) seconds = Math.round(parseFloat(dMatch[1]));
        } catch (err) {
            console.warn('[tools-addmusic] ffprobe error:', err?.message);
        }

        let jpegThumbnail = undefined;
        try {
            thumbPath = tmpOut.replace(/\.mp4$/, '_thumb.jpg');
            await execAsync(
                `ffmpeg -y -ss 00:00:00 -i "${tmpOut}" -frames:v 1 -update 1 -vf "scale='min(640,iw)':-2" -q:v 3 "${thumbPath}"`, { timeout: 30000 }
            );
            try {
                jpegThumbnail = await fsPromises.readFile(thumbPath);
                await fsPromises.unlink(thumbPath);
            } catch (err) {
                console.warn('[tools-addmusic] thumb read/unlink error:', err?.message);
            }
        } catch (err) {
            console.warn('[tools-addmusic] thumb generate error:', err?.message);
        }

        const outBuffer = await fsPromises.readFile(tmpOut);
        const isHD = Boolean(
            (width && width >= 720) ||
            (height && height >= 720)
        );

        return {
            buffer: outBuffer,
            width,
            height,
            seconds,
            jpegThumbnail,
            isHD,
            isFallback: false
        };
    } finally {
        if (tmpImg) tmpManager.deleteFile(tmpImg);
        if (tmpAud) tmpManager.deleteFile(tmpAud);
        if (tmpOut) tmpManager.deleteFile(tmpOut);
        if (thumbPath) tmpManager.deleteFile(thumbPath);
    }
}

async function renderVideoWithMusic(videoBuf, audioBuf, mode = 'replace', startTime = '00:00:00', duration = null) {
    let tmpVid = null;
    let tmpAud = null;
    let tmpOut = null;
    let thumbPath = null;

    try {
        tmpVid = await tmpManager.writeBuffer(videoBuf, '.mp4');
        tmpAud = await tmpManager.writeBuffer(audioBuf, '.mp3');
        tmpOut = tmpVid.replace(/\.mp4$/, '_out.mp4');

        let hasOriginalAudio = false;
        try {
            const { stdout } = await execAsync(
                `ffprobe -v error -select_streams a:0 -show_entries stream=codec_type -of default=noprint_wrappers=1:nokey=1 "${tmpVid}"`, { timeout: 15000 }
            );
            hasOriginalAudio = stdout.trim() === 'audio';
        } catch (err) {
            console.warn('[tools-addmusic] ffprobe audio stream error:', err?.message);
        }

        const cleanStart = normalizeTime(startTime);
        await validateAudioStart(tmpAud, cleanStart);

        let ffmpegArgs = [];
        if (mode === 'mix' && hasOriginalAudio) {
            ffmpegArgs = [
                '-y',
                '-fflags', '+genpts',
                '-i', tmpVid,
                '-ss', cleanStart,
                '-stream_loop', '-1',
                '-i', tmpAud,
                '-filter_complex', '[0:a]volume=1.0[a0];[1:a]volume=0.45[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=2[aout]',
                '-map', '0:v:0',
                '-map', '[aout]',
                '-c:v', 'copy',
                '-c:a', 'aac',
                '-b:a', '192k',
                ...(duration ? ['-t', String(duration)] : []),
                '-shortest',
                '-avoid_negative_ts', 'make_zero',
                '-movflags', '+faststart',
                tmpOut
            ];
        } else {
            ffmpegArgs = [
                '-y',
                '-fflags', '+genpts',
                '-i', tmpVid,
                '-ss', cleanStart,
                '-stream_loop', '-1',
                '-i', tmpAud,
                '-map', '0:v:0',
                '-map', '1:a:0',
                '-c:v', 'copy',
                '-c:a', 'aac',
                '-b:a', '192k',
                ...(duration ? ['-t', String(duration)] : []),
                '-shortest',
                '-avoid_negative_ts', 'make_zero',
                '-movflags', '+faststart',
                tmpOut
            ];
        }

        try {
            await runFfmpeg(ffmpegArgs);
        } catch (copyErr) {
            if (copyErr.code === 'FFMPEG_TIMEOUT') throw copyErr;
            console.warn('[ADDMUSIC] Stream copy failed, fallback to high-quality re-encode:', copyErr.message);
            let fallbackArgs = [];
            if (mode === 'mix' && hasOriginalAudio) {
                fallbackArgs = [
                    '-y',
                    '-i', tmpVid,
                    '-ss', cleanStart,
                    '-stream_loop', '-1',
                    '-i', tmpAud,
                    '-filter_complex', '[0:a]volume=1.0[a0];[1:a]volume=0.45[a1];[a0][a1]amix=inputs=2:duration=first:dropout_transition=2[aout]',
                    '-map', '0:v:0',
                    '-map', '[aout]',
                    '-c:v', 'libx264',
                    '-preset', 'veryfast',
                    '-crf', '19',
                    '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac',
                    '-b:a', '192k',
                    ...(duration ? ['-t', String(duration)] : []),
                    '-shortest',
                    '-movflags', '+faststart',
                    tmpOut
                ];
            } else {
                fallbackArgs = [
                    '-y',
                    '-i', tmpVid,
                    '-ss', cleanStart,
                    '-stream_loop', '-1',
                    '-i', tmpAud,
                    '-map', '0:v:0',
                    '-map', '1:a:0',
                    '-c:v', 'libx264',
                    '-preset', 'veryfast',
                    '-crf', '19',
                    '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac',
                    '-b:a', '192k',
                    ...(duration ? ['-t', String(duration)] : []),
                    '-shortest',
                    '-movflags', '+faststart',
                    tmpOut
                ];
            }
            await runFfmpeg(fallbackArgs);
        }

        let width = undefined;
        let height = undefined;
        let seconds = undefined;
        try {
            const { stdout: probeOut } = await execAsync(
                `ffprobe -v error -select_streams v:0 -show_entries stream=width,height -show_entries format=duration -of default=noprint_wrappers=1 "${tmpOut}"`, { timeout: 15000 }
            );
            const wMatch = probeOut.match(/width=(\d+)/);
            const hMatch = probeOut.match(/height=(\d+)/);
            const dMatch = probeOut.match(/duration=([\d.]+)/);
            if (wMatch) width = parseInt(wMatch[1], 10);
            if (hMatch) height = parseInt(hMatch[1], 10);
            if (dMatch) seconds = Math.round(parseFloat(dMatch[1]));
        } catch (err) {
            console.warn('[tools-addmusic] ffprobe error:', err?.message);
        }

        let jpegThumbnail = undefined;
        try {
            thumbPath = tmpOut.replace(/\.mp4$/, '_thumb.jpg');
            await execAsync(
                `ffmpeg -y -ss 00:00:00 -i "${tmpOut}" -frames:v 1 -update 1 -vf "scale='min(640,iw)':-2" -q:v 3 "${thumbPath}"`, { timeout: 30000 }
            );
            try {
                jpegThumbnail = await fsPromises.readFile(thumbPath);
                await fsPromises.unlink(thumbPath);
            } catch (err) {
                console.warn('[tools-addmusic] thumb read/unlink error:', err?.message);
            }
        } catch (err) {
            console.warn('[tools-addmusic] thumb generate error:', err?.message);
        }

        const outBuffer = await fsPromises.readFile(tmpOut);
        const isHD = Boolean(
            (width && width >= 720) ||
            (height && height >= 720)
        );

        return {
            buffer: outBuffer,
            width,
            height,
            seconds,
            jpegThumbnail,
            isHD,
            isFallback: (mode === 'mix' && !hasOriginalAudio)
        };
    } finally {
        if (tmpVid) tmpManager.deleteFile(tmpVid);
        if (tmpAud) tmpManager.deleteFile(tmpAud);
        if (tmpOut) tmpManager.deleteFile(tmpOut);
        if (thumbPath) tmpManager.deleteFile(thumbPath);
    }
}

function checkIsHD(msg) {
    if (!msg) return false;
    const v = msg.msg || msg;
    if (v?.contextInfo?.pairedMediaType === 2) return true;
    if (v?.width >= 720 || v?.height >= 720) return true;
    if (v?.thumbnailDirectPath) return true;
    return false;
}

async function handleRenderExecution(m, conn, session) {
    reserveFeatureLimit(m);
    setSession(m, session);
    clearTimeout(session.timeout);

    await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});

    try {
        const isImage = session.mediaType === 'image';
        let res;
        if (isImage) {
            res = await renderPhotoWithMusic(
                session.media,
                session.audio,
                session.startTime || '00:00:00',
                session.duration || null
            );
        } else {
            res = await renderVideoWithMusic(
                session.media,
                session.audio,
                session.mode || 'replace',
                session.startTime || '00:00:00',
                session.duration || null
            );
        }

        let note = '';
        if (res.isFallback) {
            note = `\n_Catatan: Video asli tidak memiliki audio, otomatis dialihkan ke mode replace._`;
        }

        const isHD = Boolean(
            session.isHD ||
            res.isHD ||
            (res.width && res.width >= 720) ||
            (res.height && res.height >= 720)
        );

        const modeLabel = isImage ? 'Foto ke Video' : (session.mode === 'mix' ? 'Mix (Campur)' : 'Replace (Ganti Total)');
        let durNote = '';
        if (res.seconds) {
            durNote = `\n• *Durasi*: \`${res.seconds}s\``;
        }

        const caption =
            `╭── ✦ *${isImage ? 'FOTO BERHASIL DIPROSES' : 'VIDEO BERHASIL DIPROSES'}* ✦\n` +
            `• *Mode*: ${modeLabel}\n` +
            `• *Mulai Musik*: \`${session.startTime || '00:00:00'}\`${durNote}${note}\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━`;

        const messagePayload = {
            video: res.buffer,
            caption: caption,
            mimetype: 'video/mp4',
            width: res.width,
            height: res.height,
            seconds: res.seconds,
            ...(res.jpegThumbnail ? { jpegThumbnail: res.jpegThumbnail } : {})
        };

        if (isHD) {
            messagePayload.contextInfo = {
                pairedMediaType: 2
            };
        }

        await conn.sendMessage(m.chat, messagePayload, { quoted: m });
        if (sessions.get(sessionKey(m)) === session) {
            clearTimeout(session.timeout);
            sessions.delete(sessionKey(m));
        }
        await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
        console.error('[ADDMUSIC EXEC ERROR]', e);
        await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
        await m.reply(`*Gagal memproses ${session.mediaType === 'image' ? 'foto' : 'video'}:*\n_${e.message}_\nKetik *ulang* untuk mencoba lagi atau *batal* untuk mengakhiri sesi.`);
    }
}

const handleCommand = async (m, { conn, usedPrefix, command, text, args }) => {
    let q = m.quoted && /image|video|audio/.test((m.quoted.msg || m.quoted).mimetype || m.quoted.mediaType || '') ? m.quoted : m;
    let mime = (q.msg || q).mimetype || q.mediaType || '';
    let isVideo = /video/.test(mime);
    let isImage = /image/.test(mime);
    let isAudio = /audio/.test(mime);

    let directMime = (m.msg || m).mimetype || m.mediaType || '';
    let directIsVideo = /video/.test(directMime);
    let directIsImage = /image/.test(directMime);
    let directIsAudio = /audio/.test(directMime);

    const parsed = parseModeAndStart(text || '');

    if ((isImage && directIsAudio) || (isAudio && directIsImage)) {
        reserveFeatureLimit(m);
        await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
        try {
            let imgBuf = isImage ? await downloadMedia(q) : await downloadMedia(m);
            let audBuf = isAudio ? await downloadMedia(q) : await downloadMedia(m);
            const isSourceHD = checkIsHD(isImage ? q : m);

            return handleRenderExecution(m, conn, {
                media: imgBuf,
                mediaType: 'image',
                audio: audBuf,
                startTime: parsed.start,
                duration: parsed.duration,
                isHD: isSourceHD
            });
        } catch (e) {
            console.error('[ADDMUSIC IMAGE SINGLE STEP ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            return m.reply(`*Gagal memproses media:*\n_${e.message}_`);
        }
    }

    if ((isVideo && directIsAudio) || (isAudio && directIsVideo)) {
        reserveFeatureLimit(m);
        await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
        try {
            let vidBuf = isVideo ? await downloadMedia(q) : await downloadMedia(m);
            let audBuf = isAudio ? await downloadMedia(q) : await downloadMedia(m);
            const isSourceHD = checkIsHD(isVideo ? q : m);

            if (!parsed.mode) {
                setSession(m, {
                    media: vidBuf,
                    mediaType: 'video',
                    audio: audBuf,
                    mode: null,
                    startTime: parsed.start,
                    duration: parsed.duration,
                    isHD: isSourceHD,
                });

                return m.reply(
                    `╭── ✦ *PILIH OPSI AUDIO* ✦\n` +
                    `• Video & Audio berhasil diterima!\n` +
                    `• Balas pesan ini dengan memilih opsi:\n` +
                    `  *1* / *replace* : Ganti total suara video (suara video jadi 0)\n` +
                    `  *2* / *mix* : Gabung suara asli video + musik latar (BGM)\n` +
                    `• (Opsional) Tentukan detik mulai musik, contoh: \`1 00:30\` atau \`2 15\`\n` +
                    `• Ketik *batal* untuk membatalkan.\n` +
                    `╰━━━━━━━━━━━━━━━━━━━━━━━`
                );
            }

            return handleRenderExecution(m, conn, {
                media: vidBuf,
                mediaType: 'video',
                audio: audBuf,
                mode: parsed.mode,
                startTime: parsed.start,
                duration: parsed.duration,
                isHD: isSourceHD
            });
        } catch (e) {
            console.error('[ADDMUSIC VIDEO SINGLE STEP ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            return m.reply(`*Gagal memproses media:*\n_${e.message}_`);
        }
    }

    if (isImage) {
        reserveFeatureLimit(m);
        await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
        try {
            const imgBuf = await downloadMedia(q);
            if (!imgBuf || imgBuf.length === 0) throw new Error('Foto kosong atau gagal didownload.');

            if (sessions.has(sessionKey(m))) {
                clearTimeout(sessions.get(sessionKey(m)).timeout);
                sessions.delete(sessionKey(m));
            }

            setSession(m, {
                media: imgBuf,
                mediaType: 'image',
                audio: null,
                mode: 'replace',
                startTime: parsed.start,
                duration: parsed.duration,
                isHD: checkIsHD(q),
            });

            await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});

            return m.reply(
                `╭── ✦ *SESI TAMBAH MUSIK* ✦\n` +
                `• *Status*: Foto diterima (${(imgBuf.length / 1024).toFixed(1)} KB)\n` +
                `• Silakan *kirim / reply file audio (lagu/musik)* yang ingin dipasang ke foto ini.\n` +
                `• (Opsional) Atur detik mulai lagu atau durasi video, contoh:\n` +
                `  - \`00:30\` (mulai lagu dari detik 30)\n` +
                `  - \`00:15 30s\` (mulai detik 15, durasi 30 detik)\n` +
                `• Ketik *batal* untuk membatalkan sesi.\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━`
            );
        } catch (e) {
            console.error('[ADDMUSIC PHOTO DOWNLOAD ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            return m.reply(`*Gagal mengunduh foto:*\n_${e.message}_`);
        }
    }

    if (isVideo) {
        reserveFeatureLimit(m);
        await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
        try {
            const vidBuf = await downloadMedia(q);
            if (!vidBuf || vidBuf.length === 0) throw new Error('Video kosong atau gagal didownload.');

            if (sessions.has(sessionKey(m))) {
                clearTimeout(sessions.get(sessionKey(m)).timeout);
                sessions.delete(sessionKey(m));
            }

            setSession(m, {
                media: vidBuf,
                mediaType: 'video',
                audio: null,
                mode: parsed.mode,
                startTime: parsed.start,
                duration: parsed.duration,
                isHD: checkIsHD(q),
            });

            await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});

            return m.reply(
                `╭── ✦ *SESI TAMBAH MUSIK* ✦\n` +
                `• *Status*: Video diterima (${(vidBuf.length / (1024 * 1024)).toFixed(1)} MB)\n` +
                `• Silakan *kirim / reply file audio (lagu/musik)* yang ingin dipasang ke video ini.\n` +
                `• Bisa langsung sertakan opsi pada caption/pesan audio:\n` +
                `  - \`replace\` : Ganti total suara video (suara video jadi 0)\n` +
                `  - \`mix\` : Gabung suara asli video + musik latar\n` +
                `  - (Opsional) Detik mulai, contoh: \`replace 00:30\` atau \`mix 15\`\n` +
                `• Ketik *batal* untuk membatalkan sesi.\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━`
            );
        } catch (e) {
            console.error('[ADDMUSIC VIDEO DOWNLOAD ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            return m.reply(`*Gagal mengunduh video:*\n_${e.message}_`);
        }
    }

    if (isAudio) {
        reserveFeatureLimit(m);
        await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
        try {
            const audBuf = await downloadMedia(q);
            if (!audBuf || audBuf.length === 0) throw new Error('Audio kosong atau gagal didownload.');

            if (sessions.has(sessionKey(m))) {
                clearTimeout(sessions.get(sessionKey(m)).timeout);
                sessions.delete(sessionKey(m));
            }

            setSession(m, {
                media: null,
                mediaType: null,
                audio: audBuf,
                mode: parsed.mode,
                startTime: parsed.start,
                duration: parsed.duration,
            });

            await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});

            return m.reply(
                `╭── ✦ *SESI TAMBAH MUSIK* ✦\n` +
                `• *Status*: Audio musik diterima (${(audBuf.length / (1024 * 1024)).toFixed(1)} MB)\n` +
                `• Silakan *kirim / reply file foto atau video* yang ingin ditambahkan musik ini.\n` +
                `• Ketik *batal* untuk membatalkan sesi.\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━`
            );
        } catch (e) {
            console.error('[ADDMUSIC AUDIO DOWNLOAD ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            return m.reply(`*Gagal mengunduh audio:*\n_${e.message}_`);
        }
    }

    return m.reply(
        `╭── ✦ *TAMBAH MUSIK KE FOTO / VIDEO* ✦\n` +
        `• Menambahkan musik/lagu ke foto (menjadi video animasi musik) atau video.\n` +
        `• *Untuk Foto*: Otomatis dijadikan video dengan lagu latar.\n` +
        `• *Untuk Video*: Tersedia 2 pilihan mode:\n` +
        `  *1. Replace* : Suara asli video dimatikan (0) & diganti musik full.\n` +
        `  *2. Mix* : Suara asli video digabung dengan musik latar (BGM).\n\n` +
        `*Cara Penggunaan:*\n` +
        `1. Reply foto/video dengan: \`${usedPrefix + command}\`\n` +
        `2. Kirim atau balas lagu/audio yang diinginkan.\n` +
        `3. Jika foto, video langsung dibuat. Jika video, pilih mode *1* atau *2*.\n\n` +
        `*Atau Langsung Satu Perintah:*\n` +
        `• Reply foto: \`${usedPrefix + command} 00:15\` (mulai detik 15)\n` +
        `• Reply foto: \`${usedPrefix + command} 00:00 30s\` (durasi 30 detik)\n` +
        `• Reply video: \`${usedPrefix + command} replace 00:15\`\n` +
        `• Reply video: \`${usedPrefix + command} mix\`\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━`
    );
};

const handleSessionMessage = async (m, { conn }, inputText = m.text || '') => {
    if (!m.sender || m.isBaileys) return false;
    if (!sessions.has(sessionKey(m))) return false;

    const session = sessions.get(sessionKey(m));
    const textMsg = inputText.trim();

    if (/^(batal|cancel)$/i.test(textMsg)) {
        clearTimeout(session.timeout);
        sessions.delete(sessionKey(m));
        await m.reply(`_Sesi penambahan musik berhasil dibatalkan._`);
        return true;
    }

    const expected = session.media ? /audio/ : /image|video/;
    let q = [m, m.quoted].find(item => item && expected.test((item.msg || item).mimetype || item.mediaType || '')) || m;
    let mime = (q.msg || q).mimetype || q.mediaType || '';
    let isVideo = /video/.test(mime);
    let isImage = /image/.test(mime);
    let isAudio = /audio/.test(mime);

    if (session.media && !session.audio) {
        if (!isAudio) return false;

        try {
            const parsed = parseModeAndStart(textMsg);
            reserveFeatureLimit(m);
            await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
            const audBuf = await downloadMedia(q);
            if (!audBuf || audBuf.length === 0) throw new Error('Audio kosong');

            session.audio = audBuf;

            if (parsed.mode) session.mode = parsed.mode;
            if (parsed.hasStart) session.startTime = parsed.start;
            if (parsed.duration) session.duration = parsed.duration;

            if (session.mediaType === 'image') {
                await handleRenderExecution(m, conn, session);
                return true;
            }

            if (session.mode) {
                await handleRenderExecution(m, conn, session);
                return true;
            }

            await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
            await m.reply(
                `╭── ✦ *PILIH OPSI AUDIO* ✦\n` +
                `• Musik berhasil diterima!\n` +
                `• Balas pesan ini dengan angka/opsi:\n` +
                `  *1* / *replace* : Ganti total suara video (suara video jadi 0)\n` +
                `  *2* / *mix* : Gabung suara asli video + musik latar (BGM)\n` +
                `• (Opsional) Tambahkan durasi mulai lagu, contoh:\n` +
                `  - \`1 00:30\` (Ganti total, mulai lagu detik 30)\n` +
                `  - \`2 15\` (Mix BGM, mulai lagu detik 15)\n` +
                `• Ketik *batal* untuk membatalkan.\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━`
            );
            return true;
        } catch (e) {
            console.error('[ADDMUSIC BEFORE AUDIO ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            await m.reply(`*Gagal mengunduh audio:*\n_${e.message}_`);
            return true;
        }
    }

    if (session.audio && !session.media) {
        if (!isVideo && !isImage) return false;

        try {
            const parsed = parseModeAndStart(textMsg);
            reserveFeatureLimit(m);
            await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } }).catch(() => {});
            const mediaBuf = await downloadMedia(q);
            if (!mediaBuf || mediaBuf.length === 0) throw new Error('File media kosong');

            session.media = mediaBuf;
            session.mediaType = isImage ? 'image' : 'video';
            session.isHD = checkIsHD(q);

            if (parsed.mode) session.mode = parsed.mode;
            if (parsed.hasStart) session.startTime = parsed.start;
            if (parsed.duration) session.duration = parsed.duration;

            if (isImage) {
                await handleRenderExecution(m, conn, session);
                return true;
            }

            if (session.mode) {
                await handleRenderExecution(m, conn, session);
                return true;
            }

            await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
            await m.reply(
                `╭── ✦ *PILIH OPSI AUDIO* ✦\n` +
                `• Video berhasil diterima!\n` +
                `• Balas pesan ini dengan angka/opsi:\n` +
                `  *1* / *replace* : Ganti total suara video (suara video jadi 0)\n` +
                `  *2* / *mix* : Gabung suara asli video + musik latar (BGM)\n` +
                `• (Opsional) Tambahkan durasi mulai lagu, contoh: \`1 00:30\`\n` +
                `• Ketik *batal* untuk membatalkan.\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━`
            );
            return true;
        } catch (e) {
            console.error('[ADDMUSIC BEFORE MEDIA ERROR]', e);
            await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
            await m.reply(`*Gagal mengunduh media:*\n_${e.message}_`);
            return true;
        }
    }

    if (session.media && session.audio && /^(ulang|retry)(?:\s|$)/i.test(textMsg)) {
        const parsed = parseModeAndStart(textMsg);
        if (parsed.mode) session.mode = parsed.mode;
        if (parsed.hasStart) session.startTime = parsed.start;
        if (parsed.duration) session.duration = parsed.duration;
        await handleRenderExecution(m, conn, session);
        return true;
    }

    if (session.media && session.audio && !session.mode) {
        if (textMsg) {
            const parsed = parseModeAndStart(textMsg);
            if (parsed.mode) {
                session.mode = parsed.mode;
                if (parsed.hasStart) {
                    session.startTime = parsed.start;
                }
                if (parsed.duration) {
                    session.duration = parsed.duration;
                }
                await handleRenderExecution(m, conn, session);
                return true;
            }
        }
    }

    return false;
};

let handler = async (m, context) => withSessionLock(m, async () => {
    const session = sessions.get(sessionKey(m));
    const directMime = (m.msg || m).mimetype || m.mediaType || '';
    const quotedMime = (m.quoted?.msg || m.quoted)?.mimetype || m.quoted?.mediaType || '';
    const hasPair = (/audio/.test(directMime) && /image|video/.test(quotedMime)) ||
        (/image|video/.test(directMime) && /audio/.test(quotedMime));
    if (session && !hasPair) {
        if (/^(batal|cancel)$/i.test((context.text || '').trim())) return handleSessionMessage(m, context, context.text);
        if (session.media && session.audio && !/image|video|audio/.test(directMime + quotedMime)) {
            return handleSessionMessage(m, context, `ulang ${context.text || ''}`);
        }
        const expected = session.media && !session.audio ? /audio/ : session.audio && !session.media ? /image|video/ : null;
        if (expected && [m, m.quoted].some(item => item && expected.test((item.msg || item).mimetype || item.mediaType || ''))) {
            return handleSessionMessage(m, context, context.text || '');
        }
    }
    return handleCommand(m, context);
});

handler.before = async (m, context) => {
    if (!m.sender || m.isBaileys || !sessions.has(sessionKey(m))) return false;
    const textMsg = (m.text || '').trim();
    const token = textMsg.split(/\s+/)[0];
    if (/^[^\w\s]*(addmusic|addmusik|bgm|videobgm|tovideomusic|editbgm|setaudio|fotobgm|photobgm)$/i.test(token)) return false;
    if (/^[^\w\s]/.test(token)) return false;
    const session = sessions.get(sessionKey(m));
    const expected = session.media && !session.audio ? /audio/ : session.audio && !session.media ? /image|video/ : null;
    const hasMedia = expected && [m, m.quoted].some(item => item && expected.test((item.msg || item).mimetype || item.mediaType || ''));
    if (!hasMedia && !/^(batal|cancel|ulang|retry)(?:\s|$)/i.test(textMsg) &&
        !(session.media && session.audio && !session.mode && /^(1|2|replace|ganti|full|mix|campur)(?:\s|$)/i.test(textMsg))) return false;
    return withSessionLock(m, () => handleSessionMessage(m, context));
};

handler.help = ['addmusic *[opsi]*'];
handler.tags = ['tools'];
handler.command = /^(addmusic|addmusik|bgm|videobgm|tovideomusic|editbgm|setaudio|fotobgm|photobgm)$/i;
handler.limit = 1;
handler.limitOnSuccess = true;

export default handler;
