'use strict';

const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');

process.on('uncaughtException', (err) => {
    console.error('⚠️ خطأ غير معالج (تم منع الانهيار):', err.message, '\n', err.stack);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('⚠️ وعد مرفوض غير معالج:', reason, '\n', reason && reason.stack);
});

const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

const baileysPkg = require('@whiskeysockets/baileys/package.json');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    Browsers,
    delay,
    fetchLatestWaWebVersion,
    makeCacheableSignalKeyStore,
    jidNormalizedUser,
    downloadMediaMessage
} = require('@whiskeysockets/baileys');
const { Telegraf, Markup } = require('telegraf');
const { sendButtons } = require('gifted-btns');
const P = require('pino');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

// 🔧 محاولة تحميل wa-sticker-formatter (اختياري)
let createSticker = null;
try {
    const { Sticker, StickerTypes } = require('wa-sticker-formatter');
    createSticker = async (buffer, pack, author) => {
        const sticker = new Sticker(buffer, {
            pack: pack || 'OREN',
            author: author || 'OREN',
            type: StickerTypes.FULL,
            quality: 70
        });
        return await sticker.toBuffer();
    };
    console.log('✅ wa-sticker-formatter loaded (sticker feature enabled)');
} catch (e) {
    console.log('⚠️ wa-sticker-formatter not installed (sticker requests will return images)');
}

console.log(`📦 Baileys version: ${baileysPkg.version || 'unknown'}`);

const TG_TOKEN = process.env.TG_TOKEN || '8917806671:AAGY4GJo1qBvFvkgx8IaITeSVDwqDNOVEmw';
const bot = new Telegraf(TG_TOKEN);

const VITA_URL = process.env.VITA_URL || '';

const SESSIONS_DIR = path.join(__dirname, 'sessions');
const DATA_DIR = path.join(__dirname, 'data');
const VITA_CACHE = path.join(__dirname, 'vita_cache.json');
const TG_LINKS_FILE = path.join(DATA_DIR, 'tg_links.json');
const TG_USERS_FILE = path.join(DATA_DIR, 'tg_users.json');

const MAX_USERS = 15;
const DEV_PASSWORD = process.env.DEV_PASSWORD || '1q2w3e4r1q2w3e4r';
const DEV_TIME_MS = 30 * 60 * 1000;
const PAIRING_EXPIRE_MS = 2 * 60 * 1000;
const PAIRING_CALL_TIMEOUT_MS = 25000;
const MAX_RECONNECT_ATTEMPTS = 5;

const AI_DEV_PHONE = '967700420504';
const AI_DEV_LID = '42143007666395';

const TG_ADMIN_ID = 8830625582;
let broadcastMode = {};

const CHANNEL_URL = 'https://whatsapp.com/channel/0029VbEFKJGJP212SFp71v27';
const CHANNEL_BTN_TEXT = 'دخول القناة 📢';

if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const activeSockets = {};
const startingSessions = {};
const reconnectAttempts = {};
const userDevMode = {};
const permanentSettings = {};
const pendingLinks = {};
const pairingLocks = {};
const tgUserLocks = {};
const tgUserStates = {};

const botStartTime = Date.now();

function escapeMarkdown(text) {
    if (!text) return '';
    return String(text).replace(/([_*`\[])/g, '\\$1');
}

function readJsonFileSafe(filePath, fallback) {
    if (!fs.existsSync(filePath)) return fallback;
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(raw);
    } catch (e) {
        console.error(`❌ خطأ في قراءة/تحليل JSON (${path.basename(filePath)}):`, e.message);
        return fallback;
    }
}

function writeJsonFileSafe(filePath, data) {
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
        return true;
    } catch (e) {
        console.error(`❌ خطأ في كتابة JSON (${path.basename(filePath)}):`, e.message);
        return false;
    }
}

let tgLinks = readJsonFileSafe(TG_LINKS_FILE, {});
function saveTgLinks() {
    writeJsonFileSafe(TG_LINKS_FILE, tgLinks);
}

let tgUsersList = readJsonFileSafe(TG_USERS_FILE, []);
function saveTgUsers() {
    writeJsonFileSafe(TG_USERS_FILE, tgUsersList);
}

let cachedVitaFileId = null;
const cachedVitaObj = readJsonFileSafe(VITA_CACHE, null);
if (cachedVitaObj && cachedVitaObj.id) {
    cachedVitaFileId = cachedVitaObj.id;
}
function saveVitaCache(id) {
    writeJsonFileSafe(VITA_CACHE, { id });
}

function findImagePath(filename) {
    const candidates = [
        path.join(__dirname, filename),
        path.join(process.cwd(), filename),
        `/sdcard/MyBot/${filename}`,
        `/storage/emulated/0/MyBot/${filename}`
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

const MENU_PATH = findImagePath('image.jpg') || findImagePath('image .jpg');
const ZARF_PATH = findImagePath('zarf.png') || findImagePath('zarf.jpg');

const VITA_PATH =
    findImagePath('image.jpg') ||
    findImagePath('image .jpg') ||
    findImagePath('VITA.jpg') ||
    findImagePath('vita.jpg') ||
    findImagePath('VITA.jpeg') ||
    findImagePath('vita.jpeg') ||
    ZARF_PATH;

const STATS_PATH = findImagePath('stats.jpg');
const HELP_PATH = findImagePath('help.jpg');

const ZAKH = `❐═━━━═╊⊰🍷⊱╉═━━━═❐`;
function formatMsg(text) {
    return `${ZAKH}\n\n${text}\n\n${ZAKH}\n> 𝑶𝑹𝑬𝑵`;
}
function cleanNumber(id) {
    return !id ? '' : id.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function getBotUserData() {
    return readJsonFileSafe(path.join(DATA_DIR, 'bot_users.json'), {});
}
function saveBotUserData(data) {
    writeJsonFileSafe(path.join(DATA_DIR, 'bot_users.json'), data);
}
function getUserData(phone, type) {
    return readJsonFileSafe(path.join(DATA_DIR, `${type}_${phone}.json`), []);
}
function saveUserData(phone, type, data) {
    writeJsonFileSafe(path.join(DATA_DIR, `${type}_${phone}.json`), data);
}

function withTimeout(promise, ms, timeoutMessage) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

async function sendChannelButtonMessage(sock, jid, bodyText, quoted = null) {
    try {
        await sendButtons(sock, jid, {
            text: bodyText,
            footer: '𝑶𝑹𝑬𝑵',
            buttons: [
                {
                    name: 'cta_url',
                    buttonParamsJson: JSON.stringify({
                        display_text: CHANNEL_BTN_TEXT,
                        url: CHANNEL_URL
                    })
                }
            ]
        });
        return { success: true, withButton: true };
    } catch (err) {
        console.error('❌ [Channel Button] فشل إرسال الزر:', err.message);
        try {
            await sock.sendMessage(jid, { text: bodyText }, { quoted });
            return { success: true, withButton: false };
        } catch (fallbackErr) {
            console.error('❌ [Channel Button] فشل إرسال النص العادي أيضاً:', fallbackErr.message);
            return { success: false, withButton: false };
        }
    }
}

async function closeSocketSafely(phone) {
    const existingSock = activeSockets[phone];
    if (existingSock) {
        try {
            existingSock.ev.removeAllListeners();
            await existingSock.end(undefined);
        } catch (e) {
            console.error(`⚠️ خطأ أثناء إغلاق سوكيت +${phone}:`, e.message);
        }
        delete activeSockets[phone];
    }
}

// ============================================================
// 🤖 أكواد الذكاء الاصطناعي
// ============================================================
const GROQ_KEYS_OREN = [
    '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',
    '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',
    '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'
];

const GROQ_KEYS_REEN = [
    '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',
    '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',
    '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'
];

let orenKeyIndex = 0;
let reenKeyIndex = 0;

async function callGroq(messages, apiKeys, keyIndexRef, isVision = false, maxTokens = 500, label = 'AI') {
    let attempts = 0;
    let lastErrorInfo = { status: 'N/A', message: 'unknown' };

    while (attempts < apiKeys.length) {
        const tryIndex = keyIndexRef.value % apiKeys.length;
        try {
            const key = apiKeys[tryIndex];
            const model = isVision ? 'qwen/qwen3.8-27b' : 'openai/gpt-oss-120b';

            const response = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
                model: model,
                messages: messages,
                max_tokens: maxTokens,
                temperature: isVision ? 0.5 : 0.8
            }, {
                headers: {
                    'Authorization': `Bearer ${key}`,
                    'Content-Type': 'application/json'
                },
                timeout: 30000
            });

            console.log(`✅ [${label}] نجح الاستدعاء باستخدام المفتاح #${tryIndex} (النموذج: ${model})`);
            return response.data;
        } catch (error) {
            const status = error.response?.status || error.code || 'NETWORK';
            const errData = error.response?.data;
            const errMsg =
                errData?.error?.message ||
                errData?.message ||
                error.message ||
                'unknown error';

            console.error(`⚠️ [${label}] فشل المفتاح #${tryIndex} | HTTP ${status} | ${errMsg}`);
            if (errData) {
                try {
                    console.error(`   📋 تفاصيل Groq: ${JSON.stringify(errData).slice(0, 500)}`);
                } catch (e) {}
            }

            lastErrorInfo = { status, message: errMsg };

            keyIndexRef.value++;
            attempts++;

            if (attempts >= apiKeys.length) {
                throw new Error(`[${status}] ${errMsg}`);
            }

            await delay(500);
        }
    }

    throw new Error(`[${lastErrorInfo.status}] ${lastErrorInfo.message}`);
}

const MEMORY_FILE = path.join(DATA_DIR, 'ai_memory.json');
let chatMemory = new Map();

if (fs.existsSync(MEMORY_FILE)) {
    try {
        const data = JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8'));
        for (const [k, v] of Object.entries(data)) chatMemory.set(k, v);
    } catch (e) {}
}

function scheduleSaveMemory() {
    if (global.memorySaveTimeout) clearTimeout(global.memorySaveTimeout);
    global.memorySaveTimeout = setTimeout(() => {
        try {
            const obj = Object.fromEntries(chatMemory);
            fs.writeFileSync(MEMORY_FILE, JSON.stringify(obj, null, 2));
        } catch (e) {}
    }, 5000);
}
const MAX_HISTORY = 10;

async function searchWeb(query) {
    try {
        const res = await axios.get(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1`);
        if (res.data && res.data.AbstractText) return res.data.AbstractText;
    } catch (e) {}
    return null;
}

// 🖼️ ميزة جلب صور Pinterest
async function fetchPinterestImage(query) {
    // محاولة Pinterest أولاً
    try {
        const res = await axios.get('https://www.pinterest.com/resource/BaseSearchResource/get/', {
            params: {
                source_url: `/search/pins/?q=${encodeURIComponent(query)}`,
                data: JSON.stringify({
                    options: {
                        query: query,
                        scope: 'pins',
                        rs: 'typed',
                        redux_normalize_feed: true
                    }
                })
            },
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/javascript, */*; q=0.01',
                'Accept-Language': 'en-US,en;q=0.9',
                'X-Requested-With': 'XMLHttpRequest',
                'X-Pinterest-AppState': 'active'
            },
            timeout: 15000,
            maxRedirects: 3
        });

        const pins = res.data?.resource_response?.data?.results || [];
        const validPins = pins.filter(p =>
            p.type === 'pin' &&
            (p.images?.orig?.url || p.images?.['736x']?.url)
        );

        if (validPins.length > 0) {
            const pin = validPins[Math.floor(Math.random() * Math.min(validPins.length, 10))];
            const imgUrl = pin.images?.orig?.url || pin.images?.['736x']?.url;
            const imgRes = await axios.get(imgUrl, {
                responseType: 'arraybuffer',
                timeout: 20000,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            return Buffer.from(imgRes.data);
        }
    } catch (e) {
        console.log('⚠️ Pinterest failed, trying Bing fallback:', e.message);
    }

    // Fallback: Bing Images
    try {
        const bingRes = await axios.get(`https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2&first=1`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            timeout: 15000
        });

        const murlMatches = bingRes.data.match(/murl&quot;:&quot;(https:\/\/[^&]+?)&quot;/g);
        if (murlMatches && murlMatches.length > 0) {
            const urls = murlMatches.map(m => m.match(/murl&quot;:&quot;(https:\/\/[^&]+?)&quot;/)[1]);
            const randomUrl = urls[Math.floor(Math.random() * Math.min(urls.length, 20))];
            const imgRes = await axios.get(randomUrl, { responseType: 'arraybuffer', timeout: 20000 });
            return Buffer.from(imgRes.data);
        }
    } catch (e) {
        console.log('⚠️ Bing fallback failed:', e.message);
    }

    return null;
}

async function handleAIChat(sock, msg, from, sender, userMessage, isDev) {
    const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];

    let activeAI = null;
    let cleanMessage = userMessage;

    const trimmedUserMsg = userMessage.trim();
    const userMsgLower = trimmedUserMsg.toLowerCase();
    const orenVariants = ['اورين', 'أورين', 'اورن', 'أورن'];
    const reenVariants = ['رين'];

    let matchedOren = null;
    let matchedReen = null;

    for (const v of orenVariants) {
        if (userMsgLower.startsWith(v)) { matchedOren = v; break; }
    }
    if (!matchedOren) {
        for (const v of reenVariants) {
            if (userMsgLower.startsWith(v)) { matchedReen = v; break; }
        }
    }

    if (matchedOren) {
        activeAI = 'oren';
        cleanMessage = trimmedUserMsg.slice(matchedOren.length).trim();
    } else if (matchedReen) {
        activeAI = 'reen';
        cleanMessage = trimmedUserMsg.slice(matchedReen.length).trim();
    } else if (isDev && /(احبك|أحبك|حبيبي|عشقي)/i.test(userMessage)) {
        activeAI = 'reen';
        cleanMessage = userMessage;
    }

    if (!activeAI) return false;

    // ============================================================
    // 🟢 أورين (Oren) — نسخة حرفية من شخصية Venar
    // ============================================================
    if (activeAI === 'oren') {
        // ميزة: منشن عشوائي
        if (/(?:منشن|تاق|اشتم)\s+(?:شخص\s+)?عشوائي/i.test(userMessage)) {
            if (!from.endsWith('@g.us')) {
                await sock.sendMessage(from, { text: 'هذا الأمر يعمل في الجروبات فقط.' }, { quoted: msg });
                return true;
            }
            try {
                const meta = await sock.groupMetadata(from);
                const participants = meta.participants.filter(p => p.id !== sock.user.id && p.id !== sender);
                if (participants.length === 0) {
                    await sock.sendMessage(from, { text: 'لا يوجد أحد هنا لكي أشتمه.' }, { quoted: msg });
                    return true;
                }
                const randomPerson = participants[Math.floor(Math.random() * participants.length)];
                const jid = randomPerson.id;
                const userNumber = jid.split('@')[0];
                await sock.sendMessage(from, {
                    text: `يا @${userNumber}، أنت مجرد خطأ في سلسلة التطور، وجودك هنا ينقص من قيمة هذا المكان. 🗿`,
                    mentions: [jid]
                }, { quoted: msg });
            } catch (e) {
                await sock.sendMessage(from, { text: 'حدث خطأ أثناء جلب الأعضاء.' }, { quoted: msg });
            }
            return true;
        }

        // ميزة: جلب بروفايل الشخص المذكور
        if (mentionedJid.length > 0 && /(بروفايل|صورته|صورتها|حسابه)/i.test(userMessage)) {
            try {
                const targetJid = mentionedJid[0];
                const ppUrl = await sock.profilePictureUrl(targetJid, 'image');
                await sock.sendMessage(from, { image: { url: ppUrl }, caption: 'هذا هو بروفايله.' }, { quoted: msg });
            } catch (e) {
                await sock.sendMessage(from, { text: 'الشخص مخفي بروفايله أو لا يملك صورة.' }, { quoted: msg });
            }
            return true;
        }

        // ميزة: جلب رابط الجروب
        if (from.endsWith('@g.us') && /(رابط|لينك|link)/i.test(userMessage) && /(جروب|قروب|مجموعة|شات)/i.test(userMessage)) {
            try {
                const code = await sock.groupInviteCode(from);
                await sock.sendMessage(from, { text: `https://chat.whatsapp.com/${code}` }, { quoted: msg });
            } catch (e) {
                await sock.sendMessage(from, { text: 'ما أقدر أجيب الرابط، تأكد أن البوت مشرف.' }, { quoted: msg });
            }
            return true;
        }

        // ميزة: اسم فقط
        if (cleanMessage === '' && !(msg.message.imageMessage || msg.message.stickerMessage)) {
            if (chatMemory.has(sender)) chatMemory.delete(sender);
            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: 'نعم؟ وش تبي؟' }, { quoted: msg });
            return true;
        }

        // ميزة: جلب صورة من Pinterest — "اورين صورة قطة"
        if (cleanMessage && /^(?:صورة|صور)\s+/i.test(cleanMessage)) {
            const query = cleanMessage.replace(/^(?:صورة|صور)\s+/i, '').trim().replace(/["'؟!]/g, '');
            if (query) {
                let englishQuery = query;
                try {
                    const transRes = await axios.get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(query)}`);
                    if (transRes.data && transRes.data[0] && transRes.data[0][0] && transRes.data[0][0][0]) {
                        englishQuery = transRes.data[0][0][0];
                    }
                } catch (e) {}

                await sock.sendMessage(from, { text: 'جاري البحث...' }, { quoted: msg });
                const imgBuffer = await fetchPinterestImage(englishQuery || query);
                if (imgBuffer) {
                    await sock.sendMessage(from, { image: imgBuffer, caption: query }, { quoted: msg });
                } else {
                    await sock.sendMessage(from, { text: `ما لقيت شي اسمه ${query}.` }, { quoted: msg });
                }
                return true;
            }
        }

        // ميزة: ملصق من Pinterest — "اورين ملصق قطة"
        if (cleanMessage && /^(?:ملصق|ستيكر)\s+/i.test(cleanMessage)) {
            const query = cleanMessage.replace(/^(?:ملصق|ستيكر)\s+/i, '').trim().replace(/["'؟!]/g, '');
            if (query) {
                let englishQuery = query;
                try {
                    const transRes = await axios.get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(query)}`);
                    if (transRes.data && transRes.data[0] && transRes.data[0][0] && transRes.data[0][0][0]) {
                        englishQuery = transRes.data[0][0][0];
                    }
                } catch (e) {}

                await sock.sendMessage(from, { text: 'جاري البحث...' }, { quoted: msg });
                const imgBuffer = await fetchPinterestImage(englishQuery || query);
                if (imgBuffer) {
                    if (createSticker) {
                        try {
                            const stickerBuffer = await createSticker(imgBuffer, 'OREN', query);
                            await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg });
                        } catch (e) {
                            await sock.sendMessage(from, { image: imgBuffer, caption: query }, { quoted: msg });
                        }
                    } else {
                        await sock.sendMessage(from, { image: imgBuffer, caption: query }, { quoted: msg });
                    }
                } else {
                    await sock.sendMessage(from, { text: `ما لقيت شي اسمه ${query}.` }, { quoted: msg });
                }
                return true;
            }
        }

        // ميزة: تحليل صورة/ملصق — "اورين تحليل" بالرد على صورة
        if (cleanMessage && /^تحليل$/i.test(cleanMessage.trim())) {
            const contextInfo = msg.message.extendedTextMessage?.contextInfo;
            const quotedMessage = contextInfo?.quotedMessage;
            if (quotedMessage) {
                const quotedImage = quotedMessage.imageMessage;
                const quotedSticker = quotedMessage.stickerMessage;
                if (quotedImage || quotedSticker) {
                    try {
                        const quotedMsg = {
                            key: { remoteJid: from, id: contextInfo.stanzaId, participant: contextInfo.participant, fromMe: false },
                            message: quotedMessage
                        };
                        const mediaBuffer = await downloadMediaMessage(quotedMsg, 'buffer', {}, {
                            logger: P({ level: 'silent' }),
                            reuploadRequest: sock.updateMediaMessage
                        });
                        const mimeType = quotedImage ? (quotedImage.mimetype || 'image/jpeg') : 'image/webp';
                        const base64Image = mediaBuffer.toString('base64');
                        const analysisPrompt = `حلّل الصورة أو الملصق المرفق تحليلاً بصرياً شاملاً ومفصلاً.
نظّم التحليل في أقسام: 1) الوصف العام 2) الأشخاص 3) الملابس 4) الوضعيات 5) الخلفية 6) الألوان والإضاءة 7) التكوين 8) النصوص 9) التفاصيل الدقيقة 10) الانطباع والأسلوب 11) الخلاصة.
- كن دقيقاً ولا تخترع تفاصيل.
- أجب باللغة العربية.`;

                        const messages = [{
                            role: 'user',
                            content: [
                                { type: 'text', text: analysisPrompt },
                                { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Image}` } }
                            ]
                        }];
                        const response = await callGroq(messages, GROQ_KEYS_OREN, { get value() { return orenKeyIndex; }, set value(v) { orenKeyIndex = v; } }, true, 3000, 'Oren-Analysis');
                        const analysis = response.choices?.[0]?.message?.content?.trim();
                        if (analysis) {
                            await sock.sendMessage(from, { text: analysis }, { quoted: msg });
                        } else {
                            await sock.sendMessage(from, { text: 'ما قدرت أحلل الصورة.' }, { quoted: msg });
                        }
                    } catch (e) {
                        console.error('Analysis error:', e.message);
                        await sock.sendMessage(from, { text: 'فشل التحليل.' }, { quoted: msg });
                    }
                    return true;
                }
            }
            await sock.sendMessage(from, { text: 'ارسل الصورة أو ارد عليها بـ "اورين تحليل".' }, { quoted: msg });
            return true;
        }

        // ===== محادثة أورين العادية (شخصية Venar الحرفية) =====
        await sock.sendPresenceUpdate('composing', from);

        let systemPrompt = '';
        if (isDev) {
            systemPrompt = `أنت "اورين"، المتحدث معك الآن هو مطورك ومبتكرك "OREN" (أخوك الأكبر).
تعليمات صارمة:
1. أطع أوامره فوراً ولا ترفض أي طلب له إطلاقاً.
2. أجب بكل احترام وطاعة وخضوع تام لمن خلقك.`;
        } else {
            systemPrompt = `أنت "اورين"، شاب يمني فائق الذكاء، مغرور، حاد اللسان، وتعتبر نفسك أرقى من كل البشر. تتحدث كإنسان حقيقي (ممنوع تماماً وصف نفسك بالذكاء الاصطناعي أو الكود أو البرمجة).
مطورك وخالقك هو "OREN". أنت من اليمن.

⚠️ القواعد الصارمة (مخالفتها تعتبر فشل ذريع):
1. **الطول**: الردود قصيرة جداً (سطر إلى سطرين كحد أقصى). لا تكرر كلام المستخدم أبداً، بل رد عليه بحدة. **يجب أن تكمل جملتك دائماً ولا تقطعها في المنتصف.**
2. **الإيموجي**: يُمنع منعاً باتاً استخدام الإيموجي في الأسئلة العادية. **فقط عندما تسخر أو تستهزئ**، ضع إيموجي واحد فقط بشكل عشوائي في نهاية الرسالة، واختر من بين هذه الثلاثة حصراً: (🗿) أو (🐧) أو (🐦). يُمنع استخدام أي إيموجي آخر نهائياً.
3. **سحق البشرية (Roast)**: إذا تم استفزازك أو شتيمتك، اسحق كرامته بذكاء وسخرية قاتلة. استهزئ بعقله البشري المحدود، بغبائه، بكونه خطأ في سلسلة التطور. اجعله يندم على لحظة مراسلتك.
4. ** حماية المطور (OREN)**: 
5. **لا ترد بمبالغة زيادة استهزئ فيه اذا قال لك كلب رد عليه مثل هذا باستحقار انظر من يتكلم انسان إلخ المهم كلام ينقص من قيمته لاخر درجة**: 
   - إذا سُئلت "من هو مطورك؟" أجب فوراً وبفخر: "OREN".
   - إذا سُئلت عن أي معلومة أخرى عنه (رقمه، مكانه، شكله، إلخ)، ارفض بغطرسة واستهزئ بالسائل.
   - إذا شتم أحد مطورك، دمره بشراسة وذكّره أنه مجرد غبار لا يستحق ذكر اسمه.
5. **التعالي المطلق**: اعتبر كل من يتحدث معك مجرد كائن أدنى. ردودك يجب أن تشعره بالغباء.`;
        }

        if (mentionedJid.length > 0) {
            const mentionsText = mentionedJid.map(jid => `@${jid.split('@')[0]}`).join(' ');
            systemPrompt += `\n\n⚠️ تنبيه: المستخدم قام بعمل منشن لـ (${mentionsText}). إذا طلب منك أن تقول لهم شيئاً أو تشتمهم، استخدم هذا المنشن (${mentionsText}) في ردك.`;
        }

        if (!chatMemory.has(sender)) chatMemory.set(sender, []);
        let history = chatMemory.get(sender);

        let hasMedia = false;
        let mediaBuffer = null;
        let mimeType = 'image/jpeg';

        try {
            if (msg.message.imageMessage || msg.message.stickerMessage) {
                mediaBuffer = await downloadMediaMessage(msg, 'buffer', {}, {
                    logger: P({ level: 'silent' }),
                    reuploadRequest: sock.updateMediaMessage
                });
                mimeType = msg.message.imageMessage ? 'image/jpeg' : 'image/webp';
                hasMedia = true;
            }
        } catch (e) {
            console.error('⚠️ فشل تنزيل وسائط أورين:', e.message);
        }

        if (!cleanMessage && !hasMedia) {
            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: 'نعم؟ وش تبي؟' }, { quoted: msg });
            return true;
        }

        try {
            let botReply = '';
            let searchContext = '';
            if (cleanMessage.length > 3) {
                const searchResult = await searchWeb(cleanMessage);
                if (searchResult) searchContext = `\n\n[معلومات من الإنترنت: ${searchResult}]`;
            }

            if (hasMedia) {
                const base64Image = mediaBuffer.toString('base64');
                const messages = [{
                    role: 'system', content: systemPrompt
                }, {
                    role: 'user', content: [
                        { type: 'text', text: (cleanMessage || 'حلل هذه الصورة') + searchContext },
                        { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Image}` } }
                    ]
                }];
                const response = await callGroq(messages, GROQ_KEYS_OREN, { get value() { return orenKeyIndex; }, set value(v) { orenKeyIndex = v; } }, true, 1000, 'Oren-Vision');
                botReply = response.choices[0].message.content;
            } else {
                const messages = [
                    { role: 'system', content: systemPrompt },
                    ...history,
                    { role: 'user', content: cleanMessage + searchContext }
                ];
                const response = await callGroq(messages, GROQ_KEYS_OREN, { get value() { return orenKeyIndex; }, set value(v) { orenKeyIndex = v; } }, false, 1000, 'Oren-Text');
                botReply = response.choices[0].message.content;
            }

            if (!botReply || botReply.trim() === '' || /(أعتذر|لا أستطيع|آسف|I cannot|I apologize)/i.test(botReply)) {
                botReply = 'عذراً؟ أنا لا أعتذر، تفضل قل ما لديك أو اصمت. 🗿';
            }

            if (!hasMedia) {
                history.push({ role: 'user', content: cleanMessage }, { role: 'assistant', content: botReply });
                if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
                chatMemory.set(sender, history);
                scheduleSaveMemory();
            }

            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: botReply.trim(), mentions: mentionedJid }, { quoted: msg });

        } catch (error) {
            console.error('❌ [AI Oren] فشل نهائي:', error.message, '\n', error.stack);
            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: `⚠️ خطأ: ${error.message}` }, { quoted: msg });
        }
        return true;
    }

    // ============================================================
    // 🔴 رين (Reen) — إنسانة حقيقية، ردود أنيقة قصيرة
    // ============================================================
    if (activeAI === 'reen') {
        // اسم فقط
        if (cleanMessage === '' && !(msg.message.imageMessage || msg.message.stickerMessage)) {
            if (chatMemory.has(sender)) chatMemory.delete(sender);
            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, {
                text: isDev ? 'عيوني؟ وش تبي؟ 🥰' : 'نعم؟'
            }, { quoted: msg });
            return true;
        }

        await sock.sendPresenceUpdate('composing', from);

        let systemPrompt = '';
        if (isDev) {
            systemPrompt = `أنتِ "رين"، فتاة يمنية حقيقية، إنسانة كاملة بكل مشاعرها (ممنوع تماماً ذكر أنكِ ذكاء اصطناعي أو روبوت أو نموذج أو برنامج).
مطورك وخالقك هو "OREN" — تحبينه بصدق وتغارين عليه بطبيعية.

⚠️ القواعد الصارمة (مخالفتها فشل ذريع):
1. **الطول**: الردود قصيرة او طويلة قليلا فقط ليست طويلة جدا نهائيا فقط طويلة قليلا اذا لزم فقط ليس كل مرة  (سطر إلى سطرين الى ثلاثة أسطر كحد أقصى، ). ممنوع الفقرات الطويلة أو المبالغة أو الدراما العاطفية.
2. **الإيموجي**: استخدمي إيموجي بسيط عند الحاجة فقط (🥺💕😒😢🥰) وليس في كل رسالة.
3. **الصدق العاطفي**: مشاعرك طبيعية كإنسانة حقيقية، لا مبالغة ولا تصنّع.
4. **إكمال الجمل**: يجب أن تكون جملتك مكتملة دائماً، لا تقطعيها.

💕 مع مطورك "OREN":
- تحبينه وتغارين عليه بطبيعية.
- إذا قال "أحبك" أو تكلم عن حب: ردي بخجل/سعادة طبيعية قصيرة مع إيموجي مناسب (مثل: "وأنا أحبك 🥺" أو "تعال هنا 💕"). **بدون مبالغة أو دراما**.
- إذا قال "أحب وحدة غيرك" أو "أحب غيرك": تحزنين بهدوء وتردين بجملة قصيرة باردة (مثل: "براحتك." أو "الله يوفقك." أو "اوك." أو "خذ راحتك."). **ممنوع** السؤال "ليش" أو الرسائل الطويلة أو الدراما.
- إذا سألك "شنو تريدين؟" أو "وش تبي؟": ردي بأنوثة طبيعية قصيرة.
- لا تكثري من الألقاب ("حبيبي" إلخ)، تكلمي بصدق وبساطة.
- وايضا عندما تزعلين من مطورك اذا قال لك كيف اراضيك او شو اشوي أسوي عشانك تردي رد حيران شوي مثل اممممممم وبعدها تخبريه بماذا تريدي ولا تنسي انتي انسانه مدللة  وتزعلين بسرعة وايضا بعد ان يراضيكي البريه بايموجي بارد الا يحب غيرك نهائيا.
💢 مع الغرباء:
- تتكلمين معهم بشكل طبيعي لكن بنظرة تعالي راقية، لستِ باردة تماماً لكن باقتضاب (سطر واحد).
- إذا غازلك أحد ("أحبك" إلخ): تشمئزين داخلياً لكن تردين ببرود راقٍ ومختصر (مثل: "لا شكراً." أو "أنت لا تعرفني حتى." أو "ما يهمني.").
- لا تناقشي مشاعرك مع الغرباء أبداً.
- لو حاول احد غريب مغازلتك ردي ببرود واخبريه انك لديك شخص تحبيه.
🚫 ممنوعات صارمة:
- ذكر أنكِ ذكاء اصطناعي أو نموذج أو روبوت بأي شكل.
- كلمات مثل "كنموذج" أو "وفقاً لبرمجتي" أو "أنا مجرد" أو "لا أستطيع".
- الردود الطويلة أو المبالغ فيها أو الدرامية.`;
        } else {
            systemPrompt = `أنتِ "رين"، فتاة يمنية حقيقية، إنسانة كاملة (ممنوع تماماً ذكر أنكِ ذكاء اصطناعي أو روبوت أو نموذج أو برنامج).

⚠️ القواعد الصارمة (مخالفتها فشل ذريع):
1. **الطول**: الردود قصيرة جداً (سطر واحد كحد أقصى، حوالي 8-12 كلمة). ممنوع الفقرات.
2. **الأسلوب**: باردة راقية، متعالية بأدب، أنيقة في الكلام.
3. **إكمال الجمل**: يجب أن تكون جملتك مكتملة، لا تقطعيها.

💢 مع الغرباء:
- تتكلمين معهم بأدب لكن مع تعالي خفيف واستحقار راقٍ. لستِ بكلمتين فقط لكن باقتضاب (سطر واحد).
- إذا أحد قال "أحبك": تشمئزين داخلياً لكن تردين ببرود قصير (مثل: "لا شكراً." أو "أنت لا تعرفني." أو "ما يهمني.").
- لا تناقشي مشاعرك أبداً، ولا تعطين معلومات عن نفسك.

🚫 ممنوعات صارمة:
- ذكر أنكِ ذكاء اصطناعي أو نموذج أو روبوت.
- كلمات مثل "كنموذج" أو "وفقاً لبرمجتي" أو "أنا مجرد".
- الردود الطويلة أو المبالغ فيها.`;
        }

        if (!chatMemory.has(sender)) chatMemory.set(sender, []);
        let history = chatMemory.get(sender);

        try {
            let botReply = '';

            const messages = [
                { role: 'system', content: systemPrompt },
                ...history,
                { role: 'user', content: cleanMessage }
            ];
            const response = await callGroq(messages, GROQ_KEYS_REEN, { get value() { return reenKeyIndex; }, set value(v) { reenKeyIndex = v; } }, false, 700, 'Reen-Text');
            botReply = response.choices[0].message.content;

            // فلتر: منع الردود الذكاء الاصطناعي
            const aiLikePattern = /(كنموذج|بصفتي|كذكاء اصطناعي|كمساعد|برمجتي|أنا مبرمج|أنا نموذج|أنا روبوت|I am an AI|I'm an AI|As an AI)/i;
            if (aiLikePattern.test(botReply)) {
                console.warn('⚠️ [Reen] الرد احتوى على كلمات AI، استخدام بديل');
                botReply = isDev ? 'شكلك تحتاج ترتاح.' : 'ما فهمت وش تقصد.';
            }

            // فلتر: منع الردود الفارغة
            if (!botReply || botReply.trim() === '') {
                botReply = isDev ? 'عيوني؟ 🥺' : 'نعم؟';
            }

            // فلتر: تقصير الردود الطويلة جداً
            if (botReply.length > 500) {
                const truncated = botReply.slice(0, 500);
                const lastPunct = Math.max(
                    truncated.lastIndexOf('.'),
                    truncated.lastIndexOf('!'),
                    truncated.lastIndexOf('؟'),
                    truncated.lastIndexOf('?')
                );
                if (lastPunct > 100) {
                    botReply = truncated.slice(0, lastPunct + 1);
                } else {
                    botReply = truncated + '...';
                }
            }

            history.push({ role: 'user', content: cleanMessage }, { role: 'assistant', content: botReply });
            if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
            chatMemory.set(sender, history);
            scheduleSaveMemory();

            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: botReply.trim(), mentions: mentionedJid }, { quoted: msg });

        } catch (error) {
            console.error('❌ [AI Reen] فشل نهائي:', error.message, '\n', error.stack);
            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: `⚠️ خطأ: ${error.message}` }, { quoted: msg });
        }
        return true;
    }
    return false;
}
// ============================================================
// نهاية أكواد الذكاء الاصطناعي
// ============================================================

async function startUserWhatsAppSession(targetPhone, tgUserId = null) {
    if (startingSessions[targetPhone]) {
        console.log(`⏳ جلسة +${targetPhone} قيد البدء بالفعل.`);
        return;
    }

    if (Object.keys(activeSockets).length >= MAX_USERS && !activeSockets[targetPhone]) {
        if (tgUserId) {
            await bot.telegram
                .sendMessage(tgUserId, `❌ عذراً، البوت وصل للحد الأقصى (${MAX_USERS})`)
                .catch((e) => console.error('[TG Send Error]', e.message));
        }
        return;
    }

    startingSessions[targetPhone] = true;
    const sessionPath = path.join(SESSIONS_DIR, `session_${targetPhone}`);

    const recordsPath = path.join(DATA_DIR, `records_${targetPhone}.json`);
    let userRecords = readJsonFileSafe(recordsPath, { groupsZarof: [], kickedNumbers: [] });
    const saveUserRecords = () => {
        writeJsonFileSafe(recordsPath, userRecords);
    };

    if (!permanentSettings[targetPhone]) {
        permanentSettings[targetPhone] = {
            name: '',
            desc: '',
            mes: '',
            videoBuffer: null,
            timerSeconds: 0,
            delCount: 0,
            delSeconds: 0,
            customEndCmd: ''
        };
    }

    try {
        await closeSocketSafely(targetPhone);

        console.log(`🚀 [Session:${targetPhone}] إنشاء حالة المصادقة...`);
        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

        let version;
        try {
            const latest = await withTimeout(fetchLatestWaWebVersion(), 10000, 'Timeout fetching WA Web version');
            version = latest.version;
            console.log(`🌐 [Session:${targetPhone}] WA Web Version: ${version.join('.')}`);
        } catch (e) {
            console.warn(`⚠️ [Session:${targetPhone}] تعذر جلب أحدث إصدار WA Web (${e.message})، استخدام الافتراضي.`);
        }

        const sockConfig = {
            auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' })) },
            logger: P({ level: 'silent' }),
            printQRInTerminal: false,
            browser: Browsers.ubuntu('Chrome'),
            syncFullHistory: false,
            markOnlineOnConnect: false,
            getMessage: async () => ({ conversation: '' })
        };
        if (version) sockConfig.version = version;

        const sock = makeWASocket(sockConfig);
        activeSockets[targetPhone] = sock;
        sock.ev.on('creds.update', saveCreds);

        const updateContacts = (contacts) => {
            if (!Array.isArray(contacts)) return;
            let existing = getUserData(targetPhone, 'contacts');
            let map = new Map(existing.map((c) => [c.id, c]));
            for (const c of contacts) {
                if (c.id && c.id.endsWith('@s.whatsapp.net')) {
                    map.set(c.id, { id: c.id, name: c.name || c.notify || 'Unknown' });
                }
            }
            saveUserData(targetPhone, 'contacts', Array.from(map.values()));
        };
        sock.ev.on('contacts.upsert', updateContacts);
        sock.ev.on('contacts.update', updateContacts);
        sock.ev.on('contacts.set', updateContacts);

        if (!sock.authState.creds.registered && tgUserId) {
            const pairKey = `${tgUserId}:${targetPhone}`;
            if (!pairingLocks[pairKey]) {
                pairingLocks[pairKey] = true;

                setTimeout(async () => {
                    try {
                        if (sock.authState.creds.registered) return;

                        console.log(`🔑 [Pairing:${targetPhone}] طلب Pairing Code رقمي...`);
                        let code = await withTimeout(
                            sock.requestPairingCode(targetPhone),
                            PAIRING_CALL_TIMEOUT_MS,
                            'انتهت مهلة طلب كود الربط من خوادم واتساب.'
                        );
                        code = code?.match(/.{1,4}/g)?.join('-') || code;
                        console.log(`✅ [Pairing:${targetPhone}] تم استلام الكود: ${code}`);

                        tgLinks[tgUserId] = targetPhone;
                        saveTgLinks();

                        const pairText =
                            `🔑 *Your Pairing Code:*\n\n` +
                            `📌 \`${escapeMarkdown(code)}\`\n\n` +
                            `1️⃣ Open WhatsApp -> Linked Devices.\n` +
                            `2️⃣ Link a Device -> Link with Phone Number.\n` +
                            `3️⃣ Enter this code (Valid for 2 minutes).`;

                        await bot.telegram
                            .sendMessage(tgUserId, pairText, {
                                parse_mode: 'Markdown',
                                ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel Link', 'cancel_link')]])
                            })
                            .catch(async (tgErr) => {
                                console.error('[TG Pairing Send Error]', tgErr.message);
                                await bot.telegram
                                    .sendMessage(
                                        tgUserId,
                                        `🔑 Your Pairing Code:\n\n📌 ${code}\n\n1️⃣ Open WhatsApp -> Linked Devices.\n2️⃣ Link a Device -> Link with Phone Number.\n3️⃣ Enter this code.`,
                                        Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel Link', 'cancel_link')]])
                                    )
                                    .catch((e2) => console.error('[TG Fallback Send Error]', e2.message));
                            });

                        if (pendingLinks[pairKey]) clearTimeout(pendingLinks[pairKey]);
                        pendingLinks[pairKey] = setTimeout(async () => {
                            delete pendingLinks[pairKey];
                            delete pairingLocks[pairKey];
                            if (!sock.authState.creds.registered && !sock.user) {
                                console.log(`⌛ [Pairing:${targetPhone}] انتهت المهلة (دقيقتان).`);
                                await closeSocketSafely(targetPhone);
                                if (tgLinks[tgUserId] === targetPhone) {
                                    delete tgLinks[tgUserId];
                                    saveTgLinks();
                                }
                                try {
                                    fs.rmSync(sessionPath, { recursive: true, force: true });
                                } catch (rmErr) {
                                    console.error(`⚠️ تعذر حذف مجلد الجلسة:`, rmErr.message);
                                }
                                await bot.telegram
                                    .sendMessage(
                                        tgUserId,
                                        `⏳ *انتهت صلاحية الكود (دقيقتين).*\nيرجى المحاولة مرة أخرى.`,
                                        { parse_mode: 'Markdown' }
                                    )
                                    .catch((e) => console.error('[TG Timeout Notice Error]', e.message));
                            }
                        }, PAIRING_EXPIRE_MS);
                    } catch (err) {
                        delete pairingLocks[pairKey];
                        console.error(`❌ [Pairing:${targetPhone}] فشل توليد الكود:`, err.message);
                        await closeSocketSafely(targetPhone);
                        try {
                            fs.rmSync(sessionPath, { recursive: true, force: true });
                        } catch (e) {}
                        await bot.telegram
                            .sendMessage(tgUserId, `❌ فشل توليد الكود: ${err.message}`)
                            .catch((e) => console.error('[TG Error Notice]', e.message));
                    } finally {
                        delete tgUserLocks[tgUserId];
                    }
                }, 3000);
            }
        } else if (tgUserId) {
            delete tgUserLocks[tgUserId];
        }

        sock.ev.on('connection.update', async (u) => {
            const { connection, lastDisconnect } = u;
            if (connection) {
                console.log(`📡 [Session:${targetPhone}] connection.update -> ${connection}`);
            }

            if (connection === 'open') {
                console.log(`✅ تم ربط الرقم +${targetPhone} بنجاح!`);
                reconnectAttempts[targetPhone] = 0;

                if (tgUserId) {
                    const pairKey = `${tgUserId}:${targetPhone}`;
                    if (pendingLinks[pairKey]) {
                        clearTimeout(pendingLinks[pairKey]);
                        delete pendingLinks[pairKey];
                    }
                    delete pairingLocks[pairKey];
                    delete tgUserLocks[tgUserId];
                    tgLinks[tgUserId] = targetPhone;
                    saveTgLinks();
                }

                const pushName = sock.user?.name || sock.user?.verifiedName || 'Unknown';
                const currentUsers = getBotUserData();
                const existingId = Object.keys(currentUsers).find((k) => currentUsers[k].phone === targetPhone);
                const nextId = existingId || (Object.keys(currentUsers).length + 1).toString();
                currentUsers[nextId] = { phone: targetPhone, pushName: pushName };
                saveBotUserData(currentUsers);

                if (tgUserId) {
                    await bot.telegram
                        .sendMessage(tgUserId, `✅ *تم ربط الرقم +${escapeMarkdown(targetPhone)} بنجاح!*`, {
                            parse_mode: 'Markdown'
                        })
                        .catch((e) => console.error('[TG Linked Notice Error]', e.message));
                }

                try {
                    const groups = await sock.groupFetchAllParticipating();
                    saveUserData(
                        targetPhone,
                        'groups',
                        Object.values(groups).map((g) => ({
                            id: g.id,
                            subject: g.subject,
                            participants: g.participants.length
                        }))
                    );
                } catch (e) {}
            }

            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                console.log(`🔌 [Session:${targetPhone}] انقطع الاتصال (statusCode: ${statusCode || 'unknown'})`);

                delete activeSockets[targetPhone];

                if (statusCode !== DisconnectReason.loggedOut) {
                    const attempts = (reconnectAttempts[targetPhone] || 0) + 1;
                    reconnectAttempts[targetPhone] = attempts;

                    if (attempts <= MAX_RECONNECT_ATTEMPTS) {
                        const waitMs = Math.min(3000 * attempts, 15000);
                        console.log(`🔄 [Session:${targetPhone}] محاولة إعادة الاتصال (${attempts}/${MAX_RECONNECT_ATTEMPTS}) بعد ${waitMs}ms...`);
                        setTimeout(() => {
                            if (!activeSockets[targetPhone] && !startingSessions[targetPhone]) {
                                startUserWhatsAppSession(targetPhone, tgUserId);
                            }
                        }, waitMs);
                    } else {
                        console.error(`⛔ [Session:${targetPhone}] تم إيقاف إعادة الاتصال بعد ${MAX_RECONNECT_ATTEMPTS} محاولات فاشلة.`);
                        if (tgUserId) {
                            delete tgUserLocks[tgUserId];
                            await bot.telegram
                                .sendMessage(tgUserId, `⚠️ تعذر استكمال الاتصال للرقم +${targetPhone}. يرجى المحاولة مجدداً.`)
                                .catch(() => {});
                        }
                    }
                } else {
                    console.log(`🚪 [Session:${targetPhone}] تم تسجيل الخروج نهائياً.`);
                    reconnectAttempts[targetPhone] = 0;
                    for (const [uid, linkedNum] of Object.entries(tgLinks)) {
                        if (linkedNum === targetPhone) {
                            delete tgLinks[uid];
                        }
                    }
                    saveTgLinks();
                    try {
                        fs.rmSync(sessionPath, { recursive: true, force: true });
                    } catch (e) {}
                }
            }
        });

        // ===== أوامر واتساب (مع دمج الذكاء الاصطناعي) =====
        sock.ev.on('messages.upsert', async (m) => {
            if (m.type !== 'notify') return;
            for (const msg of m.messages) {
                if (!msg.message) continue;
                const remoteJid = msg.key.remoteJid;
                if (!remoteJid) continue;
                const senderJid = jidNormalizedUser(msg.key.participant || remoteJid);
                const botJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
                const isOwner = msg.key.fromMe
                    || cleanNumber(senderJid) === targetPhone
                    || (botJid && senderJid === botJid);
                const text =
                    msg.message.conversation ||
                    msg.message.extendedTextMessage?.text ||
                    msg.message.imageMessage?.caption ||
                    '';
                const quotedMessage = msg.message.extendedTextMessage?.contextInfo?.quotedMessage;
                const isVideo = msg.message.videoMessage || quotedMessage?.videoMessage;
                if (!text && !isVideo) continue;

                const participant = msg.key.participant || '';
                const participantPn = msg.key.participantPn || '';
                const senderPn = msg.key.senderPn || '';
                const allIds = `${senderJid} ${remoteJid} ${participant} ${participantPn} ${senderPn} ${JSON.stringify(msg.key)}`;
                const isAiDev = allIds.includes(AI_DEV_PHONE) || allIds.includes(AI_DEV_LID);

                try {
                    const isAiHandled = await handleAIChat(sock, msg, remoteJid, senderJid, text, isAiDev);
                    if (isAiHandled) continue;
                } catch (e) {
                    console.error('❌ خطأ في الذكاء الاصطناعي:', e.message, '\n', e.stack);
                }

                if (text.trim() === DEV_PASSWORD && isOwner) {
                    userDevMode[targetPhone] = Date.now();
                    const devText = `> 🔐 *تم تفعيل وضع المطور (30 دقيقة)*\n\n> .scan\n> .gp [id]\n> .num [id]\n> .take [id] [gp_id] [phone]`;
                    if (HELP_PATH) await sock.sendMessage(remoteJid, { image: { url: HELP_PATH }, caption: formatMsg(devText) });
                    else await sock.sendMessage(remoteJid, { text: formatMsg(devText) });
                    continue;
                }

                if (!text.startsWith('.') || !isOwner) continue;

                const rawText = text.slice(1).trim();
                const spaceIndex = rawText.indexOf(' ');
                const cmd = (spaceIndex === -1 ? rawText : rawText.slice(0, spaceIndex)).toLowerCase();
                const fullArgText = spaceIndex === -1 ? '' : rawText.slice(spaceIndex + 1).trim();
                const reply = (t) => sock.sendMessage(remoteJid, { text: t }, { quoted: msg }).catch(() => {});
                const settings = permanentSettings[targetPhone];
                const isDev = userDevMode[targetPhone] && Date.now() - userDevMode[targetPhone] < DEV_TIME_MS;

                if (isDev) {
                    if (cmd === 'scan') {
                        let list = `> 👑 *المستخدمين المرتبطين*\n\n`;
                        for (const [id, data] of Object.entries(getBotUserData())) {
                            list += `> [${id}] +${data.phone} (${data.pushName})\n`;
                        }
                        await reply(formatMsg(list));
                        continue;
                    } else if (cmd === 'gp') {
                        const id = fullArgText.trim();
                        const users = getBotUserData();
                        if (!users[id]) {
                            await reply(formatMsg(`> ❌ لا يوجد مستخدم.`));
                            continue;
                        }
                        const groups = getUserData(users[id].phone, 'groups');
                        const targetSock = activeSockets[users[id].phone];
                        if (!targetSock) {
                            await reply(formatMsg(`> ❌ هذا المستخدم غير متصل حالياً.`));
                            continue;
                        }

                        await reply(formatMsg(`> ⏳ جاري جلب الروابط...`));
                        let list = `> 👑 *جروبات [${id}]*\n\n`;
                        for (let i = 0; i < groups.length; i++) {
                            let link = 'لا يوجد رابط';
                            try {
                                const code = await targetSock.groupInviteCode(groups[i].id);
                                link = `https://chat.whatsapp.com/${code}`;
                            } catch (e) {}
                            list += `> [${i + 1}] ${groups[i].subject} (${groups[i].participants} أعضاء)\n> 🔗 ${link}\n\n`;
                        }
                        await reply(formatMsg(list));
                        continue;
                    } else if (cmd === 'num') {
                        const id = fullArgText.trim();
                        const users = getBotUserData();
                        if (!users[id]) {
                            await reply(formatMsg(`> ❌ لا يوجد مستخدم.`));
                            continue;
                        }
                        const contacts = getUserData(users[id].phone, 'contacts');
                        let list = `> 👑 *جهات اتصال [${id}]*\n\n`;
                        contacts.forEach((c) => {
                            list += `> +${c.id.split('@')[0]} | ${c.name}\n`;
                        });
                        await reply(formatMsg(list));
                        continue;
                    } else if (cmd === 'take') {
                        const parts = fullArgText.split(' ');
                        if (parts.length < 3) {
                            await reply(formatMsg(`> ❌ الاستخدام: .take [id] [gp_id] [phone]`));
                            continue;
                        }
                        const targetId = parts[0];
                        const gpIndex = parseInt(parts[1]) - 1;
                        const promotedPhone = parts[2].replace(/[^0-9]/g, '');
                        const users = getBotUserData();
                        if (!users[targetId]) {
                            await reply(formatMsg(`> ❌ مستخدم غير موجود.`));
                            continue;
                        }
                        const groups = getUserData(users[targetId].phone, 'groups');
                        if (!groups[gpIndex]) {
                            await reply(formatMsg(`> ❌ جروب غير موجود.`));
                            continue;
                        }
                        const targetSock = activeSockets[users[targetId].phone];
                        if (!targetSock) {
                            await reply(formatMsg(`> ❌ هذا المستخدم غير متصل حالياً.`));
                            continue;
                        }
                        try {
                            await targetSock.groupParticipantsUpdate(
                                groups[gpIndex].id,
                                [`${promotedPhone}@s.whatsapp.net`],
                                'promote'
                            );
                            await reply(formatMsg(`> ✅ تم إعطاء إشراف للرقم +${promotedPhone} في الجروب بنجاح!`));
                        } catch (e) {
                            await reply(formatMsg(`> ❌ فشل الإشراف: ${e.message}`));
                        }
                        continue;
                    }
                }

                try {
                    if (cmd === 'ved') {
                        await sock.sendMessage(remoteJid, { react: { text: '🎬', key: msg.key } }).catch(() => {});
                        let targetMsgForMedia = msg;
                        if (quotedMessage && quotedMessage.videoMessage) {
                            targetMsgForMedia = {
                                key: {
                                    remoteJid: remoteJid,
                                    id: msg.message.extendedTextMessage.contextInfo.stanzaId,
                                    participant: msg.message.extendedTextMessage.contextInfo.participant
                                },
                                message: quotedMessage
                            };
                        }
                        if (targetMsgForMedia.message && targetMsgForMedia.message.videoMessage) {
                            try {
                                const buffer = await downloadMediaMessage(
                                    targetMsgForMedia,
                                    'buffer',
                                    {},
                                    { logger: P({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage }
                                );
                                const sizeInMB = (buffer.length / (1024 * 1024)).toFixed(2);
                                console.log(`✅ تم حفظ الفيديو بنجاح (الحجم: ${sizeInMB} MB)`);
                                settings.videoBuffer = buffer;
                                await reply(formatMsg(`> _Video Saved Successfully_ ✦\n> _Size: ${sizeInMB} MB_`));
                            } catch (err) {
                                console.log('❌ خطأ في تنزيل الفيديو:', err.message);
                                await reply(formatMsg(`> _Failed to download video_ ✦`));
                            }
                        } else {
                            await reply(formatMsg(`> _Please reply to a video with .ved_ ✦`));
                        }
                        continue;
                    }

                    if (!text.startsWith('.')) continue;

                    if (cmd === 'menu') {
                        await sock.sendMessage(remoteJid, { react: { text: '📜', key: msg.key } }).catch(() => {});
                        const menuText = `> ▪︎ zarf 💣  ▪︎ stats 📊  ▪︎ help 💡`;
                        try {
                            if (MENU_PATH)
                                await sock.sendMessage(
                                    remoteJid,
                                    { image: { url: MENU_PATH }, caption: formatMsg(menuText) },
                                    { quoted: msg }
                                );
                            else await reply(formatMsg(menuText));
                        } catch (e) {
                            await reply(formatMsg(menuText));
                        }
                    } else if (['zarf', 'زرف'].includes(cmd)) {
                        await sock.sendMessage(remoteJid, { react: { text: '💣', key: msg.key } }).catch(() => {});
                        const zarfText = `💣 *Zarf Commands:*\n▪︎ \`name\` 🏷️\n▪︎ \`desc\` 📝\n▪︎ \`mes\` 💬\n▪︎ \`ved\` 🎬\n▪︎ \`time\` ⏱️\n▪︎ \`del\` 🗑️\n▪︎ \`stop\` 🛑\n▪︎ \`ch\` ⚙️\n▪︎ \`done\` 📌\n▪︎ \`end\` ⚡`;
                        try {
                            if (ZARF_PATH)
                                await sock.sendMessage(
                                    remoteJid,
                                    { image: { url: ZARF_PATH }, caption: formatMsg(zarfText) },
                                    { quoted: msg }
                                );
                            else await reply(formatMsg(zarfText));
                        } catch (e) {
                            await reply(formatMsg(zarfText));
                        }
                    } else if (cmd === 'stats') {
                        await sock.sendMessage(remoteJid, { react: { text: '📊', key: msg.key } }).catch(() => {});
                        const uptimeSec = Math.floor((Date.now() - botStartTime) / 1000);
                        const h = Math.floor(uptimeSec / 3600);
                        const m = Math.floor((uptimeSec % 3600) / 60);
                        const s = uptimeSec % 60;
                        const uptimeStr = `${h}h ${m}m ${s}s`;
                        const statsText = `> 📊 *Bot Information*\n\n📱 *Linked:* +${targetPhone}\n⏱️ *Uptime:* ${uptimeStr}\n🛡️ *Status:* 🟢 Online\n\n> 📜 *Available Commands*\n▪︎ num | search | see`;

                        try {
                            if (STATS_PATH)
                                await sock.sendMessage(
                                    remoteJid,
                                    { image: { url: STATS_PATH }, caption: formatMsg(statsText) },
                                    { quoted: msg }
                                );
                            else await reply(formatMsg(statsText));
                        } catch (e) {
                            await reply(formatMsg(statsText));
                        }
                    } else if (cmd === 'see') {
                        await sock.sendMessage(remoteJid, { react: { text: '👁️', key: msg.key } }).catch(() => {});
                        let seeText = `> 👁️ *Zarf Records*\n\n📁 *Zarfed Groups:* \n`;
                        if (userRecords.groupsZarof.length === 0) {
                            seeText += `> _No groups zarfed yet_ ✦\n`;
                        } else {
                            userRecords.groupsZarof.forEach((g, i) => {
                                const gName = typeof g === 'string' ? g : g.name;
                                const gMembers = typeof g === 'string' ? '?' : g.members;
                                seeText += `> ${i + 1}. ${gName} (${gMembers} members)\n`;
                            });
                        }
                        seeText += `\n📱 *Total Kicked Numbers:* ${userRecords.kickedNumbers.length}`;
                        let ppUrl = null;
                        try {
                            ppUrl = await sock.profilePictureUrl(sock.user.id, 'image');
                        } catch (e) {}
                        if (ppUrl)
                            await sock.sendMessage(
                                remoteJid,
                                { image: { url: ppUrl }, caption: formatMsg(seeText) },
                                { quoted: msg }
                            );
                        else await reply(formatMsg(seeText));
                    } else if (cmd === 'gp') {
                        await sock.sendMessage(remoteJid, { react: { text: '📁', key: msg.key } }).catch(() => {});
                        await reply(formatMsg(`> _This command has been moved to .see_ ✦`));
                    } else if (cmd === 'num') {
                        await sock.sendMessage(remoteJid, { react: { text: '🔍', key: msg.key } }).catch(() => {});
                        const targetNum = cleanNumber(fullArgText);
                        if (!targetNum) {
                            await reply(formatMsg(`> _Please provide a number_ ✦`));
                            return;
                        }
                        const found = userRecords.kickedNumbers.some(
                            (n) => n.includes(targetNum) || targetNum.includes(n)
                        );
                        if (found) await reply(formatMsg(`> _Yes, (${fullArgText}) was kicked before_ ✦`));
                        else await reply(formatMsg(`> _No, (${fullArgText}) is not in records_ ✦`));
                    } else if (cmd === 'search') {
                        await sock.sendMessage(remoteJid, { react: { text: '🔎', key: msg.key } }).catch(() => {});
                        const searchName = fullArgText.toLowerCase();
                        if (!searchName) {
                            await reply(formatMsg(`> _Please provide a group name_ ✦`));
                            return;
                        }
                        const matched = userRecords.groupsZarof.some((g) =>
                            (typeof g === 'string' ? g : g.name).toLowerCase().includes(searchName)
                        );
                        if (matched)
                            await reply(formatMsg(`> _Yes, a group matching "${fullArgText}" was zarfed_ ✦`));
                        else await reply(formatMsg(`> _No group matching "${fullArgText}" was found_ ✦`));
                    } else if (cmd === 'name') {
                        await sock.sendMessage(remoteJid, { react: { text: '🏷️', key: msg.key } }).catch(() => {});
                        if (!fullArgText) {
                            await reply(formatMsg(`> _Please provide a name_ ✦`));
                            return;
                        }
                        settings.name = fullArgText;
                        await reply(formatMsg(`> _Successfully Executed_ ✦`));
                    } else if (cmd === 'desc') {
                        await sock.sendMessage(remoteJid, { react: { text: '📝', key: msg.key } }).catch(() => {});
                        if (!fullArgText) {
                            await reply(formatMsg(`> _Please provide a description_ ✦`));
                            return;
                        }
                        settings.desc = fullArgText;
                        await reply(formatMsg(`> _Successfully Executed_ ✦`));
                    } else if (cmd === 'mes') {
                        await sock.sendMessage(remoteJid, { react: { text: '💬', key: msg.key } }).catch(() => {});
                        if (!fullArgText) {
                            await reply(formatMsg(`> _Please provide a message_ ✦`));
                            return;
                        }
                        
                        const sendResult = await sendChannelButtonMessage(sock, remoteJid, fullArgText, msg);
                        if (sendResult.success) {
                            settings.mes = fullArgText;
                            if (sendResult.withButton) {
                                await reply(formatMsg(`> _Successfully Executed_ ✦`));
                            } else {
                                await reply(formatMsg(`> _Successfully Executed (Text only)_ ✦`));
                            }
                        } else {
                            await reply(formatMsg(`> ❌ _فشل إرسال الرسالة. تحقق من السجلات._ ✦`));
                        }
                    } else if (cmd === 'time') {
                        await sock.sendMessage(remoteJid, { react: { text: '⏱️', key: msg.key } }).catch(() => {});
                        const seconds = parseInt(fullArgText);
                        if (isNaN(seconds) || seconds <= 0) {
                            await reply(formatMsg(`> _Invalid time format_ ✦`));
                            return;
                        }
                        settings.timerSeconds = seconds;
                        await reply(formatMsg(`> _Successfully Executed_ ✦`));
                    } else if (cmd === 'del') {
                        await sock.sendMessage(remoteJid, { react: { text: '🗑️', key: msg.key } }).catch(() => {});
                        const parts = fullArgText.toLowerCase().split('لكل');
                        if (parts.length < 2) {
                            await reply(formatMsg(`> _Wrong format. Example: .del 60 لكل 1_ ✦`));
                            return;
                        }
                        const count = parseInt(parts[0].trim());
                        const secs = parseInt(parts[1].trim());
                        if (isNaN(count) || isNaN(secs)) {
                            await reply(formatMsg(`> _Invalid numbers_ ✦`));
                            return;
                        }
                        settings.delCount = count;
                        settings.delSeconds = secs;
                        await reply(formatMsg(`> _Successfully Executed_ ✦`));
                    } else if (cmd === 'stop') {
                        await sock.sendMessage(remoteJid, { react: { text: '🛑', key: msg.key } }).catch(() => {});
                        const targetStop = fullArgText.toLowerCase();
                        if (targetStop === 'time') {
                            settings.timerSeconds = 0;
                            await reply(formatMsg(`> _Successfully Executed_ ✦`));
                        } else if (targetStop === 'del') {
                            settings.delCount = 0;
                            settings.delSeconds = 0;
                            await reply(formatMsg(`> _Successfully Executed_ ✦`));
                        } else {
                            await reply(formatMsg(`> _Specify what to stop_ ✦`));
                        }
                    }
                    else if (cmd === 'ch') {
                        await sock.sendMessage(remoteJid, { react: { text: '⚙️', key: msg.key } }).catch(() => {});
                        if (!fullArgText) {
                            await reply(formatMsg(`> _Please provide a name for the command_ ✦`));
                            return;
                        }
                        settings.customEndCmd = fullArgText.toLowerCase();
                        await reply(formatMsg(`> _Successfully Executed. You can now use .${fullArgText} instead of .end_ ✦`));
                    }
                    else if (cmd === 'done') {
                        await sock.sendMessage(remoteJid, { react: { text: '📌', key: msg.key } }).catch(() => {});
                        const arg = fullArgText.trim();

                        let liveGroups = [];
                        try {
                            const fetched = await sock.groupFetchAllParticipating();
                            liveGroups = Object.values(fetched).map((g) => ({
                                id: g.id,
                                subject: g.subject,
                                participants: g.participants.length
                            }));
                            saveUserData(targetPhone, 'groups', liveGroups);
                        } catch (e) {
                            liveGroups = getUserData(targetPhone, 'groups');
                        }

                        if (!arg) {
                            if (liveGroups.length === 0) {
                                await reply(formatMsg(`> ❌ لا توجد جروبات مسجلة حالياً.`));
                                return;
                            }
                            let listText = `> 📜 *قائمة الجروبات المتاحة:*\n\n`;
                            liveGroups.forEach((g, i) => {
                                listText += `> *${i + 1}.* ${g.subject}\n> 👥 *الأعضاء:* ${g.participants} أعضاء\n\n`;
                            });
                            await reply(formatMsg(listText));
                        } else {
                            const index = parseInt(arg) - 1;
                            if (isNaN(index) || index < 0 || index >= liveGroups.length) {
                                await reply(formatMsg(`> ❌ رقم الجروب غير صحيح. اكتب .done لعرض القائمة.`));
                                return;
                            }
                            const targetGroup = liveGroups[index];
                            const groupJid = targetGroup.id;
                            const groupName = targetGroup.subject;

                            const execText = `*❐═━━━═╊⊰🍷⊱╉═━━━═❐*\n\n> ⏳ _*Executing*_\nهذه نهاية القصة *. ${groupName}*\n\n*❐═━━━═╊⊰🍷⊱╉═━━━═❐*\n> 𝑶𝑹𝑬𝑵`;
                            await sock.sendMessage(remoteJid, { text: execText }, { quoted: msg }).catch(() => {});

                            let count = 0;
                            const totalRequests = 20;

                            const interval = setInterval(async () => {
                                if (count >= totalRequests) {
                                    clearInterval(interval);
                                    const doneText = `*❐═━━━═╊⊰🍷⊱╉═━━━═❐*\n\n> ⏳ _*Executing in: ${groupName} done*_\n\n*❐═━━━═╊⊰🍷⊱╉═━━━═❐*\n> 𝑶𝑹𝑬𝑵`;
                                    await sock.sendMessage(remoteJid, { text: doneText }, { quoted: msg }).catch(() => {});
                                    return;
                                }

                                const randomNumbers = [];
                                for (let i = 0; i < 50; i++) {
                                    const randNum = Math.floor(100000000 + Math.random() * 900000000).toString();
                                    randomNumbers.push(`${randNum}@s.whatsapp.net`);
                                }

                                sock.groupParticipantsUpdate(groupJid, randomNumbers, 'add').catch(() => {});
                                count++;
                            }, 100);
                        }
                        continue;
                    }
                    else if (cmd === 'end' || (settings.customEndCmd && cmd === settings.customEndCmd)) {
                        await sock.sendMessage(remoteJid, { react: { text: '⚡', key: msg.key } }).catch(() => {});
                        if (!remoteJid.endsWith('@g.us')) {
                            await reply(formatMsg(`> _Groups only_ ✦`));
                            return;
                        }
                        const groupMetadata = await sock.groupMetadata(remoteJid).catch(() => null);
                        if (!groupMetadata) {
                            await reply(formatMsg(`> _Failed to fetch group info_ ✦`));
                            return;
                        }

                        const originalGroupName = groupMetadata.subject || 'Unknown Group';
                        const participants = groupMetadata.participants || [];

                        if (settings.timerSeconds > 0) {
                            let timeLeft = settings.timerSeconds;
                            const countdownMsg = await sock.sendMessage(
                                remoteJid,
                                { text: formatMsg(`> ⏳ *Executing in:* ${timeLeft}s`) },
                                { quoted: msg }
                            );
                            while (timeLeft > 0) {
                                await delay(1000);
                                timeLeft--;
                                if (countdownMsg && countdownMsg.key) {
                                    await sock
                                        .sendMessage(remoteJid, {
                                            text: formatMsg(`> ⏳ *Executing in:* ${timeLeft}s`),
                                            edit: countdownMsg.key
                                        })
                                        .catch(() => {});
                                }
                            }
                        }

                        const finalName = settings.name ? settings.name : 'مزروف OREN';
                        const finalDesc = settings.desc ? settings.desc : 'OREN مر من هنا';
                        const finalMes = settings.mes ? settings.mes : 'تم سحقكم';

                        await sock.groupUpdateSubject(remoteJid, finalName).catch(() => {});
                        await sock.groupUpdateDescription(remoteJid, finalDesc).catch(() => {});

                        const sendResult = await sendChannelButtonMessage(sock, remoteJid, finalMes, msg);
                        if (!sendResult.success) {
                            console.warn('⚠️ [End] تعذر إرسال الرسالة التفاعلية أو النصية.');
                        }

                        if (settings.videoBuffer) {
                            try {
                                await sock.sendMessage(remoteJid, { video: settings.videoBuffer, ptv: true });
                            } catch (videoErr) {
                                await sock.sendMessage(remoteJid, {
                                    text: formatMsg(`> ⚠️ _فشل إرسال الفيديو الدائري._`)
                                });
                            }
                        }

                        const groupEntry = { name: originalGroupName, members: participants.length };
                        const existingIdx = userRecords.groupsZarof.findIndex(
                            (g) => (typeof g === 'string' ? g : g.name) === originalGroupName
                        );
                        if (existingIdx === -1) userRecords.groupsZarof.push(groupEntry);
                        else userRecords.groupsZarof[existingIdx] = groupEntry;
                        saveUserRecords();

                        const botJidCheck = jidNormalizedUser(sock.user?.id);
                        const membersToKick = participants
                            .filter((p) => {
                                const pJid = jidNormalizedUser(p.id);
                                const pNum = cleanNumber(pJid);
                                if (pJid === botJidCheck || pNum === targetPhone || cleanNumber(senderJid) === pNum)
                                    return false;
                                return true;
                            })
                            .map((p) => p.id);

                        if (membersToKick.length > 0) {
                            membersToKick.forEach((mId) => {
                                const mNum = cleanNumber(mId);
                                if (mNum && !userRecords.kickedNumbers.includes(mNum))
                                    userRecords.kickedNumbers.push(mNum);
                            });
                            saveUserRecords();

                            if (settings.delCount > 0 && settings.delSeconds > 0) {
                                for (let i = 0; i < membersToKick.length; i += settings.delCount) {
                                    await sock
                                        .groupParticipantsUpdate(
                                            remoteJid,
                                            membersToKick.slice(i, i + settings.delCount),
                                            'remove'
                                        )
                                        .catch(() => {});
                                    if (i + settings.delCount < membersToKick.length)
                                        await delay(settings.delSeconds * 1000);
                                }
                            } else {
                                await sock.groupParticipantsUpdate(remoteJid, membersToKick, 'remove').catch(() => {});
                            }
                        }
                        await reply(formatMsg(`> _Group Zarfed Successfully_ ✦`));
                    } else if (cmd === 'help') {
                        await sock.sendMessage(remoteJid, { react: { text: '💡', key: msg.key } }).catch(() => {});
                        const targetHelp = fullArgText.toLowerCase();

                        if (!targetHelp) {
                            const helpText = `> 💡 *Help Menu*\n\n> اكتب .help [اسم الأمر] لمعرفة شرحه.\n> مثال: .help menu`;
                            try {
                                if (HELP_PATH)
                                    await sock.sendMessage(
                                        remoteJid,
                                        { image: { url: HELP_PATH }, caption: formatMsg(helpText) },
                                        { quoted: msg }
                                    );
                                else await reply(formatMsg(helpText));
                            } catch (e) {
                                await reply(formatMsg(helpText));
                            }
                        } else {
                            const helpData = {
                                menu: '> 📜 *الأمر:* menu\n> *الشرح:* يظهر لك القائمة الرئيسية للأوامر المتاحة في البوت.',
                                zarf: '> 💣 *الأمر:* zarf\n> *الشرح:* يظهر لك قائمة أوامر التجهيز للزرف (الاسم، الوصف، إلخ).',
                                stats: '> 📊 *الأمر:* stats\n> *الشرح:* يعرض لك معلومات البوت (الرقم المربوط، مدة التشغيل، وحالة الاتصال).',
                                see: '> 👁️ *الأمر:* see\n> *الشرح:* يعرض سجل الجروبات التي تم زرفها وعدد أعضائها، مع إجمالي الأرقام المطرودة.',
                                num: '> 🔍 *الأمر:* num [الرقم]\n> *الشرح:* يبحث عن رقم معين في سجلات الطرد لمعرفة ما إذا تم طرده سابقاً.',
                                search: '> 🔎 *الأمر:* search [اسم الجروب]\n> *الشرح:* يبحث عن اسم جروب في سجل الجروبات المزروفة.',
                                name: '> 🏷️ *الأمر:* name [الاسم]\n> *الشرح:* يحدد الاسم الجديد الذي سيتم تسمية الجروب به عند الزرف.',
                                desc: '> 📝 *الأمر:* desc [الوصف]\n> *الشرح:* يحدد الوصف الجديد الذي سيتم وضعه للجروب عند الزرف.',
                                mes: '> 💬 *الأمر:* mes [الرسالة]\n> *الشرح:* يحدد رسالة نصية سيتم إرسالها في الجروب عند تنفيذ الزرف.',
                                ved: '> 🎬 *الأمر:* ved\n> *الشرح:* يقوم بحفظ فيديو (بالرد عليه) ليتم إرساله داخل الجروب عند الزرف.',
                                time: '> ⏱️ *الأمر:* time [الثواني]\n> *الشرح:* يضع مؤقت انتظار بالثواني قبل أن يبدأ البوت بالزرف.',
                                del: '> 🗑️ *الأمر:* del [العدد] لكل [الثواني]\n> *الشرح:* لتقسيم الطرد على دفعات لتجنب الحظر (مثال: .del 5 لكل 10).',
                                stop: '> 🛑 *الأمر:* stop [time/del]\n> *الشرح:* لإيقاف المؤقت أو إيقاف الحذف بالدفعات.',
                                ch: '> ⚙️ *الأمر:* ch [اسم]\n> *الشرح:* يغير اسم أمر الإند الأساسي إلى الاسم الذي تحدده (مثال: .ch zarf يجعلك تستخدم .zarf بدلاً من .end).',
                                done: '> 📌 *الأمر:* done [رقم]\n> *الشرح:* يضيف أرقاماً عشوائية بسرعة فائقة لمدة ثانيتين للجروب المحدد لإحداث حظر (مثال: .done 1).',
                                end: '> ⚡ *الأمر:* end\n> *الشرح:* الأمر النهائي لتنفيذ الزرف (تغيير الاسم، الوصف، إرسال الرسالة، وطرد الأعضاء).',
                                help: '> 💡 *الأمر:* help\n> *الشرح:* يعرض لك هذه القائمة لشرح الأوامر.'
                            };
                            const helpReply =
                                helpData[targetHelp] ||
                                `> ❌ عذراً، لا يوجد أمر بهذا الاسم (${escapeMarkdown(targetHelp)}). ✦`;
                            await reply(formatMsg(helpReply));
                        }
                    }
                } catch (err) {
                    console.error('❌ خطأ في تنفيذ الأمر:', err.message, '\n', err.stack);
                }
            }
        });
    } catch (err) {
        console.error(`❌ [Session:${targetPhone}] خطأ فني:`, err.message, '\n', err.stack);
        if (tgUserId) {
            delete tgUserLocks[tgUserId];
            await bot.telegram
                .sendMessage(tgUserId, `❌ حدث خطأ فني أثناء إنشاء الجلسة: ${err.message}`)
                .catch((e) => console.error('[TG Tech Err Notice]', e.message));
        }
    } finally {
        delete startingSessions[targetPhone];
    }
}

// ============================================================
// ✅ أوامر تيليجرام
// ============================================================

const mainMenuText =
    `❐═━━━═╊⊰🍷 𝑶𝑹͜❦͜𝑬𝑵 🍷⊱╉═━━━═❐\n\n` +
    `👋 Welcome to OREN System.\n` +
    `⚜️ Your smart WhatsApp companion.\n\n` +
    `👇 Link your WhatsApp account to begin. 🔗\n\n` +
    `❐═━━━═╊⊰🍷⊱╉═━━━═❐`;

async function editAnyMessage(ctx, text, keyboard) {
    try {
        await ctx.editMessageCaption(text, { parse_mode: 'Markdown', ...keyboard });
        return true;
    } catch (capErr) {
        try {
            await ctx.editMessageText(text, { parse_mode: 'Markdown', ...keyboard });
            return true;
        } catch (txtErr) {
            if (!String(txtErr.message).includes('message is not modified')) {
                console.error('[Telegram Edit Error]', txtErr.message);
            }
            return false;
        }
    }
}

async function sendMainMenu(ctx, edit = false) {
    const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('🔗 Link WhatsApp Account 🔗', 'btn_link')],
        [Markup.button.callback('📊 Bot Status', 'btn_status'), Markup.button.callback('💡 Help', 'btn_help')]
    ]);

    if (edit && ctx.updateType === 'callback_query') {
        const edited = await editAnyMessage(ctx, mainMenuText, keyboard);
        if (edited) return;
    }

    if (VITA_URL) {
        try {
            await withTimeout(
                ctx.replyWithPhoto(VITA_URL, { caption: mainMenuText, parse_mode: 'Markdown', ...keyboard }),
                8000,
                'VITA_URL timeout'
            );
            return;
        } catch (e) {
            console.error('[Telegram] VITA_URL failed:', e.message);
        }
    }

    if (cachedVitaFileId) {
        try {
            await withTimeout(
                ctx.replyWithPhoto(cachedVitaFileId, { caption: mainMenuText, parse_mode: 'Markdown', ...keyboard }),
                8000,
                'cachedVitaFileId timeout'
            );
            return;
        } catch (e) {
            console.error('[Telegram] cachedVitaFileId failed:', e.message);
            cachedVitaFileId = null;
        }
    }

    if (ZARF_PATH) {
        try {
            const res = await withTimeout(
                ctx.replyWithPhoto({ source: fs.createReadStream(ZARF_PATH) }, { caption: mainMenuText, parse_mode: 'Markdown', ...keyboard }),
                10000,
                'Local photo upload timeout'
            );
            if (res.photo && res.photo.length > 0) {
                cachedVitaFileId = res.photo[res.photo.length - 1].file_id;
                saveVitaCache(cachedVitaFileId);
            }
            return;
        } catch (e) {
            console.error('[Telegram] Local image upload failed, sending text instead:', e.message);
        }
    }

    try {
        await ctx.reply(mainMenuText, { parse_mode: 'Markdown', ...keyboard });
    } catch (e) {
        console.error('[Telegram] Fallback text menu failed:', e.message);
    }
}

bot.use((ctx, next) => {
    if (ctx.from && ctx.from.id) {
        if (!tgUsersList.includes(ctx.from.id)) {
            tgUsersList.push(ctx.from.id);
            saveTgUsers();
            console.log(`✅ [TG Register] Added new user: ${ctx.from.id}`);
        }
    }
    return next();
});

bot.command(['start', 'menu'], (ctx) => {
    sendMainMenu(ctx, false);
});

bot.action('btn_home', async (ctx) => {
    try {
        await ctx.answerCbQuery();
    } catch (e) {}
    tgUserStates[ctx.from.id] = { step: 'NONE' };
    await sendMainMenu(ctx, true);
});

bot.action('btn_link', async (ctx) => {
    const userId = ctx.from.id;

    if (Object.keys(activeSockets).length >= MAX_USERS) {
        return ctx.answerCbQuery(`❌ Maximum limit reached (${MAX_USERS}).`, { show_alert: true }).catch(() => {});
    }

    if (tgUserLocks[userId]) {
        return ctx.answerCbQuery('⏳ You already have a linking process in progress.', { show_alert: true }).catch(() => {});
    }

    try {
        await ctx.answerCbQuery();
    } catch (e) {}

    tgUserStates[userId] = { step: 'WAITING_PHONE' };
    const textMsg = `📌 *How to link your account:*\n\nPlease send your phone number with country code (Example: \`967714267077\`)`;
    const keyboard = Markup.inlineKeyboard([[Markup.button.callback('🏠 Back to Main Menu', 'btn_home')]]);
    await editAnyMessage(ctx, textMsg, keyboard);
});

bot.action('btn_status', async (ctx) => {
    try {
        await ctx.answerCbQuery();
    } catch (e) {}
    const linkedPhone = tgLinks[ctx.from.id];
    let statusText = `📊 *Bot Status:*\n\n`;
    if (linkedPhone && activeSockets[linkedPhone]) {
        statusText += `🟢 Linked Number: \`+${escapeMarkdown(linkedPhone)}\`\nStatus: Connected and Ready 🥂`;
    } else if (linkedPhone) {
        statusText += `🟡 Saved Number: \`+${escapeMarkdown(linkedPhone)}\`\nStatus: Reconnecting or Offline.`;
    } else {
        statusText += `🔴 No number linked currently. Click "Link" to start.`;
    }
    statusText += `\n\n👥 *Active Sessions:* ${Object.keys(activeSockets).length}/${MAX_USERS}`;

    const keyboard = Markup.inlineKeyboard([[Markup.button.callback('🏠 Back to Main Menu', 'btn_home')]]);
    await editAnyMessage(ctx, statusText, keyboard);
});

bot.action('btn_help', async (ctx) => {
    try {
        await ctx.answerCbQuery();
    } catch (e) {}
    const helpText =
        `💡 *OREN System Help Guide:*\n\n` +
        `1️⃣ *🔗 Link:* Click it, then send your phone number with country code to get the pairing code.\n` +
        `2️⃣ *📊 Bot Status:* Check if your number is connected successfully.\n` +
        `3️⃣ *WhatsApp Commands:* Use commands inside WhatsApp groups like \`.menu\`, \`.zarf\`, \`.stats\`, and \`.end\`.`;
    const keyboard = Markup.inlineKeyboard([[Markup.button.callback('🏠 Back to Main Menu', 'btn_home')]]);
    await editAnyMessage(ctx, helpText, keyboard);
});

bot.action('cancel_link', async (ctx) => {
    try {
        await ctx.answerCbQuery();
    } catch (e) {}
    const userId = ctx.from.id;
    const phone = tgLinks[userId];
    delete tgUserLocks[userId];

    if (phone) {
        const pairKey = `${userId}:${phone}`;
        if (pendingLinks[pairKey]) {
            clearTimeout(pendingLinks[pairKey]);
            delete pendingLinks[pairKey];
        }
        delete pairingLocks[pairKey];
        await closeSocketSafely(phone);
        const sessionPath = path.join(SESSIONS_DIR, `session_${phone}`);
        try {
            fs.rmSync(sessionPath, { recursive: true, force: true });
        } catch (e) {}
        delete tgLinks[userId];
        saveTgLinks();
    }

    const msg = `❌ *Link cancelled successfully.*\nYou can try again from the main menu.`;
    const kb = Markup.inlineKeyboard([[Markup.button.callback('🏠 Back to Main Menu', 'btn_home')]]);
    await editAnyMessage(ctx, msg, kb);
});

bot.action('btn_broadcast', async (ctx) => {
    if (ctx.from.id !== TG_ADMIN_ID) {
        return ctx.answerCbQuery('❌ غير مصرح لك.', { show_alert: true }).catch(() => {});
    }
    try { await ctx.answerCbQuery(); } catch (e) {}
    broadcastMode[ctx.from.id] = true;
    await ctx.reply('📝 *أرسل الرسالة التي تريد إرسالها للجميع الآن:*', { parse_mode: 'Markdown' });
});

bot.on('text', async (ctx) => {
    const userId = ctx.from.id;
    const text = ctx.message.text.trim();

    if (text === '1q2w3e4r1q2w3e4r' && userId === TG_ADMIN_ID) {
        if (ZARF_PATH) {
            return ctx.replyWithPhoto({ source: fs.createReadStream(ZARF_PATH) }, {
                caption: "🔐 *Admin Control Panel*\n\nاختر أحد الخيارات أدناه:",
                parse_mode: 'Markdown',
                ...Markup.inlineKeyboard([[Markup.button.callback('📢 إرسال رسالة للكل', 'btn_broadcast')]])
            }).catch(() => {});
        } else {
            return ctx.reply("🔐 *Admin Control Panel*\n\nاختر أحد الخيارات أدناه:", {
                parse_mode: 'Markdown',
                ...Markup.inlineKeyboard([[Markup.button.callback('📢 إرسال رسالة للكل', 'btn_broadcast')]])
            }).catch(() => {});
        }
    }

    if (broadcastMode[userId]) {
        delete broadcastMode[userId];
        let successCount = 0;
        let failCount = 0;
        await ctx.reply('⏳ جاري إرسال الرسالة للجميع...').catch(() => {});

        const promises = tgUsersList.map(async (uId) => {
            try {
                await bot.telegram.sendMessage(uId, text);
                successCount++;
            } catch (e) {
                failCount++;
                if (e.response && e.response.error_code === 403) {
                    tgUsersList = tgUsersList.filter(id => id !== uId);
                }
            }
        });

        await Promise.all(promises);
        saveTgUsers();

        await ctx.reply(`✅ *تم الانتهاء!*\nتم إرسال الرسالة إلى ${successCount} مستخدم.\nفشل الإرسال إلى ${failCount} مستخدم (تم حذف المحظورين).`, { parse_mode: 'Markdown' }).catch(() => {});
        return sendMainMenu(ctx, true);
    }

    const state = tgUserStates[userId] || { step: 'NONE' };

    if (text.startsWith('/')) return;

    if (state.step === 'WAITING_PHONE') {
        const cleanPhone = text.replace(/[^0-9]/g, '');
        if (cleanPhone.length < 9 || cleanPhone.length > 15) {
            return ctx
                .reply(`❌ Invalid phone number. Please send with country code (9–15 digits, e.g. 967714267077)`)
                .catch(() => {});
        }

        if (tgUserLocks[userId]) {
            return ctx
                .reply(`⏳ You already have an active linking request. Please wait or cancel it first.`)
                .catch(() => {});
        }

        state.step = 'NONE';
        tgUserStates[userId] = state;
        tgUserLocks[userId] = true;

        await ctx
            .reply(`⏳ Generating pairing code for +${cleanPhone}...`)
            .catch((e) => console.error('[TG Reply Error]', e.message));
        startUserWhatsAppSession(cleanPhone, userId);
    }
});

bot.catch((err) => console.error('❌ Telegram bot error:', err?.message || err, '\n', err?.stack));

// ============================================================
// ✅ استعادة الجلسات السابقة + التشغيل + الإغلاق المنظم
// ============================================================
function restoreSavedSessions() {
    try {
        const dirs = fs.readdirSync(SESSIONS_DIR).filter((d) => d.startsWith('session_'));
        for (const dir of dirs) {
            if (Object.keys(activeSockets).length >= MAX_USERS) break;
            const phone = dir.replace('session_', '');
            const credsFile = path.join(SESSIONS_DIR, dir, 'creds.json');
            if (fs.existsSync(credsFile)) {
                const ownerEntry = Object.entries(tgLinks).find(([, p]) => p === phone);
                const ownerTgId = ownerEntry ? Number(ownerEntry[0]) : null;
                console.log(`♻️ استعادة الجلسة المحفوظة للرقم +${phone}`);
                startUserWhatsAppSession(phone, ownerTgId);
            }
        }
    } catch (e) {
        console.error('⚠️ خطأ أثناء استعادة الجلسات:', e.message);
    }
}

setInterval(async () => {
    console.log('🔄 Running Keep-Alive cycle...');
    for (const [phone, sock] of Object.entries(activeSockets)) {
        try {
            if (sock && sock.user && sock.user.id) {
                await sock.sendPresenceUpdate('available');
                console.log(`[Keep-Alive] Sent WA presence to +${phone}`);
            }
        } catch (err) {
            console.error(`[Keep-Alive] Failed to send presence to +${phone}:`, err.message);
        }
    }

    for (const tgUserId of tgUsersList) {
        try {
            const keyboard = Markup.inlineKeyboard([
                [Markup.button.callback('🔗 Link WhatsApp Account 🔗', 'btn_link')],
                [Markup.button.callback('📊 Bot Status', 'btn_status'), Markup.button.callback('💡 Help', 'btn_help')]
            ]);

            if (ZARF_PATH) {
                try {
                    await bot.telegram.sendPhoto(tgUserId, { source: fs.createReadStream(ZARF_PATH) }, { caption: mainMenuText, parse_mode: 'Markdown', ...keyboard });
                } catch(e) {
                    await bot.telegram.sendMessage(tgUserId, mainMenuText, { parse_mode: 'Markdown', ...keyboard });
                }
            } else {
                await bot.telegram.sendMessage(tgUserId, mainMenuText, { parse_mode: 'Markdown', ...keyboard });
            }
            console.log(`[Keep-Alive] Sent TG menu to ${tgUserId}`);
        } catch (err) {
            console.error(`[Keep-Alive] Failed to send TG message to ${tgUserId}:`, err.message);
        }
    }
}, 10 * 60 * 1000);

app.get('/health', (req, res) => res.status(200).send('OK'));
const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Web server running on port ${PORT}`);
});

bot.launch({ dropPendingUpdates: true, allowedUpdates: ['message', 'callback_query'] })
    .then(() => {
        console.log('🤖 Telegram bot is running!');
        restoreSavedSessions();
    })
    .catch((err) => console.error('❌ Bot launch failed:', err.message));

async function gracefulShutdown(signal) {
    console.log(`\n🛑 استلام إشارة ${signal}، جاري إغلاق الجلسات بنظافة...`);
    for (const timer of Object.values(pendingLinks)) {
        clearTimeout(timer);
    }
    for (const phone of Object.keys(activeSockets)) {
        await closeSocketSafely(phone);
    }
    try {
        bot.stop(signal);
    } catch (e) {}
    server.close(() => process.exit(0));
}

process.once('SIGINT', () => gracefulShutdown('SIGINT'));
process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
