import fs from 'fs';
import path from 'path';

export function checkFiles(m, files, options = {}) {
    const fileList = Array.isArray(files) ? files : [files];
    const missing = [];

    for (const relPath of fileList) {
        const fullPath = path.isAbsolute(relPath) ? relPath : path.join(process.cwd(), relPath);
        if (!fs.existsSync(fullPath)) {
            missing.push(relPath);
            continue;
        }

        if (options.checkNotEmpty) {
            try {
                const stat = fs.statSync(fullPath);
                if (stat.size === 0) {
                    missing.push(`${relPath} (file kosong)`);
                }
            } catch {
                missing.push(relPath);
            }
        }
    }

    if (missing.length > 0) {
        const warning = options.customMsg || (
            `⚠️ *PERINGATAN SISTEM: FILE / DEPENDENSI TIDAK DITEMUKAN*\n\n` +
            `Fitur tidak dapat diproses karena file/konfigurasi berikut belum ada:\n` +
            missing.map(f => `• \`${f}\``).join('\n') + '\n\n' +
            `_Proses langsung dihentikan agar tidak terjadi antrean pesan tertunda._`
        );
        if (m && typeof m.reply === 'function') {
            m.reply(warning);
        }
        return false;
    }

    return true;
}

export function hasFiles(files) {
    const fileList = Array.isArray(files) ? files : [files];
    return fileList.every(relPath => {
        const fullPath = path.isAbsolute(relPath) ? relPath : path.join(process.cwd(), relPath);
        return fs.existsSync(fullPath);
    });
}

export default {
    checkFiles,
    hasFiles
};
