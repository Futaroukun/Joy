import { generateBratVideo } from '../function/media/brat-video.js'

let handler = async (m, { conn, text, usedPrefix, command }) => {
    text = text || (m.quoted && (m.quoted.text || m.quoted.caption))
    if (!text?.trim()) {
        return m.reply(
            `*BRAT VIDEO MAKER*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━\n` +
            `Buat video teks brat dari setiap kata.\n\n` +
            `*Cara Pakai:*\n` +
            `› \`${usedPrefix + command} <teks>\`\n` +
            `› Atau balas pesan teks dengan \`${usedPrefix + command}\`\n\n` +
            `*Contoh:*\n` +
            `› \`${usedPrefix + command} Yang di tunggu kini telah datang\`\n` +
            `━━━━━━━━━━━━━━━━━━━━━━`
        )
    }

    if (text.length > 500) return m.reply('Teks terlalu panjang. Maksimal 500 karakter.')

    await conn.sendMessage(m.chat, { react: { text: '⏳', key: m.key } })
    const statusMsg = await m.reply('_Membuat video brat..._')

    try {
        const video = await generateBratVideo(text)
        await conn.sendMessage(m.chat, {
            video,
            mimetype: 'video/mp4',
            fileName: 'brat-video.mp4',
            caption: `Brat video: ${text.trim()}`
        }, { quoted: m })

        await conn.sendMessage(m.chat, { react: { text: '✅', key: m.key } })
        if (statusMsg?.key) await conn.sendMessage(m.chat, { delete: statusMsg.key }).catch(() => {})
    } catch (error) {
        console.error('[BRAT VIDEO ERROR]', error)
        await conn.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {})
        if (statusMsg?.key) await conn.sendMessage(m.chat, { delete: statusMsg.key }).catch(() => {})
        await m.reply(`Gagal membuat video brat: ${error.message}`)
    }
}

handler.help = ['bratvideo *teks*']
handler.tags = ['sticker']
handler.command = /^(bratvideo|bratvid|bratv)$/i

export default handler
