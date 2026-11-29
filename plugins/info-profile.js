import moment from 'moment-timezone'
import fetch from 'node-fetch'
import fs from 'fs'
import path from 'path'
import { getLevelProgress } from '../function/core/levelling.js'
import { formatCoins } from '../function/scrapers/currency.js'

const LOCAL_THUMBNAIL = path.join(process.cwd(), 'src', 'thumbnail.jpg')

function withTimeout(promise, ms = 2000, fallback = null) {
    if (!promise || typeof promise.then !== 'function') return Promise.resolve(fallback)
    let timer
    const timeoutPromise = new Promise(resolve => {
        timer = setTimeout(() => resolve(fallback), ms)
    })
    return Promise.race([
        promise.then(
            res => { clearTimeout(timer); return res },
            () => { clearTimeout(timer); return fallback }
        ),
        timeoutPromise
    ])
}

function normalizeJid(jid) {
    if (!jid) return ''
    const decoded = jid.split('@')[0].split(':')[0]
    return jid.endsWith('@lid') ? `${decoded}@lid` : `${decoded}@s.whatsapp.net`
}

async function fetchImageBuffer(url) {
    if (url) {
        try {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), 2500)
            const res = await fetch(url, {
                signal: controller.signal,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            })
            clearTimeout(timer)
            if (res.ok) {
                const buf = Buffer.from(await res.arrayBuffer())
                if (buf && buf.length > 100) return buf
            }
        } catch (err) {
            console.warn('[info-profile] fetchImageBuffer error:', err?.message)
        }
    }

    if (Buffer.isBuffer(global.thum)) return global.thum
    if (fs.existsSync(LOCAL_THUMBNAIL)) return fs.readFileSync(LOCAL_THUMBNAIL)

    return null
}

function parseBioResult(waBioRaw) {
    if (!waBioRaw) return { text: 'Tidak ada bio / Privasi disembunyikan', date: '-' }

    const item = Array.isArray(waBioRaw) ? waBioRaw[0] : waBioRaw
    if (!item) return { text: 'Tidak ada bio / Privasi disembunyikan', date: '-' }

    let bioText = null
    let setAtDate = null

    if (typeof item === 'string') {
        bioText = item
    } else if (typeof item === 'object') {
        if (item.status && typeof item.status === 'object') {
            bioText = item.status.status
            setAtDate = item.status.setAt || item.setAt
        } else if (typeof item.status === 'string') {
            bioText = item.status
            setAtDate = item.setAt
        } else if (item.content) {
            bioText = typeof item.content === 'string' ? item.content : item.content.toString('utf-8')
            setAtDate = item.attrs?.t ? new Date(+item.attrs.t * 1000) : null
        }
    }

    const hasText = bioText && typeof bioText === 'string' && bioText.trim().length > 0

    let formattedDate = '-'
    if (setAtDate) {
        const m = moment(setAtDate).tz('Asia/Jakarta')
        if (m.isValid()) formattedDate = m.format('DD/MM/YYYY HH:mm [WIB]')
    }

    return {
        text: hasText ? bioText.trim() : 'Tidak ada bio / Privasi disembunyikan',
        date: formattedDate
    }
}

async function fetchWhatsAppBio(conn, pnJid, cleanJid) {
    const rawTarget = (pnJid && pnJid.endsWith('@s.whatsapp.net'))
        ? pnJid
        : (cleanJid && cleanJid.endsWith('@s.whatsapp.net') ? cleanJid : null)

    const targetJid = rawTarget ? normalizeJid(rawTarget) : null
    if (!targetJid) {
        return { text: 'Tidak ada bio / Privasi disembunyikan', date: '-' }
    }

    try {
        if (typeof conn.fetchStatus === 'function') {
            const res = await withTimeout(conn.fetchStatus(targetJid), 2000, null)
            if (res && (Array.isArray(res) ? res.length > 0 : Object.keys(res).length > 0)) {
                const parsed = parseBioResult(res)
                if (parsed.text !== 'Tidak ada bio / Privasi disembunyikan') return parsed
            }
        }
    } catch (err) {
        console.warn('[info-profile] fetchStatus error:', err?.message)
    }

    try {
        if (typeof conn.query === 'function') {
            const iqPromise = conn.query({
                tag: 'iq',
                attrs: {
                    to: targetJid,
                    type: 'get',
                    xmlns: 'status'
                },
                content: [{ tag: 'status', attrs: {} }]
            })
            const iqRes = await withTimeout(iqPromise, 1500, null)
            if (iqRes) {
                const statusChild = iqRes.content?.find?.(c => c.tag === 'status')
                if (statusChild) {
                    const parsed = parseBioResult(statusChild)
                    if (parsed.text !== 'Tidak ada bio / Privasi disembunyikan') return parsed
                }
            }
        }
    } catch (err) {
        console.warn('[info-profile] iq query status error:', err?.message)
    }

    return { text: 'Tidak ada bio / Privasi disembunyikan', date: '-' }
}

async function fetchProfilePictureUrl(conn, pnJid, cleanJid, lidJid) {
    const candidates = [...new Set([
        pnJid ? normalizeJid(pnJid) : null,
        cleanJid ? normalizeJid(cleanJid) : null,
        lidJid ? normalizeJid(lidJid) : null
    ].filter(Boolean))]

    for (const jid of candidates) {
        try {
            const url = await withTimeout(conn.profilePictureUrl(jid, 'image'), 1800, null)
            if (url) return url
        } catch (err) {
            console.warn('[info-profile] profilePictureUrl error:', err?.message)
        }
    }
    return null
}

function resolveUserData(conn, lidJid, pnJid, rawNumber) {
    const memoryKeys = [lidJid, pnJid, rawNumber ? `${rawNumber}@s.whatsapp.net` : null].filter(Boolean)
    for (const key of memoryKeys) {
        const u = global.db?.data?.users?.[key]
        if (u && typeof u === 'object' && Object.keys(u).length > 0) {
            return { user: u, lid: lidJid, pn: pnJid }
        }
    }

    try {
        if (global.sqlite && global.sqlite.open) {
            if (!lidJid || !pnJid) {
                const storeRow = global.sqlite.prepare(
                    'SELECT pn, lid FROM storeLid WHERE pn = ? OR lid = ? LIMIT 1'
                ).get(pnJid || '', lidJid || '')

                if (storeRow) {
                    if (!lidJid && storeRow.lid) lidJid = storeRow.lid.endsWith('@lid') ? storeRow.lid : `${storeRow.lid}@lid`
                    if (!pnJid && storeRow.pn) pnJid = storeRow.pn.endsWith('@s.whatsapp.net') ? storeRow.pn : `${storeRow.pn}@s.whatsapp.net`
                }
            }

            if (lidJid) {
                const row = global.sqlite.prepare('SELECT data FROM users WHERE jid = ? LIMIT 1').get(lidJid)
                if (row?.data) return { user: JSON.parse(row.data), lid: lidJid, pn: pnJid }
            }

            if (pnJid) {
                const row = global.sqlite.prepare('SELECT data FROM users WHERE jid = ? LIMIT 1').get(pnJid)
                if (row?.data) return { user: JSON.parse(row.data), lid: lidJid, pn: pnJid }
            }

            if (rawNumber) {
                const row = global.sqlite.prepare('SELECT data FROM users WHERE jid LIKE ? LIMIT 1').get(`%${rawNumber}%`)
                if (row?.data) {
                    return { user: JSON.parse(row.data), lid: lidJid, pn: pnJid }
                }
            }
        }
    } catch (e) {
        console.error('[PROFILE DB FALLBACK ERROR]:', e.message)
    }

    return { user: {}, lid: lidJid, pn: pnJid }
}

function checkIsOwner(rawNumber, pnJid, lidJid, isROwner, isSenderOwner) {
    if (isROwner) return true

    const cleanStaticOwners = (global.owner || [])
        .map(o => (Array.isArray(o) ? o[0] : o).toString().split('@')[0].split(':')[0].replace(/[^0-9]/g, ''))
    if (rawNumber && cleanStaticOwners.includes(rawNumber)) return true

    const ownersDb = global.db?.data?.owners || {}
    if (
        (pnJid && ownersDb[pnJid]) ||
        (lidJid && ownersDb[lidJid]) ||
        (rawNumber && ownersDb[rawNumber]) ||
        (rawNumber && ownersDb[`${rawNumber}@s.whatsapp.net`])
    ) return true

    try {
        if (global.sqlite && global.sqlite.open) {
            const row = global.sqlite.prepare(
                'SELECT jid FROM owners WHERE jid = ? OR jid = ? OR jid LIKE ? LIMIT 1'
            ).get(pnJid || '', lidJid || '', `%${rawNumber}%`)
            if (row) return true
        }
    } catch (err) {
        console.warn('[info-profile] sqlite owners check error:', err?.message)
    }

    return isSenderOwner || false
}

let handler = async (m, { conn, text, usedPrefix, isOwner, isROwner }) => {
    try {
        await conn.sendMessage(m.chat, { react: { text: '🔍', key: m.key } }).catch(() => {})

        let who = m.sender
        if (m.quoted && m.quoted.sender) {
            who = m.quoted.sender
        } else if (m.mentionedJid && m.mentionedJid.length > 0) {
            who = m.mentionedJid[0]
        } else if (text && text.trim()) {
            const clean = text.trim().replace(/^@/, '')
            if (clean.endsWith('@lid') || clean.endsWith('@s.whatsapp.net')) {
                who = clean
            } else {
                let num = clean.replace(/[^0-9]/g, '')
                if (num.startsWith('0')) num = '62' + num.slice(1)
                if (num.length >= 7) {
                    who = num + '@s.whatsapp.net'
                }
            }
        }

        const cleanJid = conn.decodeJid ? conn.decodeJid(who) : who
        const isSelf = (cleanJid === m.sender || cleanJid === m.userJid)

        let pnJid = ''
        let lidJid = ''

        if (cleanJid.endsWith('@lid')) {
            lidJid = cleanJid
            if (conn.storeLid && conn.storeLid[cleanJid]) {
                pnJid = conn.storeLid[cleanJid]
            } else {
                try {
                    const resolvedPn = await withTimeout(conn.getLidPN?.(cleanJid), 1200, '')
                    if (resolvedPn && resolvedPn.endsWith('@s.whatsapp.net')) pnJid = resolvedPn
                } catch (err) {
                    console.warn('[info-profile] getLidPN resolution error:', err?.message)
                }
            }
        } else {
            pnJid = cleanJid.endsWith('@s.whatsapp.net') ? cleanJid : `${cleanJid.split('@')[0]}@s.whatsapp.net`
            if (conn.storeLid && conn.storeLid[pnJid]) {
                lidJid = conn.storeLid[pnJid]
            } else if (conn.storeLid && conn.storeLid[cleanJid]) {
                lidJid = conn.storeLid[cleanJid]
            } else if (conn.getLid) {
                const l = conn.getLid(pnJid)
                if (l && l.endsWith('@lid')) lidJid = l
            }
            if (!lidJid || lidJid === pnJid) {
                try {
                    const resolvedLid = await withTimeout(conn.getLidPN?.(pnJid), 1200, '')
                    if (resolvedLid && resolvedLid.endsWith('@lid')) lidJid = resolvedLid
                } catch (err) {
                    console.warn('[info-profile] getLidPN reverse resolution error:', err?.message)
                }
            }
        }

        const rawNumber = (pnJid || cleanJid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')

        const { user } = resolveUserData(conn, lidJid, pnJid, rawNumber)

        const [ppResult, bioResult] = await Promise.all([
            fetchProfilePictureUrl(conn, pnJid, cleanJid, lidJid),
            fetchWhatsAppBio(conn, pnJid, cleanJid)
        ])

        let pushName = ''
        if (who === m.sender && m.pushName) {
            pushName = m.pushName
        } else {
            pushName = (pnJid && conn.getName(pnJid)) || (lidJid && conn.getName(lidJid)) || conn.getName(cleanJid)
        }
        if (!pushName || /(?:@s\.whatsapp\.net|@lid)$/.test(pushName)) {
            pushName = user.name || (rawNumber ? `+${rawNumber}` : 'User')
        }

        const dbName = user.name || pushName
        const isTargetOwner = checkIsOwner(rawNumber, pnJid, lidJid, isROwner, isSelf && isOwner)

        const regStatus = user.register ? 'Terdaftar' : 'Belum Terdaftar'
        const regDate = (user.register && user.regTime && user.regTime > 0)
            ? moment(user.regTime).tz('Asia/Jakarta').format('DD/MM/YYYY HH:mm [WIB]')
            : '-'

        let premStatus = 'Gratis (Free)'
        if (isTargetOwner) {
            premStatus = 'Owner Bot'
        } else if (user.premium) {
            if (user.premiumDate && user.premiumDate > Date.now()) {
                const sisaHari = Math.ceil((user.premiumDate - Date.now()) / (1000 * 60 * 60 * 24))
                premStatus = `⭐ Premium (${sisaHari} Hari Tersisa)`
            } else if (user.premiumDate === -1 || !user.premiumDate) {
                premStatus = '⭐ Premium (Permanen)'
            } else {
                premStatus = 'Gratis (Kadaluarsa)'
            }
        }

        const limitDisplay = (isTargetOwner || user.premium || user.limit === Infinity || user.limit === null)
            ? 'Unlimited'
            : (typeof user.limit === 'number' ? `${user.limit} Tiket` : '25 Tiket')

        const exp = typeof user.exp === 'number' ? user.exp : 0
        const progress = getLevelProgress(exp)
        const level = progress.level
        const role = progress.role

        let snDisplay = '-'
        if (user.register && user.sn) {
            if (isSelf || isOwner || isROwner) {
                snDisplay = `\`${user.sn}\``
            } else {
                snDisplay = `\`${user.sn.slice(0, 4)}••••${user.sn.slice(-4)}\``
            }
        }

        const wrapValue = (value, maxLength = 30) => {
            const words = String(value ?? '-').trim().split(/\s+/)
            const lines = []
            let line = ''

            for (const word of words) {
                if (!word) continue
                if (word.length > maxLength) {
                    if (line) lines.push(line)
                    line = ''
                    for (let i = 0; i < word.length; i += maxLength) {
                        lines.push(word.slice(i, i + maxLength))
                    }
                } else if (!line) {
                    line = word
                } else if (`${line} ${word}`.length <= maxLength) {
                    line += ` ${word}`
                } else {
                    lines.push(line)
                    line = word
                }
            }

            if (line) lines.push(line)
            return lines.length ? lines : ['-']
        }

        let caption = `*USER PROFILE*\n`
        caption += `──────────────\n\n`

        const addField = (label, value) => {
            const lines = wrapValue(value)
            caption += `│ ${label.padEnd(8)}: ${lines[0]}\n`
            for (const line of lines.slice(1)) {
                caption += `│ ${' '.repeat(8)}  ${line}\n`
            }
        }

        caption += `╭─ *WHATSAPP*\n`
        addField('Nama', pushName)
        addField('Nomor', rawNumber ? `+${rawNumber}` : '-')
        addField('Tag', `@${rawNumber}`)
        addField('Bio', bioResult.text)
        addField('Update', bioResult.date)
        caption += `╰──────────────\n\n`

        caption += `╭─ *AKUN*\n`
        addField('Nama', user.register ? (user.name || dbName) : '-')
        addField('Status', regStatus)
        addField('Tipe', premStatus)
        addField('SN', snDisplay)
        addField('Lahir', user.register && user.birthdate ? user.birthdate : '-')
        addField('Umur', user.register && user.age && user.age > 0 ? `${user.age} Tahun` : '-')
        addField('Limit', limitDisplay)
        addField('Banned', user.banned ? 'Ya (Diblokir)' : 'Tidak')
        addField('Daftar', regDate)
        caption += `╰──────────────\n\n`

        caption += `╭─ *RPG*\n`
        addField('Level', level)
        addField('Role', role)
        if (user.badge) {
            if (user.badgeExpire && user.badgeExpire > 0 && Date.now() > user.badgeExpire) {
                user.badge = ''
                user.badgeExpire = -1
            } else if (user.badgeExpire && user.badgeExpire > 0) {
                const sisaMs = user.badgeExpire - Date.now()
                const sisaJam = Math.ceil(sisaMs / (1000 * 60 * 60))
                const sisaLabel = sisaJam <= 24 ? `${sisaJam} Jam` : `${Math.ceil(sisaJam / 24)} Hari`
                addField('Lencana', user.badge)
                addField('Status', 'Trial')
                addField('Sisa', sisaLabel)
                addField('Berakhir', moment(user.badgeExpire).tz('Asia/Jakarta').format('DD/MM/YYYY HH:mm [WIB]'))
            } else {
                addField('Lencana', user.badge)
                addField('Status', 'Permanen')
            }
        }
        addField('EXP', `${exp.toLocaleString('id-ID')} EXP`)
        addField('Dompet', formatCoins(user.money || 0))
        addField('Progres', `[${progress.bar}] ${progress.percent}%`)
        addField('Target', `Level ${level + 1} (${progress.remainingExp.toLocaleString('id-ID')} EXP lagi)`)
        caption += `╰──────────────\n\n`

        if (user.afk) {
            const afkDuration = user.afkTime > 0
                ? moment.duration(Date.now() - user.afkTime).humanize()
                : '-'
            caption += `╭─ *AFK*\n`
            addField('Alasan', user.afkReason || 'Tanpa alasan')
            addField('Sejak', `${moment(user.afkTime).tz('Asia/Jakarta').format('DD/MM/YYYY HH:mm')} WIB (${afkDuration} lalu)`)
            caption += `╰──────────────\n\n`
        }

        caption += `> _© 2026 Joy Multi-Device Assistant_`

        const mentions = [pnJid, lidJid, who, cleanJid, `${rawNumber}@s.whatsapp.net`].filter(Boolean)

        const imageBuffer = await fetchImageBuffer(ppResult, pushName)

        if (imageBuffer) {
            try {
                await conn.sendMessage(m.chat, {
                    image: imageBuffer,
                    caption: caption.trim(),
                    mentions
                }, { quoted: m })
                await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {})
                return
            } catch (err) {
                console.warn('[PROFILE] Gagal kirim gambar profil:', err.message)
            }
        }

        await conn.sendMessage(m.chat, {
            text: caption.trim(),
            mentions
        }, { quoted: m })

        await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {})

    } catch (err) {
        console.error('[PROFILE ERROR]:', err)
        await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {})
        m.reply(`Terjadi kesalahan saat memuat profil:\n${err.message}`)
    }
}

handler.help = ['profile *@user/reply*']
handler.tags = ['info']
handler.command = /^(profile|profil|me|myprofile)$/i

export default handler

