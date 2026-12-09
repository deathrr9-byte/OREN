'use strict';

const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');

process.on('uncaughtException', (err) => {
    console.error('⚠️ خطأ غير معالج (تم منع الانهيار):', err.message);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('⚠️ وعد مرفوض غير معالج:', reason);
});

// 1. إعداد السيرفر وفتح المنفذ فوراً
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;
const WEBHOOK_URL = process.env.RENDER_EXTERNAL_URL || process.env.WEBHOOK_URL;

app.get('/health', (req, res) => res.status(200).send('OK'));

const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`✅ Port ${PORT} is open and listening for Render.`);
});

// 2. استدعاء المكتبات
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    Browsers,
    fetchLatestWaWebVersion,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const { Telegraf, Markup } = require('telegraf');
const P = require('pino');
const fs = require('fs');
const path = require('path');
const NodeCache = require('node-cache');

const msgRetryCounterCache = new NodeCache();

// 3. التوكن
const TG_TOKEN = '9005980385:AAH1iIEf4M8uiUX7MsQxmsEUQZXsKhFr_Yw';
const bot = new Telegraf(TG_TOKEN);

const SESSIONS_DIR = path.join(__dirname, 'sessions');
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

// الحد الأقصى للأرقام (3 أرقام كحد أقصى)
const MAX_SESSIONS = 3;

const activeSockets = {};
const activeIntervals = {};
const userStates = {};
const startingSessions = {};
const logoutSessions = new Set(); 
const notifiedSessions = new Set(); 

function cleanNumber(id) {
    return !id ? '' : id.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

// ==========================================
// إعدادات تيليجرام والأزرار
// ==========================================
const mainMenuText = `👋 *Welcome to Bot*\n\nمرحباً بك! استخدم الأزرار أدناه لإدارة جلسات واتساب الخاصة بك.\n\n📌 *ملاحظة:* يمكنك ربط حتى 3 أرقام في نفس الوقت.`;

function getMainMenuKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback('🔗 Link WhatsApp Account 🔗', 'btn_link')],
        [Markup.button.callback('📊 Bot Status', 'btn_status'), Markup.button.callback('💡 Help', 'btn_help')],
        [Markup.button.callback('➕ New Session', 'btn_new'), Markup.button.callback('🗑️ Disconnect Session', 'btn_disconnect')]
    ]);
}

bot.start((ctx) => {
    ctx.reply(mainMenuText, { parse_mode: 'Markdown', ...getMainMenuKeyboard() }).catch(() => {});
});

bot.action('btn_link', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (e) {}
    if (Object.keys(activeSockets).length >= MAX_SESSIONS) {
        return ctx.reply(`❌ عذراً، البوت وصل للحد الأقصى (${MAX_SESSIONS} أرقام). قم بفصل جلسة أولاً.`);
    }
    userStates[ctx.from.id] = { step: 'WAITING_PHONE' };
    ctx.reply('📱 أرسل رقم الهاتف مع رمز الدولة (مثال: 967714267077):').catch(() => {});
});

bot.action('btn_new', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (e) {}
    if (Object.keys(activeSockets).length >= MAX_SESSIONS) {
        return ctx.reply(`❌ عذراً، البوت وصل للحد الأقصى (${MAX_SESSIONS} أرقام). قم بفصل جلسة أولاً.`);
    }
    userStates[ctx.from.id] = { step: 'WAITING_PHONE' };
    ctx.reply('📱 أرسل رقم الهاتف الجديد مع رمز الدولة (مثال: 967714267077):').catch(() => {});
});

bot.action('btn_status', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (e) {}
    const activeCount = Object.keys(activeSockets).length;
    let text = `📊 *حالة الجلسات*\n\n`;
    if (activeCount === 0) {
        text += `لا توجد جلسات مرتبطة حالياً.`;
    } else {
        for (const phone of Object.keys(activeSockets)) {
            text += `✅ +${phone} (متصل)\n`;
        }
    }
    text += `\n📈 *الإجمالي:* ${activeCount} / ${MAX_SESSIONS}`;
    ctx.reply(text, { parse_mode: 'Markdown' }).catch(() => {});
});

bot.action('btn_help', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (e) {}
    ctx.reply('💡 *طريقة الاستخدام:*\n\n1. اربط حساب واتساب عبر زر New Session.\n2. من داخل أي دردشة في الواتساب، أرسل:\n`.بدأ رسالتك` ليبدأ الإرسال كل ثانيتين.\n3. أرسل `.وقف` لإيقاف الإرسال.', { parse_mode: 'Markdown' }).catch(() => {});
});

bot.action('btn_disconnect', async (ctx) => {
    try { await ctx.answerCbQuery(); } catch (e) {}
    
    for (const phone of Object.keys(activeSockets)) {
        logoutSessions.add(phone);
    }

    for (const [phone, sock] of Object.entries(activeSockets)) {
        try { await sock.logout(); } catch (e) {}
        try { fs.rmSync(path.join(SESSIONS_DIR, `session_${phone}`), { recursive: true, force: true }); } catch (e) {}
        
        for (const key in activeIntervals) {
            if (key.startsWith(`${phone}_`)) {
                clearInterval(activeIntervals[key]);
                delete activeIntervals[key];
            }
        }
        delete activeSockets[phone];
        delete startingSessions[phone];
        notifiedSessions.delete(phone);
    }
    ctx.reply('🗑️ تم قطع اتصال جميع الجلسات وإيقاف الإرسال.').catch(() => {});
});

bot.on('text', async (ctx) => {
    const userId = ctx.from.id;
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return;

    const state = userStates[userId];
    if (state && state.step === 'WAITING_PHONE') {
        const phone = cleanNumber(text);
        if (phone.length < 9 || phone.length > 15) {
            return ctx.reply('❌ رقم غير صالح. يرجى إرسال الرقم مع رمز الدولة بدون علامة +.').catch(() => {});
        }

        if (Object.keys(activeSockets).length >= MAX_SESSIONS && !activeSockets[phone]) {
            return ctx.reply(`❌ عذراً، البوت وصل للحد الأقصى (${MAX_SESSIONS} أرقام).`).catch(() => {});
        }

        userStates[userId] = { step: 'NONE' };
        logoutSessions.delete(phone); 
        notifiedSessions.delete(phone);
        
        ctx.reply(`⏳ جاري إنشاء جلسة للرقم +${phone}...`).catch(() => {});
        startUserWhatsAppSession(phone, userId);
    }
});

bot.catch((err) => {
    if (err.response && err.response.error_code === 429) {
        console.warn(`⚠️ [Telegram] Too Many Requests.`);
    } else {
        console.error('❌ Telegram bot error:', err?.message || err);
    }
});

// ==========================================
// إعدادات واتساب (Baileys) - معزولة تماماً
// ==========================================
async function startUserWhatsAppSession(targetPhone, tgUserId = null) {
    if (startingSessions[targetPhone] || logoutSessions.has(targetPhone)) return;
    
    if (Object.keys(activeSockets).length >= MAX_SESSIONS && !activeSockets[targetPhone]) {
        if (tgUserId) bot.telegram.sendMessage(tgUserId, `❌ عذراً، وصلت للحد الأقصى (${MAX_SESSIONS} أرقام).`).catch(() => {});
        return;
    }

    startingSessions[targetPhone] = true;

    try {
        const sessionPath = path.join(SESSIONS_DIR, `session_${targetPhone}`);
        
        // مسح الجلسة القديمة إذا كان طلب ربط جديد لضمان ربط نظيف
        if (tgUserId) {
            if (fs.existsSync(sessionPath)) {
                try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
            }
        }

        if (activeSockets[targetPhone]) {
            try { activeSockets[targetPhone].end(); } catch (e) {}
            delete activeSockets[targetPhone];
        }

        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

        let version;
        try {
            const latest = await fetchLatestWaWebVersion();
            version = latest.version;
        } catch (e) {}

        const sockConfig = {
            auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' })) },
            logger: P({ level: 'silent' }),
            printQRInTerminal: false,
            browser: Browsers.ubuntu('Chrome'),
            syncFullHistory: false,
            markOnlineOnConnect: false,
            msgRetryCounterCache: msgRetryCounterCache,
            getMessage: async () => ({ conversation: '' })
        };
        if (version) sockConfig.version = version;

        const sock = makeWASocket(sockConfig);
        activeSockets[targetPhone] = sock;
        sock.ev.on('creds.update', saveCreds);

        // طلب كود الربط
        if (!sock.authState.creds.registered && tgUserId) {
            setTimeout(async () => {
                try {
                    if (sock.authState.creds.registered || logoutSessions.has(targetPhone)) return;
                    let code = await sock.requestPairingCode(targetPhone);
                    code = code?.match(/.{1,4}/g)?.join('-') || code;
                    
                    await bot.telegram.sendMessage(
                        tgUserId, 
                        `🔑 *كود الربط للرقم +${targetPhone}:*\n\n📌 \`${code}\`\n\n1️⃣ افتح واتساب -> الأجهزة المرتبطة.\n2️⃣ ربط جهاز -> الربط برقم الهاتف.\n3️⃣ أدخل هذا الكود.`, 
                        { parse_mode: 'Markdown' }
                    ).catch((e) => console.error("خطأ إرسال الكود:", e.message));
                } catch (err) {
                    console.error('Pairing error:', err.message);
                    delete startingSessions[targetPhone];
                }
            }, 3000);
        }

        sock.ev.on('connection.update', async (update) => {
            // 🛑 حماية هامة جداً: تجاهل أي أحداث من جلسات قديمة ميتة
            if (activeSockets[targetPhone] !== sock) return;

            const { connection, lastDisconnect } = update;
            
            if (connection === 'open') {
                delete startingSessions[targetPhone];
                
                // إرسال رسالة النجاح مرة واحدة فقط عند الربط الفعلي
                if (tgUserId && !notifiedSessions.has(targetPhone)) {
                    notifiedSessions.add(targetPhone);
                    await bot.telegram.sendMessage(tgUserId, `✅ *تم ربط الواتساب بنجاح للرقم +${targetPhone}!*`, { parse_mode: 'Markdown' }).catch(() => {});
                }
            }

            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                delete activeSockets[targetPhone];
                delete startingSessions[targetPhone];

                // مسح المؤقتات الخاصة بهذا الرقم فقط
                for (const key in activeIntervals) {
                    if (key.startsWith(`${targetPhone}_`)) {
                        clearInterval(activeIntervals[key]);
                        delete activeIntervals[key];
                    }
                }
                
                if (statusCode !== DisconnectReason.loggedOut && !logoutSessions.has(targetPhone)) {
                    // إذا لم يتم إدخال الكود بعد، لا تحاول الاتصال مجدداً
                    if (!sock.authState.creds.registered) {
                        notifiedSessions.delete(targetPhone);
                        if (tgUserId) bot.telegram.sendMessage(tgUserId, `❌ فشل الربط للرقم +${targetPhone} (انتهت المهلة أو تم الإلغاء).`).catch(() => {});
                        try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
                        return;
                    }

                    // إعادة اتصال صامتة (بدون رسائل تيليجرام) للأرقام المسجلة
                    setTimeout(() => {
                        if (!activeSockets[targetPhone] && !logoutSessions.has(targetPhone)) {
                            startUserWhatsAppSession(targetPhone, null); // نمرر null لمنع رسائل النجاح المتكررة
                        }
                    }, 5000);
                } else {
                    try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
                }
            }
        });

        // استقبال أوامر الواتساب
        sock.ev.on('messages.upsert', async (m) => {
            if (m.type !== 'notify') return;
            for (const msg of m.messages) {
                if (!msg.message) continue;
                const remoteJid = msg.key.remoteJid;
                const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
                
                if (!text) continue;

                const intervalKey = `${targetPhone}_${remoteJid}`;

                if (text.startsWith('.بدأ')) {
                    const messageToSend = text.replace('.بدأ', '').trim();
                    if (!messageToSend) {
                        return sock.sendMessage(remoteJid, { text: '❌ يرجى كتابة رسالة بعد الأمر.' }, { quoted: msg }).catch(() => {});
                    }

                    if (activeIntervals[intervalKey]) {
                        clearInterval(activeIntervals[intervalKey]);
                    }

                    sock.sendMessage(remoteJid, { text: '✅ بدأ الإرسال كل ثانيتين...' }, { quoted: msg }).catch(() => {});

                    activeIntervals[intervalKey] = setInterval(async () => {
                        // التحقق من أن الجلسة لا تزال نشطة قبل الإرسال
                        if (activeSockets[targetPhone] !== sock || logoutSessions.has(targetPhone)) {
                            clearInterval(activeIntervals[intervalKey]);
                            delete activeIntervals[intervalKey];
                            return;
                        }
                        try {
                            await sock.sendMessage(remoteJid, { text: messageToSend });
                        } catch (e) {}
                    }, 2000);
                }
                
                else if (text === '.وقف') {
                    if (activeIntervals[intervalKey]) {
                        clearInterval(activeIntervals[intervalKey]);
                        delete activeIntervals[intervalKey];
                        sock.sendMessage(remoteJid, { text: '🛑 تم إيقاف الإرسال.' }, { quoted: msg }).catch(() => {});
                    } else {
                        sock.sendMessage(remoteJid, { text: 'ℹ️ لا يوجد إرسال نشط في هذه الدردشة.' }, { quoted: msg }).catch(() => {});
                    }
                }
            }
        });

    } catch (err) {
        console.error(`❌ [Session:${targetPhone}] خطأ:`, err.message);
        delete startingSessions[targetPhone];
    }
}

// ==========================================
// تشغيل تيليجرام (Webhook) وإبقاء الخادم مستيقظاً
// ==========================================
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const webhookPath = `/telegraf/${bot.secretPathComponent()}`;

app.use(bot.webhookCallback(webhookPath));

if (WEBHOOK_URL && WEBHOOK_URL.startsWith('http')) {
    setInterval(() => {
        fetch(`${WEBHOOK_URL}/health`).catch(() => {});
        console.log('📡 [Keep-Alive] تم إرسال إشارة لمنع نوم الخادم.');
    }, 10 * 60 * 1000);
}

(async () => {
    try {
        await sleep(2000);
        await bot.telegram.deleteWebhook({ drop_pending_updates: true });
        await bot.telegram.setWebhook(`${WEBHOOK_URL}${webhookPath}`);
        console.log('🤖 Telegram bot is running via Webhook!');
        
        // استعادة الجلسات المحفوظة مسبقاً
        const dirs = fs.readdirSync(SESSIONS_DIR).filter(d => d.startsWith('session_'));
        for (const dir of dirs) {
            const phone = dir.replace('session_', '');
            if (fs.existsSync(path.join(SESSIONS_DIR, dir, 'creds.json'))) {
                console.log(`♻️ استعادة الجلسة المحفوظة للرقم +${phone}`);
                // نمرر null لمنع إرسال رسائل التأكيد عند إعادة التشغيل
                startUserWhatsAppSession(phone, null);
            }
        }
    } catch (err) {
        console.error('❌ Bot launch failed:', err.message);
    }
})();

process.once('SIGINT', () => { bot.stop('SIGINT'); server.close(() => process.exit(0)); });
process.once('SIGTERM', () => { bot.stop('SIGTERM'); server.close(() => process.exit(0)); });
