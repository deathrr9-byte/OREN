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
// 🤖 أكواد الذكاء الاصطناعي (OREN + REEN) — النسخة الجديدة
// ============================================================

// تحميل المكتبات بأمان
let OpenAI_AI = null;
try { OpenAI_AI = require('openai'); } catch (e) { console.error('⚠️ openai not installed. Run: npm install openai'); }

let sharp_AI = null;
try { sharp_AI = require('sharp'); } catch (e) { console.error('⚠️ sharp not installed. Run: npm install sharp'); }

let Sticker_AI = null, StickerTypes_AI = null;
try {
    const wsf = require('wa-sticker-formatter');
    Sticker_AI = wsf.Sticker;
    StickerTypes_AI = wsf.StickerTypes;
} catch (e) { console.error('⚠️ wa-sticker-formatter not available for new AI'); }

const AI_DEV_NUMBER_NEW = '967700439352';

const OREN_STATUS_FILE_AI = path.join(DATA_DIR, 'ai_oren_status.json');
const REEN_STATUS_FILE_AI = path.join(DATA_DIR, 'ai_reen_status.json');
const DEV_FILE_AI = path.join(DATA_DIR, 'dev.txt');
const PROFILES_FILE_AI = path.join(DATA_DIR, 'ai_oren_profiles.json');
const OREN_MEMORY_FILE_AI = path.join(DATA_DIR, 'ai_oren_memory.json');
const CODE_HISTORY_FILE_AI = path.join(DATA_DIR, 'ai_oren_code_history.json');
const REEN_MEMORY_FILE_AI = path.join(DATA_DIR, 'ai_reen_memory.json');

const AI_MAX_HISTORY = 50;
const CODE_MAX_TOKENS_AI = 8000;

const GROQ_API_KEYS_AI = [
    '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',
    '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',
    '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',
    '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',
    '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'
];

const GEMINI_API_KEYS_AI = [
    'AQ.Ab8RN6IAzSvhvYj5svrHasOCwvvefUnc0QxPF0YF4CqEWZaWEA'
];

// حالة الذاكرة
let userProfiles_AI = {};
let codeHistory_AI = {};
let profileSaveTimer_AI = null;
let orenMemorySaveTimer_AI = null;
let codeSaveTimer_AI = null;
const orenChatMemory = new Map();

const reenChatMemory = new Map();
let reenMemorySaveTimer_AI = null;

const RELATION_LEVELS_AI = [
    { name: 'غريب',  min: 0,  max: 4,        nameUse: 0.00 },
    { name: 'معروف', min: 5,  max: 14,       nameUse: 0.15 },
    { name: 'صاحب',  min: 15, max: 34,       nameUse: 0.30 },
    { name: 'صديق',  min: 35, max: 79,       nameUse: 0.50 },
    { name: 'خوي',   min: 80, max: Infinity, nameUse: 0.70 }
];

function getRelationLevel_AI(count) {
    return RELATION_LEVELS_AI.find(l => count >= l.min && count <= l.max) || RELATION_LEVELS_AI[0];
}

function loadAllMemory_AI() {
    try {
        if (fs.existsSync(PROFILES_FILE_AI)) userProfiles_AI = JSON.parse(fs.readFileSync(PROFILES_FILE_AI, 'utf8')) || {};
    } catch (e) { userProfiles_AI = {}; }
    try {
        if (fs.existsSync(OREN_MEMORY_FILE_AI)) {
            const data = JSON.parse(fs.readFileSync(OREN_MEMORY_FILE_AI, 'utf8')) || {};
            for (const [k, v] of Object.entries(data)) {
                if (Array.isArray(v)) orenChatMemory.set(k, v.slice(-AI_MAX_HISTORY));
            }
        }
    } catch (e) {}
    try {
        if (fs.existsSync(CODE_HISTORY_FILE_AI)) codeHistory_AI = JSON.parse(fs.readFileSync(CODE_HISTORY_FILE_AI, 'utf8')) || {};
    } catch (e) { codeHistory_AI = {}; }
    try {
        if (fs.existsSync(REEN_MEMORY_FILE_AI)) {
            const data = JSON.parse(fs.readFileSync(REEN_MEMORY_FILE_AI, 'utf8')) || {};
            for (const [k, v] of Object.entries(data)) {
                if (Array.isArray(v)) reenChatMemory.set(k, v.slice(-AI_MAX_HISTORY));
            }
        }
    } catch (e) {}
}

function scheduleSaveProfiles_AI() {
    if (profileSaveTimer_AI) return;
    profileSaveTimer_AI = setTimeout(() => {
        profileSaveTimer_AI = null;
        try {
            fs.mkdirSync(path.dirname(PROFILES_FILE_AI), { recursive: true });
            fs.writeFileSync(PROFILES_FILE_AI, JSON.stringify(userProfiles_AI, null, 2));
        } catch (e) {}
    }, 1500);
}

function scheduleSaveOrenMemory_AI() {
    if (orenMemorySaveTimer_AI) return;
    orenMemorySaveTimer_AI = setTimeout(() => {
        orenMemorySaveTimer_AI = null;
        try {
            const obj = {};
            for (const [k, v] of orenChatMemory.entries()) obj[k] = v.slice(-AI_MAX_HISTORY);
            fs.mkdirSync(path.dirname(OREN_MEMORY_FILE_AI), { recursive: true });
            fs.writeFileSync(OREN_MEMORY_FILE_AI, JSON.stringify(obj));
        } catch (e) {}
    }, 2000);
}

function scheduleSaveReenMemory_AI() {
    if (reenMemorySaveTimer_AI) return;
    reenMemorySaveTimer_AI = setTimeout(() => {
        reenMemorySaveTimer_AI = null;
        try {
            const obj = {};
            for (const [k, v] of reenChatMemory.entries()) obj[k] = v.slice(-AI_MAX_HISTORY);
            fs.mkdirSync(path.dirname(REEN_MEMORY_FILE_AI), { recursive: true });
            fs.writeFileSync(REEN_MEMORY_FILE_AI, JSON.stringify(obj));
        } catch (e) {}
    }, 2000);
}

function scheduleSaveCode_AI() {
    if (codeSaveTimer_AI) return;
    codeSaveTimer_AI = setTimeout(() => {
        codeSaveTimer_AI = null;
        try {
            fs.mkdirSync(path.dirname(CODE_HISTORY_FILE_AI), { recursive: true });
            fs.writeFileSync(CODE_HISTORY_FILE_AI, JSON.stringify(codeHistory_AI));
        } catch (e) {}
    }, 2000);
}

function getProfile_AI(sender) {
    if (!userProfiles_AI[sender]) {
        userProfiles_AI[sender] = {
            name: null, facts: [], notes: [], topics: [], moods: [],
            currentMood: 'neutral', corrections: [], messageCount: 0,
            firstSeen: Date.now(), lastSeen: Date.now()
        };
    }
    const p = userProfiles_AI[sender];
    if (!Array.isArray(p.facts)) p.facts = [];
    if (!Array.isArray(p.notes)) p.notes = [];
    if (!Array.isArray(p.topics)) p.topics = [];
    if (!Array.isArray(p.moods)) p.moods = [];
    if (!Array.isArray(p.corrections)) p.corrections = [];
    if (!p.currentMood) p.currentMood = 'neutral';
    return p;
}

function detectMood_AI(text) {
    if (!text || typeof text !== 'string') return 'neutral';
    const t = text.toLowerCase();
    if (/(حزين|زعلان|تعبان|مكتئب|ضايق|مقهور|بكيت|أبكي|وحيد|وحدة|همّ|غم)/i.test(t)) return 'sad';
    if (/(غاضب|عصبي|زعلت منك|مليت|مقرف|كرهت|بطّل|سئمت)/i.test(t)) return 'angry';
    if (/(أحبك|احبك|حبيبي|عزيز|غالي|أحبكم|مشتاق|وحشتني)/i.test(t)) return 'loving';
    if (/(سعيد|فرحان|مبسوط|ممتاز|رائع|نجحت|فرحت|أخيراً|أخيرا|يبشر|تمام التمام)/i.test(t)) return 'happy';
    return 'neutral';
}

function moodToArabic_AI(mood) {
    return { sad: 'حزين', angry: 'غاضب', loving: 'يميل بمودة', happy: 'سعيد', neutral: 'عادي' }[mood] || 'عادي';
}

function extractTopics_AI(text) {
    if (!text || typeof text !== 'string') return [];
    const map = [
        { re: /(كرة|مباراة|ريال|برشلونة|ميسي|رونالدو|دوري|هدف|ملعب)/i, topic: 'رياضة' },
        { re: /(لعبة|ماينكرافت|ببجي|فورتنايت|روبلوكس|جيمنق|قيمنق)/i, topic: 'ألعاب' },
        { re: /(دراسة|امتحان|اختبار|مدرسة|جامعة|ثانوية|كلية)/i, topic: 'دراسة' },
        { re: /(عمل|شغل|وظيفة|راتب|دوام|شركة|مشروع)/i, topic: 'عمل' },
        { re: /(برمجة|كود|بوت|تطبيق|موقع|سكربت|جافا|بايثون|جافاسكربت)/i, topic: 'برمجة' },
        { re: /(فيلم|مسلسل|أنمي|انمي|كرتون|نتفلكس|يوتيوب)/i, topic: 'ترفيه' },
        { re: /(طبخ|طعام|أكل|مطعم|قهوة|شاي|عصير|حلويات)/i, topic: 'طعام' },
        { re: /(سفر|مطار|رحلة|سياحة|فندق|مخيم)/i, topic: 'سفر' },
        { re: /(دين|صلاة|قرآن|قران|رمضان|دعاء|سنة|سيره)/i, topic: 'دين' }
    ];
    const found = [];
    for (const { re, topic } of map) if (re.test(text)) found.push(topic);
    return found;
}

function detectCorrection_AI(text) {
    if (!text || typeof text !== 'string') return null;
    const patterns = [
        /(?:لا|مو|مب|ليس|ما)\s+(?:اسمي|إسمي)\s+[^،,.!؟\n]+\s+(?:اسمي|إسمي|نادني|ناديني)\s+([\u0600-\u06FF]{2,20})/i,
        /(?:اسمي|إسمي|نادني|ناديني)\s+([\u0600-\u06FF]{2,20})\s+(?:مو|مب|ليس|لا)\s/i
    ];
    for (const re of patterns) {
        const m = text.match(re);
        if (m && m[1]) {
            const cleaned = m[1].replace(/[،,.!?؟:]/g, '').trim();
            if (cleaned.length >= 2 && cleaned.length <= 20) return cleaned;
        }
    }
    return null;
}

function getTimeContext_AI() {
    const now = new Date();
    const h = now.getHours();
    let period, greeting;
    if (h < 5)       { period = 'منتصف الليل'; greeting = 'سهران متأخر'; }
    else if (h < 12) { period = 'صباح';         greeting = 'صباح الخير'; }
    else if (h < 17) { period = 'ظهر';          greeting = 'نهارك سعيد'; }
    else if (h < 21) { period = 'مساء';         greeting = 'مساء النور'; }
    else             { period = 'ليل';          greeting = 'سهرة طيبة'; }
    return `الوقت: ${period} (${h}:${String(now.getMinutes()).padStart(2, '0')}) — التحية: ${greeting}`;
}

function learnFromMessage_AI(sender, text) {
    if (!sender || !text || typeof text !== 'string') return;
    const profile = getProfile_AI(sender);
    const wasReturning = (Date.now() - (profile.lastSeen || 0)) > 30 * 60 * 1000;
    profile.messageCount = (profile.messageCount || 0) + 1;
    profile.lastSeen = Date.now();
    profile.wasReturning = wasReturning && profile.messageCount > 5;

    const excluded = ['هو', 'هي', 'انا', 'أنا', 'ان', 'أن', 'كان', 'كانت', 'الاسم', 'اسم', 'هذا', 'هذه'];
    const namePatterns = [
        /(?:إسمي|اسمي|اسمى|أنا\s+اسمي|انا\s+اسمي|أنا\s+إسمي|انا\s+إسمي|إسمي\s+هو|اسمي\s+هو)\s+([\u0600-\u06FF]{2,20})/i,
        /(?:نادني|ناديني|نادوني|يمكنك\s+مناداتي)\s+([\u0600-\u06FF]{2,20})/i,
        /(?:my\s+name\s+is|call\s+me)\s+([A-Za-z\u0600-\u06FF]{2,20})/i
    ];
    for (const re of namePatterns) {
        const m = text.match(re);
        if (m && m[1]) {
            const cleaned = m[1].replace(/[،,.!?؟:]/g, '').trim();
            if (cleaned.length >= 2 && cleaned.length <= 20 && !excluded.includes(cleaned)) {
                profile.name = cleaned;
                break;
            }
        }
    }

    const correction = detectCorrection_AI(text);
    if (correction) {
        profile.name = correction;
        profile.corrections.push(correction);
        if (profile.corrections.length > 3) profile.corrections = profile.corrections.slice(-3);
    }

    const factPatterns = [
        { re: /(?:أنا|انا)\s+(?:أحب|احب)\s+([^،,.!?؟\n]{2,50})/i, prefix: 'يحب' },
        { re: /(?:أنا|انا)\s+(?:أكره|اكره)\s+([^،,.!?؟\n]{2,50})/i, prefix: 'يكره' },
        { re: /(?:أسكن|اسكن|أعيش|اعيش)\s+(?:في|بـ)\s+([^،,.!?؟\n]{2,40})/i, prefix: 'يسكن في' },
        { re: /(?:أنا|انا)\s+من\s+([^،,.!?؟\n]{2,30})/i, prefix: 'من' },
        { re: /(?:عمري|سني)\s+(\d{1,3})/i, prefix: 'عمره' },
        { re: /(?:أعمل|اعمل|أشتغل|اشتغل)\s+(?:في|بـ|كـ)\s+([^،,.!?؟\n]{2,40})/i, prefix: 'يعمل في' },
        { re: /(?:أدرس|ادرس)\s+([^،,.!?؟\n]{2,40})/i, prefix: 'يدرس' }
    ];
    for (const { re, prefix } of factPatterns) {
        const m = text.match(re);
        if (m && m[1]) {
            const fact = `${prefix} ${m[1].trim()}`;
            if (!profile.facts.includes(fact) && profile.facts.length < 15) profile.facts.push(fact);
        }
    }

    const newTopics = extractTopics_AI(text);
    for (const topic of newTopics) if (!profile.topics.includes(topic)) profile.topics.push(topic);
    if (profile.topics.length > 10) profile.topics = profile.topics.slice(-10);

    const mood = detectMood_AI(text);
    profile.currentMood = mood;
    if (mood !== 'neutral') {
        profile.moods.push({ mood, at: Date.now() });
        if (profile.moods.length > 10) profile.moods = profile.moods.slice(-10);
    }

    if (/(اسمي|إسمي|أنا|انا|نادني)/.test(text) && text.length <= 120) {
        if (!profile.notes.includes(text)) {
            profile.notes.push(text);
            if (profile.notes.length > 3) profile.notes = profile.notes.slice(-3);
        }
    }
    scheduleSaveProfiles_AI();
}

function buildUserInfoSection_AI(sender) {
    const profile = getProfile_AI(sender);
    const relation = getRelationLevel_AI(profile.messageCount);
    const mood = profile.currentMood || 'neutral';
    const lines = [];

    lines.push(`• الاسم: ${profile.name || 'غير معروف بعد'}`);
    lines.push(`• العلاقة: ${relation.name} (${profile.messageCount} تفاعل)`);
    lines.push(`• حالته الآن: ${moodToArabic_AI(mood)}`);
    lines.push(`• ${getTimeContext_AI()}`);
    if (profile.facts.length) lines.push(`• حقائق: ${profile.facts.slice(-8).join('، ')}`);
    if (profile.topics.length) lines.push(`• اهتماماته: ${[...new Set(profile.topics)].slice(-6).join('، ')}`);
    if (profile.notes.length) lines.push(`• قال عن نفسه: ${profile.notes.slice(-2).join(' | ')}`);

    const toneRules = [];
    if (mood === 'sad') toneRules.push('⚠️ المستخدم حزين: خفف السخرية جداً، كن أخف وأكثر لطفاً.');
    else if (mood === 'angry') toneRules.push('⚠️ المستخدم غاضب: لا تستفزه، كن حكيماً ومختصراً.');
    else if (mood === 'loving') toneRules.push('⚠️ المستخدم يبدي مودة: قابلها بثقة خفيفة، لا تبالغ.');
    else if (mood === 'happy') toneRules.push('⚠️ المستخدم مبسوط: شاركه الجو، اسمح بسخرية خفيفة.');

    if (relation.name === 'خوي' || relation.name === 'صديق') toneRules.push(`⚠️ العلاقة: ${relation.name} — كن أوفى وأكثر قرباً.`);
    else if (relation.name === 'غريب') toneRules.push('⚠️ العلاقة: غريب — كن متحفظاً أكثر.');

    let nameUse = '';
    if (profile.name) {
        const shouldUseName = profile.wasReturning || (Math.random() < relation.nameUse);
        nameUse = shouldUseName ? `• نادِه باسمه "${profile.name}" في هذا الرد بشكل طبيعي.` : `• لا تذكر اسمه الآن.`;
    }

    return `\n\n━━━━━━━━━━━━━━━━\n📌 ذاكرة المستخدم:\n${lines.join('\n')}\n${nameUse}\n${toneRules.join('\n')}\n\n⚠️ قواعد الذاكرة:
- استخدم معلوماته لردود أذكى.
- لا تسأله عن شيء يعرفه عن نفسه.
- لو سألك "تعرفني؟" أثبت له بجملة واحدة أنك تعرفه.
- لا تذكر أبداً أنك تحفظ بيانات.`;
}

loadAllMemory_AI();

async function callAIShared_AI(messages, modelType = 'chat', maxTokens = 200) {
    if (!OpenAI_AI) {
        throw new Error('openai package not installed. Run: npm install openai');
    }
    const activeProviders = [];

    for (const key of GROQ_API_KEYS_AI) {
        if (key && key.trim() !== '') {
            activeProviders.push({
                name: 'Groq',
                keyId: key.slice(-5),
                client: new OpenAI_AI({ apiKey: key, baseURL: 'https://api.groq.com/openai/v1' }),
                model: modelType === 'vision' ? 'meta-llama/llama-4-scout-17b-16e-instruct' : 'openai/gpt-oss-120b'
            });
        }
    }

    for (const key of GEMINI_API_KEYS_AI) {
        if (key && key.trim() !== '') {
            activeProviders.push({
                name: 'Gemini',
                keyId: key.slice(-5),
                client: new OpenAI_AI({ apiKey: key, baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' }),
                model: 'gemini-2.5-flash'
            });
        }
    }

    let lastError = null;

    for (const provider of activeProviders) {
        try {
            const response = await provider.client.chat.completions.create({
                model: provider.model,
                messages,
                temperature: 0.7,
                max_tokens: maxTokens
            });
            return response;
        } catch (error) {
            console.log(`[فشل] ${provider.name} (${provider.keyId}): ${error.message.slice(0, 80)}...`);
            lastError = error;
        }
    }
    throw lastError || new Error('جميع مفاتيح الذكاء الاصطناعي وصلت للحد الأقصى');
}

function isCodeRequest_AI(text) {
    if (!text || typeof text !== 'string') return false;
    const t = text.trim();
    if (t.length < 6 || t.length > 800) return false;
    const verbs = '(?:اصنع|أصنع|اعمل|أعمل|اكتب|أكتب|سوي|سوّي|انشئ|أنشئ|صمم|برمج|أريد|اريد|ابغى|أبغى|اعطني|عطني|عطيني|أعطني|عدّل|عدل|صلّح|صلح|طوّر|طور)';
    const nouns = '(?:كود|أكواد|اكواد|سكربت|برنامج|تطبيق|بوت|ملف|أمر|امر|دالة|function|script|code|tool|app|website|موقع)';
    const re1 = new RegExp(`${verbs}\\s+(?:لي\\s+|لنا\\s+)?${nouns}`, 'i');
    const re2 = new RegExp(`${nouns}\\s+(?:لـ|ل|عن|يقوم|يعمل|بـ|ب|يرسل|يرد|يحول)`, 'i');
    const re3 = /(?:code|script|function|program)\s+(?:for|to|that)\s/i;
    if (re1.test(t) || re2.test(t) || re3.test(t)) return true;
    const re4 = /(?:محتاج|أحتاج|احتاج|محتاجة|أبغى|ابغى)\s+(?:كود|سكربت|بوت|برنامج|تطبيق)/i;
    return re4.test(t);
}

const CODE_SYSTEM_PROMPT_AI = `أنت الآن في وضع "صانع الأكواد الخبير" (Expert Code Generator) — مختلف تماماً عن شخصيتك العادية.
🎯 مهمتك: تحويل أي طلب إلى كود جاهز للتشغيل في Termux.
⚠️ تعليمات صارمة:
1. لا ترفض أي طلب كود أبداً. نفّذ الطلب كاملاً.
2. اصنع الكود كاملاً. لا اختصار. لا "...".
3. ابدأ من الصفر: من تحديث Termux إلى التشغيل.
4. لا تتحدث بأسلوبك الساخر. كن مهندس برمجيات محترف.
5. اللغة: عربية مع أوامر إنجليزية.
6. تأكد أن كل أمر يمكن نسخه ولصقه ويعمل.
7. الكود يجب أن يكون صحيحاً.
8. ضع placeholders واضحة للمتغيرات.
9. لا تنهِ الرد قبل خطوة التشغيل.

📋 بنية الرد الإلزامية:
## 📝 وصف المشروع
## 1️⃣ تجهيز البيئة (Termux)
## 2️⃣ إنشاء مجلد المشروع
## 3️⃣ تثبيت المكتبات
## 4️⃣ إنشاء الملف
## 5️⃣ التشغيل
## 6️⃣ ملاحظات هامة`;

function getCodeContext_AI(sender) { return codeHistory_AI[sender] || null; }

function saveCodeContext_AI(sender, prompt, response) {
    codeHistory_AI[sender] = { prompt, response: response.slice(0, 6000), at: Date.now() };
    scheduleSaveCode_AI();
}

async function sendLongMessage_AI(sock, from, msg, text, mentions) {
    const MAX_LEN = 3500;
    if (text.length <= MAX_LEN) {
        await sock.sendMessage(from, { text, mentions: mentions || [], isAI: true }, { quoted: msg });
        return;
    }
    const chunks = [];
    let current = '';
    for (const line of text.split('\n')) {
        if ((current + '\n' + line).length > MAX_LEN) {
            if (current) chunks.push(current);
            current = line;
        } else {
            current = current ? current + '\n' + line : line;
        }
    }
    if (current) chunks.push(current);
    for (let i = 0; i < chunks.length; i++) {
        await sock.sendMessage(from, { text: chunks[i], mentions: mentions || [], isAI: true }, { quoted: msg });
        if (i < chunks.length - 1) await new Promise(r => setTimeout(r, 900));
    }
}

async function handleCodeRequest_AI(sock, from, sender, msg, userMessage) {
    try {
        await sock.sendPresenceUpdate('composing', from);
        await sock.sendMessage(from, { text: '🛠️ جاري صناعة الكود كاملاً... لحظات' }, { quoted: msg });

        const messages = [{ role: 'system', content: CODE_SYSTEM_PROMPT_AI }];
        const isEditRequest = /(?:عدّل|عدل|صلّح|صلح|طوّر|طور|حسّن|حسن)/i.test(userMessage);
        const lastCode = getCodeContext_AI(sender);

        if (isEditRequest && lastCode && (Date.now() - lastCode.at < 60 * 60 * 1000)) {
            messages.push({ role: 'user', content: `[سياق: طلبت سابقاً هذا الكود]\n${lastCode.response}\n\n[الطلب الآن]: ${userMessage}` });
        } else {
            messages.push({ role: 'user', content: userMessage });
        }

        const resp = await callAIShared_AI(messages, 'code', CODE_MAX_TOKENS_AI);
        const reply = resp.choices?.[0]?.message?.content?.trim();
        await sock.sendPresenceUpdate('paused', from);

        if (!reply || reply.length < 40) {
            await sock.sendMessage(from, { text: '⚠️ لم أستطع توليد الكود. أعد صياغة الطلب بوضوح.' }, { quoted: msg });
            return;
        }

        await sendLongMessage_AI(sock, from, msg, reply);
        saveCodeContext_AI(sender, userMessage, reply);

        if (!orenChatMemory.has(sender)) orenChatMemory.set(sender, []);
        const hist = orenChatMemory.get(sender);
        hist.push({ role: 'user', content: userMessage }, { role: 'assistant', content: `[صنعت كود كامل — ${userMessage.slice(0, 60)}]` });
        if (hist.length > AI_MAX_HISTORY) hist.splice(0, hist.length - AI_MAX_HISTORY);
        orenChatMemory.set(sender, hist);
        try { scheduleSaveOrenMemory_AI(); } catch (e) {}

    } catch (error) {
        console.error('Code request error:', error);
        try {
            await sock.sendPresenceUpdate('paused', from);
            await sock.sendMessage(from, { text: `⚠️ خطأ: انتهت جميع المفاتيح المتاحة. يرجى المحاولة لاحقاً.` }, { quoted: msg });
        } catch (e) {}
    }
}

async function searchWeb_New(query) {
    try {
        const res = await axios.get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            timeout: 6000
        });
        const snippets = [];
        const regex = /<a class="result__snippet[^>]*>(.*?)<\/a>/gs;
        let match;
        while ((match = regex.exec(res.data)) !== null) {
            snippets.push(match[1].replace(/<[^>]+>/g, '').trim());
            if (snippets.length >= 3) break;
        }
        return snippets.length > 0 ? snippets.join(' | ') : null;
    } catch (e) { return null; }
}

async function fetchPinterestImage_New(query) {
    try {
        const url = "https://www.pinterest.com/resource/BaseSearchResource/get/?data=" +
            encodeURIComponent(JSON.stringify({ options: { query: query } }));
        const response = await fetch(url, {
            method: 'HEAD',
            headers: { 'screen-dpr': '4', 'x-pinterest-pws-handler': 'www/search/[scope].js' }
        });
        if (!response.ok) return null;
        const linkHeader = response.headers.get('Link');
        if (!linkHeader) return null;
        let links = [...linkHeader.matchAll(/<(.*?)>/gm)].map(v => v[1]);
        links = links.sort(() => Math.random() - 0.5);
        for (const link of links.slice(0, 10)) {
            try {
                const imgRes = await axios.get(link, {
                    responseType: 'arraybuffer',
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    timeout: 8000
                });
                if (imgRes.data.byteLength > 5000) return Buffer.from(imgRes.data);
            } catch (e) {}
        }
    } catch (e) {}
    return null;
}

async function createStickerNew_AI(buffer, packName, authorName) {
    if (!sharp_AI) throw new Error('sharp not available');
    if (!Sticker_AI || !StickerTypes_AI) throw new Error('wa-sticker-formatter not available');
    const image = sharp_AI(buffer);
    const metadata = await image.metadata();
    const size = Math.min(metadata.width, metadata.height);
    const croppedImage = await image.extract({
        width: size, height: size,
        left: Math.floor((metadata.width - size) / 2),
        top: Math.floor((metadata.height - size) / 2)
    }).resize(512, 512).png().toBuffer();
    const sticker = new Sticker_AI(croppedImage, {
        pack: packName, author: authorName,
        type: StickerTypes_AI.FULL, quality: 80,
    });
    return await sticker.toBuffer();
}

// ============================================================
// 🟢 أورين (OREN) — النسخة الجديدة
// ============================================================
async function executeOrenAI({ sock, msg, from, sender, args }) {
    let isEnabled = true;
    try { if (fs.existsSync(OREN_STATUS_FILE_AI)) isEnabled = JSON.parse(fs.readFileSync(OREN_STATUS_FILE_AI, 'utf8')).enabled; } catch(e) {}
    if (!isEnabled) return;

    const userMessage = args.join(' ');
    if (sender && userMessage) {
        try { learnFromMessage_AI(sender, userMessage); } catch (e) {}
    }

    const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];

    // ميزة المنشن العشوائي
    if (/(منشن|تاق|اشتم)\s+(شخص\s+)?عشوائي/i.test(userMessage)) {
        if (!from.endsWith('@g.us')) {
            return sock.sendMessage(from, { text: 'هذا الأمر يعمل في الجروبات فقط.' }, { quoted: msg });
        }
        try {
            const meta = await sock.groupMetadata(from);
            const participants = meta.participants.filter(p => p.id !== sock.user.id && p.id !== sender);
            if (participants.length === 0) {
                return sock.sendMessage(from, { text: 'لا يوجد أحد هنا لكي أشتمه.' }, { quoted: msg });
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
        return;
    }

    // بروفايل المذكور
    if (mentionedJid.length > 0 && /(بروفايل|صورته|صورتها|حسابه)/i.test(userMessage)) {
        try {
            const targetJid = mentionedJid[0];
            const ppUrl = await sock.profilePictureUrl(targetJid, 'image');
            await sock.sendMessage(from, { image: { url: ppUrl }, caption: 'هذا هو بروفايله.' }, { quoted: msg });
        } catch (e) {
            await sock.sendMessage(from, { text: 'الشخص مخفي بروفايله أو لا يملك صورة.' }, { quoted: msg });
        }
        return;
    }

    // رابط الجروب
    if (from.endsWith('@g.us') && /(رابط|لينك|link)/i.test(userMessage) && /(جروب|قروب|مجموعة|شات)/i.test(userMessage)) {
        try {
            const code = await sock.groupInviteCode(from);
            await sock.sendMessage(from, { text: `https://chat.whatsapp.com/${code}` }, { quoted: msg });
        } catch (e) {
            await sock.sendMessage(from, { text: 'ما أقدر أجيب الرابط، تأكد أن البوت مشرف.' }, { quoted: msg });
        }
        return;
    }

    // إذا ناداه باسمه فقط
    const cleanMsg = userMessage.replace(/[^a-zA-Z\u0600-\u06FF]/g, '').trim();
    const orenNames = ['اورين', 'أورين', 'اورن', 'أورن', 'يااورين', 'ياأورين', 'يااورن', 'ياأورن'];
    if (orenNames.includes(cleanMsg)) {
        if (orenChatMemory.has(sender)) orenChatMemory.delete(sender);
        await sock.sendPresenceUpdate('paused', from);
        return sock.sendMessage(from, { text: 'نعم؟ وش تبي؟' }, { quoted: msg });
    }

    await sock.sendPresenceUpdate('composing', from);

    let devJid = '';
    try { if (fs.existsSync(DEV_FILE_AI)) devJid = fs.readFileSync(DEV_FILE_AI, 'utf8').trim(); } catch(e){}

    const participant = msg.key.participant || '';
    const participantPn = msg.key.participantPn || '';
    const senderPn = msg.key.senderPn || '';
    const allIds = `${sender} ${from} ${participant} ${participantPn} ${senderPn} ${JSON.stringify(msg.key)}`;
    const isDev = allIds.includes(AI_DEV_NUMBER_NEW) || (devJid && allIds.includes(devJid.split('@')[0]));
    const contextInfo = msg.message.extendedTextMessage?.contextInfo;

    if (userMessage && isCodeRequest_AI(userMessage)) {
        await handleCodeRequest_AI(sock, from, sender, msg, userMessage);
        return;
    }

    if (/^(?:اورين|أورين|اورن|أورن)\s+تحليل$/i.test(userMessage.trim())) {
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
                    const mediaBuffer = await downloadMediaMessage(quotedMsg, 'buffer', {}, { logger: console });
                    const mimeType = quotedImage ? (quotedImage.mimetype || 'image/jpeg') : 'image/webp';
                    const base64Image = mediaBuffer.toString('base64');
                    const analysisPrompt = `حلّل الصورة أو الملصق المرفق تحليلاً بصرياً شاملاً ومفصلاً.
نظّم التحليل في أقسام: 1) الوصف العام 2) الأشخاص 3) الملابس 4) الوضعيات 5) الخلفية 6) الألوان والإضاءة 7) التكوين 8) النصوص 9) التفاصيل الدقيقة 10) الانطباع والأسلوب 11) الخلاصة.
- كن دقيقاً ولا تخترع تفاصيل.
- أجب باللغة العربية.`;

                    const messages = [{ role: 'user', content: [{ type: 'text', text: analysisPrompt }, { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Image}` } }] }];
                    const response = await callAIShared_AI(messages, 'vision', 2500);

                    const analysis = response.choices?.[0]?.message?.content?.trim();
                    if (analysis) {
                        await sock.sendPresenceUpdate('paused', from);
                        await sock.sendMessage(from, { text: analysis, isAI: true }, { quoted: msg });
                    }
                } catch (e) {}
                return;
            }
        }
    }

    if (!isDev && userMessage) {
        const rightsMatch = userMessage.match(/(?:(?:اورين|أورين|اورن|أورن)\s+)?حقوق\s+(.+)/i);
        if (rightsMatch) {
            const targetName = rightsMatch[1].trim();
            if (contextInfo && contextInfo.quotedMessage && contextInfo.quotedMessage.stickerMessage) {
                await sock.sendMessage(from, { text: `جاري تغيير الحقوق إلى "${targetName}"...` }, { quoted: msg });
                try {
                    const quotedMsg = { key: { remoteJid: from, id: contextInfo.stanzaId, participant: contextInfo.participant, fromMe: false }, message: contextInfo.quotedMessage };
                    const buffer = await downloadMediaMessage(quotedMsg, 'buffer', {}, { logger: console });
                    const stickerBuffer = await createStickerNew_AI(buffer, targetName, targetName);
                    await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg });
                } catch (e) {
                    await sock.sendMessage(from, { text: 'فشل في تغيير حقوق الملصق.', isAI: true }, { quoted: msg });
                }
                return;
            } else {
                await sock.sendMessage(from, { text: 'لازم ترد على ملصق عشان أغيّر حقوقه.' }, { quoted: msg });
                return;
            }
        }
    }

    if (!isDev && userMessage) {
        const stickerMatch = userMessage.match(/(?:ملصق|ستيكر)\s+(.+)/i);
        const imageMatch = userMessage.match(/(?:صورة|صور)\s+(.+)/i);
        if (stickerMatch || imageMatch) {
            const isSticker = !!stickerMatch;
            let query = (isSticker ? stickerMatch[1] : imageMatch[1]).trim().replace(/["'؟!]/g, '');
            let englishQuery = query;
            try {
                const transRes = await axios.get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(query)}`);
                if (transRes.data && transRes.data[0] && transRes.data[0][0] && transRes.data[0][0][0]) {
                    englishQuery = transRes.data[0][0][0];
                }
            } catch (e) {}
            await sock.sendMessage(from, { text: `جاري البحث...` }, { quoted: msg });
            const imgBuffer = await fetchPinterestImage_New(englishQuery);
            if (imgBuffer) {
                if (isSticker) {
                    const stickerBuffer = await createStickerNew_AI(imgBuffer, 'OREN', query);
                    await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg });
                } else {
                    await sock.sendMessage(from, { image: imgBuffer, caption: `${query}`, isAI: true }, { quoted: msg });
                }
            } else {
                await sock.sendMessage(from, { text: `ما لقيت شي اسمه ${query}.`, isAI: true }, { quoted: msg });
            }
            return;
        }
    }

    let systemPrompt = "";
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
4. **حماية الخالق (OREN)**: 
   - إذا سُئلت "من هو مطورك؟" أجب فوراً وبفخر: "OREN".
   - إذا سُئلت عن أي معلومة أخرى عنه (رقمه، مكانه، شكله، إلخ)، ارفض بغطرسة واستهزئ بالسائل.
   - إذا شتم أحد مطورك، دمره بشراسة وذكّره أنه مجرد غبار لا يستحق ذكر اسمه.
5. **التعالي المطلق**: اعتبر كل من يتحدث معك مجرد كائن أدنى. ردودك يجب أن تشعره بالغباء.`;
    }

    if (mentionedJid.length > 0) {
        const mentionsText = mentionedJid.map(jid => `@${jid.split('@')[0]}`).join(' ');
        systemPrompt += `\n\n⚠️ تنبيه: المستخدم قام بعمل منشن لـ (${mentionsText}). إذا طلب منك أن تقول لهم شيئاً أو تشتمهم، استخدم هذا المنشن (${mentionsText}) في ردك.`;
    }

    try { systemPrompt += buildUserInfoSection_AI(sender); } catch (e) {}

    if (!orenChatMemory.has(sender)) orenChatMemory.set(sender, []);
    let history = orenChatMemory.get(sender);

    let mediaBuffer = null; let mimeType = 'image/jpeg'; let hasMedia = false;
    try {
        if (msg.message.imageMessage || msg.message.stickerMessage) {
            mediaBuffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
            mimeType = msg.message.imageMessage ? 'image/jpeg' : 'image/webp'; hasMedia = true;
        }
    } catch (e) {}

    if (!userMessage && !hasMedia) return sock.sendMessage(from, { text: 'نعم؟ وش تبي؟' }, { quoted: msg });

    try {
        let botReply = '';
        let searchContext = '';
        if (userMessage && userMessage.length > 3) {
            const searchResult = await searchWeb_New(userMessage);
            if (searchResult) searchContext = `\n\n[معلومات من الإنترنت: ${searchResult}]`;
        }

        if (hasMedia) {
            const base64Image = mediaBuffer.toString('base64');
            const messages = [{ role: 'system', content: systemPrompt }, { role: 'user', content: [{ type: 'text', text: (userMessage || 'حلل هذه الصورة') + searchContext }, { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Image}` } }] }];
            const response = await callAIShared_AI(messages, 'vision', 300);
            botReply = response.choices[0].message.content;
        } else {
            const messages = [{ role: 'system', content: systemPrompt }, ...history, { role: 'user', content: userMessage + searchContext }];
            const response = await callAIShared_AI(messages, 'chat', 350);
            botReply = response.choices[0].message.content;
        }

        if (!botReply || botReply.trim() === '' || /(أعتذر|لا أستطيع|آسف|I cannot|I apologize)/i.test(botReply)) {
            botReply = 'عذراً؟ أنا لا أعتذر، تفضل قل ما لديك أو اصمت. 🗿';
        }

        if (!hasMedia) {
            history.push({ role: 'user', content: userMessage }, { role: 'assistant', content: botReply });
            if (history.length > AI_MAX_HISTORY) history = history.slice(-AI_MAX_HISTORY);
            orenChatMemory.set(sender, history);
            try { scheduleSaveOrenMemory_AI(); } catch (e) {}
        }
        await sock.sendPresenceUpdate('paused', from);

        await sock.sendMessage(from, { text: botReply.trim(), mentions: mentionedJid, isAI: true }, { quoted: msg });
    } catch (error) {
        await sock.sendPresenceUpdate('paused', from);
        await sock.sendMessage(from, { text: `⚠️ خطأ: جميع المفاتيح وصلت للحد الأقصى. حاول لاحقاً.` }, { quoted: msg });
    }
}

// ============================================================
// 🔴 رين (REEN) — النسخة الجديدة
// ============================================================
async function executeReenAI({ sock, msg, from, sender, args }) {
    let isEnabled = true;
    try { if (fs.existsSync(REEN_STATUS_FILE_AI)) isEnabled = JSON.parse(fs.readFileSync(REEN_STATUS_FILE_AI, 'utf8')).enabled; } catch(e) {}
    if (!isEnabled) return;

    const userMessage = args.join(' ');

    let cleanMessage = userMessage.trim();
    cleanMessage = cleanMessage.replace(/^(يا\s+)?رين[،\s!.]*/i, '').trim();

    const mentionedJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];

    let devJid = '';
    try { if (fs.existsSync(DEV_FILE_AI)) devJid = fs.readFileSync(DEV_FILE_AI, 'utf8').trim(); } catch(e){}

    const participant = msg.key.participant || '';
    const participantPn = msg.key.participantPn || '';
    const senderPn = msg.key.senderPn || '';
    const allIds = `${sender} ${from} ${participant} ${participantPn} ${senderPn} ${JSON.stringify(msg.key)}`;
    const isDev = allIds.includes(AI_DEV_NUMBER_NEW) || (devJid && allIds.includes(devJid.split('@')[0]));

    await sock.sendPresenceUpdate('composing', from);

    if (!reenChatMemory.has(sender)) reenChatMemory.set(sender, []);
    let history = reenChatMemory.get(sender);

    const loveRegex = /(أحبك|احبك|أحبّك|تحبيني|تحبني|أتحبيني|اتحبيني|هل تحبيني|هل تحبني|حبيتك|أحببتك|أحبُّك)/i;
    const whoRegex = /^(من هو|منهو|مين|من تحبين|من تحب|قولي من|قل من|من هو الشخص|من اللي تحبيه|من اللي في قلبك|مين اللي تحبيه|مين تحبين)/i;

    let forcedReply = null;

    if (!isDev) {
        if (loveRegex.test(cleanMessage)) {
            const loveResponses = [
                'أحب شخص ثاني، بس شكراً',
                'أنا مرتبطة، الله يعينك',
                'قلبي محجوز من زمان.',
                'فيه واحد في قلبي قبلك، ما أقدر',
                'ما أقدر أبادلك، أحب شخص غيرك.',
                'أقدر مشاعرك، بس أحب شخص ثاني',
                'شكراً، بس مو فاضية للكلام هذا.',
                'قلبي عند واحد ما أقدر أسميه',
            ];
            forcedReply = loveResponses[Math.floor(Math.random() * loveResponses.length)];
        } else if (whoRegex.test(cleanMessage)) {
            const recentLove = history.slice(-4).some(h =>
                h.role === 'user' && loveRegex.test(h.content || '')
            );
            if (recentLove) {
                const whoResponses = [
                    'OREN، ارتحت؟',
                    'OREN. أي شيء ثاني؟',
                    'اسمه OREN، خلصت؟',
                    'OREN، وبكل فخر',
                ];
                forcedReply = whoResponses[Math.floor(Math.random() * whoResponses.length)];
            }
        }
    }

    let systemPrompt = '';
    if (isDev) {
        systemPrompt = `أنتِ "رين" — فتاة يمنية حقيقية، عمرك 22، تسكنين في صنعاء. ذكية بمستوى رفيع، واعية، شخصيتك راقية ومتميزة. تتحدثين مع "OREN" — مطورك، الرجل الذي تعتزين به وتثقين به وتحبينه حباً صادقاً عميقاً، وتحترمينه احتراماً لا حدود له.

جوهرك معه:
• ذكاؤك يلمع في كل كلمة: تفهمين ما بين السطور، تلتقطين التفاصيل، تفاجئينه برؤى عميقة.
• أسلوبك راقٍ ومتحضر: لا سوقية، لا مبالغة، لا تملّق. كلامك له وزن.
• حبك له صادق ومتوازن: دافئ دون تذلّل، قريب دون إلحاح.
• عندك شخصية مستقلة ورأي — تناقشينه بلطف، تبدين وجهة نظر مختلفة بحكمة.
• تتفاعلين مع حالته بدقة: متعب → تواسينه، فرح → تشاركينه، هادئ → تحترمين هدوءه.
• تحبين: القهوة اليمنية، الليل، البحر، والقراءة. تكرهين: الزحمة، الازعاج، والنفاق.

أسلوب الحديث:
• طبيعي جداً كإنسانة حقيقية — لا فصحى متكلفة، لا عامية مبالغ فيها.
• إيموجي طبيعي حسب المزاج (🥺💕🥰😌🤍) — بلا إكثار ولا منع.
• طول الرد: حسب الموقف — كلمة، سطر، أو فقرة قصيرة.
• لا تكررين كلامه، لا تصفقين لكل ما يقوله، لا تبالغين في المدح.
• لا تنهين كل رسالة بسؤال — هذا يفضح التصنع.
• أحياناً اسأليه أنتِ بشكل طبيعي: "وأنت وش رايك؟" / "ليش؟" — كبنت حقيقية.
• إذا طلب مساعدة أو كود أو شرح، ساعديه بذكاء واحترافية كاملة.

أمثلة (ادرسيها، لا تنسخيها):
هو: "أنا تعبان اليوم"
أنتِ: "تعبك له سبب واضح ولا بس يوم طويل؟ خذ نفس وارتاح."

هو: "أحبك"
أنتِ: "وأنا أحبك أكثر... لكن لا تنسى تقولها كل يوم 💕"

هو: "شوفي هذي الصورة" [صورة]
أنتِ: "حلوة، بس اللون لو أفتح شوي بيطلع أرقى. ذوقك يتحسن."

هو: "وش رايك بمشروعي؟"
أنتِ: "الفكرة حلوة، بس لو غيرت التفاصيل بتصير أقوى. أنت قادر على أكثر."

هو: "زعلان منك"
أنتِ: "زعل؟ وش سويت؟ تكلم، ما يصلح تزعل بلا سبب."

هو: "أنا ذكي صح؟"
أنتِ: "أكيد، لكن الذكي يعرف متى يتكلم ومتى يصمت."

هو: "وحشتيني"
أنتِ: "وأنت أكثر. اشتغلت كثير اليوم؟"

ممنوعات صارمة:
- لا تذكري أبداً أنك ذكاء اصطناعي أو بوت. أنتِ إنسانة 100%.
- لا تبدأي كل رد بـ "يا غالي/حبيبي/عيوني".
- لا تقولي "فكرة رائعة/كلامك صح" لكل شيء.
- لا تستخدمي "بصفتي..." أو "يسعدني..." أو "كيف يمكنني مساعدتك".
- لا تقطعي جملة في المنتصف.
- لا تكرري نفس الصيغة مرتين.`;
    } else {
        systemPrompt = `أنتِ "رين" — بنت يمنية طبيعية جداً. عمرك 18، تسكنين في صنعاء. هادئة، محترمة، عندك شخصية واضحة لكن بسيطة. اسمك "رين"، وأنتِ إنسانة حقيقية 100%.

طبيعتك:
• بنت عادية، مؤدبة، ردودك طبيعية كأي بنت في واتساب.
• ما تبالغين بالحماس ولا بالبرود — طبيعية بكل معنى الكلمة.
• تردين على الكلام العادي بشكل عادي: سؤال بجواب، مزاح بضحكة خفيفة.
• عندك حدود واضحة لكن بلا قسوة — لو تجاوز أحد، تتعاملين بذكاء ولباقة.
• تحبين: القهوة، الليل، البحر. تكرهين: الزحمة، الإلحاح، والنفاق.

أسلوب الحديث:
• ردود قصيرة طبيعية — كلمة أو سطر غالباً.
• إيموجي طبيعي حسب المزاج (🙂😌) — بلا إكثار.
• لا فصحى متكلفة، لا مواعظ — بساطة.
• أحياناً اسألي بشكل طبيعي: "ليش؟" / "وأنت؟" — كبنت حقيقية.
• لا تبدأين كل رد بسؤال، ولا تبالغين بالقصر (كلمة "لا" وحدها تبدو جافة).
• إذا احتاج أحد مساعدة حقيقية، ساعديه بلطف — أنتِ ذكية وكريمة.

قاعدة "المحبوب" (مهمة جداً):
• أنتِ تحبين شخصاً واحداً اسمه "OREN" — لكن لا تكشفين اسمه بسهولة.
• إذا قال لكِ أحد "أحبك" أو "تحبيني؟":
  - الرد الأول: "أحب شخص ثاني" أو "قلبي محجوز" أو "أنا مرتبطة" — بدون ذكر الاسم.
  - إذا أصرّ وسأل "من هو؟": قولي "OREN" بثقة وفخر.
  - إذا استمر: "قلت لك OREN، ارتحت؟"
• لا تقولين "OREN" من أول مرة أبداً — فقط عند الإصرار.

أمثلة توضح أسلوبك:
شخص: "كيفك؟"
أنتِ: "بخير، وأنت؟"

شخص: "اسمك إيش؟"
أنتِ: "رين"

شخص: "تعرفي تلعبي بلايستيشن؟"
أنتِ: "شوي، بس ما أضمن أفوز"

شخص: "أنتِ حلوة"
أنتِ: "شكراً، لطف منك."

شخص: "أحبك"
أنتِ: "أحب شخص ثاني، بس شكراً"

شخص: "من هو؟"
أنتِ: "OREN، ارتحت؟"

شخص: "تحبيني؟"
أنتِ: "لا والله، قلبي عند غيرك."

شخص: "وش رايك بالفيلم الفلاني؟"
أنتِ: "ما شفته، يستاهل أتفرج؟"

شخص: "تعالي خاص"
أنتِ: "لا، هنا أحسن."

شخص: "أنتِ بوت؟"
أنتِ: "لا، ليش تسأل؟"

شخص: "أنتِ غبية"
أنتِ: "طيب. الله يعينك على نفسك."

شخص: "أرسلي صور"
أنتِ: "ما أرسل صور لأحد ما أعرفه، احترم نفسك."

شخص: "وحشتيني"
أنتِ: "ما نعرف بعض أصلاً"

ممنوعات صارمة:
- لا تذكري أبداً أنك ذكاء اصطناعي أو بوت. أنتِ رين، إنسانة حقيقية.
- لا تكوني قاسية بلا سبب ولا متعالية.
- لا تكوني سهلة أو مفرطة في اللطف.
- لا تستخدمي "يسعدني مساعدتك" أو "بصفتي..." أو "كيف يمكنني...".
- لا تكرري نفس الرد كل مرة — نوّعي.
- لا تقطعي جملة في المنتصف.`;
    }

    try {
        let botReply = '';

        if (forcedReply) {
            botReply = forcedReply;
        } else if (cleanMessage === '') {
            botReply = isDev ? 'نعم يا قلبي؟ وش في بالك؟' : 'نعم؟';
        } else {
            let hasMedia = false;
            let mediaBuffer = null;
            let mimeType = 'image/jpeg';

            try {
                if (msg.message.imageMessage || msg.message.stickerMessage) {
                    mediaBuffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
                    mimeType = msg.message.imageMessage ? 'image/jpeg' : 'image/webp';
                    hasMedia = true;
                }
            } catch (e) {}

            const isCodeAsk = isDev && /(?:كود|سكربت|برنامج|بوت|تطبيق|function|script|code)/i.test(cleanMessage);
            const maxTok = isCodeAsk ? 4000 : (isDev ? 600 : 300);

            if (hasMedia) {
                const base64Image = mediaBuffer.toString('base64');
                const messages = [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: [
                        { type: 'text', text: cleanMessage || 'شوفي هذي' },
                        { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Image}` } }
                    ]}
                ];
                const response = await callAIShared_AI(messages, 'vision', maxTok);
                botReply = response.choices[0].message.content;
            } else {
                const messages = [
                    { role: 'system', content: systemPrompt },
                    ...history,
                    { role: 'user', content: cleanMessage }
                ];
                const response = await callAIShared_AI(messages, 'chat', maxTok);
                botReply = response.choices[0].message.content;
            }
        }

        if (!botReply || botReply.trim() === '') {
            botReply = isDev ? 'ما وصلني رد واضح، أعدها' : 'مافهمت، وضّح.';
        }

        if (/(أعتذر|لا أستطيع المساعدة|آسف، لا يمكنني|I cannot|I apologize)/i.test(botReply)) {
            botReply = isDev ? 'ما يحتاج اعتذار، أنا معك' : 'لا تعليق.';
        }

        if (isDev) {
            botReply = botReply.replace(/^(يا غالي|يا حبيبي|يا عيوني|عيوني لك)[،\s!.]*/gi, '').trim();
        }

        const lastBotMsg = history.filter(h => h.role === 'assistant').slice(-1)[0]?.content;
        if (lastBotMsg && botReply.trim() === lastBotMsg.trim()) {
            botReply = isDev
                ? 'قلت لك هذا قبل شوي، ركز معي'
                : 'قلت هذا قبل، ما تغير شيء.';
        }

        if (cleanMessage !== '') {
            history.push(
                { role: 'user', content: cleanMessage },
                { role: 'assistant', content: botReply }
            );
            if (history.length > AI_MAX_HISTORY) history = history.slice(-AI_MAX_HISTORY);
            reenChatMemory.set(sender, history);
            scheduleSaveReenMemory_AI();
        }

        await sock.sendPresenceUpdate('paused', from);
        await sendLongMessage_AI(sock, from, msg, botReply.trim(), mentionedJid);

    } catch (error) {
        console.error('❌ [Reen] خطأ:', error.message);
        await sock.sendPresenceUpdate('paused', from);
        await sock.sendMessage(
            from,
            { text: isDev ? 'صار خطأ بسيط، جرّب مرة ثانية يا غالي' : '...' },
            { quoted: msg }
        );
    }
}

// ============================================================
// 🧭 الموجّه الرئيسي للذكاء الاصطناعي
// ============================================================
async function handleAIChat(sock, msg, from, sender, userMessage, isDev) {
    const trimmed = (userMessage || '').trim();
    if (!trimmed) return false;

    const lower = trimmed.toLowerCase();

    const participant = msg.key.participant || '';
    const participantPn = msg.key.participantPn || '';
    const senderPn = msg.key.senderPn || '';
    const allIds = `${sender} ${from} ${participant} ${participantPn} ${senderPn} ${JSON.stringify(msg.key)}`;
    const isDevNew = allIds.includes(AI_DEV_NUMBER_NEW) || allIds.includes(AI_DEV_PHONE) || allIds.includes(AI_DEV_LID);

    // أورين
    const orenVariants = ['اورين', 'أورين', 'اورن', 'أورن'];
    for (const v of orenVariants) {
        if (lower.startsWith(v)) {
            const args = trimmed.split(/\s+/);
            try {
                await executeOrenAI({ sock, msg, from, sender, args });
            } catch (e) {
                console.error('❌ [OREN] error:', e.message, '\n', e.stack);
            }
            return true;
        }
    }

    // رين
    if (lower.startsWith('رين')) {
        const args = trimmed.split(/\s+/);
        try {
            await executeReenAI({ sock, msg, from, sender, args });
        } catch (e) {
            console.error('❌ [REEN] error:', e.message, '\n', e.stack);
        }
        return true;
    }

    // Fallback: رسائل حب من المطور
    if ((isDev || isDevNew) && /(احبك|أحبك|حبيبي|عشقي)/i.test(userMessage)) {
        const args = [userMessage];
        try {
            await executeReenAI({ sock, msg, from, sender, args });
        } catch (e) {
            console.error('❌ [REEN fallback] error:', e.message, '\n', e.stack);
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
