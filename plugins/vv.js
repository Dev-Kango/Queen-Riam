'use strict';
const { revealViewOnce } = require('../lib/viewOnce');
const { hasOwnerPrivileges } = require('./sudo');
const { bot } = require('../lib/pluginLoader');
bot({ command: ['vv'], description: 'Reveal a view-once image/video/audio', category: 'owner' }, async (sock, chatId, message) => {
  const senderId = message.key.participantAlt || message.key.participant || message.key.remoteJidAlt || message.key.remoteJid;
  if (!hasOwnerPrivileges(senderId, message, sock.user?.id, sock._sessionNumber)) {
    await sock.sendMessage(chatId, { text: '❌ Owner only!' }, { quoted: message });
    return;
  }
  try {
    const ok = await revealViewOnce(sock, chatId, message);
    if (!ok) await sock.sendMessage(chatId, { text: '❌ Original view-once media was not found. Reply directly to the original view-once message and try again.' }, { quoted: message });
  } catch (err) {
    console.error('[VV] Reveal failed:', err.message);
    await sock.sendMessage(chatId, { text: '❌ Could not reveal view-once media. Try again.' }, { quoted: message });
  }
});
