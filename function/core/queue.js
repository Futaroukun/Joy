/*
 * @Author      : Joy Bot
 * @Feature     : Task Concurrency Limiter & Queue Manager
 * @Description : Mengelola antrian pemrosesan tugas CPU-bound (FFmpeg, WebP, Scraper)
 *                untuk mencegah lonjakan CPU 100% dan OOM crash di lingkungan Termux.
 */

export function createQueue(concurrency = 1, { maxPending = 10, waitTimeoutMs = 30000 } = {}) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid concurrency');
    if (!Number.isInteger(maxPending) || maxPending < 0) throw new RangeError('Invalid queue capacity');
    if (!Number.isFinite(waitTimeoutMs) || waitTimeoutMs <= 0) throw new RangeError('Invalid queue timeout');
    const queue = [];
    let active = 0;

    const next = () => {
        while (active < concurrency && queue.length > 0) {
            const task = queue.shift();
            task.dispose();
            active++;
            Promise.resolve()
                .then(() => task.fn())
                .then(task.resolve, task.reject)
                .finally(() => {
                    active--;
                    next();
                });
        }
    };

    const add = (fn, { signal } = {}) => {
        if (signal?.aborted) return Promise.reject(signal.reason);
        if (active >= concurrency && queue.length >= maxPending) {
            const error = new Error('Antrean media penuh. Coba lagi setelah proses lain selesai.');
            error.name = 'QueueFullError';
            return Promise.reject(error);
        }
        return new Promise((resolve, reject) => {
            let timer;
            const remove = error => {
                const index = queue.indexOf(task);
                if (index === -1) return;
                queue.splice(index, 1);
                task.dispose();
                reject(error);
            };
            const abort = () => remove(signal.reason);
            const task = {
                fn, resolve, reject,
                dispose: () => {
                    clearTimeout(timer);
                    signal?.removeEventListener('abort', abort);
                }
            };
            queue.push(task);
            signal?.addEventListener('abort', abort, { once: true });
            timer = setTimeout(() => {
                const error = new Error('Waktu tunggu antrean media habis. Silakan coba lagi.');
                error.name = 'QueueTimeoutError';
                remove(error);
            }, waitTimeoutMs);
            next();
        });
    };

    Object.defineProperty(add, 'activeCount', { get: () => active });
    Object.defineProperty(add, 'pendingCount', { get: () => queue.length });

    return add;
}

/**
 * Task throttler khusus untuk operasi media berat (FFmpeg, Image/Video to WebP).
 * Dibatasi ke 1 tugas konversi dalam satu waktu agar CPU Termux tidak throttling/hang.
 */
export const mediaTaskLimit = createQueue(1);

/**
 * Helper untuk memberikan batas waktu maksimum pada Promise (mencegah hanging promise).
 */
export function withTimeout(promise, ms = 60000, errorMsg = 'Task execution timed out', { onTimeout } = {}) {
    if (!ms || ms <= 0) return promise;
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(errorMsg);
            err.name = 'TimeoutError';
            reject(err);
            if (typeof onTimeout === 'function') {
                try { onTimeout(err); } catch (_) {}
            }
        }, ms);
    });

    return Promise.race([
        promise,
        timeoutPromise
    ]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}
