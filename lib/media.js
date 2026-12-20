const axios = require('axios');
const fs = require('fs/promises');
const cheerio = require('cheerio');
const { toMp3 } = require('./mp3converter');

// ─── Constants ────────────────────────────────────────────────────────────────

const CNV_BASE = 'https://cnv.cx/v2';
const CNV_HEADERS = {
    'origin': 'https://frame.y2meta-uk.com',
    'referer': 'https://frame.y2meta-uk.com/',
    'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36',
    'accept': '*/*',
    'accept-language': 'en-US,en;q=0.9'
};

const YTDOWN_PROXY = 'https://app.ytdown.to/proxy.php';
const YTDOWN_HEADERS = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'X-Requested-With': 'XMLHttpRequest'
};

const HECTOR_BASE = 'https://yt-dl.officialhectormanuel.workers.dev';



// ─── Native SaveTube YouTube downloader (runs inside Queen Riam) ────────────
const API_SOURCES = [
    'https://cdn406.savetube.vip/v2/info',
    'https://cdn401.savetube.vip/v2/info',
    'https://cdn402.savetube.vip/v2/info', 
    'https://cdn403.savetube.vip/v2/info',
    'https://cdn404.savetube.vip/v2/info',
    'https://cdn405.savetube.vip/v2/info'
];

const API_HEADERS = {
    'accept': 'application/json, text/plain, */*',
    'content-type': 'application/json',
    'origin': 'https://save-tube.com',
    'referer': 'https://save-tube.com/',
    'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36',
    'sec-ch-ua-platform': '\"Android\"',
    'sec-ch-ua': '\"Chromium\";v=\"158\", \"Not.A/Brand\";v=\"24\", \"Google Chrome\";v=\"158\"',
    'sec-ch-ua-mobile': '?1',
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
    'accept-language': 'en-US,en;q=0.9'
};

const SECRET_KEY_HEX = 'C5D58EF67A7584E4A29F6C35BBC4EB12';
// --- MAIN API FUNCTIONS ---

async function getVideoInfo(youtubeUrl) {
    try {
        const videoId = getYoutubeId(youtubeUrl);
        if (!videoId) {
            return { status: false, error: "Invalid YouTube URL" };
        }

        const apiUrl = youtubeUrl.trim();
        const apiResponse = await callSaveTubeApi(apiUrl);
        
        if (!apiResponse || !apiResponse.data) {
            return { status: false, error: "No API response received" };
        }
        
        const encryptedBase64 = reconstructEncryptedString(apiResponse.data);
        const decryptedData = await decryptApiData(encryptedBase64);
        
        if (!decryptedData) {
            return { status: false, error: "Failed to decrypt API data" };
        }
        
        // Extract available qualities and fresh API key
        const extraction = extractVideoInfo(decryptedData, videoId);
        
        if (extraction.availableQualities.length === 0) {
            return { status: false, error: "No downloadable formats found" };
        }
        
        return {
            status: true,
            videoId: videoId,
            title: extraction.title,
            thumbnail: extraction.thumbnail,
            key: extraction.apiKey,
            availableQualities: extraction.availableQualities,
            defaultQuality: extraction.defaultQuality
        };
        
    } catch (error) {
        console.error("Error in getVideoInfo:", error);
        return { status: false, error: error.message };
    }
}

function reconstructEncryptedString(data) {
    // New SaveTube hosts return the encrypted payload as a string; older hosts
    // return a numeric-keyed object of individual characters. Support both.
    if (typeof data === 'string') return data;
    if (!data || typeof data !== 'object') return '';

    const indexes = Object.keys(data).map(k => parseInt(k, 10)).filter(k => Number.isInteger(k));
    if (indexes.length === 0) return '';

    let result = '';
    const maxIndex = Math.max(...indexes);
    for (let i = 0; i <= maxIndex; i++) {
        const char = data[i.toString()];
        if (char && typeof char === 'string') result += char;
    }
    return result;
}

async function getActiveSaveTubeCdn() {
    const response = await fetch('https://media.savetube.vip/api/random-cdn', {
        headers: {
            'Accept': 'application/json',
            'Origin': 'https://save-tube.com',
            'Referer': 'https://save-tube.com/',
            'User-Agent': API_HEADERS['user-agent']
        }
    });
    if (!response.ok) throw new Error('random-cdn HTTP ' + response.status);
    const responseText = await response.text();
    let result;
    try { result = JSON.parse(responseText); }
    catch { throw new Error('random-cdn invalid JSON: ' + responseText.slice(0, 160)); }
    if (typeof result?.cdn !== 'string') throw new Error('random-cdn missing cdn: ' + responseText.slice(0, 160));
    const cdnUrl = new URL(result.cdn.startsWith('http') ? result.cdn : 'https://' + result.cdn);
    if (cdnUrl.protocol !== 'https:' || !/^cdn\d+\.savetube\.vip$/i.test(cdnUrl.hostname) || cdnUrl.pathname !== '/' || cdnUrl.search || cdnUrl.hash) throw new Error('random-cdn returned invalid host: ' + cdnUrl.hostname);
    return cdnUrl.hostname;
}

function orderEndpoints(activeCdn, path, fallbackEndpoints) {
    const activeEndpoint = activeCdn ? `https://${activeCdn}${path}` : null;
    return [...new Set([activeEndpoint, ...fallbackEndpoints].filter(Boolean))];
}

async function callSaveTubeApi(youtubeUrl) {
    const requestData = JSON.stringify({ url: youtubeUrl });
    let activeCdn = null;
    let discoveryError = null;
    try { activeCdn = await getActiveSaveTubeCdn(); } catch (error) { discoveryError = error.message; }
    const endpoints = orderEndpoints(activeCdn, '/v2/info', API_SOURCES);
    const failures = [];
    
    for (const apiEndpoint of endpoints) {
        const started = Date.now();
        const hostname = new URL(apiEndpoint).hostname;
        try {
            const response = await fetch(apiEndpoint, {
                method: 'POST',
                headers: API_HEADERS,
                body: requestData
            });
            console.log(`[SaveTube info] ${hostname} HTTP ${response.status} ${Date.now() - started}ms`);
            if (response.ok) {
                const result = await response.json();
                if (result?.status === true && result.data) {
                    return result;
                }

                const failureType = result?.status === false ? 'api_rejected' : 'unexpected_response';
                failures.push(hostname + ': ' + failureType + ' ' + JSON.stringify(result).slice(0, 140));
                console.log(`[SaveTube info] ${hostname} returned unusable JSON (${failureType})`);
            } else {
                failures.push(hostname + ': HTTP ' + response.status);
                console.log(`[SaveTube info] ${hostname} rejected with HTTP ${response.status}`);
            }
        } catch (error) {
            const failureType = error?.name === 'AbortError' ? 'timeout'
                : error?.name === 'TypeError' ? 'network'
                    : error?.name === 'SyntaxError' ? 'invalid_json'
                        : 'request';
            failures.push(hostname + ': ' + failureType + ' ' + error.message);
            console.log(`[SaveTube info] ${hostname} failed ${Date.now() - started}ms (${failureType})`);
        }
        
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    throw new Error("All API endpoints failed");
}

// --- CLOUDFLARE WORKERS COMPATIBLE DECRYPTION ---
async function decryptApiData(encryptedBase64) {
    try {
        // Convert hex key to Uint8Array
        const key = hexStringToUint8Array(SECRET_KEY_HEX);
        
        // Decode base64 to binary string (Cloudflare Workers compatible)
        const binaryString = base64ToBinaryString(encryptedBase64);
        
        // First 16 bytes are IV
        const iv = stringToUint8Array(binaryString.slice(0, 16));
        const content = stringToUint8Array(binaryString.slice(16));

        // Import key for decryption
        const cryptoKey = await crypto.subtle.importKey(
            'raw',
            key,
            { name: 'AES-CBC' },
            false,
            ['decrypt']
        );
        
        // Decrypt the data
        const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-CBC', iv: iv },
            cryptoKey,
            content
        );

        // Convert decrypted data to string
        const decoded = new TextDecoder().decode(decrypted);
        return JSON.parse(decoded);
        
    } catch (error) {
        console.error("Decryption error:", error);
        throw new Error(`Decryption failed: ${error.message}`);
    }
}

// Helper functions for Cloudflare Workers
function hexStringToUint8Array(hexString) {
    const bytes = new Uint8Array(hexString.length / 2);
    for (let i = 0; i < hexString.length; i += 2) {
        bytes[i / 2] = parseInt(hexString.substr(i, 2), 16);
    }
    return bytes;
}

function base64ToBinaryString(base64) {
    // Cloudflare Workers compatible base64 decode
    const binary = atob(base64);
    return binary;
}

function stringToUint8Array(str) {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
        bytes[i] = str.charCodeAt(i);
    }
    return bytes;
}

function extractVideoInfo(decryptedData, videoId) {
    const result = {
        title: decryptedData.title || "YouTube Video",
        thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        apiKey: decryptedData.key || generateRandomKey(),
        availableQualities: [],
        defaultQuality: decryptedData.default_selected?.toString() || "360"
    };
    
    // Extract available video qualities
    if (decryptedData.video_formats && Array.isArray(decryptedData.video_formats)) {
        decryptedData.video_formats.forEach(format => {
            if (format.height) {
                result.availableQualities.push(format.height.toString());
            }
        });
    }
    
    // Add audio if available
    if (decryptedData.audio_formats && Array.isArray(decryptedData.audio_formats)) {
        result.availableQualities.push('mp3');
    }
    
    // Remove duplicates
    result.availableQualities = [...new Set(result.availableQualities)];
    
    return result;
}
async function getDownloadUrl(apiKey, downloadType, quality) {
    // HAR-tested download route first: cdn403 returns the working /media MP3 URL.
    const endpoints = [
        'https://cdn403.savetube.vip/download',
        'https://cdn400.savetube.vip/download',
        'https://cdn406.savetube.vip/download',
        'https://cdn401.savetube.vip/download',
        'https://cdn402.savetube.vip/download',
        'https://cdn404.savetube.vip/download',
        'https://cdn405.savetube.vip/download'
    ];
    
    const requestBody = JSON.stringify({
        downloadType: downloadType,
        quality: quality,
        key: apiKey
    });
    
    const headers = {
        'User-Agent': API_HEADERS['user-agent'],
        'Accept': 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        'Origin': 'https://save-tube.com',
        'Referer': 'https://save-tube.com/',
        'sec-ch-ua-platform': API_HEADERS['sec-ch-ua-platform'],
        'sec-ch-ua': API_HEADERS['sec-ch-ua'],
        'sec-ch-ua-mobile': API_HEADERS['sec-ch-ua-mobile'],
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
        'accept-language': API_HEADERS['accept-language']
    };
    
    for (const endpoint of endpoints) {
        const started = Date.now();
        try {
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: headers,
                body: requestBody
            });
            console.log(`[SaveTube download] ${new URL(endpoint).hostname} HTTP ${response.status} ${Date.now() - started}ms`);
            if (response.ok) {
                const result = await response.json();
                
                if (result.status === true && result.data && result.data.downloadUrl) {
                    return result.data.downloadUrl;
                }
            }
        } catch (error) {
            console.log(`[SaveTube download] ${new URL(endpoint).hostname} failed ${Date.now() - started}ms`);
        }
        
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    throw new Error("All download endpoints failed");
}
function getYoutubeId(url) {
    const patterns = [
        /youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/,
        /youtu\.be\/([a-zA-Z0-9_-]{11})/,
        /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/
    ];
    for (const pattern of patterns) {
        const match = url.match(pattern);
        if (match) return match[1];
    }
    return null;
}

function generateRandomKey() {
    const array = new Uint8Array(20);
    crypto.getRandomValues(array);
    return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
}

function validateKey(videoId, key) {
    return key && key.length > 10;
}

async function saveTubeVideo(ytUrl, quality = '360p') {
    const info = await getVideoInfo(ytUrl);
    if (!info.status) throw new Error('SaveTube: ' + (info.error || 'could not get video info'));

    const requested = String(quality).replace(/p$/i, '');
    const available = (info.availableQualities || []).filter(q => /^\d+$/.test(String(q))).map(Number).sort((a, b) => a - b);
    if (!available.length) throw new Error('SaveTube: no video qualities available');

    const exact = available.find(q => q === Number(requested));
    const atOrBelow = available.filter(q => q <= Number(requested)).pop();
    const selectedQuality = String(exact || atOrBelow || available[0]);
    const downloadUrl = await getDownloadUrl(info.key, 'video', selectedQuality);

    // Validate the returned media URL before handing it to the video command.
    const parsed = new URL(downloadUrl);
    if (parsed.protocol !== 'https:') throw new Error('SaveTube returned a non-HTTPS video URL');
    console.log(`[SaveTube video] ${selectedQuality}p download URL ready`);
    return { fileUrl: downloadUrl, title: info.title, thumbnail: info.thumbnail, quality: selectedQuality + 'p' };
}

async function saveTubeAudio(ytUrl) {
    const info = await getVideoInfo(ytUrl);
    if (!info.status) throw new Error('SaveTube: ' + (info.error || 'could not get video info'));
    const downloadUrl = await getDownloadUrl(info.key, 'audio', '128');
    const response = await fetch(downloadUrl, {
        headers: {
            'User-Agent': API_HEADERS['user-agent'],
            'Referer': 'https://save-tube.com/',
            'Accept': '*/*',
            'sec-ch-ua-platform': API_HEADERS['sec-ch-ua-platform'],
            'sec-ch-ua': API_HEADERS['sec-ch-ua'],
            'sec-ch-ua-mobile': API_HEADERS['sec-ch-ua-mobile'],
            'sec-fetch-site': 'cross-site',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
            'accept-language': API_HEADERS['accept-language']
        },
        signal: AbortSignal.timeout(90000)
    });
    if (!response.ok) throw new Error('SaveTube media HTTP ' + response.status);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 1024 || (buffer.subarray(0,3).toString() !== 'ID3' && buffer[0] !== 0xff)) {
        throw new Error('SaveTube returned an invalid MP3 file');
    }
    return { buffer, title: info.title, thumbnail: info.thumbnail };
}


// ─── Shared helpers ───────────────────────────────────────────────────────────

async function downloadBuffer(url) {
    const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 90000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    return Buffer.from(res.data);
}

// ─── PRIMARY: cnv.cx ─────────────────────────────────────────────────────────
// No polling — returns a direct tunnel download URL immediately.

let _cnvKey = null;
let _cnvKeyUrl = null;
let _cnvKeyFetchedAt = 0;

async function cnvGetKey(ytUrl) {
    // Cache the key for 10 minutes
    if (_cnvKey && _cnvKeyUrl === ytUrl && Date.now() - _cnvKeyFetchedAt < 10 * 60 * 1000) return _cnvKey;
    const res = await axios.get(`${CNV_BASE}/sanity/key`, {
        params: { link: ytUrl },
        headers: { ...CNV_HEADERS, 'content-type': 'application/json' },
        timeout: 15000
    });
    _cnvKey = res.data.key;
    _cnvKeyUrl = ytUrl;
    _cnvKeyFetchedAt = Date.now();
    return _cnvKey;
}

async function cnvConvert(ytUrl, params) {
    const key = await cnvGetKey(ytUrl);
    const body = new URLSearchParams({ link: ytUrl, filenameStyle: 'pretty', ...params }).toString();
    const res = await axios.post(`${CNV_BASE}/converter`, body, {
        headers: { ...CNV_HEADERS, 'content-type': 'application/x-www-form-urlencoded', key },
        timeout: 30000
    });
    if (!res.data?.url) throw new Error('cnv: no tunnel url in response');
    return { tunnelUrl: res.data.url, filename: res.data.filename || '' };
}

async function cnvAudio(ytUrl) {
    const { tunnelUrl, filename } = await cnvConvert(ytUrl, { format: 'mp3', audioBitrate: '128' });
    // cnv.cx returns an actual mp3 — download and send directly, no conversion needed
    const buffer = await downloadBuffer(tunnelUrl);
    const title = filename.replace(/\.mp3$/, '').trim();
    return { buffer, title, thumbnail: null };
}

async function cnvVideo(ytUrl, quality = '360p') {
    const q = quality.replace('p', '');
    const { tunnelUrl, filename } = await cnvConvert(ytUrl, {
        format: 'mp4',
        videoQuality: q,
        audioBitrate: '128',
        vCodec: 'h264'
    });
    const title = filename.replace(/\.mp4$/, '').trim();
    return { fileUrl: tunnelUrl, title, thumbnail: null };
}

// ─── FALLBACK 1: ytdown.to ────────────────────────────────────────────────────

async function ytdownGetInfo(ytUrl) {
    const res = await axios.post(YTDOWN_PROXY, 'url=' + encodeURIComponent(ytUrl), {
        headers: YTDOWN_HEADERS,
        timeout: 25000
    });
    const api = res.data.api;
    if (!api || api.status !== 'ok') throw new Error('ytdown: bad status');
    return api;
}

async function ytdownPollFile(mediaUrl, maxTries = 20, intervalMs = 2000) {
    for (let i = 0; i < maxTries; i++) {
        const res = await axios.post(YTDOWN_PROXY, 'url=' + encodeURIComponent(mediaUrl), {
            headers: YTDOWN_HEADERS,
            timeout: 20000
        });
        const api = res.data.api;
        if (
            api.status === 'completed' &&
            api.fileUrl &&
            !api.fileUrl.startsWith('Wait') &&
            !api.fileUrl.startsWith('In')
        ) return api.fileUrl;
        await new Promise(r => setTimeout(r, intervalMs));
    }
    throw new Error('ytdown: timed out waiting for file');
}

async function ytdownAudio(ytUrl) {
    const info = await ytdownGetInfo(ytUrl);
    const item = info.mediaItems.find(i => i.type === 'Audio' && i.mediaUrl.includes('128k'))
        || info.mediaItems.find(i => i.type === 'Audio');
    if (!item) throw new Error('ytdown: no audio item');
    const fileUrl = await ytdownPollFile(item.mediaUrl);
    const raw = await downloadBuffer(fileUrl);
    const converted = await toMp3(raw, 'm4a');
    return { buffer: converted.data, title: info.title, thumbnail: info.imagePreviewUrl };
}

async function ytdownVideo(ytUrl, quality = '360p') {
    const info = await ytdownGetInfo(ytUrl);
    const item = info.mediaItems.find(i => i.type === 'Video' && i.mediaUrl.includes(quality))
        || info.mediaItems.find(i => i.type === 'Video' && i.mediaUrl.includes('360p'))
        || info.mediaItems.find(i => i.type === 'Video');
    if (!item) throw new Error('ytdown: no video item');
    const fileUrl = await ytdownPollFile(item.mediaUrl);
    return { fileUrl, title: info.title, thumbnail: info.imagePreviewUrl };
}

// ─── FALLBACK 2: Hector API ───────────────────────────────────────────────────

async function hectorGetInfo(ytUrl) {
    const res = await axios.get(`${HECTOR_BASE}/?url=${encodeURIComponent(ytUrl)}`, { timeout: 20000 });
    if (!res.data?.status) throw new Error('hector: bad status');
    return res.data;
}

async function hectorAudio(ytUrl) {
    const data = await hectorGetInfo(ytUrl);
    if (!data.audio) throw new Error('hector: no audio url');
    // The Worker already returns audio/mpeg, so avoid an unnecessary conversion.
    const buffer = await downloadBuffer(data.audio);
    return { buffer, title: data.title, thumbnail: data.thumbnail };
}

async function hectorVideo(ytUrl, quality = '360') {
    const data = await hectorGetInfo(ytUrl);
    const q = String(quality).replace('p', '');
    const fileUrl = data.videos?.[q] || data.videos?.['360'];
    if (!fileUrl) throw new Error('hector: no video url');
    return { fileUrl, title: data.title, thumbnail: data.thumbnail };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Get audio as a ready-to-send MP3 buffer. Returns { buffer, title, thumbnail }
 * Priority: Hector → cnv.cx → ytdown.to
 */
async function getAudio(ytUrl) {
    // SaveTube now runs natively inside this file; no external Hector Worker required.
    try {
        return await saveTubeAudio(ytUrl);
    } catch (e) {
        console.warn('[media] Native SaveTube failed, trying backup providers:', e.message);
    }
    try {
        return await hectorAudio(ytUrl);
    } catch (e) {
        console.warn('[media] Hector audio failed, trying cnv.cx:', e.message);
        try {
            return await cnvAudio(ytUrl);
        } catch (e2) {
            console.warn('[media] cnv.cx audio failed, trying ytdown.to:', e2.message);
            try {
                return await ytdownAudio(ytUrl);
            } catch (e3) {
                console.warn('[media] ytdown.to audio failed, trying direct YouTube download:', e3.message);
                let result;
                try {
                    result = await require('./ytdl2').mp3(ytUrl);
                    const buffer = await fs.readFile(result.path);
                    return { buffer, title: result.meta?.title || 'YouTube Audio', thumbnail: result.meta?.thumbnail || null };
                } finally {
                    if (result?.path) await fs.unlink(result.path).catch(() => {});
                }
            }
        }
    }
}

/**
 * Get video download URL. Returns { fileUrl, title, thumbnail }
 * Priority: cnv.cx → ytdown.to → Hector
 * quality: '360p', '480p', '720p', etc.
 */
async function getVideo(ytUrl, quality = '360p') {
    try {
        return await saveTubeVideo(ytUrl, quality);
    } catch (e) {
        console.warn('[media] Native SaveTube video failed, trying cnv.cx:', e.message);
    }
    try {
        return await cnvVideo(ytUrl, quality);
    } catch (e) {
        console.warn('[media] cnv.cx video failed, trying ytdown.to:', e.message);
        try {
            return await ytdownVideo(ytUrl, quality);
        } catch (e2) {
            console.warn('[media] ytdown.to video failed, trying Hector:', e2.message);
            return await hectorVideo(ytUrl, quality);
        }
    }
}

// ─── Facebook Video Downloader (fbdown.to scrape) ────────────────────────────

const FB_BASE = 'https://fbdown.to';
const FB_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
};

let _fbToken = null;
let _fbTokenFetchedAt = 0;

async function fbGetTokens() {
    // Cache tokens for 20 minutes
    if (_fbToken && Date.now() - _fbTokenFetchedAt < 20 * 60 * 1000) return _fbToken;
    const res = await axios.get(FB_BASE + '/', {
        headers: FB_HEADERS,
        timeout: 15000
    });
    const html = res.data;
    const expMatch = html.match(/['"]\s*k_exp\s*['"]\s*:\s*['"]([\d]+)['"]/i)
        || html.match(/var\s+k_exp\s*=\s*['"]([\d]+)['"]/i)
        || html.match(/k_exp[=:]\s*['"]([\d]+)['"]/i)
        || html.match(/k_exp['"]?,\s*['"]([\d]+)['"]/i);
    const tokMatch = html.match(/['"]\s*k_token\s*['"]\s*:\s*['"]([a-f0-9]{40,})['"]/i)
        || html.match(/var\s+k_token\s*=\s*['"]([a-f0-9]{40,})['"]/i)
        || html.match(/k_token[=:]\s*['"]([a-f0-9]{40,})['"]/i);
    if (!expMatch || !tokMatch) throw new Error('fbdown: could not extract k_exp/k_token from page');
    _fbToken = { k_exp: expMatch[1], k_token: tokMatch[1] };
    _fbTokenFetchedAt = Date.now();
    return _fbToken;
}

/**
 * Download a Facebook video. Returns { title, thumb, sdUrl, hdUrl }
 * sdUrl / hdUrl are direct video URLs ready to download.
 */
async function downloadFacebook(fbUrl) {
    const { k_exp, k_token } = await fbGetTokens();

    const body = new URLSearchParams({
        k_exp,
        k_token,
        p: 'home',
        q: fbUrl,
        lang: 'en',
        v: 'v2',
        w: ''
    }).toString();

    const res = await axios.post(`${FB_BASE}/api/ajaxSearch`, body, {
        headers: {
            ...FB_HEADERS,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'Accept': '*/*',
            'X-Requested-With': 'XMLHttpRequest',
            'Referer': `${FB_BASE}/`,
            'Origin': FB_BASE
        },
        timeout: 25000
    });

    if (res.data?.status !== 'ok') throw new Error('fbdown: API status not ok');

    const html = res.data.data;
    if (!html) throw new Error('fbdown: empty data in response');

    const $ = cheerio.load(html);

    // Thumbnail
    const thumb = $('.thumbnail img').first().attr('src')
        || $('img[src*="fbcdn"]').first().attr('src')
        || null;

    // Title
    const title = $('h3').first().text().trim() || 'Facebook Video';

    // Collect all candidate download links
    const links = [];
    $('a[href]').each((_, el) => {
        const href = $(el).attr('href') || '';
        const label = ($(el).text() + ' ' + ($(el).attr('title') || '')).toLowerCase();
        if (href && href !== '#' && href !== 'javascript:void(0)') {
            links.push({ href, label });
        }
    });
    // Also check data-href
    $('[data-href]').each((_, el) => {
        const href = $(el).attr('data-href') || '';
        const label = ($(el).text() + ' ' + ($(el).attr('title') || '')).toLowerCase();
        if (href && href !== '#') links.push({ href, label });
    });
    // Also pull any raw fbcdn.net or vidcdn URLs from the HTML text
    const rawFbUrls = [...html.matchAll(/https?:\/\/video[.\w-]+fbcdn\.net\/[^\s"'\\]+/g)].map(m => m[0]);
    for (const href of rawFbUrls) links.push({ href, label: '' });

    // Deduplicate
    const seen = new Set();
    const unique = links.filter(l => { if (seen.has(l.href)) return false; seen.add(l.href); return true; });

    const isVideoLink = l => l.href.includes('fbcdn.net') || l.href.includes('vidcdn') || l.href.includes('.mp4') || l.href.includes('dl.snapcdn');

    const videoLinks = unique.filter(isVideoLink);

    const hdLink = videoLinks.find(l => l.label.includes('hd') || l.label.includes('720') || l.label.includes('1080') || l.label.includes('high'));
    const sdLink = videoLinks.find(l => l.label.includes('sd') || l.label.includes('270') || l.label.includes('360') || l.label.includes('480') || l.label.includes('low'))
        || videoLinks[0];

    const hdUrl = hdLink?.href || sdLink?.href || null;
    const sdUrl = sdLink?.href || hdUrl;

    if (!sdUrl && !hdUrl) throw new Error('fbdown: no video link found in response');

    return { title, thumb, sdUrl, hdUrl };
}

// ─── Snapchat Video Downloader (snapmate.io scrape) ──────────────────────────

const FormData = require('form-data');
const SNAP_BASE = 'https://snapmate.io';
const SNAP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

let _snapSession = null;
let _snapSessionFetchedAt = 0;

async function snapGetSession() {
    // Reuse session for 15 minutes (CSRF token also valid during session)
    if (_snapSession && Date.now() - _snapSessionFetchedAt < 15 * 60 * 1000) return _snapSession;

    const res = await axios.get(SNAP_BASE + '/', {
        headers: { 'User-Agent': SNAP_UA, 'Accept-Language': 'en-US,en;q=0.9' },
        timeout: 15000,
        maxRedirects: 5
    });

    // Build cookie string from set-cookie header
    const raw = res.headers['set-cookie'] || [];
    const cookie = [].concat(raw).map(c => c.split(';')[0]).join('; ');

    // Scrape the hidden CSRF token (name is randomised per session)
    const $ = cheerio.load(res.data);
    let csrfName = null;
    let csrfValue = null;
    $('input[type=hidden]').each((_, el) => {
        csrfName = $(el).attr('name');
        csrfValue = $(el).attr('value');
    });

    if (!cookie) throw new Error('snapmate: no session cookie received');
    if (!csrfName) throw new Error('snapmate: could not find CSRF token in page');

    _snapSession = { cookie, csrfName, csrfValue };
    _snapSessionFetchedAt = Date.now();
    return _snapSession;
}

/**
 * Download a Snapchat video/image. Returns { username, type, mediaType, urls: [{ url, label }] }
 * urls is an array of cdn.snapmate.io download URLs.
 */
async function downloadSnapchat(snapUrl) {
    const { cookie, csrfName, csrfValue } = await snapGetSession();

    const form = new FormData();
    form.append('url', snapUrl);
    form.append(csrfName, csrfValue);

    const res = await axios.post(`${SNAP_BASE}/fetch`, form, {
        headers: {
            ...form.getHeaders(),
            'User-Agent': SNAP_UA,
            'Accept': 'application/json, text/javascript, */*; q=0.01',
            'Accept-Language': 'en-US,en;q=0.9',
            'X-Requested-With': 'XMLHttpRequest',
            'Referer': `${SNAP_BASE}/`,
            'Origin': SNAP_BASE,
            'Cookie': cookie
        },
        timeout: 30000
    });

    // If token expired, force a fresh session and retry once
    if (!res.data?.success && res.data?.error_code === 'error_token') {
        _snapSession = null;
        _snapSessionFetchedAt = 0;
        return downloadSnapchat(snapUrl);
    }
    if (!res.data?.success) {
        throw new Error(`snapmate: ${res.data?.message || 'API returned failure'}`);
    }

    const html = res.data.html;
    if (!html) throw new Error('snapmate: empty HTML in response');

    const $ = cheerio.load(html);

    // Username
    const username = $('p b').first().text().trim()
        || $('.scmate-downloader p').first().text().trim()
        || 'Unknown';

    // Content type (Spotlight Snap / Story / etc.)
    const type = $('h3').first().text().trim() || 'Snap';

    // Determine media type from icon class
    const iconClass = $('.format-icon i').first().attr('class') || '';
    const mediaType = iconClass.includes('video') ? 'video' : 'image';

    // Extract only real cdn.snapmate.io/v1 download links from <a> tags
    // (cf-st.sc-cdn.net URLs appear as thumbnails in <img> tags — must NOT be included)
    const urls = [];
    $('a[href]').each((_, el) => {
        const href = $(el).attr('href') || '';
        const label = $(el).text().trim() || 'Download';
        if (href.includes('cdn.snapmate.io/v1')) {
            urls.push({ url: href, label });
        }
    });

    if (!urls.length) throw new Error('snapmate: no download links found in response');

    return { username, type, mediaType, urls };
}

// ─── Twitter (ssstwitter.com) ─────────────────────────────────────────────────

const TWITTER_BASE = 'https://ssstwitter.com';
const TWITTER_UA   = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/**
 * Download a Twitter/X video via ssstwitter.com.
 * Returns { title, videoUrl, quality } where videoUrl is a direct ssscdn.io link.
 */
async function downloadTwitter(tweetUrl) {
    const body = new URLSearchParams({
        id: tweetUrl,
        locale: 'en',
        source: 'form'
    }).toString();

    const res = await axios.post(TWITTER_BASE + '/', body, {
        timeout: 30000,
        headers: {
            'User-Agent':        TWITTER_UA,
            'Content-Type':      'application/x-www-form-urlencoded; charset=UTF-8',
            'HX-Request':        'true',
            'HX-Target':         'target',
            'HX-Current-URL':    TWITTER_BASE + '/',
            'Referer':           TWITTER_BASE + '/',
            'Origin':            TWITTER_BASE,
            'Accept-Language':   'en-US,en;q=0.9'
        }
    });

    const trigger = res.headers['hx-trigger'] || '';
    if (trigger.includes('error') || !res.data) {
        throw new Error('ssstwitter: no result returned for this URL');
    }

    const $ = cheerio.load(res.data);

    // Best quality: HD link stored in data-directurl on the quality-best anchor
    let videoUrl = $('a.quality-best').attr('data-directurl') || '';
    let quality  = 'HD';

    // Fallback to first regular ssscdn.io href (next best quality)
    if (!videoUrl || !videoUrl.includes('ssscdn.io')) {
        $('a[href]').each((_, el) => {
            if (!videoUrl) {
                const href = $(el).attr('href') || '';
                if (href.includes('ssscdn.io')) {
                    videoUrl = href;
                    quality  = $(el).text().replace(/Download\s*/i, '').trim() || 'Video';
                }
            }
        });
    }

    if (!videoUrl) throw new Error('ssstwitter: no download link found — the tweet may have no video');

    const title = $('h2').first().text().trim() || 'Twitter Video';

    return { title, videoUrl, quality };
}

const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const HOME_URL = 'https://savefromins.com/';
const SDK_BUNDLE_VERSION = '20015-6627454ffc8e1009.js';
let sdkBundlePromise;

function getMetaContent(html, name) {
    const tags = html.match(/<meta\b[^>]*>/gi) || [];
    const tag = tags.find((item) => new RegExp(`\\bname=["']${name}["']`, 'i').test(item));
    if (!tag) return null;
    return tag.match(/\bcontent=["']([^"']+)["']/i)?.[1] || null;
}

async function loadSdkBundle() {
    if (!sdkBundlePromise) {
        sdkBundlePromise = (async () => {
            const response = await fetch(HOME_URL, {
                headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }
            });
            if (!response.ok) throw new Error(`SaveFromIns homepage returned HTTP ${response.status}`);
            const html = await response.text();
            const auth = getMetaContent(html, 'downloader-sdk-auth');
            if (!auth) throw new Error('SaveFromIns SDK authentication metadata is missing');

            const sdkPath = Buffer.from(auth).toString('base64url');
            const sdkUrl = `https://web-res.savefromins.com/savefromins-com/sdk/js/sdk/${sdkPath}/${SDK_BUNDLE_VERSION}`;
            const sdkResponse = await fetch(sdkUrl, {
                headers: {
                    'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
                    referer: HOME_URL
                }
            });
            if (!sdkResponse.ok) throw new Error(`SaveFromIns SDK returned HTTP ${sdkResponse.status}`);
            return { auth, source: await sdkResponse.text() };
        })().catch((error) => {
            sdkBundlePromise = null;
            throw error;
        });
    }
    return sdkBundlePromise;
}

async function createClient() {
    const { auth, source } = await loadSdkBundle();
    const document = {
        cookie: '',
        location: { href: HOME_URL, origin: 'https://savefromins.com' },
        querySelector: (selector) => selector === 'meta[name="downloader-sdk-auth"]' ? { content: auth } : null,
        createElement: () => ({})
    };
    const context = {
        console,
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        Uint8Array,
        ArrayBuffer,
        DataView,
        Promise,
        Date,
        Math,
        JSON,
        Buffer,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        AbortController,
        DOMException,
        fetch,
        crypto: webcrypto,
        atob: (value) => Buffer.from(value, 'base64').toString('binary'),
        btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
        navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
        location: { href: HOME_URL, origin: 'https://savefromins.com', hostname: 'savefromins.com', search: '' },
        document
    };
    context.window = context;
    context.self = context;
    context.globalThis = context;

    vm.runInNewContext(source, context, { timeout: 15000 });
    const entry = context.DownloaderSDKs?.[auth];
    if (!entry || typeof entry.create !== 'function') throw new Error('SaveFromIns SDK failed to initialize');

    const client = await entry.create({ commParams: { domain: 'savefromins.com' } });
    if (typeof client.parseLink !== 'function' || typeof client.createDownload !== 'function' || typeof client.watchProgress !== 'function') {
        throw new Error('SaveFromIns SDK is incomplete');
    }
    return client;
}

function waitForDownload(client, taskId, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
        const controller = new AbortController();
        let settled = false;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            controller.abort();
            error ? reject(error) : resolve(value);
        };
        const timer = setTimeout(() => finish(new Error('SaveFromIns download timed out')), timeoutMs);

        client.watchProgress({ task_id: taskId }, (event) => {
            if (event?.status === 'success') {
                if (event.download_link) finish(null, event.download_link);
                else finish(new Error('SaveFromIns completed without a download link'));
            } else if (event?.status === 'failed') {
                finish(new Error('SaveFromIns could not prepare this media'));
            }
        }, { signal: controller.signal }).catch((error) => {
            if (!settled && error?.name !== 'AbortError') finish(error);
        });
    });
}

async function resolveResource(client, resource) {
    if (resource.download_url) return resource.download_url;
    if (!resource.resource_content) return null;

    const created = await client.createDownload({ request: resource.resource_content });
    if (created?.status !== 1) throw new Error(created?.msg || created?.status_code || 'SaveFromIns rejected the download request');
    if (created.data?.download_link) return created.data.download_link;
    if (created.data?.task_id) return waitForDownload(client, created.data.task_id);
    throw new Error('SaveFromIns returned no downloadable resource');
}

async function getInstagramMedia(url) {
    const client = await createClient();
    const parsed = await client.parseLink({ origin: 'source', link: url });
    if (parsed?.status !== 1 || !parsed.data) {
        throw new Error(parsed?.msg || parsed?.status_code || 'SaveFromIns could not read this Instagram link');
    }

    let resources = Array.isArray(parsed.data.resources) ? parsed.data.resources : [];
    if (!resources.length && Array.isArray(parsed.data.media)) {
        resources = parsed.data.media.flatMap((item) => Array.isArray(item.resources) ? item.resources : []);
    }

    const results = [];
    for (const resource of resources.slice(0, 20)) {
        const mediaUrl = await resolveResource(client, resource);
        if (!mediaUrl || !/^https?:\/\//i.test(mediaUrl)) continue;
        results.push({
            url: mediaUrl,
            type: resource.type || 'video',
            format: resource.format || '',
            quality: resource.quality || ''
        });
    }

    if (!results.length) throw new Error('SaveFromIns returned no downloadable media');
    return results;
}


module.exports = { getAudio, getVideo, downloadFacebook, downloadSnapchat, downloadTwitter, getInstagramMedia };
