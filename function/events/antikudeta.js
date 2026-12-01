import { jidNormalizedUser } from '@whiskeysockets/baileys';

const queues = new Map();
const windows = new Map();
export const identities = value => [...new Set([typeof value === 'string' ? value : null, value?.id, value?.lid, value?.phoneNumber].filter(v => typeof v === 'string' && v.includes('@')).map(jidNormalizedUser))];
export const same = (a, b) => identities(a).some(id => identities(b).includes(id));
export const matches = (list, person) => list.some(id => same(id, person));
export function persist(id) { global.saveData('chats', id); }

export async function handleAntiKudeta(conn, event) {
    const previous = queues.get(event.id) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => processEvent(conn, event));
    queues.set(event.id, task);
    try { await task; } finally { if (queues.get(event.id) === task) queues.delete(event.id); }
}

async function processEvent(conn, { id, action, participants = [], author, authorPn }) {
    const config = global.db?.data?.chats?.[id]?.antikudeta;
    if (!config?.enabled || !['remove', 'demote'].includes(action)) return;
    const now = Date.now();
    const victims = participants.flatMap(p => identities(p).slice(0, 1));
    const actor = { id: author, phoneNumber: authorPn };
    const bot = { id: conn.user?.id, lid: conn.user?.lid };
    if (same(actor, bot)) return;
    if (action === 'remove' && victims.length && victims.every(v => same(v, actor))) return;
    const alert = async text => {
        const targets = [...new Set([id, ...config.managers])];
        await Promise.allSettled(targets.map(jid => conn.sendMessage(jid, { text: `*ANTIKUDETA*\n${id}\n${text}` })));
    };
    let metadata;
    try { metadata = await conn.groupMetadata(id); } catch {
        await alert('Metadata grup tidak dapat diperiksa. Pemulihan tidak dijalankan.');
        return;
    }
    const actorMember = metadata.participants.find(p => same(p, actor));
    const actorIds = identities(actorMember || actor);
    const self = metadata.participants.find(p => same(p, bot));
    const protectedVictims = victims.filter(v => config.protected.includes(v));
    const actorKey = actorIds[0];
    if (!actorKey) {
        if (protectedVictims.length || action === 'remove') await alert('Perubahan terdeteksi, tetapi pelaku tidak diketahui. Tidak ada hukuman otomatis.');
        return;
    }
    if (same(actor, metadata.owner) || actorMember?.admin === 'superadmin') return;
    if (matches(config.managers, actorMember || actor)) return;
    config.permits = (config.permits || []).filter(p => p.until > now);
    if (config.permits.some(p => actorIds.includes(p.who) && p.action === action)) return;
    for (const [key, value] of windows) if (now - value.at > 60000) windows.delete(key);
    const key = `${id}:${actorKey}:${action}`;
    let window = windows.get(key);
    if (!window) { window = { at: now, victims: new Map(), handled: new Set() }; windows.set(key, window); }
    for (const [v, at] of window.victims) if (now - at > config.windowMs) window.victims.delete(v);
    const fresh = victims.filter(v => !window.victims.has(v));
    fresh.forEach(v => window.victims.set(v, now));
    window.at = now;
    const restore = protectedVictims.filter(v => !window.handled.has(v));
    if (!restore.length && !(action === 'remove' && window.victims.size >= config.threshold && fresh.length)) return;
    restore.forEach(v => window.handled.add(v));
    const results = [`Pelaku: ${actorKey}`, `Tindakan: ${action}`, `Korban: ${victims.join(', ')}`];
    async function update(target, operation) {
        try {
            const response = await conn.groupParticipantsUpdate(id, [target], operation);
            if (!Array.isArray(response) || !response.length || response.some(r => String(r.status) !== '200')) throw new Error('Server tidak mengonfirmasi keberhasilan');
            results.push(`${operation} ${target}: berhasil`);
        } catch (error) { results.push(`${operation} ${target}: gagal (${error.message})`); }
    }
    if (!self?.admin) results.push('Bot bukan admin. Pemulihan tidak dapat dilakukan.');
    else {
        if (actorMember?.admin) await update(actorMember.id, 'demote');
        else results.push('Pelaku sudah bukan admin atau tidak ditemukan.');
        if (action === 'demote') for (const victim of restore) {
            const member = metadata.participants.find(p => same(p, victim));
            if (member && !member.admin) await update(member.id, 'promote');
        }
        if (action === 'remove' && restore.length) results.push('Admin terlindungi dikeluarkan. Pengelola perlu membantu mengundangnya kembali.');
    }
    config.logs ||= [];
    config.logs.push({ at: now, action, actor: actorKey, victims, results });
    config.logs = config.logs.slice(-20);
    persist(id);
    await alert(results.join('\n'));
}
