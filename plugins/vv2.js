'use strict';
const { revealViewOnce } = require('../lib/viewOnce');
const { hasOwnerPrivileges } = require('./sudo');
const { bot } = require('../lib/pluginLoader');
bot({ command: ['vv2'], description: 'Reveal view-once media (recovery mode)', category: 'owner', hidden: true }, async (sock, chatId, message) => {
  const senderId = message.key.participantAlt || message.key.participant || message.key.remoteJidAlt || message.key.remoteJid;
  if (!hasOwnerPrivileges(senderId, message, sock.user?.id, sock._sessionNumber)) {
    await sock.sendMessage(chatId, { text: '❌ Owner only!' }, { quoted: message });
    return;
  }
  try {
    const selfJid = typeof sock.decodeJid === 'function' ? sock.decodeJid(sock.user?.id) : (sock.user?.id || '').split(':')[0] + '@s.whatsapp.net';
    const ok = await revealViewOnce(sock, chatId, message, selfJid);
    if (!ok) await sock.sendMessage(chatId, { text: '❌ Original view-once media was not found. Reply directly to the original view-once message and try again.' }, { quoted: message });
  } catch (err) {
    console.error('[VV2] Reveal failed:', err.message);
    await sock.sendMessage(chatId, { text: '❌ Could not reveal view-once media. Try again.' }, { quoted: message });
  }
});
