import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { spawn } from 'child_process'
import { mediaTaskLimit } from '../core/queue.js'
import tmpManager from '../core/safe-tmp.js'

const WIDTH = 500
const HEIGHT = 500
const FRAME_RATE = 2
const VIDEO_RATE = 30
const BACKGROUND = '#88CC00'
const FONT_FILE_CANDIDATES = [
    '/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/system/fonts/Roboto-Regular.ttf'
]

export function splitBratWords(text) {
    return String(text || '')
        .split(/\r?\n/)
        .flatMap(line => line.trim().toLowerCase().split(/\s+/))
        .filter(Boolean)
}

function escapeFilterValue(value) {
    return value.replaceAll('\\', '\\\\').replaceAll(':', '\\:').replaceAll(',', '\\,')
}

function fontSizeFor(word) {
    return Math.max(20, Math.min(72, Math.floor(448 / Math.max(word.length * 0.56, 1))))
}

function runFfmpeg(args) {
    return new Promise((resolve, reject) => {
        const process = spawn('ffmpeg', ['-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
        let stderr = ''
        const timer = setTimeout(() => {
            process.kill('SIGKILL')
            reject(new Error('Proses render video melewati batas waktu.'))
        }, 120000)

        process.stderr.on('data', chunk => { stderr += chunk.toString() })
        process.on('error', error => {
            clearTimeout(timer)
            reject(new Error(`FFmpeg tidak dapat dijalankan: ${error.message}`))
        })
        process.on('close', code => {
            clearTimeout(timer)
            if (code === 0) return resolve()
            reject(new Error(`FFmpeg gagal (${code}): ${stderr.trim().split('\n').pop() || 'error tidak diketahui'}`))
        })
    })
}

export function generateBratVideo(text) {
    return mediaTaskLimit(async () => {
        const words = splitBratWords(text)
        if (!words.length) throw new Error('Teks brat belum diisi.')

        const workDir = await mkdtemp(join(tmpManager.tmpDir, 'joy-brat-video-'))
        const output = join(workDir, 'brat.mp4')

        try {
            const fontFile = FONT_FILE_CANDIDATES.find(existsSync)
            await Promise.all(words.map((word, index) =>
                writeFile(join(workDir, `word-${String(index + 1).padStart(4, '0')}.txt`), word)
            ))

            const filters = words.map((word, index) => {
                const start = index / FRAME_RATE
                const end = (index + 1) / FRAME_RATE
                const font = fontFile ? `fontfile=${escapeFilterValue(fontFile)}:` : ''
                const textFile = escapeFilterValue(join(workDir, `word-${String(index + 1).padStart(4, '0')}.txt`))
                return `drawtext=${font}textfile=${textFile}:fontcolor=black:fontsize=${fontSizeFor(word)}:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t\\,${start}\\,${end})'`
            })

            await runFfmpeg([
                '-f', 'lavfi',
                '-i', `color=c=${BACKGROUND}:s=${WIDTH}x${HEIGHT}:r=${VIDEO_RATE}:d=${words.length / FRAME_RATE}`,
                '-vf', filters.join(','),
                '-c:v', 'libx264',
                '-pix_fmt', 'yuv420p',
                '-r', String(VIDEO_RATE),
                '-movflags', '+faststart',
                output
            ])

            return await readFile(output)
        } finally {
            await rm(workDir, { recursive: true, force: true })
        }
    })
}
