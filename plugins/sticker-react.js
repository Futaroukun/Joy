import { generateWAMessageFromContent, prepareWAMessageMedia, proto } from '@whiskeysockets/baileys'
import { randomBytes } from 'node:crypto'

const selections = new Map()
const selectionTTL = 15 * 60 * 1000

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const usage = `Reply stiker dengan ${usedPrefix + command} simpan, lalu reply pesan target dengan ${usedPrefix + command}. Pilihan berlaku 15 menit.`
    const action = (text || '').trim().toLowerCase()
    if (action && action !== 'simpan') return m.reply(usage)
    if (!m.quoted) return m.reply(usage)
    if (!/@(s\.whatsapp\.net|lid|g\.us)$/.test(m.chat)) {
        return m.reply('Uji reaksi stiker hanya tersedia di chat pribadi dan grup.')
    }

    for (const [key, value] of selections) {
        if (value.expires <= Date.now()) selections.delete(key)
    }
    const selectionKey = JSON.stringify([m.chat, m.sender])

    try {
        if (action === 'simpan') {
            const source = m.quoted.msg || {}
            if (m.quoted.mtype !== 'stickerMessage' || typeof m.quoted.download !== 'function') {
                return m.reply('Reply stiker yang ingin dipakai dengan perintah ini.')
            }
            const buffer = await m.quoted.download()
            if (!Buffer.isBuffer(buffer) || buffer.length < 12 ||
                buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') {
                return m.reply('Stiker tidak berisi media WebP yang valid.')
            }
            const media = await prepareWAMessageMedia({
                sticker: buffer,
                mimetype: 'image/webp',
                isAnimated: Boolean(source.isAnimated),
                width: source.width,
                height: source.height
            }, { upload: conn.waUploadToServer, logger: conn.logger })
            if (!media.stickerMessage?.mediaKey?.length ||
                !(media.stickerMessage.directPath || media.stickerMessage.url)) {
                throw new Error('Upload stiker tidak lengkap')
            }
            if (!selections.has(selectionKey) && selections.size >= 100) {
                selections.delete(selections.keys().next().value)
            }
            selections.set(selectionKey, { sticker: media.stickerMessage, expires: Date.now() + selectionTTL })
            return m.reply(`Stiker dipilih. Reply pesan target dengan ${usedPrefix + command}.`)
        }

        const selection = selections.get(selectionKey)
        if (!selection) return m.reply(usage)
        const quoted = m.quoted
        const originalKey = quoted.vM?.key || quoted.key
        const targetChat = originalKey?.remoteJid || quoted.chat
        if (!quoted.id || (targetChat && conn.getJid(targetChat) !== conn.getJid(m.chat))) {
            return m.reply('Pesan target tidak valid untuk chat ini.')
        }
        const parentMessageKey = {
            remoteJid: m.chat,
            id: quoted.id,
            fromMe: Boolean(originalKey?.fromMe ?? quoted.fromMe)
        }
        if (m.isGroup) {
            parentMessageKey.participant = originalKey?.participant || quoted.sender
            if (!parentMessageKey.participant) return m.reply('Pengirim pesan target tidak tersedia.')
        }
        const content = proto.Message.create({
            stickerMessage: selection.sticker,
            messageContextInfo: {
                messageSecret: randomBytes(32),
                messageAssociation: {
                    associationType: proto.MessageAssociation.AssociationType.STICKER_ANNOTATION,
                    parentMessageKey
                }
            }
        })
        const sent = generateWAMessageFromContent(m.chat, content, { userJid: conn.user.id })
        await conn.relayMessage(m.chat, sent.message, {
            messageId: sent.key.id,
            additionalNodes: [{
                tag: 'meta',
                attrs: { message_association_type: 'sticker_annotation', 'decrypt-fail': 'hide' }
            }]
        })
        return m.reply('Permintaan reaksi stiker dikirim. Cek tampilannya pada pesan target.')
    } catch (error) {
        console.error('[STICKER REACTION ERROR]', error?.message)
        return m.reply('Uji reaksi stiker gagal. Coba pilih ulang stikernya.')
    }
}

handler.help = ['sreact simpan', 'sreact']
handler.tags = ['owner']
handler.command = /^(sreact|stickerreact)$/i
handler.owner = true

export default handler
