'use strict';
const { proto, generateWAMessageFromContent } = require('@whiskeysockets/baileys');
const persistent = require('./vvStore');
const MEDIA = ['imageMessage','videoMessage','audioMessage','documentMessage','stickerMessage'];
const WRAPPERS = ['ephemeralMessage','viewOnceMessage','viewOnceMessageV2','viewOnceMessageV2Extension','documentWithCaptionMessage'];
function findContext(value, depth=0) {
  if (!value || typeof value !== 'object' || depth > 10) return null;
  if (value.contextInfo?.quotedMessage) return value.contextInfo;
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') { const found=findContext(child,depth+1); if(found) return found; }
  }
  return null;
}
function unwrap(value) {
  let current=value;
  for(let i=0;i<10 && current && typeof current==='object';i++) {
    const key=WRAPPERS.find(k=>current[k]?.message);
    if(!key) break;
    current=current[key].message;
  }
  return current;
}
function getRawQuotedMessage(command) {
  return command?.quoted?.fakeObj?.message
    || findContext(command?.message)?.quotedMessage
    || findContext(command?.msg)?.quotedMessage
    || command?.msg?.contextInfo?.quotedMessage
    || command?.message?.extendedTextMessage?.contextInfo?.quotedMessage
    || null;
}
function isViewOnceMessage(value) {
  let current = value?.message || value;
  for (let depth = 0; depth < 10 && current && typeof current === 'object'; depth++) {
    const wrapper = WRAPPERS.find(key => current[key]?.message);
    if (!wrapper) break;
    if (wrapper.startsWith('viewOnceMessage')) return true;
    current = current[wrapper].message;
  }
  const type = MEDIA.find(key => current?.[key]);
  return !!(type && current[type]?.viewOnce);
}
function mediaInfo(record) {
  const content=unwrap(record?.message || record);
  const type=MEDIA.find(k=>content?.[k]);
  const media=type ? content[type] : null;
  return {content,type,media,complete:!!(media?.mediaKey && (media.directPath || media.url))};
}
async function revealViewOnce(sock, chatId, command, targetJid) {
  const context=findContext(command?.message) || findContext(command?.msg) || command?.quoted?.fakeObj?.message?.contextInfo || null;
  const direct=command?.quoted?.fakeObj?.message || context?.quotedMessage || command?.msg?.contextInfo?.quotedMessage || command?.message?.extendedTextMessage?.contextInfo?.quotedMessage || null;
  let source=direct;
  let info=mediaInfo(source);
  let recovered=false;
  const stanzaId=context?.stanzaId || command?.quoted?.id || command?.quoted?.fakeObj?.key?.id || null;
  if (!info.complete && stanzaId) {
    const jids=[command?.quoted?.chat,context?.remoteJid,context?.remoteJidAlt,chatId,command?.key?.remoteJid,command?.key?.remoteJidAlt].filter(Boolean);
    for(const jid of [...new Set(jids)]) {
      try { const found=await persistent.getMessage(stanzaId,jid) || await sock?.store?.loadMessage?.(jid,stanzaId); if(mediaInfo(found).complete){source=found.message || found;info=mediaInfo(source);recovered=true;break;} } catch(e) {}
    }
    if(!info.complete) {
      try { const found=await persistent.getMessage(stanzaId); if(mediaInfo(found).complete){source=found.message || found;info=mediaInfo(source);recovered=true;} } catch(e) {}
    }
    if(!info.complete) {
      for(let attempt=0;attempt<10 && !info.complete;attempt++) {
        await new Promise(resolve=>setTimeout(resolve,500));
        try {
          const candidates=await persistent.getMessagesByReference(stanzaId);
          const found=candidates.find(item=>mediaInfo(item).complete);
          if(found){source=found.message || found;info=mediaInfo(source);recovered=true;break;}
        } catch(e) {}
      }
    }
  }
  if(!info.complete) return false;
  const destination=targetJid || chatId || command?.key?.remoteJid;
  if(!destination || !sock?.user?.id) throw new Error('WhatsApp socket is not ready');
  const content=proto.Message.decode(proto.Message.encode(info.content).finish());
  delete content[info.type].viewOnce;
  content[info.type].contextInfo={};
  const generated=generateWAMessageFromContent(destination,content,{userJid:sock.user.id});
  await sock.relayMessage(destination,generated.message,{messageId:generated.key.id,additionalAttributes:{}});
  console.log('[VV] Recovered and relayed view-once media',JSON.stringify({mediaType:info.type,persistentRecovery:recovered}));
  return true;
}
module.exports={revealViewOnce,getRawQuotedMessage,isViewOnceMessage};
