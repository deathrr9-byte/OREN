const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const TelegramBot = require('node-telegram-bot-api');
const pino = require('pino');
const fs = require('fs');

// التوكن الخاص بك
const TG_TOKEN = process.env.TELEGRAM_TOKEN || '9005980385:AAFybOnOAHEJeKUODEJvRM8JX99ba8f6xTw';
const bot = new TelegramBot(TG_TOKEN, { polling: true });

// خرائط لتخزين الجلسات والمؤقتات
const waSessions = new Map(); // phone => sock
const activeIntervals = new Map(); // `phone_jid` => intervalId
const userStates = new Map(); // chatId => 'awaiting_phone'

// الأزرار التفاعلية كما في الصورة
const mainMenu = {
    reply_markup: {
        inline_keyboard: [
            [{ text: '🔗 Link WhatsApp Account', callback_data: 'link_wa' }],
            [{ text: '📊 Bot Status', callback_data: 'status' }, { text: '💡 Help', callback_data: 'help' }],
            [{ text: '➕ New Session', callback_data: 'new_session' }, { text: '🗑️ Disconnect Session', callback_data: 'disconnect' }]
        ]
    }
};

// عند إرسال /start
bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, '👈 Please click the "Link WhatsApp Account" button below to get started. 👖\n\nمرحباً بك! استخدم الأزرار أدناه لإدارة جلسات واتساب.', mainMenu);
});

// التعامل مع ضغطات الأزرار
bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id;
    const data = query.data;

    if (data === 'link_wa' || data === 'new_session') {
        userStates.set(chatId, 'awaiting_phone');
        bot.sendMessage(chatId, '📱 أرسل رقم الهاتف مع رمز الدولة (مثال: 967714267077):');
    } 
    else if (data === 'status') {
        const count = waSessions.size;
        let statusText = `📊 حالة الجلسات\n\n`;
        if (count === 0) {
            statusText += 'لا توجد جلسات مرتبطة حالياً.';
        } else {
            for (const [phone] of waSessions.entries()) {
                statusText += `- +${phone} ✅\n`;
            }
        }
        bot.sendMessage(chatId, statusText);
    } 
    else if (data === 'help') {
        bot.sendMessage(chatId, '💡 طريقة الاستخدام:\n\n1. اربط حساب واتساب عبر زر New Session.\n2. من داخل واتساب (في أي دردشة خاصة أو مجموعة)، أرسل:\n`.بدأ رسالتك` ليبدأ الإرسال كل ثانيتين.\n3. أرسل `.وقف` لإيقاف الإرسال.');
    } 
    else if (data === 'disconnect') {
        if (waSessions.size === 0) {
            bot.sendMessage(chatId, '⚠️ لا توجد جلسات مفتوحة لقطع اتصالها.');
        } else {
            for (const [phone, sock] of waSessions.entries()) {
                try { sock.logout(); } catch(e) {}
            }
            waSessions.clear();
            activeIntervals.forEach(clearInterval);
            activeIntervals.clear();
            bot.sendMessage(chatId, '🗑️ تم قطع اتصال جميع الجلسات وحذفها بنجاح.');
        }
    }
    bot.answerCallbackQuery(query.id);
});

// استقبال الرسائل النصية من تيليجرام (لأخذ رقم الهاتف)
bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text;
    if (!text || text.startsWith('/')) return;

    if (userStates.get(chatId) === 'awaiting_phone') {
        userStates.delete(chatId);
        const phone = text.replace(/\D/g, ''); // إزالة أي رموز أو مسافات
        
        if (phone.length < 10) {
            return bot.sendMessage(chatId, '❌ رقم غير صالح. يرجى إرسال الرقم مع رمز الدولة بدون علامة +.');
        }
        
        bot.sendMessage(chatId, `⏳ جاري إنشاء جلسة للرقم +${phone}...`);
        startWhatsAppSession(phone, chatId);
    }
});

// دالة إنشاء جلسة واتساب جديدة
async function startWhatsAppSession(phone, chatId) {
    const sessionPath = `./sessions/${phone}`;
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    
    const sock = makeWASocket({
        auth: state,
        printQRInTerminal: false, // إيقاف QR لاستخدام كود الربط
        logger: pino({ level: 'silent' }),
        browser: ['Ubuntu', 'Chrome', '20.0.0']
    });

    waSessions.set(phone, sock);
    sock.ev.on('creds.update', saveCreds);

    // طلب كود الربط إذا لم يكن الرقم مسجل مسبقاً
    if (!sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(phone);
                bot.sendMessage(chatId, `🔑 كود الربط للرقم +${phone}:\n\n${code}\n\n📱 افتح واتساب > الأجهزة المرتبطة > ربط برقم الهاتف.`);
            } catch (err) {
                bot.sendMessage(chatId, `❌ فشل في الحصول على كود الربط. تأكد من صحة الرقم.`);
                waSessions.delete(phone);
            }
        }, 3000);
    }

    // مراقبة حالة الاتصال
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) {
                startWhatsAppSession(phone, chatId); // إعادة الاتصال التلقائي
            } else {
                waSessions.delete(phone);
                bot.sendMessage(chatId, `🚪 تم تسجيل الخروج من الرقم +${phone}.`);
            }
        } else if (connection === 'open') {
            bot.sendMessage(chatId, `✅ تم ربط الواتساب بنجاح للرقم +${phone}! البوت جاهز.`);
        }
    });

    // استقبال أوامر الواتساب (.بدأ و .وقف)
    sock.ev.on('messages.upsert', async ({ messages }) => {
        const m = messages[0];
        if (!m.message) return;
        
        const text = m.message.conversation || m.message.extendedTextMessage?.text;
        if (!text) return;
        
        const jid = m.key.remoteJid; // المكان الذي كُتب فيه الأمر (خاص أو مجموعة)
        const intervalKey = `${phone}_${jid}`;

        // أمر البدء
        if (text.startsWith('.بدأ')) {
            const messageToSend = text.replace('.بدأ', '').trim();
            if (!messageToSend) {
                return sock.sendMessage(jid, { text: '❌ يرجى كتابة رسالة بعد الأمر.' });
            }

            // إيقاف أي مؤقت قديم لنفس الدردشة لتجنب التداخل
            if (activeIntervals.has(intervalKey)) {
                clearInterval(activeIntervals.get(intervalKey));
            }

            sock.sendMessage(jid, { text: '✅ بدأ الإرسال كل ثانيتين...' });

            // الإرسال كل ثانيتين (2000 ملي ثانية)
            const interval = setInterval(async () => {
                try {
                    await sock.sendMessage(jid, { text: messageToSend });
                } catch (e) {
                    // تجاهل الأخطاء أثناء الإرسال للحفاظ على استمرارية البوت
                }
            }, 2000);
            
            activeIntervals.set(intervalKey, interval);
        } 
        // أمر التوقف
        else if (text === '.وقف') {
            if (activeIntervals.has(intervalKey)) {
                clearInterval(activeIntervals.get(intervalKey));
                activeIntervals.delete(intervalKey);
                sock.sendMessage(jid, { text: '🛑 تم إيقاف الإرسال.' });
            } else {
                sock.sendMessage(jid, { text: 'ℹ️ لا يوجد إرسال نشط.' });
            }
        }
    });
}

console.log('🤖 Telegram Bot is running and listening for commands...');
