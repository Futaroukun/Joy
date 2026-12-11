import { downloadMediaMessage, extractMessageContent } from '@whiskeysockets/baileys'

let handler = async (m, { conn, usedPrefix, command }) => {
    const q = m.quoted ? m.quoted : null
    if (!q) {
        return m.reply(
            `*READ VIEW ONCE*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━\n` +
            `Membuka dan menyimpan pesan sekali lihat (View Once).\n\n` +
            `*Cara Pakai:*\n` +
            `Reply pesan foto, video, atau audio sekali lihat dengan \`${usedPrefix + command}\`\n` +
            `━━━━━━━━━━━━━━━━━━━━━━`
        )
    }

    let rawMsg = q.mediaMessage || q.message || q.msg || q
    if (rawMsg.viewOnceMessage?.message) rawMsg = rawMsg.viewOnceMessage.message
    if (rawMsg.viewOnceMessageV2?.message) rawMsg = rawMsg.viewOnceMessageV2.message
    if (rawMsg.viewOnceMessageV2Extension?.message) rawMsg = rawMsg.viewOnceMessageV2Extension.message

    const msgKeys = Object.keys(rawMsg)
    const mediaKey = msgKeys.find(k => k.endsWith('Message'))
    const innerMsg = mediaKey ? rawMsg[mediaKey] : rawMsg

    const isViewOnce = !!(
        q.isViewOnce ||
        q.viewOnce ||
        innerMsg?.viewOnce ||
        rawMsg?.viewOnce ||
        mediaKey?.toLowerCase().includes('viewonce')
    )

    const mime = innerMsg?.mimetype || q.mimetype || q.mediaType || ''
    const isImage = mime.startsWith('image/') || mediaKey === 'imageMessage'
    const isVideo = mime.startsWith('video/') || mediaKey === 'videoMessage'
    const isAudio = mime.startsWith('audio/') || mediaKey === 'audioMessage'

    if (!isImage && !isVideo && !isAudio) {
        return m.reply('*Media tidak dikenali atau bukan pesan sekali lihat (gambar, video, audio).*')
    }

    await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } })

    try {
        let mediaBuffer = null

        try {
            mediaBuffer = await q.download()
        } catch (_) {}

        if (!mediaBuffer || mediaBuffer.length === 0) {
            const key = q.key || q.vM?.key || {
                id: q.id,
                remoteJid: q.chat || m.chat,
                fromMe: q.fromMe,
                participant: q.sender
            }
            let message = { key, message: rawMsg }
            const candidates = key.id ? [
                conn.chats?.[key.remoteJid]?.messages?.[key.id],
                await conn.loadMessage?.(key.id),
                ...Object.values(conn.chats || {}).map(chat => chat?.messages?.[key.id])
            ] : []
            for (const cached of candidates) {
                if (cached?.key?.id !== key.id || !cached?.key?.remoteJid ||
                    (conn.getJid?.(cached.key.remoteJid) || cached.key.remoteJid) !==
                    (conn.getJid?.(key.remoteJid) || key.remoteJid)) continue
                const content = extractMessageContent(cached.message)
                const media = content?.[mediaKey]
                if (media?.mediaKey?.length && (media.url || media.directPath)) {
                    message = { ...cached, message: content }
                    break
                }
            }

            const media = extractMessageContent(message.message)?.[mediaKey]
            if (!media?.mediaKey?.length || !(media.url || media.directPath)) {
                throw new Error('Data unduhan media tidak tersedia di kutipan atau cache bot. Kirim ulang media saat bot aktif, lalu reply dengan .rvo.')
            }

            mediaBuffer = await downloadMediaMessage(
                message,
                'buffer',
                {},
                {
                    logger: console,
                    reuploadRequest: conn.updateMediaMessage
                }
            )
        }

        if (!mediaBuffer || mediaBuffer.length === 0) {
            throw new Error('Gagal mengunduh media view-once dari server WhatsApp.')
        }

        const caption = innerMsg?.caption || q.text || ''
        const typeName = isImage ? 'FOTO' : isVideo ? 'VIDEO' : 'PESAN SUARA'

        if (isImage) {
            await conn.sendMessage(m.chat, {
                image: mediaBuffer,
                caption: caption ? `*${typeName} VIEW-ONCE*\n\n${caption}` : `*${typeName} VIEW-ONCE*`
            }, { quoted: m })
        } else if (isVideo) {
            await conn.sendMessage(m.chat, {
                video: mediaBuffer,
                caption: caption ? `*${typeName} VIEW-ONCE*\n\n${caption}` : `*${typeName} VIEW-ONCE*`
            }, { quoted: m })
        } else if (isAudio) {
            await conn.sendMessage(m.chat, {
                audio: mediaBuffer,
                mimetype: mime || 'audio/mp4',
                ptt: innerMsg?.ptt || true
            }, { quoted: m })
        }

        await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } })

    } catch (err) {
        console.error('[RVO ERROR]', err)
        await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } })
        return m.reply(`*Gagal membuka media view-once:*\n\n_${err.message}_`)
    }
}

handler.help    = ['rvo']
handler.tags    = ['tools']
handler.command = /^(readviewonce|rvo|antiviewonce|buka)$/i

export default handler
