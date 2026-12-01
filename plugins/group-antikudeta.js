import { identities, same, matches, persist } from '../function/events/antikudeta.js';

const help = `*ANTIKUDETA*\n.antikudeta on / off / status\n.antikudeta lindungi @user\n.antikudeta lepas @user\n.antikudeta pengelola tambah/hapus @user\n.antikudeta batas 5 15\n.antikudeta izin @user kick/demote 2m\n.antikudeta cabutizin @user\n.antikudeta log\n\nBatas: jumlah korban dan rentang detik. Izin: 1–30 menit.\nPemilik grup mengaktifkan fitur; pemilik dan pengelola tepercaya mengatur perlindungan. Pengelola dikecualikan dari hukuman.\nAdmin terlindungi yang diturunkan/dikeluarkan memicu respons segera. Bot harus tetap admin; korban kick tidak otomatis kembali.`;

let handler = async (m, { conn, args }) => {
    const metadata = await conn.groupMetadata(m.chat);
    const sender = metadata.participants.find(p => same(p, m.sender));
    const creator = sender?.admin === 'superadmin' || (metadata.owner && same(sender || m.sender, metadata.owner));
    const chat = global.db.data.chats[m.chat];
    let config = chat.antikudeta;
    if (!creator && !matches(config?.managers || [], sender || m.sender)) return m.reply('Hanya pemilik grup atau pengelola antikudeta yang boleh mengatur fitur ini.');
    const command = (args[0] || 'status').toLowerCase();
    if (command === 'on') {
        const bot = metadata.participants.find(p => same(p, { id: conn.user.id, lid: conn.user.lid }));
        if (!bot?.admin) return m.reply('Jadikan bot admin terlebih dahulu.');
        if (!config) {
            if (!creator) return m.reply('Aktivasi pertama harus dilakukan pemilik grup.');
            config = chat.antikudeta = { enabled: false, managers: identities(sender || m.sender), protected: metadata.participants.filter(p => p.admin).flatMap(identities), threshold: 5, windowMs: 15000, permits: [], logs: [] };
        }
        config.enabled = true;
    } else if (!config) return m.reply(help);
    else if (command === 'off') config.enabled = false;
    else if (command === 'status') return m.reply(`Antikudeta: ${config.enabled ? 'aktif' : 'nonaktif'}\nBatas: ${config.threshold} korban / ${config.windowMs / 1000} detik\nTerlindungi: ${config.protected.join(', ')}\nPengelola: ${config.managers.join(', ')}\nIzin aktif: ${(config.permits || []).filter(p => p.until > Date.now()).length}\n\n${help}`);
    else if (command === 'log') return m.reply(config.logs.map(l => `${new Date(l.at).toISOString()}\n${l.results.join('\n')}`).join('\n\n') || 'Belum ada insiden.');
    else if (command === 'batas') {
        const count = Number(args[1]), seconds = Number(args[2]);
        if (!Number.isInteger(count) || count < 2 || count > 100 || !Number.isInteger(seconds) || seconds < 5 || seconds > 60) return m.reply('Gunakan .antikudeta batas <2–100 korban> <5–60 detik>');
        config.threshold = count; config.windowMs = seconds * 1000;
    } else {
        const target = m.mentionedJid?.[0] || m.quoted?.sender;
        if (!target) return m.reply(help);
        const member = metadata.participants.find(p => same(p, target));
        const ids = identities(member || target);
        if (command === 'lindungi') {
            if (!member?.admin) return m.reply('Target harus admin grup.');
            config.protected = [...new Set([...config.protected, ...ids])];
        } else if (command === 'lepas') config.protected = config.protected.filter(id => !ids.includes(id));
        else if (command === 'pengelola') {
            if (!creator) return m.reply('Hanya pemilik grup boleh mengubah daftar pengelola.');
            if (args[1] === 'tambah') {
                if (!member?.admin) return m.reply('Pengelola harus admin grup.');
                config.managers = [...new Set([...config.managers, ...ids])];
            } else if (args[1] === 'hapus') config.managers = config.managers.filter(id => !ids.includes(id));
            else return m.reply(help);
        } else if (command === 'izin') {
            const type = args.find(v => ['kick', 'demote'].includes(v));
            const duration = args.find(v => /^\d+m$/.test(v));
            const minutes = Number(duration?.slice(0, -1));
            if (!member?.admin || !type || !Number.isInteger(minutes) || minutes < 1 || minutes > 30) return m.reply(help);
            config.permits = (config.permits || []).filter(p => p.until > Date.now());
            ids.forEach(who => config.permits.push({ who, action: type === 'kick' ? 'remove' : 'demote', until: Date.now() + minutes * 60000 }));
        } else if (command === 'cabutizin') config.permits = config.permits.filter(p => !ids.includes(p.who));
        else return m.reply(help);
    }
    persist(m.chat);
    return m.reply('Konfigurasi antikudeta tersimpan.');
};
handler.help = ['antikudeta'];
handler.tags = ['group'];
handler.command = /^antikudeta$/i;
handler.group = true;
export default handler;
