import chalk from "chalk";
import { isJidStatusBroadcast } from '@whiskeysockets/baileys';

export async function handleAutoReadChat(conn, m) {
  try {
    if (!conn || !m || !m.key) return;
    if (m.key.fromMe) return;
    if (isJidStatusBroadcast(m.chat) || m.chat?.endsWith('@broadcast') || m.chat?.endsWith('@newsletter')) return;
    
    if (global.autoRead === false) return;
    
    if (typeof conn.readMessages === 'function') {
      await conn.readMessages([m.key]);
    }
  } catch (error) {
  }
}

export function autoReadHandler(conn, m) {
  handleAutoReadChat(conn, m).catch(() => {});
}

export default {
  handleAutoReadChat,
  autoReadHandler
};