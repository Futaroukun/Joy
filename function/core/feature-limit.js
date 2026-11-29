const limitContexts = new WeakMap();

export function sendFeatureResult(m, send) {
    const context = limitContexts.get(m);
    return context ? context.sendResult(send) : send();
}

export function reserveFeatureLimit(m) {
    limitContexts.get(m)?.reserve();
}

export function createFeatureLimitContext(conn, m, { userDb, userId, isOwner, isPremium, signal } = {}) {
    if (isOwner || isPremium) return { conn, m };

    let reserved = false;
    let committed = false;
    let pending = 0;
    const save = () => global.saveData?.('users', userId || m.sender);
    const reserve = () => {
        signal?.throwIfAborted();
        if (!reserved && !committed) {
            if (!userDb || !Number.isFinite(userDb.limit) || userDb.limit < 1) {
                throw Object.assign(new Error('Limit kamu habis.'), { code: 'FEATURE_LIMIT' });
            }
            userDb.limit -= 1;
            reserved = true;
            try {
                save();
            } catch (error) {
                userDb.limit += 1;
                reserved = false;
                throw error;
            }
        }
    };
    const finish = () => {
        if (!committed && pending === 0 && reserved) {
            userDb.limit += 1;
            reserved = false;
            save();
        }
    };
    const sendResult = async send => {
        reserve();
        pending++;
        try {
            const result = await send();
            committed = true;
            save();
            return result;
        } finally {
            pending--;
            finish();
        }
    };

    const scopedConn = Object.create(conn);
    const scopedMessage = Object.create(m);
    limitContexts.set(scopedMessage, { reserve, sendResult });
    const mediaMethods = ['sendFile', 'sendAlbum', 'sendMedia', 'sendSticker', 'sendStickerImage', 'sendStickerVideo'];
    for (const method of ['sendMessage', ...mediaMethods]) {
        if (typeof conn[method] !== 'function') continue;
        Object.defineProperty(scopedConn, method, {
            value: (...args) => {
                const content = args[1];
                const isMedia = method !== 'sendMessage' ||
                    ['image', 'video', 'audio', 'document', 'sticker'].some(key => content?.[key]);
                const send = () => conn[method](...args);
                return isMedia ? sendResult(send) : send();
            },
            configurable: true
        });
    }
    return { conn: scopedConn, m: scopedMessage, finish };
}
