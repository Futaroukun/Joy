export function createMentionCache({ maxSize = 1000, ttlMs = 60 * 60 * 1000 } = {}) {
    const entries = Object.create(null);
    const timestamps = new Map();
    const prune = () => {
        const cutoff = Date.now() - ttlMs;
        for (const [id, timestamp] of timestamps) {
            if (timestamp > cutoff && timestamps.size <= maxSize) break;
            timestamps.delete(id);
            delete entries[id];
        }
    };
    return new Proxy(entries, {
        set(target, id, mentions) {
            timestamps.delete(id);
            timestamps.set(id, Date.now());
            target[id] = mentions;
            prune();
            return true;
        },
        get(target, id) {
            prune();
            return target[id];
        },
        has(target, id) {
            prune();
            return id in target;
        },
        ownKeys(target) {
            prune();
            return Reflect.ownKeys(target);
        },
        deleteProperty(target, id) {
            timestamps.delete(id);
            return delete target[id];
        }
    });
}
