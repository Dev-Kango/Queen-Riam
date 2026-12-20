'use strict';

const NEWSLETTER_METADATA_QUERY_ID = '6563316087068696';
const NEWSLETTER_FOLLOW_QUERY_ID = '24404358912487870';
const WHATSAPP_SERVER = 's.whatsapp.net';

function getResultBytes(response) {
    const node = Array.isArray(response?.content) ? response.content.find(item => item?.tag === 'result') : null;
    if (!node?.content || Array.isArray(node.content)) throw new Error('WhatsApp returned no readable newsletter result.');
    return Buffer.isBuffer(node.content) ? node.content : Buffer.from(node.content, 'binary');
}

async function rawNewsletterQuery(socket, queryId, variables) {
    if (typeof socket?.query !== 'function' || typeof socket?.generateMessageTag !== 'function') throw new Error('This Baileys connection cannot send raw newsletter queries.');
    const response = await socket.query({ tag: 'iq', attrs: { id: socket.generateMessageTag(), type: 'get', to: WHATSAPP_SERVER, xmlns: 'w:mex' }, content: [{ tag: 'query', attrs: { query_id: queryId }, content: Buffer.from(JSON.stringify({ variables }), 'utf8') }] });
    return getResultBytes(response);
}

async function resolveNewsletterInvite(socket, inviteCode) {
    const code = String(inviteCode || '').trim();
    if (!/^[A-Za-z0-9_-]{10,}$/.test(code)) throw new Error('Invalid WhatsApp Channel invite code.');
    const bytes = await rawNewsletterQuery(socket, NEWSLETTER_METADATA_QUERY_ID, { fetch_creation_time: true, fetch_full_image: true, fetch_viewer_metadata: true, input: { key: code, type: 'INVITE' } });
    const channelJid = bytes.toString('latin1').match(/\d{10,}@newsletter/)?.[0];
    if (!channelJid) throw new Error('WhatsApp metadata response did not contain a channel JID.');
    return channelJid;
}

async function followNewsletter(socket, channelJid) {
    if (!/^\d{10,}@newsletter$/.test(String(channelJid || ''))) throw new Error('Invalid WhatsApp Channel JID.');
    const bytes = await rawNewsletterQuery(socket, NEWSLETTER_FOLLOW_QUERY_ID, { newsletter_id: channelJid });
    const responseText = bytes.toString('latin1');
    const returnedJid = responseText.match(/\d{10,}@newsletter/)?.[0];
    const isActive = /(?:^|\x0c)ACTIVE(?:\x0c|$)/.test(responseText);
    if (returnedJid !== channelJid || !isActive) throw new Error('WhatsApp did not confirm an ACTIVE follow state for ' + channelJid + '.');
    return { id: returnedJid, state: 'ACTIVE' };
}

module.exports = { resolveNewsletterInvite, followNewsletter };
