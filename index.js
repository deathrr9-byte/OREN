"use strict";

const baileys = require("@whiskeysockets/baileys");
const makeWASocket = baileys.default?.default || baileys.default || baileys.makeWASocket;
const { useMultiFileAuthState, DisconnectReason, Browsers, delay } = baileys;

const { Telegraf, Markup } = require("telegraf");
const P = require("pino");
const fs = require("fs");
const path = require("path");
const http = require("http");

process.on("uncaughtException", (e) => console.error("[uncaught]", e?.message || e));
process.on("unhandledRejection", (e) => console.error("[unhandled]", e?.message || e));

const BOT_NAME = "『 𝑨.𝑳.𝑺 🔱 𝑷𝑹𝑶𝑻𝑬𝑪𝑻 』";
const LINE = "❐═━━━═╊⊰🔱⊱╉═━━━═❐";
const SUB_LINE = "⊱╉═━━━═";
const FOOTER = "«🔱 𝑨.𝑳.𝑺 𝑷𝑹𝑶𝑻𝑬𝑪𝑻»";

const TG_TOKEN = process.env.TG_TOKEN || "9149860611:AAFwLMw-zrwmYFsfI3bYqaIUfNT64pSvk4g";
const MAX_SESSIONS = 10;
const DATA_FILE = "./oren_data.json";
const tgBot = new Telegraf(TG_TOKEN);

// ================= HTTP server ================= //
const PORT = process.env.PORT || 3000;
const activeSessions = new Map();
const isConnecting = new Set();
const sessionPhones = new Map();
// ✅ جديد: أرقام البوتات النشطة (لحماية رقم المالك المرتبط)
const activeBotNumbers = new Set();

http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`AL-S PROTECT running | Sessions: ${activeSessions.size}/${MAX_SESSIONS}`);
}).listen(PORT, "0.0.0.0", () => console.log(`🌐 HTTP server running on port ${PORT}`));

// ================= Helpers ================= //
function formatMsg(title, detailsArray) {
    const lines = Array.isArray(detailsArray) ? detailsArray.join("\n") : detailsArray;
    return `«${BOT_NAME}\n${LINE}\n『 ${title} 』\n${LINE}\n${lines}\n${LINE}\n${FOOTER}»`;
}

function findImagePath(name) {
    const candidates = [
        path.join(__dirname, name), path.join(__dirname, "images", name),
        path.join(process.cwd(), name),
        `/sdcard/MyBot/${name}`, `/storage/emulated/0/MyBot/${name}`
    ];
    for (const p of candidates) if (fs.existsSync(p)) return p;
    return null;
}
const IMG = {
    main: findImagePath("menu.jpg"),
    protection: findImagePath("protection.jpg"),
    owner: findImagePath("owner.jpg"),
    mute: findImagePath("mute.jpg"),
    public: findImagePath("public.jpg")
};
const TG_MENU_IMAGE = findImagePath("telegram_menu.jpg") || findImagePath("menu.jpg");

const MENUS = {
    main: `«${BOT_NAME}\n${LINE}\n❐  "『 🔒 أوامـر الـحـمـايـة』"\n${SUB_LINE}\n❐ "『 👑 أوامـر الـمـالـك 』"\n${SUB_LINE}\n❐ "『 🔇 أوامـر الـكـتـم 』"\n${SUB_LINE}\n❐ "『 📜 عـام 』"»\n\n${LINE}\n\n> ${FOOTER}»»`,
    protection: `«${BOT_NAME}\n${LINE}\n『 🔒 أوامـر الـحِـمَـايَـة 』\n╭┈⊰ 🔱 ⊱┈╮\n┇ .حماية تشغيل\n┇ .بحث\n┇ .بحث_طرد\n┇ .بحث_ايقاف\n╰┈⊰ 🔱 ⊱┈╯\n${LINE}\n> ${FOOTER}»`,
    owner: `«${BOT_NAME}\n${LINE}\n『 👑 أوامـر الـمـالـك 』\n╭┈⊰ 🔱 ⊱┈╮\n┇ .المالك تشغيل\n┇ .المالك الغاء\n┇ .معلومات\n┇ .السجل\n┇ .النخبه\n┇ .ذهبي\n┇ .ذهبي الغاء\n┇ .ذهبي قائمة\n╰┈⊰ 🔱 ⊱┈╯\n${LINE}\n«${FOOTER}»`,
    mute: `«${BOT_NAME}\n${LINE}\n『 🔇 أوامـر الـكِـتْـم 』\n╭┈⊰ 🔱 ⊱┈╮\n┇ .كتم\n┇ .يكفي\n╰┈⊰ 🔱 ⊱┈╯\n${LINE}\n«${FOOTER}»`,
    public: `«${BOT_NAME}\n${LINE}\n『 📜 أوامـر عـام 』\n╭┈⊰ 🔱 ⊱┈╮\n┇ .بنعال\n┇ .طرد\n┇ .إنذار\n┇ .رحمه 1\n┇ .سحب\n┇ .رفع\n┇ .قفل\n┇ .فتح\n┇ .قبول 2\n┇ .قبول الكل\n╰┈⊰ 🔱 ⊱┈╯\n${LINE}\n> ${FOOTER}»`
};

function loadData() {
    try {
        if (!fs.existsSync(DATA_FILE)) {
            const init = { ownerMode: true, elite: [], groups: {} };
            fs.writeFileSync(DATA_FILE, JSON.stringify(init, null, 2));
            return init;
        }
        const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
        if (!parsed || typeof parsed !== "object") return { ownerMode: true, elite: [], groups: {} };
        if (typeof parsed.ownerMode !== "boolean") parsed.ownerMode = true;
        if (!Array.isArray(parsed.elite)) parsed.elite = [];
        if (!parsed.groups || typeof parsed.groups !== "object") parsed.groups = {};
        return parsed;
    } catch { return { ownerMode: true, elite: [], groups: {} }; }
}
let botData = loadData();
function saveData() { try { fs.writeFileSync(DATA_FILE, JSON.stringify(botData, null, 2)); } catch {} }

function getGroupSettings(jid) {
    if (!botData.groups[jid]) {
        botData.groups[jid] = { name: "", protection: false, autoKickLinked: false, goldenAdmins: [], muted: [], warnings: {}, logs: [] };
        saveData();
    }
    const g = botData.groups[jid];
    if (typeof g.protection !== "boolean") g.protection = false;
    if (typeof g.autoKickLinked !== "boolean") g.autoKickLinked = false;
    if (!Array.isArray(g.goldenAdmins)) g.goldenAdmins = [];
    if (!Array.isArray(g.muted)) g.muted = [];
    if (!g.warnings || typeof g.warnings !== "object") g.warnings = {};
    if (!Array.isArray(g.logs)) g.logs = [];
    return g;
}

function formatTimestamp(ts = Date.now()) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function addGroupLog(groupId, text, gName = "") {
    if (!groupId || !groupId.endsWith("@g.us")) return;
    const s = getGroupSettings(groupId);
    if (gName) s.name = gName;
    const now = Date.now();
    s.logs.push({ timestamp: now, timeStr: formatTimestamp(now), event: text });
    if (s.logs.length > 300) s.logs = s.logs.slice(-300);
    saveData();
}

function extractJid(item) {
    if (!item) return "";
    if (typeof item === "string") return item;
    return item.id || item.jid || item.phoneNumber || item.lid || "";
}
function cleanNumber(id) { return extractJid(id).split("@")[0].split(":")[0].replace(/[^0-9]/g, ""); }
function cleanKey(id) { return extractJid(id).split("@")[0].split(":")[0].trim(); }

function toEnglishDigits(str) {
    return (str || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
}

function normalizeCommandText(raw) {
    let t = toEnglishDigits(raw || "").trim();
    if (!t.startsWith(".")) return "";
    return t.slice(1).trim().replace(/\s+/g, " ").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
}

function extractText(m) {
    if (!m) return "";
    const c = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m.documentWithCaptionMessage?.message || m;
    return (c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption || c.videoMessage?.caption || c.documentMessage?.caption || "").trim();
}

function extractContext(m) {
    if (!m) return null;
    const c = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message || m;
    return c.extendedTextMessage?.contextInfo || c.imageMessage?.contextInfo || c.videoMessage?.contextInfo || c.documentMessage?.contextInfo || null;
}

const groupCache = new Map();
async function getGroupMeta(sock, jid, force = false) {
    if (!force && groupCache.has(jid)) return groupCache.get(jid);
    try {
        const meta = await sock.groupMetadata(jid);
        if (meta) {
            groupCache.set(jid, meta);
            setTimeout(() => groupCache.delete(jid), 60000);
            if (meta.subject) {
                const s = getGroupSettings(jid);
                if (s.name !== meta.subject) { s.name = meta.subject; saveData(); }
            }
        }
        return meta;
    } catch { return groupCache.get(jid) || null; }
}

function findParticipant(meta, targetJid) {
    if (!meta?.participants || !targetJid) return null;
    const str = extractJid(targetJid);
    const key = cleanKey(str);
    const num = cleanNumber(str);
    return meta.participants.find((p) => {
        const pId = extractJid(p.id);
        const pLid = extractJid(p.lid);
        return pId === str || pLid === str || (key && (cleanKey(pId) === key || cleanKey(pLid) === key)) || (num && (cleanNumber(pId) === num || cleanNumber(pLid) === num));
    }) || null;
}

function getUnifiedKey(meta, targetJid) {
    const p = findParticipant(meta, targetJid);
    return p ? (cleanNumber(p.phoneNumber || p.id) || cleanKey(p.id || p.lid)) : (cleanNumber(targetJid) || cleanKey(targetJid));
}

function getActionableJid(meta, targetJid) {
    const p = findParticipant(meta, targetJid);
    return p?.id ? extractJid(p.id) : extractJid(targetJid);
}

function isMemberAdmin(meta, jid) {
    const p = findParticipant(meta, jid);
    return p?.admin === "admin" || p?.admin === "superadmin";
}

function isBotAdmin(sock, meta) {
    if (!sock?.user || !meta) return false;
    return isMemberAdmin(meta, sock.user.id) || (sock.user.lid && isMemberAdmin(meta, sock.user.lid));
}

function getPreconfiguredPhone() {
    try {
        if (fs.existsSync("./config.json")) {
            const c = JSON.parse(fs.readFileSync("./config.json", "utf8"));
            if (c.phoneNumber && typeof c.phoneNumber === "string") return c.phoneNumber.replace(/[^0-9]/g, "");
        }
    } catch {}
    return process.env.BOT_PHONE ? process.env.BOT_PHONE.replace(/[^0-9]/g, "") : "";
}

function isPrimaryOwner(sock, msg, sender) {
    if (msg?.key?.fromMe === true) return true;
    const prePhone = getPreconfiguredPhone();
    const senderNum = cleanNumber(sender);
    if (prePhone && senderNum && (prePhone === senderNum || senderNum.endsWith(prePhone))) return true;
    if (activeBotNumbers.has(senderNum)) return true;
    if (!sock?.user || !sender) return false;
    const botNum = cleanNumber(sock.user.id);
    const botLid = sock.user.lid ? cleanKey(sock.user.lid) : "";
    const senderKey = cleanKey(sender);
    return (botNum && senderNum && botNum === senderNum) || (botLid && senderKey && botLid === senderKey);
}

function isOwnerOrElite(sock, msg, sender) {
    if (isPrimaryOwner(sock, msg, sender)) return true;
    const senderNum = cleanNumber(sender);
    const senderKey = cleanKey(sender);
    if (!Array.isArray(botData.elite)) botData.elite = [];
    return botData.elite.some((el) => el === senderNum || el === senderKey);
}

// ✅ تم التحديث: يشمل أرقام البوتات النشطة (الرقم المرتبط) + المالك
function isTargetOwnerOrElite(jid) {
    const num = cleanNumber(jid);
    const key = cleanKey(jid);
    if (activeBotNumbers.has(num)) return true;
    const prePhone = getPreconfiguredPhone();
    if (prePhone && num && (prePhone === num || num.endsWith(prePhone))) return true;
    if (!Array.isArray(botData.elite)) botData.elite = [];
    return botData.elite.some((el) => el === num || el === key);
}

function isBotParticipant(sock, participant) {
    if (!sock?.user || !participant) return false;
    const botFullJid = sock.user.id;
    const pFullJid = extractJid(participant.id);
    return Boolean(botFullJid && pFullJid && botFullJid === pFullJid);
}

function resolveTarget(ctx, raw, meta) {
    if (ctx?.mentionedJid?.length > 0) return ctx.mentionedJid[0];
    if (ctx?.participant) return ctx.participant;
    const m = toEnglishDigits(raw).match(/@([0-9]{7,15})/);
    if (m && m[1]) {
        const found = findParticipant(meta, `${m[1]}@s.whatsapp.net`);
        return found ? extractJid(found.id) : `${m[1]}@s.whatsapp.net`;
    }
    return null;
}

function extractInvite(text) {
    const m = (text || "").match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{18,26})/i);
    return m ? m[1] : null;
}

function withTimeout(promise, ms) {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error("timeout")), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

// ================= ✅ كشف الأجهزة (مُصحح - النسخة الجديدة) ================= //
// ✅ التصحيح الرئيسي: استخدام الصيغة القياسية لـ Baileys
// <key><user jid="..."/></key>
// بدلاً من الصيغة القديمة الخاطئة:
// <key jid="..."><device-list/></key>
async function getLinkedDevices(sock, jids) {
    const result = new Map();
    if (!Array.isArray(jids) || jids.length === 0) return result;

    const BATCH = 3;
    const TIMEOUT = 15000; // ✅ زيادة الوقت من 8 ثواني إلى 15

    for (let i = 0; i < jids.length; i += BATCH) {
        const batch = jids.slice(i, i + BATCH);
        await Promise.all(batch.map(async (jid) => {
            try {
                const num = extractJid(jid).split("@")[0].split(":")[0].replace(/[^0-9]/g, "");
                if (!num || num.length < 8) { result.set(jid, 0); return; }
                const cleanJid = `${num}@s.whatsapp.net`;

                let res = null;
                // ✅ محاولة الصيغ المتعددة (الأساسية = صيغة Baileys القياسية)
                const queryFormats = [
                    // ✅ الصيغة الصحيحة (Standard Baileys - تعمل في كل النسخ الحديثة)
                    {
                        tag: "iq",
                        attrs: { to: "s.whatsapp.net", type: "get", xmlns: "encrypt" },
                        content: [{
                            tag: "key",
                            attrs: {},
                            content: [{ tag: "user", attrs: { jid: cleanJid } }]
                        }]
                    },
                    // Fallback 1: صيغة قديمة (إذا فشلت الأولى)
                    {
                        tag: "iq",
                        attrs: { to: "s.whatsapp.net", type: "get", xmlns: "encrypt" },
                        content: [{
                            tag: "key",
                            attrs: { jid: cleanJid },
                            content: [{ tag: "device-list" }]
                        }]
                    },
                    // Fallback 2: to = jid مع device-list
                    {
                        tag: "iq",
                        attrs: { to: cleanJid, type: "get", xmlns: "encrypt" },
                        content: [{
                            tag: "key",
                            attrs: {},
                            content: [{ tag: "device-list" }]
                        }]
                    }
                ];

                for (let qIdx = 0; qIdx < queryFormats.length; qIdx++) {
                    try {
                        res = await withTimeout(sock.query(queryFormats[qIdx]), TIMEOUT);
                        if (res) {
                            console.log(`[SCAN] ${num}: query format #${qIdx + 1} succeeded`);
                            break;
                        }
                    } catch (qErr) {
                        console.log(`[SCAN] ${num}: format #${qIdx + 1} failed (${qErr.message})`);
                    }
                }

                if (!res) { result.set(jid, 0); return; }

                // ✅ استخراج شامل لكل عقد "device" في أي مكان بالرد
                const deviceIds = new Set();
                const walk = (node) => {
                    if (!node || typeof node !== "object") return;
                    if (Array.isArray(node)) { node.forEach(walk); return; }
                    const tag = node.tag || node.name;
                    if (tag === "device") {
                        const id = node.attrs?.id ?? node.attrs?.device;
                        if (id !== undefined) deviceIds.add(String(id));
                        return;
                    }
                    if (node.content) walk(node.content);
                };
                walk(res);

                const companions = [...deviceIds].filter(id => id !== "0");

                // ✅ تسجيل دائم للتشخيص (حتى لو 0)
                console.log(`[SCAN] ${num}: devices=[${[...deviceIds].join(",") || "none"}] → companions=${companions.length}`);

                result.set(jid, companions.length);
            } catch (e) {
                console.log(`[SCAN] Error ${jid}: ${e.message}`);
                result.set(jid, 0);
            }
        }));
        if (i + BATCH < jids.length) await delay(200);
    }

    return result;
}

// ================= Handle new participants ================= //
const recentJoinLocks = new Map();

async function handleNewParticipants(sock, groupId, rawList) {
    if (!groupId?.endsWith("@g.us") || !Array.isArray(rawList) || rawList.length === 0) return;
    const settings = getGroupSettings(groupId);

    try {
        groupCache.delete(groupId);
        const meta = await getGroupMeta(sock, groupId, true);
        const gTitle = meta?.subject || settings.name || "";

        for (const raw of rawList) {
            const jid = extractJid(raw);
            if (!jid) continue;
            const mKey = meta ? getUnifiedKey(meta, jid) : cleanKey(jid);
            const mNum = cleanNumber(jid) || mKey;

            const lock = `${groupId}:${mKey}`;
            if (Date.now() - (recentJoinLocks.get(lock) || 0) < 8000) continue;
            recentJoinLocks.set(lock, Date.now());

            addGroupLog(groupId, `انضمام عضو جديد: ${mNum}`, gTitle);
            const actJid = getActionableJid(meta, jid);

            if (settings.autoKickLinked && meta && isBotAdmin(sock, meta) && !isMemberAdmin(meta, jid) && !isTargetOwnerOrElite(jid)) {
                try {
                    const counts = await getLinkedDevices(sock, [jid]);
                    const linkedCount = counts.get(jid) || 0;
                    if (linkedCount > 0) {
                        await sock.groupParticipantsUpdate(groupId, [actJid], "remove").catch(() => {});
                        addGroupLog(groupId, `(بحث_طرد) طرد عضو جديد (${mNum}) - ${linkedCount} جهاز`, gTitle);
                        await sock.sendMessage(groupId, {
                            text: formatMsg("🚫 طَـرْد تِـلْـقَـائِـي", [
                                `👤 العضو: @${mNum}`,
                                `🔌 الأجهزة المرتبطة: ${linkedCount}`,
                                `⚡ تم الطرد تلقائياً.`
                            ]),
                            mentions: [actJid]
                        }).catch(() => {});
                    }
                } catch (e) { console.error("AutoKick error:", e); }
            }
        }
    } catch (e) { console.error("⚠️ خطأ دخول الأعضاء:", e?.message || e); }
}

// ================= .معلومات ================= //
async function handleInfoCmd(sock, replyJid, text, isGroup) {
    const invite = extractInvite(text);
    if (!invite && isGroup) {
        const meta = await getGroupMeta(sock, replyJid, true);
        if (!meta) return sock.sendMessage(replyJid, { text: formatMsg("📊 مَـعْـلُـومَـات الـمَـجْـمُـوعَـة", [`❌ تعذّر جلب المعلومات.`]) });
        const total = meta.participants?.length || meta.size || 0;
        const admins = meta.participants?.filter((p) => p.admin === "admin" || p.admin === "superadmin").length || 0;
        return sock.sendMessage(replyJid, {
            text: formatMsg("📊 مَـعْـلُـومَـات الـمَـجْـمُـوعَـة", [
                `🏷️ الاسم: ${meta.subject || "غير معروف"}`,
                `🆔 المعرف: ${meta.id}`,
                `👥 عدد الأعضاء: ${total}`,
                `👑 عدد المشرفين: ${admins}`,
                `📅 تاريخ الإنشاء: ${meta.creation ? formatTimestamp(meta.creation * 1000) : "غير متاح"}`,
                `📝 الوصف: ${meta.desc || "لا يوجد"}`
            ])
        });
    }
    if (!invite) return sock.sendMessage(replyJid, { text: formatMsg("📊 مَـعْـلُـومَـات الـمَـجْـمُـوعَـة", [`⚠️ أرسل رابط المجموعة في الخاص.`]) });
    try {
        const info = await sock.groupGetInviteInfo(invite);
        let full = null;
        if (info.id) try { full = await sock.groupMetadata(info.id); } catch {}
        const src = full || info;
        const total = src.size || src.participants?.length || "غير متاح";
        const admins = full ? src.participants?.filter((p) => p.admin === "admin" || p.admin === "superadmin").length : "غير متاح";
        await sock.sendMessage(replyJid, {
            text: formatMsg("📊 مَـعْـلُـومَـات الـمَـجْـمُـوعَـة", [
                `🏷️ الاسم: ${src.subject || "غير متاح"}`,
                `🆔 المعرف: ${src.id || "غير متاح"}`,
                `👥 الأعضاء: ${total}`,
                `👑 المشرفين: ${admins}`,
                `📅 الإنشاء: ${src.creation ? formatTimestamp(src.creation * 1000) : "غير متاح"}`,
                `📝 الوصف: ${src.desc || "لا يوجد"}`
            ])
        });
    } catch {
        sock.sendMessage(replyJid, { text: formatMsg("📊 مَـعْـلُـومَـات الـمَـجْـمُـوعَـة", [`❌ تعذّر استخراج معلومات الرابط.`]) });
    }
}

// ================= .السجل ================= //
const logSessions = new Map();

async function handleLogList(sock, chatJid, ownerKey) {
    try {
        const all = Object.keys(botData.groups || {}).filter((id) => id.endsWith("@g.us"));
        if (all.length === 0) return sock.sendMessage(chatJid, { text: formatMsg("📋 سِـجِـلّ الـمَـجْـمُـوعَـات", [`⚠️ لا توجد مجموعات مسجلة.`]) });
        const entries = all.map((gId, i) => {
            const s = getGroupSettings(gId);
            return { index: i + 1, groupId: gId, name: s.name || `مجموعة (${gId.split("@")[0]})`, count: s.logs?.length || 0 };
        });
        logSessions.set(`${ownerKey}:${chatJid}`, { createdAt: Date.now(), groups: entries });
        const lines = entries.map((e) => `*${e.index}* - ${e.name} (${e.count} حدث)`);
        lines.push(SUB_LINE, "📌 أرسل رقم المجموعة لعرض سجلها.");
        sock.sendMessage(chatJid, { text: formatMsg("📋 قَـائِـمَـة الـمَـجْـمُـوعَـات", lines) });
    } catch {
        sock.sendMessage(chatJid, { text: formatMsg("📋 سِـجِـلّ الـمَـجْـمُـوعَـات", [`❌ تعذّر تحميل القائمة.`]) });
    }
}

async function handleLogSelection(sock, chatJid, ownerKey, raw) {
    const session = logSessions.get(`${ownerKey}:${chatJid}`);
    if (!session || Date.now() - session.createdAt > 15 * 60 * 1000) return false;
    const num = parseInt(toEnglishDigits(raw).trim(), 10);
    if (isNaN(num)) return false;
    if (num < 1 || num > session.groups.length) {
        sock.sendMessage(chatJid, { text: formatMsg("⚠️ اخـتِـيَـار غَـيْـر صَـحِـيـح", [`📌 اختر رقماً بين 1 و ${session.groups.length}.`]) });
        return true;
    }
    const sel = session.groups.find((g) => g.index === num);
    logSessions.delete(`${ownerKey}:${chatJid}`);
    const logs = [...(getGroupSettings(sel.groupId).logs || [])].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    if (logs.length === 0) {
        sock.sendMessage(chatJid, { text: formatMsg(`📜 سِـجِـلّ: ${sel.name}`, [`📂 لا توجد أحداث مسجلة.`]) });
        return true;
    }
    const lines = logs.map((l, i) => `${i + 1}. [${l.timeStr || formatTimestamp(l.timestamp)}]\n↳ ${l.event}`);
    const chunks = [];
    let cur = [], len = 0;
    for (const line of lines) {
        if (cur.length >= 25 || len + line.length > 2800) { chunks.push(cur); cur = []; len = 0; }
        cur.push(line); len += line.length + 1;
    }
    if (cur.length) chunks.push(cur);
    for (let i = 0; i < chunks.length; i++) {
        const title = chunks.length > 1 ? `📜 سِـجِـلّ: ${sel.name} (${i + 1}/${chunks.length})` : `📜 سِـجِـلّ: ${sel.name}`;
        await sock.sendMessage(chatJid, { text: formatMsg(title, chunks[i]) });
    }
    return true;
}

async function sendMenuWithImage(sock, jid, menuKey) {
    const text = MENUS[menuKey];
    const img = IMG[menuKey];
    if (img) {
        try { return await sock.sendMessage(jid, { image: { url: img }, caption: text }); } catch {}
    }
    return sock.sendMessage(jid, { text });
}

// ================= Sessions ================= //
async function startSession(sessionId, phoneOverride = null, tgUserId = null) {
    if (isConnecting.has(sessionId)) { console.log(`⏳ جلسة ${sessionId} قيد الاتصال`); return; }
    if (activeSessions.has(sessionId)) { console.log(`✅ جلسة ${sessionId} نشطة`); return; }

    isConnecting.add(sessionId);
    const sessionPath = `./session_${sessionId}`;
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

    let phone = phoneOverride || sessionPhones.get(sessionId) || null;
    if (!state.creds.registered && !phone) phone = getPreconfiguredPhone();
    if (phone) sessionPhones.set(sessionId, phone);

    const sock = makeWASocket({
        auth: state,
        logger: P({ level: "silent" }),
        printQRInTerminal: false,
        browser: Browsers?.ubuntu ? Browsers.ubuntu("Chrome") : ["Ubuntu", "Chrome", "20.0.04"],
        syncFullHistory: false,
        shouldIgnoreJid: (jid) => jid?.endsWith("@broadcast") || jid?.endsWith("@newsletter"),
        markOnlineOnConnect: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        getMessage: async () => ({ conversation: "" })
    });

    activeSessions.set(sessionId, { sock, phone: phone || "", state });

    if (!sock.authState.creds.registered && phone) {
        setTimeout(async () => {
            try {
                console.log(`⏳ [جلسة ${sessionId}] طلب كود للرقم [ ${phone} ]...`);
                const code = await sock.requestPairingCode(phone);
                const prettyCode = code?.match(/.{1,4}/g)?.join("-") || code;
                console.log(`✅ [جلسة ${sessionId}] الكود: [ ${prettyCode} ]`);
                if (tgUserId) {
                    await tgBot.telegram.sendMessage(tgUserId,
                        `🔑 *Pairing Code — Session #${sessionId}*\n\n📌 \`${prettyCode}\`\n\n📱 Phone: +${phone}\n\n⏱️ Open WhatsApp → Linked Devices → Link a Device → Link with Phone Number`,
                        { parse_mode: "Markdown" }
                    ).catch(() => {});
                }
            } catch (e) { console.error(`❌ [جلسة ${sessionId}] فشل طلب الكود:`, e.message); }
        }, 4000);
    }

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
        if (connection === "close") {
            isConnecting.delete(sessionId);
            const code = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = code !== DisconnectReason.loggedOut;
            activeSessions.delete(sessionId);
            console.log(`🔌 [جلسة ${sessionId}] انقطع (كود ${code || "؟"})`);
            if (shouldReconnect) setTimeout(() => startSession(sessionId, null, tgUserId), 5000);
            else {
                console.log(`🚪 [جلسة ${sessionId}] تسجيل خروج نهائي`);
                sessionPhones.delete(sessionId);
                try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
            }
        }
        if (connection === "open") {
            isConnecting.delete(sessionId);
            // ✅ إضافة رقم البوت للقائمة النشطة (حماية كاملة)
            if (sock.user?.id) activeBotNumbers.add(cleanNumber(sock.user.id));
            console.log(`\n✅ [جلسة ${sessionId}] ${BOT_NAME} متصل! الرقم: ${cleanNumber(sock.user?.id)}\n`);
            if (tgUserId) {
                await tgBot.telegram.sendMessage(tgUserId,
                    `✅ *Session #${sessionId} linked successfully!*\n📱 Phone: +${cleanNumber(sock.user?.id)}`,
                    { parse_mode: "Markdown" }
                ).catch(() => {});
            }
        }
    });

    sock.ev.on("group-participants.update", async (u) => {
        const { id, participants, action, author } = u;
        if (!id?.endsWith("@g.us")) return;
        groupCache.delete(id);

        if (action === "add" && Array.isArray(participants)) {
            return handleNewParticipants(sock, id, participants);
        }

        try {
            const meta = await getGroupMeta(sock, id, false);
            const gTitle = meta?.subject || "";
            const act = author ? cleanNumber(author) : "";
            for (const raw of participants || []) {
                const p = cleanNumber(raw) || cleanKey(raw);
                if (action === "remove") addGroupLog(id, `مغادرة/إزالة: ${p}${act ? ` (بواسطة ${act})` : ""}`, gTitle);
                else if (action === "promote") addGroupLog(id, `ترقية لمشرف: ${p}${act ? ` (بواسطة ${act})` : ""}`, gTitle);
                else if (action === "demote") addGroupLog(id, `تنزيل لعضو: ${p}${act ? ` (بواسطة ${act})` : ""}`, gTitle);
            }

            if ((action === "promote" || action === "demote") && author && meta && isBotAdmin(sock, meta)) {
                const botNum = cleanNumber(sock.user?.id);
                const authorNum = cleanNumber(author);
                if (authorNum !== botNum) {
                    const settings = getGroupSettings(id);
                    const authorKey = getUnifiedKey(meta, author);
                    const isGolden = (settings.goldenAdmins || []).includes(authorKey);
                    const isProtected = isTargetOwnerOrElite(author);

                    if (!isGolden && !isProtected) {
                        try {
                            const actAuthor = getActionableJid(meta, author);
                            await sock.groupParticipantsUpdate(id, [actAuthor], "demote").catch(() => {});
                            const demotedList = [actAuthor];
                            addGroupLog(id, `(تلقائي) سحب إشراف من (${authorNum})`, gTitle);

                            if (action === "promote" && Array.isArray(participants)) {
                                for (const raw of participants) {
                                    const pJid = getActionableJid(meta, extractJid(raw));
                                    if (pJid) {
                                        await sock.groupParticipantsUpdate(id, [pJid], "demote").catch(() => {});
                                        demotedList.push(pJid);
                                    }
                                }
                            }

                            await sock.sendMessage(id, {
                                text: formatMsg("🛡️ حِـمَـايَـة الإِشْـرَاف", [
                                    `⚠️ محاولة ${action === "promote" ? "ترقية" : "تنزيل"} غير مصرح بها!`,
                                    `👤 الفاعل: @${authorNum}`,
                                    `⚡ تم سحب الإشراف تلقائياً.`
                                ]),
                                mentions: demotedList
                            }).catch(() => {});
                        } catch (e) { console.error("auto-demote error:", e); }
                    }
                }
            }
        } catch {}
    });

    sock.ev.on("messages.upsert", async ({ messages }) => {
        if (!Array.isArray(messages)) return;
        for (const msg of messages) {
            try {
                if (!msg?.key) continue;
                const jid = msg.key.remoteJid;
                if (!jid || jid === "status@broadcast" || jid.endsWith("@newsletter")) continue;
                const isGroup = jid.endsWith("@g.us");

                if (msg.key.id) {
                    const uid = `${jid}:${msg.key.id}`;
                    if (processedMsgIds.has(uid)) continue;
                    processedMsgIds.add(uid);
                    if (processedMsgIds.size > 2000) processedMsgIds.delete(processedMsgIds.values().next().value);
                }

                if (isGroup && (msg.messageStubType === 27 || msg.messageStubType === 31)) {
                    if (Array.isArray(msg.messageStubParameters) && msg.messageStubParameters.length) {
                        await handleNewParticipants(sock, jid, msg.messageStubParameters);
                    }
                    continue;
                }

                if (!msg.message) continue;
                const text = extractText(msg.message);
                const ctx = extractContext(msg.message);
                const sender = msg.key.participant || msg.participant || (msg.key.fromMe ? sock.user?.id : jid);

                const senderIsPrimaryOwner = isPrimaryOwner(sock, msg, sender);
                const senderIsOwnerOrElite = isOwnerOrElite(sock, msg, sender);

                let meta = isGroup ? await getGroupMeta(sock, jid) : null;
                const senderIsGroupAdmin = isGroup && meta ? isMemberAdmin(meta, sender) : false;
                const senderKey = isGroup && meta ? getUnifiedKey(meta, sender) : cleanKey(sender);
                const senderNum = cleanNumber(sender) || senderKey;
                const ownerKey = cleanNumber(sock.user?.id) || "owner";

                let senderIsGolden = false;
                if (isGroup) {
                    const gs = getGroupSettings(jid);
                    senderIsGolden = (gs.goldenAdmins || []).includes(senderKey);
                }

                if (!isGroup && senderIsPrimaryOwner && !text.startsWith(".")) {
                    if (await handleLogSelection(sock, jid, ownerKey, text)) continue;
                }

                if (isGroup) {
                    const settings = getGroupSettings(jid);
                    if (!senderIsOwnerOrElite && !senderIsGolden && settings.muted.includes(senderKey)) {
                        if (meta && isBotAdmin(sock, meta)) {
                            await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
                            addGroupLog(jid, `حذف رسالة عضو مكتوم: ${senderNum}`, meta.subject);
                        }
                        continue;
                    }
                }

                if (text.startsWith(".")) {
                    const cmd = normalizeCommandText(text);
                    if (botData.ownerMode && !senderIsOwnerOrElite && !senderIsGolden) return;
                    const isAuthorized = senderIsOwnerOrElite || senderIsGolden || (isGroup && isMemberAdmin(meta, sender));
                    if (!isAuthorized) return;

                    if (cmd === "اوامر" || cmd === "الاوامر") { await sendMenuWithImage(sock, jid, "main"); continue; }
                    if (cmd === "اوامر الحمايه" || cmd === "اوامر حمايه" || cmd === "اوامرالحمايه") {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        await sendMenuWithImage(sock, jid, "protection"); continue;
                    }
                    if (cmd === "اوامر المالك" || cmd === "اوامر مالك" || cmd === "اوامرالمالك") {
                        if (!senderIsOwnerOrElite) continue;
                        await sendMenuWithImage(sock, jid, "owner"); continue;
                    }
                    if (cmd === "اوامر الكتم" || cmd === "اوامر كتم" || cmd === "اوامرالكتم" || cmd === "الكتم") {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        await sendMenuWithImage(sock, jid, "mute"); continue;
                    }
                    if (cmd === "اوامر عام" || cmd === "اوامر العام" || cmd === "عام" || cmd === "اوامرعام") {
                        await sendMenuWithImage(sock, jid, "public"); continue;
                    }

                    if (cmd === "السجل" || cmd.startsWith("السجل ")) {
                        if (!senderIsPrimaryOwner) continue;
                        if (isGroup) continue;
                        await handleLogList(sock, jid, ownerKey); continue;
                    }

                    if (cmd === "النخبه" || cmd.startsWith("النخبه ")) {
                        if (!senderIsPrimaryOwner) continue;
                        const fresh = isGroup ? await getGroupMeta(sock, jid, true) : null;
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!Array.isArray(botData.elite)) botData.elite = [];
                        if (!tRaw) {
                            const eliteList = botData.elite.length > 0 ? botData.elite.map((e, i) => `*${i + 1}* - @${e}`).join("\n") : "لا يوجد أعضاء نخبة.";
                            await sock.sendMessage(jid, {
                                text: formatMsg("⭐ أَعْـضَـاء الـنُّـخْـبَـة", [eliteList, LINE, "📌 .النخبه مع منشن"]),
                                mentions: botData.elite.map(e => `${e}@s.whatsapp.net`)
                            });
                            continue;
                        }
                        const tKey = fresh ? getUnifiedKey(fresh, tRaw) : cleanKey(tRaw);
                        const tJid = fresh ? getActionableJid(fresh, tRaw) : tRaw;
                        const tNum = cleanNumber(tJid) || tKey;
                        if (botData.elite.includes(tKey) || botData.elite.includes(tNum)) {
                            botData.elite = botData.elite.filter(e => e !== tKey && e !== tNum); saveData();
                            await sock.sendMessage(jid, { text: formatMsg("⭐ نِـظَـام الـنُّـخْـبَـة", [`👤 @${tNum}`, "❌ تمت الإزالة."]), mentions: [tJid] });
                        } else {
                            botData.elite.push(tNum); saveData();
                            await sock.sendMessage(jid, { text: formatMsg("⭐ نِـظَـام الـنُّـخْـبَـة", [`👤 @${tNum}`, "👑 تمت الإضافة للنخبة."]), mentions: [tJid] });
                        }
                        continue;
                    }

                    if (cmd === "المالك تشغيل") {
                        if (!senderIsPrimaryOwner) continue;
                        botData.ownerMode = true; saveData();
                        await sock.sendMessage(jid, { text: formatMsg("👑 وضـع الـمَـالِـك", ["✅ تم تفعيل وضع المالك الحصري."]) });
                        continue;
                    }
                    if (cmd === "المالك الغاء") {
                        if (!senderIsPrimaryOwner) continue;
                        botData.ownerMode = false; saveData();
                        await sock.sendMessage(jid, { text: formatMsg("👑 وضـع الـمَـالِـك", ["✅ تم إلغاء وضع المالك الحصري."]) });
                        continue;
                    }

                    if (cmd === "معلومات" || cmd.startsWith("معلومات ")) {
                        if (!senderIsOwnerOrElite) continue;
                        await handleInfoCmd(sock, jid, text, isGroup); continue;
                    }

                    if (cmd === "حمايه تشغيل") {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        if (!isGroup) continue;
                        const s = getGroupSettings(jid);
                        s.protection = true; saveData();
                        addGroupLog(jid, `تفعيل حماية الروابط والملصقات`, meta?.subject);
                        await sock.sendMessage(jid, { text: formatMsg("🔒 نِـظَـام الـحِـمَـايَـة", ["✅ تم تفعيل الحماية بنجاح."]) });
                        continue;
                    }

                    // ================= ✅ .بحث / .سكان / .scan (مُصحح) ================= //
                    if (cmd === "بحث" || cmd === "سكان" || cmd === "scan") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite && !senderIsGroupAdmin && !senderIsGolden) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh) continue;

                        // ✅ استبعاد البوت فقط (تطابق كامل)
                        const members = fresh.participants.filter(p => !isBotParticipant(sock, p));

                        await sock.sendMessage(jid, {
                            text: formatMsg("🔎 جَـارٍ الـفَـحْـص", [
                                `⏳ جاري فحص ${members.length} عضو...`,
                                `📌 المرجو الانتظار...`
                            ])
                        });

                        let counts;
                        try {
                            counts = await getLinkedDevices(sock, members.map(p => extractJid(p.id)));
                        } catch (err) {
                            console.error("[SCAN] خطأ:", err);
                            await sock.sendMessage(jid, {
                                text: formatMsg("🔎 نَـتِـيـجَـة الـبَـحْـث", [
                                    `❌ فشل الفحص`,
                                    `⚠️ السبب: ${err.message}`
                                ])
                            });
                            continue;
                        }

                        const linked = members.filter(p => (counts.get(extractJid(p.id)) || 0) > 0);
                        const total = linked.reduce((sum, p) => sum + (counts.get(extractJid(p.id)) || 0), 0);

                        console.log(`[SCAN] Members: ${members.length}, Linked: ${linked.length}, Devices: ${total}`);

                        if (linked.length === 0) {
                            await sock.sendMessage(jid, {
                                text: formatMsg("🔎 نَـتِـيـجَـة الـبَـحْـث", [
                                    `👥 الأعضاء: ${members.length}`,
                                    `🔌 عندهم أجهزة مرتبطة: 0`,
                                    `📱 مجموع الأجهزة: 0`,
                                    `✅ من غير أجهزة: ${members.length}`,
                                    LINE,
                                    "✅ لا يوجد أعضاء لديهم أجهزة مرتبطة."
                                ])
                            });
                            continue;
                        }

                        const summary = [
                            `👥 عدد الأعضاء: ${members.length}`,
                            `🔌 عندهم أجهزة مرتبطة: ${linked.length}`,
                            `📱 مجموع الأجهزة: ${total}`,
                            `✅ من غير أجهزة: ${members.length - linked.length}`
                        ];

                        const CHUNK = 30;
                        for (let i = 0; i < linked.length; i += CHUNK) {
                            const part = linked.slice(i, i + CHUNK);
                            const lines = part.map((p, n) => {
                                const pNum = cleanNumber(p.id);
                                const isAdm = p.admin === "admin" || p.admin === "superadmin";
                                return `*${i + n + 1}* - @${pNum} • 🔌 ${counts.get(extractJid(p.id))}${isAdm ? " 👑" : ""}`;
                            });
                            const title = i === 0 ? "🔎 نَـتِـيـجَـة الـبَـحْـث" : "🔌 الأَعْـضَـاء (تَـكْـمِـلَـة)";
                            const body = i === 0 ? [...summary, LINE, ...lines] : lines;
                            await sock.sendMessage(jid, {
                                text: formatMsg(title, body),
                                mentions: part.map(p => getActionableJid(fresh, p.id))
                            });
                        }
                        continue;
                    }

                    // ================= ✅ .بحث_طرد ================= //
                    if (cmd === "بحث_طرد" || cmd === "بحث طرد") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh) continue;
                        if (!isBotAdmin(sock, fresh)) {
                            await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) });
                            continue;
                        }

                        const s = getGroupSettings(jid);
                        s.autoKickLinked = true; saveData();

                        const candidates = fresh.participants.filter(p => {
                            if (isBotParticipant(sock, p)) return false;
                            if (isMemberAdmin(fresh, p.id)) return false;
                            if (isTargetOwnerOrElite(p.id)) return false;
                            const pKey = getUnifiedKey(fresh, p.id);
                            if ((s.goldenAdmins || []).includes(pKey)) return false;
                            return true;
                        });

                        await sock.sendMessage(jid, {
                            text: formatMsg("🔎 جَـارٍ الـفَـحْـص", [
                                `⏳ جاري فحص ${candidates.length} عضو...`,
                                `⚡ سيتم الطرد التلقائي للأعضاء المرتبطين بأجهزة.`
                            ])
                        });

                        const counts = await getLinkedDevices(sock, candidates.map(p => extractJid(p.id)));
                        const toKick = candidates.filter(p => (counts.get(extractJid(p.id)) || 0) > 0);

                        console.log(`[KICK-SCAN] Candidates: ${candidates.length}, To kick: ${toKick.length}`);

                        let kicked = 0;
                        for (const p of toKick) {
                            const pJid = extractJid(p.id);
                            const pNum = cleanNumber(p.id);
                            try {
                                await sock.groupParticipantsUpdate(jid, [pJid], "remove");
                                kicked++;
                                console.log(`[KICK-SCAN] Kicked ${pNum}`);
                            } catch (e) {
                                console.error(`[KICK-SCAN] Failed ${pNum}:`, e.message);
                            }
                        }

                        addGroupLog(jid, `بحث_طرد: طرد ${kicked} عضو`, fresh.subject);
                        await sock.sendMessage(jid, {
                            text: formatMsg("🚫 طَـرْد الأجْـهِـزَة الـمُـرتَـبِـطَـة", [
                                "✅ تم تفعيل الطرد التلقائي للأعضاء الجدد.",
                                `🔌 تم فحص: ${candidates.length} عضو`,
                                `⚡ تم طرد: ${kicked} عضو`,
                                LINE,
                                "📌 أي عضو جديد سيتم فحصه تلقائياً."
                            ])
                        });
                        continue;
                    }

                    if (cmd === "بحث_ايقاف" || cmd === "بحث ايقاف") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        const s = getGroupSettings(jid);
                        s.autoKickLinked = false; saveData();
                        addGroupLog(jid, `إيقاف الطرد التلقائي`, meta?.subject);
                        await sock.sendMessage(jid, { text: formatMsg("🚫 إيـقـاف الـطَّـرْد", ["✅ تم إيقاف الطرد التلقائي."]) });
                        continue;
                    }

                    if (cmd === "ذهبي الغاء" || cmd.startsWith("ذهبي الغاء ")) {
                        if (!isGroup) continue;
                        if (!senderIsPrimaryOwner) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh) continue;
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("👑 الـذَّهـبِـيُّـون", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        if (!Array.isArray(s.goldenAdmins)) s.goldenAdmins = [];
                        const removed = s.goldenAdmins.includes(tKey);
                        s.goldenAdmins = s.goldenAdmins.filter(x => x !== tKey); saveData();
                        addGroupLog(jid, `إزالة (${tNum}) من الذهبيين`, fresh.subject);
                        await sock.sendMessage(jid, {
                            text: formatMsg("👑 الـذَّهـبِـيُّـون", [removed ? `❌ تم إزالة @${tNum}.` : `⚠️ @${tNum} ليس في القائمة.`]),
                            mentions: [tJid]
                        });
                        continue;
                    }
                    if (cmd === "ذهبي قائمه" || cmd === "ذهبي قائمة") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        const s = getGroupSettings(jid);
                        const list = (s.goldenAdmins || []).length > 0
                            ? s.goldenAdmins.map((j, i) => `*${i + 1}* - @${cleanNumber(j)}`).join("\n")
                            : "لا يوجد مشرفون ذهبيون مسجلون.";
                        await sock.sendMessage(jid, {
                            text: formatMsg("👑 الـذَّهـبِـيُّـون", [list, LINE, "📌 .ذهبي مع منشن للإضافة"]),
                            mentions: (s.goldenAdmins || []).map(j => `${j}@s.whatsapp.net`)
                        });
                        continue;
                    }
                    if (cmd === "ذهبي" || cmd.startsWith("ذهبي ")) {
                        if (!isGroup) continue;
                        if (!senderIsPrimaryOwner) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh) continue;
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("👑 الـذَّهـبِـيُّـون", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        if (!Array.isArray(s.goldenAdmins)) s.goldenAdmins = [];
                        if (!s.goldenAdmins.includes(tKey)) {
                            s.goldenAdmins.push(tKey); saveData();
                            addGroupLog(jid, `إضافة (${tNum}) للذهبيين`, fresh.subject);
                        }
                        await sock.sendMessage(jid, {
                            text: formatMsg("👑 الـذَّهـبِـيُّـون", [`✅ تم إضافة @${tNum}.`, "🛡️ يمكنه ترقية/تنزيل بدون قيود."]),
                            mentions: [tJid]
                        });
                        continue;
                    }

                    if (cmd === "كتم" || cmd.startsWith("كتم ")) {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        if (!isGroup) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("🔇 الـكَـتْـم", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        if (!s.muted.includes(tKey)) { s.muted.push(tKey); saveData(); }
                        addGroupLog(jid, `كتم (${tNum})`, fresh?.subject);
                        await sock.sendMessage(jid, { text: formatMsg("🔇 الـكَـتْـم", [`👤 @${tNum}`, "✅ تم الكتم."]), mentions: [tJid] });
                        continue;
                    }
                    if (cmd === "يكفي" || cmd.startsWith("يكفي ")) {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        if (!isGroup) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("🔊 الـكَـتْـم", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        s.muted = s.muted.filter(u => u !== tKey && u !== cleanKey(tRaw)); saveData();
                        addGroupLog(jid, `فك كتم (${tNum})`, fresh?.subject);
                        await sock.sendMessage(jid, { text: formatMsg("🔊 الـكَـتْـم", [`👤 @${tNum}`, "✅ تم فك الكتم."]), mentions: [tJid] });
                        continue;
                    }

                    const isKick = cmd === "بنعال" || cmd.startsWith("بنعال ") || cmd === "طرد" || cmd.startsWith("طرد ");
                    const isWarn = cmd === "انذار" || cmd.startsWith("انذار ");
                    const isMercy = cmd === "رحمه" || cmd.startsWith("رحمه ");
                    const isDemote = cmd === "سحب" || cmd.startsWith("سحب ");
                    const isPromote = cmd === "رفع" || cmd.startsWith("رفع ");
                    const isClose = cmd === "قفل";
                    const isOpen = cmd === "فتح";
                    const isApproveAll = cmd === "قبول الكل" || cmd === "قبول كل";
                    const isApproveCount = cmd.startsWith("قبول ") && !isApproveAll;

                    if (isKick || isWarn || isMercy || isDemote || isPromote || isClose || isOpen || isApproveAll || isApproveCount) {
                        if (!isGroup) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh || (!isMemberAdmin(fresh, sender) && !senderIsOwnerOrElite && !senderIsGolden)) continue;
                        const s = getGroupSettings(jid);
                        const botHasAdmin = isBotAdmin(sock, fresh);

                        if (isDemote || isPromote) {
                            const senderKeyFresh = getUnifiedKey(fresh, sender);
                            const isGolden = (s.goldenAdmins || []).includes(senderKeyFresh);
                            if (!isGolden && !senderIsOwnerOrElite) {
                                const actSender = getActionableJid(fresh, sender);
                                await sock.groupParticipantsUpdate(jid, [actSender], "demote").catch(() => {});
                                const tRaw = resolveTarget(ctx, text, fresh);
                                if (isPromote && tRaw) {
                                    const tJid = getActionableJid(fresh, tRaw);
                                    await sock.groupParticipantsUpdate(jid, [tJid], "demote").catch(() => {});
                                }
                                addGroupLog(jid, `(تلقائي) سحب إشراف من (${senderNum})`, fresh.subject);
                                await sock.sendMessage(jid, {
                                    text: formatMsg("🛡️ حِـمَـايَـة الإِشْـرَاف", [
                                        `⚠️ محاولة ${isPromote ? "ترقية" : "تنزيل"} غير مصرح بها!`,
                                        `👤 الفاعل: @${senderNum}`,
                                        `⚡ تم سحب إشرافك.`
                                    ]),
                                    mentions: [actSender]
                                });
                                continue;
                            }
                        }

                        if (isKick) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("👞 أَمْـر الـطَّـرْد", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                            if (isMemberAdmin(fresh, tJid) && !senderIsOwnerOrElite) { await sock.sendMessage(jid, { text: formatMsg("👞 أَمْـر الـطَّـرْد", ["⚠️ لا يمكن طرد مشرف."]) }); continue; }
                            await sock.groupParticipantsUpdate(jid, [tJid], "remove");
                            addGroupLog(jid, `طرد (${tNum})`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("👞 تَـنْـفِـيـذ الـطَّـرْد", [`👤 @${tNum}`, "⚡ تم الطرد."]), mentions: [tJid] });
                            continue;
                        }

                        if (isDemote) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("🔻 سَـحْـب الإِشْـرَاف", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                            if (!isMemberAdmin(fresh, tJid)) { await sock.sendMessage(jid, { text: formatMsg("🔻 سَـحْـب الإِشْـرَاف", [`⚠️ @${tNum} ليس مشرفاً.`]), mentions: [tJid] }); continue; }
                            await sock.groupParticipantsUpdate(jid, [tJid], "demote");
                            addGroupLog(jid, `سحب إشراف (${tNum})`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("🔻 سَـحْـب الإِشْـرَاف", [`👤 @${tNum}`, "⚡ تم التنزيل."]), mentions: [tJid] });
                            continue;
                        }

                        if (isPromote) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("🔺 رَفْـع مُـشْـرِف", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                            if (isMemberAdmin(fresh, tJid)) { await sock.sendMessage(jid, { text: formatMsg("🔺 رَفْـع مُـشْـرِف", [`⚠️ @${tNum} مشرف بالفعل.`]), mentions: [tJid] }); continue; }
                            await sock.groupParticipantsUpdate(jid, [tJid], "promote");
                            addGroupLog(jid, `ترقية (${tNum})`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("🔺 رَفْـع مُـشْـرِف", [`👤 @${tNum}`, "👑 تمت الترقية."]), mentions: [tJid] });
                            continue;
                        }

                        if (isClose) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            await sock.groupSettingUpdate(jid, "announcement");
                            addGroupLog(jid, `قفل المجموعة`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("🔒 إِغْـلَاق", ["🔒 تم القفل."]) });
                            continue;
                        }

                        if (isOpen) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            await sock.groupSettingUpdate(jid, "not_announcement");
                            addGroupLog(jid, `فتح المجموعة`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("🔓 فَـتْـح", ["🔓 تم الفتح."]) });
                            continue;
                        }

                        if (isApproveAll || isApproveCount) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️ تَـنْـبِـيـه", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            try {
                                const pending = await sock.groupRequestParticipantsList(jid);
                                if (!pending || pending.length === 0) { await sock.sendMessage(jid, { text: formatMsg("👥 طَـلَـبَـات", ["📂 لا توجد طلبات معلقة."]) }); continue; }
                                let targets = [];
                                if (isApproveAll) targets = pending;
                                else {
                                    const m = cmd.replace(/^قبول\s*/, "").trim().match(/^([0-9]+)/);
                                    const cnt = m ? parseInt(m[1], 10) : 0;
                                    if (!cnt || cnt <= 0) { await sock.sendMessage(jid, { text: formatMsg("👥 قَـبُـول", ["⚠️ مثال: .قبول 2"]) }); continue; }
                                    targets = [...pending].sort(() => 0.5 - Math.random()).slice(0, cnt);
                                }
                                const jidsToApprove = targets.map(r => r.jid || r.id || r);
                                await sock.groupRequestParticipantsUpdate(jid, jidsToApprove, "approve");
                                addGroupLog(jid, `قبول (${jidsToApprove.length}) طلب`, fresh.subject);
                                await sock.sendMessage(jid, { text: formatMsg("👥 قَـبُـول", [`✅ تم قبول ${jidsToApprove.length} طلب.`, `📊 متبقٍ: ${Math.max(0, pending.length - jidsToApprove.length)}`]) });
                            } catch (err) {
                                await sock.sendMessage(jid, { text: formatMsg("👥 طَـلَـبَـات", ["❌ تعذّر قبول الطلبات."]) });
                            }
                            continue;
                        }

                        if (isWarn) {
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("⚠️ إنذار", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tKey = getUnifiedKey(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || tKey;
                            s.warnings[tKey] = (s.warnings[tKey] || 0) + 1;
                            const w = s.warnings[tKey]; saveData();
                            if (w >= 3) {
                                delete s.warnings[tKey]; saveData();
                                if (botHasAdmin) {
                                    await sock.groupParticipantsUpdate(jid, [tJid], "remove");
                                    addGroupLog(jid, `طرد (${tNum}) - 3/3 إنذارات`, fresh.subject);
                                    await sock.sendMessage(jid, { text: formatMsg("⚠️ إنذار", [`👤 @${tNum}`, "3/3", "⚡ تم الطرد."]), mentions: [tJid] });
                                }
                            } else {
                                addGroupLog(jid, `إنذار (${w}/3) لـ (${tNum})`, fresh.subject);
                                await sock.sendMessage(jid, { text: formatMsg("⚠️ إنذار", [`👤 @${tNum}`, `${w}/3`]), mentions: [tJid] });
                            }
                            continue;
                        }

                        if (isMercy) {
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("🕊️ رحمة", ["⚠️ حدد العضو."]) }); continue; }
                            const m = cmd.replace(/^رحمه\s*/, "").match(/^([0-9]+)/);
                            const cnt = m ? Math.max(1, parseInt(m[1], 10)) : 1;
                            const tJid = getActionableJid(fresh, tRaw);
                            const tKey = getUnifiedKey(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || tKey;
                            const oldW = s.warnings[tKey] || 0;
                            const newW = Math.max(0, oldW - cnt);
                            if (newW === 0) delete s.warnings[tKey]; else s.warnings[tKey] = newW;
                            saveData();
                            addGroupLog(jid, `إزالة (${oldW - newW}) إنذار عن (${tNum})`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("🕊️ إِزَالَـة", [`👤 @${tNum}`, `➖ ${oldW - newW}`, `🔢 ${newW}/3`]), mentions: [tJid] });
                            continue;
                        }
                    }
                }

                // ================= Protection ================= //
                if (!isGroup) continue;
                const s = getGroupSettings(jid);
                if (!s.protection || senderIsOwnerOrElite || senderIsGolden) continue;

                const c = msg.message.ephemeralMessage?.message || msg.message.viewOnceMessage?.message || msg.message.viewOnceMessageV2?.message || msg.message;
                const isContact = Boolean(c.contactMessage || c.contactsArrayMessage);
                const isLink = /https?:\/\/|wa\.me\/|chat\.whatsapp\.com\/|www\./i.test(text);
                const isSticker = Boolean(c.stickerMessage);

                if (!isContact && !isLink && !isSticker) continue;

                const fresh = await getGroupMeta(sock, jid, true);
                if (!fresh || !isBotAdmin(sock, fresh)) continue;
                if (isMemberAdmin(fresh, sender)) continue;
                const senderKeyForProt = getUnifiedKey(fresh, sender);
                if ((s.goldenAdmins || []).includes(senderKeyForProt)) continue;
                const actSender = getActionableJid(fresh, sender);

                if (isSticker) {
                    const sk = `${jid}:${senderKey}`;
                    let stTimes = stickerTracker.get(sk) || [];
                    const now = Date.now();
                    stTimes = stTimes.filter(t => now - t < 5000);
                    stTimes.push(now);
                    stickerTracker.set(sk, stTimes);
                    if (stTimes.length >= 10) {
                        await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
                        if (!s.muted.includes(senderKey)) { s.muted.push(senderKey); saveData(); }
                        stickerTracker.set(sk, []);
                        addGroupLog(jid, `كتم تلقائي (${senderNum}) - 10 ملصقات`, fresh.subject);
                        await sock.sendMessage(jid, { text: formatMsg("🔇 حِـمَـايَـة الـمُـلْـصَـقَـات", [`👤 @${senderNum}`, "⚡ تم كتمك."]), mentions: [actSender] });
                    }
                    continue;
                }

                if (isContact) {
                    await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
                    const lockId = `${jid}:${senderKey}`;
                    if (!kickLocks.has(lockId)) {
                        kickLocks.add(lockId);
                        try {
                            await sock.groupParticipantsUpdate(jid, [actSender], "remove");
                            addGroupLog(jid, `طرد (${senderNum}) - جهة اتصال`, fresh.subject);
                            await sock.sendMessage(jid, { text: formatMsg("🚫 حِـمَـايَـة جِـهَـات الاتِّـصَـال", [`👤 @${senderNum}`, "⚡ تم الطرد."]), mentions: [actSender] });
                        } catch {}
                        setTimeout(() => kickLocks.delete(lockId), 8000);
                    }
                    continue;
                }

                if (isLink) {
                    await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
                    s.warnings[senderKey] = (s.warnings[senderKey] || 0) + 1;
                    const w = s.warnings[senderKey]; saveData();
                    if (w >= 3) {
                        delete s.warnings[senderKey]; saveData();
                        await sock.groupParticipantsUpdate(jid, [actSender], "remove").catch(() => {});
                        addGroupLog(jid, `طرد (${senderNum}) - 3/3 روابط`, fresh.subject);
                        await sock.sendMessage(jid, { text: formatMsg("⚠️ إِنْـذَار رَوَابِـط", [`👤 @${senderNum}`, "3/3", "⚡ تم الطرد."]), mentions: [actSender] });
                    } else {
                        addGroupLog(jid, `إنذار (${w}/3) لـ (${senderNum}) - رابط`, fresh.subject);
                        await sock.sendMessage(jid, { text: formatMsg("⚠️ إِنْـذَار رَوَابِـط", [`👤 @${senderNum}`, `${w}/3`, "🗑️ حُذف."]), mentions: [actSender] });
                    }
                }
            } catch (e) { console.error("⚠️ خطأ:", e?.message || e); }
        }
    });
}

const processedMsgIds = new Set();
const kickLocks = new Set();
const stickerTracker = new Map();

async function restoreAllSessions() {
    let restored = 0;
    for (let i = 1; i <= MAX_SESSIONS; i++) {
        const sessionPath = `./session_${i}`;
        if (fs.existsSync(path.join(sessionPath, "creds.json"))) {
            console.log(`♻️ استعادة الجلسة #${i}...`);
            await startSession(i);
            restored++;
        }
    }
    if (fs.existsSync("./session") && !fs.existsSync("./session_1") && !activeSessions.has(1)) {
        try {
            fs.renameSync("./session", "./session_1");
            console.log("♻️ ترحيل الجلسة القديمة إلى session_1");
            await startSession(1);
            restored++;
        } catch {}
    }
    console.log(`✅ تم استعادة ${restored} جلسة من أصل ${MAX_SESSIONS}`);
}

// ================= Telegram ================= //
const tgWaiting = new Map();

function tgMainCaption() {
    return `✨ 『 ${BOT_NAME} 』 ✨\n\n👋 *Welcome to ${BOT_NAME}*\n🔥 *The ultimate WhatsApp management tool.*\n\n👇 *Please click the "Link WhatsApp Account" button below to get started.* 🥂`;
}
function tgMainKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback("🔗 Link WhatsApp Account 🔗", "link_new")],
        [Markup.button.callback("📊 Bot Status", "list_sessions"), Markup.button.callback("💡 Help", "tg_help")]
    ]);
}

async function sendTgMainMenu(ctx, edit = false) {
    const caption = tgMainCaption();
    const kb = tgMainKeyboard();
    const extra = { parse_mode: "Markdown", ...kb };

    if (edit && ctx.updateType === "callback_query") {
        try { await ctx.editMessageCaption(caption, extra); return; } catch {}
        try { await ctx.editMessageText(caption, extra); return; } catch {}
    }

    if (TG_MENU_IMAGE) {
        try {
            await ctx.replyWithPhoto({ source: fs.createReadStream(TG_MENU_IMAGE) }, { caption, parse_mode: "Markdown", ...kb });
            return;
        } catch (e) { console.error("[TG] image send failed:", e.message); }
    }
    await ctx.reply(caption, extra).catch((e) => console.error("[TG] menu send failed:", e.message));
}

tgBot.command(["start", "menu"], async (ctx) => { await sendTgMainMenu(ctx, false); });
tgBot.action("btn_home", async (ctx) => { try { await ctx.answerCbQuery(); } catch {} await sendTgMainMenu(ctx, true); });
tgBot.action("link_new", async (ctx) => {
    try { await ctx.answerCbQuery(); } catch {}
    if (activeSessions.size >= MAX_SESSIONS) return ctx.reply(`❌ Maximum sessions reached (${MAX_SESSIONS}).`);
    tgWaiting.set(ctx.from.id, { step: "phone" });
    await ctx.reply(`📌 *How to link your account*\n\n📱 Send your phone number with country code.\n📍 Example: \`967770000000\``, { parse_mode: "Markdown" });
});

tgBot.action("list_sessions", async (ctx) => {
    try { await ctx.answerCbQuery(); } catch {}
    let text;
    if (activeSessions.size === 0) {
        text = `📊 *Bot Status*\n\n🔴 *No active sessions.*\n\n👥 *Active:* 0/${MAX_SESSIONS}`;
    } else {
        const lines = [];
        for (const [id, s] of activeSessions) {
            const num = cleanNumber(s.sock.user?.id || "");
            const status = s.sock.user ? "🟢 Online" : "🟡 Connecting";
            lines.push(`#${id} • +${num} • ${status}`);
        }
        text = `📊 *Bot Status*\n\n${lines.join("\n")}\n\n👥 *Active:* ${activeSessions.size}/${MAX_SESSIONS}`;
    }
    const kb = Markup.inlineKeyboard([[Markup.button.callback("🏠 Back to Main Menu", "btn_home")]]);
    try { await ctx.editMessageCaption(text, { parse_mode: "Markdown", ...kb }); }
    catch { try { await ctx.editMessageText(text, { parse_mode: "Markdown", ...kb }); } catch { await ctx.reply(text, { parse_mode: "Markdown", ...kb }); } }
});

tgBot.action("tg_help", async (ctx) => {
    try { await ctx.answerCbQuery(); } catch {}
    const helpText = `💡 *${BOT_NAME} Help Guide*\n\n1️⃣ *🔗 Link:* Click it, send your phone number with country code.\n2️⃣ *📊 Status:* View active sessions.\n3️⃣ *WhatsApp:* Use \`.اوامر\` inside groups.\n\n⚠️ *Tips:*\n• Max sessions: ${MAX_SESSIONS}\n• Each needs a unique number`;
    const kb = Markup.inlineKeyboard([[Markup.button.callback("🏠 Back to Main Menu", "btn_home")]]);
    try { await ctx.editMessageCaption(helpText, { parse_mode: "Markdown", ...kb }); }
    catch { try { await ctx.editMessageText(helpText, { parse_mode: "Markdown", ...kb }); } catch { await ctx.reply(helpText, { parse_mode: "Markdown", ...kb }); } }
});

tgBot.on("text", async (ctx) => {
    const userId = ctx.from.id;
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) return;
    const state = tgWaiting.get(userId);
    if (!state) return;
    if (state.step === "phone") {
        const phone = text.replace(/[^0-9]/g, "");
        if (phone.length < 9 || phone.length > 15) return ctx.reply("❌ Invalid phone number. Example: 967770000000");
        let freeSlot = null;
        for (let i = 1; i <= MAX_SESSIONS; i++) {
            if (!activeSessions.has(i) && !fs.existsSync(`./session_${i}`)) { freeSlot = i; break; }
        }
        if (!freeSlot) { tgWaiting.delete(userId); return ctx.reply("❌ No free slots."); }
        tgWaiting.delete(userId);
        await ctx.reply(`⏳ Linking +${phone} in session #${freeSlot}...`);
        await startSession(freeSlot, phone, userId);
    }
});
tgBot.catch((err) => { console.error("[TG]", err?.message || err); });

// ================= Start ================= //
(async () => {
    console.log(`🚀 تشغيل ${BOT_NAME}...`);
    tgBot.launch({ dropPendingUpdates: true }).then(() => console.log("🤖 Telegram bot online")).catch((e) => console.error("❌ TG launch failed:", e.message || e));
    restoreAllSessions().catch((e) => console.error("restoreSessions:", e));
})();
