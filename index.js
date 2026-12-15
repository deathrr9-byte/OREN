"use strict";

const baileys = require("@whiskeysockets/baileys");
const makeWASocket = baileys.default?.default || baileys.default || baileys.makeWASocket;
const {
    useMultiFileAuthState, DisconnectReason, Browsers, delay,
    fetchLatestBaileysVersion, jidNormalizedUser
} = baileys;

const { Telegraf, Markup } = require("telegraf");
const P = require("pino");
const fs = require("fs");
const path = require("path");
const http = require("http");

// ===== USync (للـ scan) =====
let USyncQuery = null, USyncUser = null, USyncDeviceProtocol = null;
try { USyncQuery = baileys.USyncQuery; USyncUser = baileys.USyncUser; USyncDeviceProtocol = baileys.USyncDeviceProtocol; } catch (e) {}
if (!USyncDeviceProtocol) try { USyncDeviceProtocol = require("@whiskeysockets/baileys/lib/WAUSync/Protocols/USyncDeviceProtocol").default; } catch (e) {}
if (!USyncQuery) try { USyncQuery = require("@whiskeysockets/baileys/lib/WAUSync/USyncQuery").default; } catch (e) {}
if (!USyncUser) try { USyncUser = require("@whiskeysockets/baileys/lib/WAUSync/USyncUser").default; } catch (e) {}
console.log("[INIT] USync:", Boolean(USyncQuery && USyncUser && USyncDeviceProtocol));

process.on("uncaughtException", (e) => console.error("[uncaught]", e?.message || e));
process.on("unhandledRejection", (e) => console.error("[unhandled]", e?.message || e));

// ===== Constants =====
const BOT_NAME = "『 𝑨.𝑳.𝑺 🔱 𝑷𝑹𝑶𝑻𝑬𝑪𝑻 』";
const LINE = "❐═━━━═╊⊰🔱⊱╉═━━━═❐";
const FOOTER = "> «🔱 𝑨.𝑳.𝑺 𝑷𝑹𝑶𝑻𝑬𝑪𝑻»";
const TG_TOKEN = process.env.TG_TOKEN || "9149860611:AAFwLMw-zrwmYFsfI3bYqaIUfNT64pSvk4g";
const MAX_SESSIONS = 10;
const DATA_FILE = "./oren_data.json";
const tgBot = new Telegraf(TG_TOKEN);

// ===== HTTP server (Render) =====
const PORT = process.env.PORT || 3000;
const activeSessions = new Map();
const isConnecting = new Set();
const sessionPhones = new Map();
http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`AL-S PROTECT | Sessions: ${activeSessions.size}/${MAX_SESSIONS}`);
}).listen(PORT, "0.0.0.0", () => console.log(`🌐 HTTP on port ${PORT}`));

// ===== formatMsg =====
function formatMsg(title, details) {
    const lines = Array.isArray(details) ? details.join("\n") : details;
    if (title) return `${LINE}\n\n『 ${title} 』\n\n${lines}\n\n${LINE}\n${FOOTER}`;
    return `${LINE}\n\n${lines}\n\n${LINE}\n${FOOTER}`;
}

// ===== Images =====
function findImagePath(name) {
    for (const p of [
        path.join(__dirname, name), path.join(__dirname, "images", name),
        path.join(process.cwd(), name),
        `/sdcard/MyBot/${name}`, `/storage/emulated/0/MyBot/${name}`
    ]) if (fs.existsSync(p)) return p;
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

// ===== Menus =====
const MENUS = {
    main: formatMsg("القائمة الرئيسية", [
        "❐ أوامر الحماية", "❐ أوامر المالك", "❐ أوامر الكتم", "❐ أوامر عامة"
    ]),
    protection: formatMsg("أوامر الحماية", [
        ".حماية تشغيل", ".بحث", ".بحث_طرد", ".بحث_دائم", ".بحث_ايقاف", ".اضف [رسالة]"
    ]),
    owner: formatMsg("أوامر المالك", [
        ".المالك تشغيل", ".المالك الغاء", ".معلومات", ".السجل", ".سجل",
        ".النخبه", ".ذهبي", ".ذهبي الغاء", ".ذهبي قائمة"
    ]),
    mute: formatMsg("أوامر الكتم", [".كتم", ".يكفي"]),
    public: formatMsg("أوامر عامة", [
        ".بنعال", ".طرد", ".إنذار", ".رحمه 1", ".سحب", ".رفع",
        ".قفل", ".فتح", ".قبول 2", ".قبول الكل"
    ])
};

// ===== Database =====
function loadData() {
    try {
        if (!fs.existsSync(DATA_FILE)) {
            const init = { ownerMode: true, elite: [], groups: {} };
            fs.writeFileSync(DATA_FILE, JSON.stringify(init, null, 2));
            return init;
        }
        const p = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
        if (!p || typeof p !== "object") return { ownerMode: true, elite: [], groups: {} };
        if (typeof p.ownerMode !== "boolean") p.ownerMode = true;
        if (!Array.isArray(p.elite)) p.elite = [];
        if (!p.groups || typeof p.groups !== "object") p.groups = {};
        return p;
    } catch { return { ownerMode: true, elite: [], groups: {} }; }
}
let botData = loadData();
function saveData() { try { fs.writeFileSync(DATA_FILE, JSON.stringify(botData, null, 2)); } catch {} }

function getGroupSettings(jid) {
    if (!botData.groups[jid]) {
        botData.groups[jid] = {
            name: "", protection: false, autoKickLinked: false, permanentScan: false,
            kickMessage: "", goldenAdmins: [], muted: [], warnings: {}, logs: [], adminLogs: []
        };
        saveData();
    }
    const g = botData.groups[jid];
    if (typeof g.protection !== "boolean") g.protection = false;
    if (typeof g.autoKickLinked !== "boolean") g.autoKickLinked = false;
    if (typeof g.permanentScan !== "boolean") g.permanentScan = false;
    if (typeof g.kickMessage !== "string") g.kickMessage = "";
    if (!Array.isArray(g.goldenAdmins)) g.goldenAdmins = [];
    if (!Array.isArray(g.muted)) g.muted = [];
    if (!g.warnings || typeof g.warnings !== "object") g.warnings = {};
    if (!Array.isArray(g.logs)) g.logs = [];
    if (!Array.isArray(g.adminLogs)) g.adminLogs = [];
    return g;
}

function formatTimestamp(ts = Date.now()) {
    const d = new Date(ts), pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function addGroupLog(groupId, text, gName = "") {
    if (!groupId?.endsWith("@g.us")) return;
    const s = getGroupSettings(groupId);
    if (gName) s.name = gName;
    const now = Date.now();
    s.logs.push({ timestamp: now, timeStr: formatTimestamp(now), event: text });
    if (s.logs.length > 300) s.logs = s.logs.slice(-300);
    saveData();
}

function logAdminAction(groupId, action, actor, target, details = "") {
    if (!groupId?.endsWith("@g.us")) return;
    if (!botData.groups[groupId]) getGroupSettings(groupId);
    const g = botData.groups[groupId];
    if (!Array.isArray(g.adminLogs)) g.adminLogs = [];
    let actorVal;
    if (actor === "auto_scan" || actor === "bot" || actor === "unknown") actorVal = actor;
    else actorVal = actor ? cleanNumber(actor) : "unknown";
    g.adminLogs.push({
        timestamp: Date.now(), action, actor: actorVal,
        target: target ? cleanNumber(target) : null, details
    });
    if (g.adminLogs.length > 500) g.adminLogs = g.adminLogs.slice(-500);
    saveData();
}

// ===== Helpers =====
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
function withTimeout(promise, ms) {
    let t;
    const timeout = new Promise((_, reject) => { t = setTimeout(() => reject(new Error("timeout")), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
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
    const str = extractJid(targetJid), key = cleanKey(str), num = cleanNumber(str);
    return meta.participants.find((p) => {
        const pId = extractJid(p.id), pLid = extractJid(p.lid);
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
    if (!sock?.user || !sender) return false;
    const botNum = cleanNumber(sock.user.id);
    const botLid = sock.user.lid ? cleanKey(sock.user.lid) : "";
    const senderKey = cleanKey(sender);
    return (botNum && senderNum && botNum === senderNum) || (botLid && senderKey && botLid === senderKey);
}
function isOwnerOrElite(sock, msg, sender) {
    if (isPrimaryOwner(sock, msg, sender)) return true;
    const senderNum = cleanNumber(sender), senderKey = cleanKey(sender);
    if (!Array.isArray(botData.elite)) botData.elite = [];
    return botData.elite.some((el) => el === senderNum || el === senderKey);
}
function isTargetOwnerOrElite(jid) {
    const num = cleanNumber(jid), key = cleanKey(jid), pre = getPreconfiguredPhone();
    if (pre && num && (pre === num || num.endsWith(pre))) return true;
    if (!Array.isArray(botData.elite)) botData.elite = [];
    return botData.elite.some((el) => el === num || el === key);
}
function isBotParticipant(sock, participant) {
    if (!sock?.user || !participant) return false;
    const botNum = cleanNumber(sock.user.id);
    const pNum = cleanNumber(participant.id);
    return Boolean(botNum && pNum && botNum === pNum);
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

// ===== getLinkedDevices (USync + sock.query) =====
async function getLinkedDevices(sock, jids) {
    const result = new Map();
    if (!Array.isArray(jids) || jids.length === 0) return result;

    if (USyncQuery && USyncUser && USyncDeviceProtocol && typeof sock.executeUSyncQuery === "function") {
        try {
            const query = new USyncQuery().withDeviceProtocol();
            for (const jid of jids) query.withUser(new USyncUser().withId(jid));
            const res = await withTimeout(sock.executeUSyncQuery(query), 15000);
            const users = [];
            if (Array.isArray(res)) users.push(...res);
            else if (res && Array.isArray(res.list)) users.push(...res.list);
            else if (res && res.users) {
                if (Array.isArray(res.users)) users.push(...res.users);
                else users.push(...Object.values(res.users));
            }
            for (const u of users) {
                const uJid = extractJid(u.jid || u.id || u.user);
                if (!uJid) continue;
                let devices = [];
                const candidates = [u.deviceList, u.devices, u.result, u];
                for (const c of candidates) {
                    if (!c) continue;
                    if (Array.isArray(c)) { devices = c; break; }
                    if (Array.isArray(c.list)) { devices = c.list; break; }
                    if (Array.isArray(c.deviceList)) { devices = c.deviceList; break; }
                }
                const companions = devices.filter((d) => {
                    const id = d && (d.id ?? d.deviceId ?? d.device);
                    return id !== undefined && String(id) !== "0";
                });
                result.set(uJid, companions.length);
                result.set(jidNormalizedUser(uJid), companions.length);
                result.set(cleanNumber(uJid), companions.length);
            }
            if (result.size > 0) return result;
        } catch (e) { console.log("[USync] failed:", e.message); }
    }

    const BATCH = 3, TIMEOUT = 8000;
    for (let i = 0; i < jids.length; i += BATCH) {
        const batch = jids.slice(i, i + BATCH);
        await Promise.all(batch.map(async (jid) => {
            try {
                const num = cleanNumber(jid);
                if (!num || num.length < 8) { result.set(jid, 0); return; }
                const cleanJid = `${num}@s.whatsapp.net`;
                const res = await withTimeout(sock.query({
                    tag: "iq", attrs: { to: "s.whatsapp.net", type: "get", xmlns: "encrypt" },
                    content: [{ tag: "key", attrs: { jid: cleanJid }, content: [{ tag: "device-list" }] }]
                }), TIMEOUT);
                if (!res) { result.set(jid, 0); return; }
                const deviceIds = [];
                const walk = (node) => {
                    if (!node || typeof node !== "object") return;
                    if ((node.tag || node.name) === "device") {
                        const id = node.attrs?.id ?? node.attrs?.device;
                        if (id !== undefined) deviceIds.push(String(id));
                        return;
                    }
                    if (Array.isArray(node.content)) node.content.forEach(walk);
                    else if (node.content && typeof node.content === "object" && !Buffer.isBuffer(node.content)) walk(node.content);
                };
                walk(res);
                const companions = deviceIds.filter((id) => id !== "0");
                result.set(jid, companions.length);
                result.set(jidNormalizedUser(jid), companions.length);
                result.set(cleanNumber(jid), companions.length);
            } catch (e) {
                console.log(`[QUERY] ${jid}: ${e.message}`);
                result.set(jid, 0);
            }
        }));
        if (i + BATCH < jids.length) await delay(150);
    }
    return result;
}

// ===== sendKickMessage =====
async function sendKickMessage(sock, jid) {
    const g = getGroupSettings(jid);
    if (!g.kickMessage) return;
    try {
        await sock.sendMessage(jid, { text: g.kickMessage });
        await delay(300);
    } catch (e) {}
}

// ===== Permanent scan =====
const permanentScanTimers = new Map();

async function runPermanentScan(sock, jid) {
    const g = getGroupSettings(jid);
    if (!g.permanentScan) return;
    try {
        const meta = await getGroupMeta(sock, jid, true);
        if (!meta || !isBotAdmin(sock, meta)) return;
        const candidates = meta.participants.filter((p) => {
            if (isBotParticipant(sock, p)) return false;
            if (p.admin === "admin" || p.admin === "superadmin") return false;
            if (isTargetOwnerOrElite(p.id)) return false;
            const pKey = getUnifiedKey(meta, p.id);
            if ((g.goldenAdmins || []).includes(pKey)) return false;
            return true;
        });
        if (candidates.length === 0) return;
        console.log(`[PERM] scanning ${candidates.length} in ${jid}`);
        const counts = await getLinkedDevices(sock, candidates.map((p) => extractJid(p.id)));
        const linked = candidates.filter((p) => {
            const n = counts.get(extractJid(p.id)) || counts.get(jidNormalizedUser(extractJid(p.id))) || counts.get(cleanNumber(p.id)) || 0;
            return n > 0;
        });
        for (const p of linked) {
            try {
                const n = counts.get(extractJid(p.id)) || counts.get(jidNormalizedUser(extractJid(p.id))) || counts.get(cleanNumber(p.id)) || 0;
                await sendKickMessage(sock, jid);
                await sock.groupParticipantsUpdate(jid, [extractJid(p.id)], "remove");
                logAdminAction(jid, "remove", "auto_scan", p.id, `بحث دائم - ${n} جهاز`);
                console.log(`[PERM] Kicked ${cleanNumber(p.id)} (${n})`);
                await delay(700);
            } catch (e) { console.error("[PERM] kick fail:", e.message); }
        }
    } catch (e) { console.error("[PERM]", e.message); }
}

async function startPermanentScan(sock, jid) {
    const g = getGroupSettings(jid);
    g.permanentScan = true;
    g.autoKickLinked = true;
    saveData();
    if (permanentScanTimers.has(jid)) clearInterval(permanentScanTimers.get(jid));
    await runPermanentScan(sock, jid);
    const timer = setInterval(() => {
        const s = activeSessions.values().next().value;
        if (s?.sock) runPermanentScan(s.sock, jid).catch(e => console.error("[PERM-TIMER]", e.message));
    }, 60000);
    permanentScanTimers.set(jid, timer);
    console.log(`[PERM] Started for ${jid}`);
}

function stopPermanentScan(jid) {
    if (permanentScanTimers.has(jid)) {
        clearInterval(permanentScanTimers.get(jid));
        permanentScanTimers.delete(jid);
    }
    const g = getGroupSettings(jid);
    g.permanentScan = false;
    saveData();
    console.log(`[PERM] Stopped for ${jid}`);
}

// ===== Handle new participants =====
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

            if ((settings.autoKickLinked || settings.permanentScan) && meta && isBotAdmin(sock, meta) && !isMemberAdmin(meta, jid) && !isTargetOwnerOrElite(jid)) {
                try {
                    const counts = await getLinkedDevices(sock, [jid]);
                    const linkedCount = counts.get(jid) || counts.get(jidNormalizedUser(jid)) || counts.get(mNum) || 0;
                    if (linkedCount > 0) {
                        await sendKickMessage(sock, groupId);
                        await sock.groupParticipantsUpdate(groupId, [actJid], "remove").catch(() => {});
                        logAdminAction(groupId, "remove", "auto_scan", jid, `عضو جديد - ${linkedCount} جهاز`);
                        addGroupLog(groupId, `(فحص تلقائي) طرد عضو جديد (${mNum}) - ${linkedCount} جهاز`, gTitle);
                        await sock.sendMessage(groupId, {
                            text: formatMsg("🚫 طرد تلقائي", [
                                `👤 العضو: @${mNum}`,
                                `🔌 الأجهزة المرتبطة: ${linkedCount}`,
                                `⚡ تم الطرد تلقائياً.`
                            ]), mentions: [actJid]
                        }).catch(() => {});
                    }
                } catch (e) { console.error("AutoKick error:", e); }
            }
        }
    } catch (e) { console.error("⚠️ دخول الأعضاء:", e?.message || e); }
}

// ===== Info command =====
async function handleInfoCmd(sock, replyJid, text, isGroup) {
    const invite = extractInvite(text);
    if (!invite && isGroup) {
        const meta = await getGroupMeta(sock, replyJid, true);
        if (!meta) return sock.sendMessage(replyJid, { text: formatMsg("معلومات", ["❌ تعذّر."]) });
        const total = meta.participants?.length || meta.size || 0;
        const admins = meta.participants?.filter((p) => p.admin === "admin" || p.admin === "superadmin").length || 0;
        return sock.sendMessage(replyJid, {
            text: formatMsg("معلومات المجموعة", [
                `🏷️ الاسم: ${meta.subject || "غير معروف"}`,
                `🆔 المعرف: ${meta.id}`,
                `👥 الأعضاء: ${total}`,
                `👑 المشرفين: ${admins}`,
                `📅 الإنشاء: ${meta.creation ? formatTimestamp(meta.creation * 1000) : "غير متاح"}`,
                `📝 الوصف: ${meta.desc || "لا يوجد"}`
            ])
        });
    }
    if (!invite) return sock.sendMessage(replyJid, { text: formatMsg("معلومات", ["⚠️ أرسل رابط المجموعة في الخاص."]) });
    try {
        const info = await sock.groupGetInviteInfo(invite);
        let full = null;
        if (info.id) try { full = await sock.groupMetadata(info.id); } catch {}
        const src = full || info;
        const total = src.size || src.participants?.length || "غير متاح";
        const admins = full ? src.participants?.filter((p) => p.admin === "admin" || p.admin === "superadmin").length : "غير متاح";
        await sock.sendMessage(replyJid, {
            text: formatMsg("معلومات المجموعة", [
                `🏷️ الاسم: ${src.subject || "غير متاح"}`,
                `🆔 المعرف: ${src.id || "غير متاح"}`,
                `👥 الأعضاء: ${total}`,
                `👑 المشرفين: ${admins}`,
                `📝 الوصف: ${src.desc || "لا يوجد"}`
            ])
        });
    } catch {
        sock.sendMessage(replyJid, { text: formatMsg("معلومات", ["❌ تعذّر استخراج معلومات الرابط."]) });
    }
}

// ===== Private log =====
const logSessions = new Map();

async function handleLogList(sock, chatJid, ownerKey) {
    try {
        const all = Object.keys(botData.groups || {}).filter(id => id.endsWith("@g.us"));
        if (all.length === 0) return sock.sendMessage(chatJid, { text: formatMsg("سجل", ["⚠️ لا توجد مجموعات."]) });
        const entries = all.map((gId, i) => {
            const s = getGroupSettings(gId);
            return { index: i + 1, groupId: gId, name: s.name || `مجموعة (${gId.split("@")[0]})`, count: s.logs?.length || 0 };
        });
        logSessions.set(`${ownerKey}:${chatJid}`, { createdAt: Date.now(), groups: entries });
        const lines = entries.map(e => `*${e.index}* - ${e.name} (${e.count} حدث)`);
        lines.push("📌 أرسل رقم المجموعة لعرض سجلها.");
        sock.sendMessage(chatJid, { text: formatMsg("قائمة المجموعات", lines) });
    } catch { sock.sendMessage(chatJid, { text: formatMsg("سجل", ["❌ تعذّر."]) }); }
}

async function handleLogSelection(sock, chatJid, ownerKey, raw) {
    const session = logSessions.get(`${ownerKey}:${chatJid}`);
    if (!session || Date.now() - session.createdAt > 15 * 60 * 1000) return false;
    const num = parseInt(toEnglishDigits(raw).trim(), 10);
    if (isNaN(num)) return false;
    if (num < 1 || num > session.groups.length) {
        sock.sendMessage(chatJid, { text: formatMsg("خطأ", [`📌 اختر رقماً بين 1 و ${session.groups.length}.`]) });
        return true;
    }
    const sel = session.groups.find(g => g.index === num);
    logSessions.delete(`${ownerKey}:${chatJid}`);
    const logs = [...(getGroupSettings(sel.groupId).logs || [])].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    if (logs.length === 0) { sock.sendMessage(chatJid, { text: formatMsg(`سجل: ${sel.name}`, ["📂 لا توجد أحداث."]) }); return true; }
    const lines = logs.map((l, i) => `${i + 1}. [${l.timeStr || formatTimestamp(l.timestamp)}]\n↳ ${l.event}`);
    const chunks = []; let cur = [], len = 0;
    for (const line of lines) {
        if (cur.length >= 25 || len + line.length > 2800) { chunks.push(cur); cur = []; len = 0; }
        cur.push(line); len += line.length + 1;
    }
    if (cur.length) chunks.push(cur);
    for (let i = 0; i < chunks.length; i++) {
        const title = chunks.length > 1 ? `سجل: ${sel.name} (${i + 1}/${chunks.length})` : `سجل: ${sel.name}`;
        await sock.sendMessage(chatJid, { text: formatMsg(title, chunks[i]) });
    }
    return true;
}

async function sendMenuWithImage(sock, jid, menuKey) {
    const text = MENUS[menuKey];
    const img = IMG[menuKey];
    if (img) { try { return await sock.sendMessage(jid, { image: { url: img }, caption: text }); } catch {} }
    return sock.sendMessage(jid, { text });
}

// ===== Sessions =====
async function startSession(sessionId, phoneOverride = null, tgUserId = null) {
    if (isConnecting.has(sessionId)) { console.log(`⏳ جلسة ${sessionId} قيد الاتصال`); return; }
    if (activeSessions.has(sessionId)) { console.log(`✅ جلسة ${sessionId} نشطة`); return; }

    isConnecting.add(sessionId);
    const sessionPath = `./session_${sessionId}`;
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

    let phone = phoneOverride || sessionPhones.get(sessionId) || null;
    if (!state.creds.registered && !phone) phone = getPreconfiguredPhone();
    if (phone) sessionPhones.set(sessionId, phone);

    let version;
    try { const v = await fetchLatestBaileysVersion(); version = v.version; } catch {}

    const sock = makeWASocket({
        version, auth: state,
        logger: P({ level: "silent" }),
        printQRInTerminal: false,
        browser: Browsers?.ubuntu ? Browsers.ubuntu("Chrome") : ["Ubuntu", "Chrome", "20.0.04"],
        syncFullHistory: false,
        shouldIgnoreJid: (jid) => jid?.endsWith("@broadcast") || jid?.endsWith("@newsletter"),
        markOnlineOnConnect: false,
        connectTimeoutMs: 60000, defaultQueryTimeoutMs: 60000, keepAliveIntervalMs: 30000,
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
                        `🔑 *Pairing Code — Session #${sessionId}*\n\n📌 \`${prettyCode}\`\n\n📱 Phone: +${phone}`,
                        { parse_mode: "Markdown" }
                    ).catch(() => {});
                }
            } catch (e) { console.error(`❌ [جلسة ${sessionId}] فشل:`, e.message); }
        }, 4000);
    }

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
        if (connection === "close") {
            isConnecting.delete(sessionId);
            const code = lastDisconnect?.error?.output?.statusCode;
            activeSessions.delete(sessionId);
            console.log(`🔌 [جلسة ${sessionId}] انقطع (كود ${code || "؟"})`);
            for (const [, timer] of permanentScanTimers) clearInterval(timer);
            permanentScanTimers.clear();
            if (code !== DisconnectReason.loggedOut) setTimeout(() => startSession(sessionId, null, tgUserId), 5000);
            else {
                sessionPhones.delete(sessionId);
                try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
            }
        }
        if (connection === "open") {
            isConnecting.delete(sessionId);
            console.log(`\n✅ [جلسة ${sessionId}] متصل! الرقم: ${cleanNumber(sock.user?.id)}\n`);
            if (tgUserId) {
                await tgBot.telegram.sendMessage(tgUserId,
                    `✅ *Session #${sessionId} linked!*\n📱 Phone: +${cleanNumber(sock.user?.id)}`,
                    { parse_mode: "Markdown" }
                ).catch(() => {});
            }
            setTimeout(async () => {
                for (const [groupId, g] of Object.entries(botData.groups || {})) {
                    if (!g.permanentScan) continue;
                    try {
                        const meta = await sock.groupMetadata(groupId).catch(() => null);
                        if (!meta) continue;
                        const botId = jidNormalizedUser(sock.user?.id || "");
                        const me = meta.participants.find(p => jidNormalizedUser(extractJid(p.id)) === botId);
                        if (me && (me.admin === "admin" || me.admin === "superadmin")) {
                            console.log(`♻️ استعادة البحث الدائم: ${groupId}`);
                            await startPermanentScan(sock, groupId);
                        }
                    } catch (e) {}
                }
            }, 5000);
        }
    });

    sock.ev.on("group-participants.update", async (u) => {
        const { id, participants, action, author } = u;
        if (!id?.endsWith("@g.us")) return;
        groupCache.delete(id);
        console.log(`[EVENT] ${action} in ${id} by ${author || "?"}`);

        if (author && ["add", "remove", "promote", "demote"].includes(action)) {
            for (const raw of participants || []) {
                const target = extractJid(raw);
                if (target) logAdminAction(id, action, author, target);
            }
        }

        if (action === "add" && Array.isArray(participants)) {
            await handleNewParticipants(sock, id, participants);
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
                            if (action === "promote" && Array.isArray(participants)) {
                                for (const raw of participants) {
                                    const pJid = getActionableJid(meta, extractJid(raw));
                                    if (pJid) { await sock.groupParticipantsUpdate(id, [pJid], "demote").catch(() => {}); demotedList.push(pJid); }
                                }
                            }
                            await sock.sendMessage(id, {
                                text: formatMsg("🛡️ حماية الإشراف", [
                                    `⚠️ محاولة ${action === "promote" ? "ترقية" : "تنزيل"} غير مصرح بها!`,
                                    `👤 الفاعل: @${authorNum}`,
                                    `⚡ تم سحب الإشراف تلقائياً.`
                                ]), mentions: demotedList
                            }).catch(() => {});
                        } catch (e) { console.error("auto-demote:", e); }
                    }
                }
            }
        } catch {}
    });

    sock.ev.on("groups.update", async (updates) => {
        for (const update of updates || []) {
            try {
                if (!update.id) continue;
                if (update.subject && update.subjectOwner) {
                    logAdminAction(update.id, "subject", update.subjectOwner, null, `"${update.subject}"`);
                    console.log(`[LOG] subject changed by ${cleanNumber(update.subjectOwner)}`);
                }
                if (update.desc !== undefined && update.descOwner) {
                    logAdminAction(update.id, "desc", update.descOwner, null);
                    console.log(`[LOG] desc changed by ${cleanNumber(update.descOwner)}`);
                }
            } catch {}
        }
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

                // تسجيل مشاركة رابط الجروب من مشرف
                if (isGroup && senderIsGroupAdmin && !msg.key.fromMe && text.includes("chat.whatsapp.com")) {
                    logAdminAction(jid, "link_shared", sender, null, "شارك رابط الجروب");
                }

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

                    // ===== القوائم =====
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

                    // ===== سجل الإدارة =====
                    if (cmd === "سجل" || cmd.startsWith("سجل ")) {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        const g = getGroupSettings(jid);
                        const logs = (g.adminLogs || []).sort((a, b) => b.timestamp - a.timestamp);
                        if (logs.length === 0) {
                            await sock.sendMessage(jid, { text: formatMsg("سجل الإدارة", ["📂 لا توجد أحداث مسجلة."]) });
                            continue;
                        }
                        const recent = logs.slice(0, 50);
                        const actionText = (l) => {
                            switch (l.action) {
                                case "add": return `➕ أضاف @${l.target}`;
                                case "remove": return `❌ طرد @${l.target}${l.details ? ` (${l.details})` : ""}`;
                                case "promote": return `👑 رقّى @${l.target}`;
                                case "demote": return `🔻 نزّل @${l.target}`;
                                case "subject": return `📝 غيّر اسم الجروب${l.details ? ` إلى ${l.details}` : ""}`;
                                case "desc": return `📝 غيّر الوصف`;
                                case "link_shared": return `🔗 شارك رابط الجروب`;
                                default: return l.details || l.action;
                            }
                        };
                        const actorText = (a) => {
                            if (a === "auto_scan") return "🤖 البحث التلقائي";
                            if (a === "unknown") return "غير معروف";
                            if (a === "bot") return "🤖 البوت";
                            return `@${a}`;
                        };
                        const lines = recent.map((l, i) =>
                            `${i + 1}. [${formatTimestamp(l.timestamp)}]\n👤 ${actorText(l.actor)} → ${actionText(l)}`
                        );
                        const mentions = [...new Set(recent.map(l => l.actor).filter(a => a && a !== "unknown" && a !== "auto_scan" && a !== "bot").map(a => `${a}@s.whatsapp.net`))];
                        await sock.sendMessage(jid, { text: formatMsg("سجل الإدارة", lines), mentions });
                        continue;
                    }

                    // ===== السجل الخاص =====
                    if (cmd === "السجل" || cmd.startsWith("السجل ")) {
                        if (!senderIsPrimaryOwner) continue;
                        if (isGroup) continue;
                        await handleLogList(sock, jid, ownerKey); continue;
                    }

                    // ===== النخبة =====
                    if (cmd === "النخبه" || cmd.startsWith("النخبه ")) {
                        if (!senderIsPrimaryOwner) continue;
                        const fresh = isGroup ? await getGroupMeta(sock, jid, true) : null;
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!Array.isArray(botData.elite)) botData.elite = [];
                        if (!tRaw) {
                            const eliteList = botData.elite.length > 0 ? botData.elite.map((e, i) => `*${i + 1}* - @${e}`).join("\n") : "لا يوجد أعضاء نخبة.";
                            await sock.sendMessage(jid, { text: formatMsg("النخبة", [eliteList, "📌 .النخبه مع منشن"]), mentions: botData.elite.map(e => `${e}@s.whatsapp.net`) });
                            continue;
                        }
                        const tKey = fresh ? getUnifiedKey(fresh, tRaw) : cleanKey(tRaw);
                        const tJid = fresh ? getActionableJid(fresh, tRaw) : tRaw;
                        const tNum = cleanNumber(tJid) || tKey;
                        if (botData.elite.includes(tKey) || botData.elite.includes(tNum)) {
                            botData.elite = botData.elite.filter(e => e !== tKey && e !== tNum); saveData();
                            await sock.sendMessage(jid, { text: formatMsg("النخبة", [`👤 @${tNum}`, "❌ تمت الإزالة."]), mentions: [tJid] });
                        } else {
                            botData.elite.push(tNum); saveData();
                            await sock.sendMessage(jid, { text: formatMsg("النخبة", [`👤 @${tNum}`, "👑 تمت الإضافة."]), mentions: [tJid] });
                        }
                        continue;
                    }

                    if (cmd === "المالك تشغيل") {
                        if (!senderIsPrimaryOwner) continue;
                        botData.ownerMode = true; saveData();
                        await sock.sendMessage(jid, { text: formatMsg("وضع المالك", ["✅ تم تفعيل وضع المالك."]) });
                        continue;
                    }
                    if (cmd === "المالك الغاء") {
                        if (!senderIsPrimaryOwner) continue;
                        botData.ownerMode = false; saveData();
                        await sock.sendMessage(jid, { text: formatMsg("وضع المالك", ["✅ تم إلغاء وضع المالك."]) });
                        continue;
                    }

                    if (cmd === "معلومات" || cmd.startsWith("معلومات ")) {
                        if (!senderIsOwnerOrElite) continue;
                        await handleInfoCmd(sock, jid, text, isGroup); continue;
                    }

                    // ===== الحماية =====
                    if (cmd === "حمايه تشغيل") {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        if (!isGroup) continue;
                        const s = getGroupSettings(jid);
                        s.protection = true; saveData();
                        addGroupLog(jid, `تفعيل حماية الروابط`, meta?.subject);
                        await sock.sendMessage(jid, { text: formatMsg("الحماية", ["✅ تم تفعيل الحماية."]) });
                        continue;
                    }

                    // ===== اضف رسالة الطرد =====
                    if (cmd === "اضف" || cmd.startsWith("اضف ")) {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        const rawRest = text.slice(1).trim();
                        const spIdx = rawRest.indexOf(" ");
                        const message = spIdx === -1 ? "" : rawRest.slice(spIdx + 1).trim();
                        if (!message) {
                            await sock.sendMessage(jid, { text: formatMsg("إضافة رسالة", ["⚠️ اكتب الرسالة بعد الأمر.", "مثال: .اضف تم طردك لمخالفة القوانين"]) });
                            continue;
                        }
                        const s = getGroupSettings(jid);
                        s.kickMessage = message;
                        saveData();
                        await sock.sendMessage(jid, { text: formatMsg("إضافة رسالة", ["✅ تم حفظ رسالة الطرد.", `📌 ${message}`]) });
                        continue;
                    }

                    // ===== بحث =====
                    if (cmd === "بحث" || cmd === "سكان" || cmd === "scan") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite && !senderIsGroupAdmin && !senderIsGolden) continue;
                        await handleScan(sock, msg, jid, false, sender);
                        continue;
                    }

                    // ===== بحث_طرد =====
                    if (cmd === "بحث_طرد" || cmd === "بحث طرد" || cmd === "scan_kick") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        await handleScan(sock, msg, jid, true, sender);
                        continue;
                    }

                    // ===== بحث_دائم =====
                    if (cmd === "بحث_دائم" || cmd === "بحث دائم") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh || !isBotAdmin(sock, fresh)) {
                            await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) });
                            continue;
                        }
                        await sock.sendMessage(jid, { text: formatMsg("البحث الدائم", ["⏳ جاري التفعيل والفحص الأولي..."]) });
                        await startPermanentScan(sock, jid);
                        await sock.sendMessage(jid, {
                            text: formatMsg("البحث الدائم", [
                                "✅ تم تفعيل البحث الدائم.",
                                "⏱️ فحص كل 60 ثانية.",
                                "⚡ طرد تلقائي لأي عضو لديه أجهزة.",
                                "📌 فحص فوري لأي عضو جديد.",
                                "لإيقافه: .بحث_ايقاف"
                            ])
                        });
                        continue;
                    }

                    // ===== بحث_ايقاف =====
                    if (cmd === "بحث_ايقاف" || cmd === "بحث ايقاف") {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite) continue;
                        const s = getGroupSettings(jid);
                        s.autoKickLinked = false;
                        stopPermanentScan(jid);
                        await sock.sendMessage(jid, { text: formatMsg("إيقاف", ["✅ تم إيقاف البحث الدائم."]) });
                        continue;
                    }

                    // ===== طرد يدوي =====
                    if (cmd === "طرد" || cmd === "بنعال" || cmd.startsWith("طرد ") || cmd.startsWith("بنعال ")) {
                        if (!isGroup) continue;
                        if (!senderIsOwnerOrElite && !senderIsGroupAdmin && !senderIsGolden) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh) continue;
                        if (!isBotAdmin(sock, fresh)) {
                            await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) });
                            continue;
                        }
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) {
                            await sock.sendMessage(jid, { text: formatMsg("طرد", ["⚠️ حدد العضو بالمنشن أو الرد."]) });
                            continue;
                        }
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                        if (isMemberAdmin(fresh, tJid) && !senderIsOwnerOrElite) {
                            await sock.sendMessage(jid, { text: formatMsg("طرد", ["⚠️ لا يمكن طرد مشرف."]) });
                            continue;
                        }
                        await sendKickMessage(sock, jid);
                        await sock.groupParticipantsUpdate(jid, [tJid], "remove");
                        addGroupLog(jid, `طرد (${tNum})`, fresh.subject);
                        await sock.sendMessage(jid, {
                            text: formatMsg("طرد", [`👤 @${tNum}`, "⚡ تم الطرد."]),
                            mentions: [tJid]
                        });
                        continue;
                    }

                    // ===== ذهبي =====
                    if (cmd === "ذهبي الغاء" || cmd.startsWith("ذهبي الغاء ")) {
                        if (!isGroup) continue;
                        if (!senderIsPrimaryOwner) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        if (!fresh) continue;
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("الذهبيون", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        if (!Array.isArray(s.goldenAdmins)) s.goldenAdmins = [];
                        const removed = s.goldenAdmins.includes(tKey);
                        s.goldenAdmins = s.goldenAdmins.filter(x => x !== tKey); saveData();
                        await sock.sendMessage(jid, {
                            text: formatMsg("الذهبيون", [removed ? `❌ تم إزالة @${tNum}.` : `⚠️ @${tNum} ليس في القائمة.`]),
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
                            : "لا يوجد مشرفون ذهبيون.";
                        await sock.sendMessage(jid, {
                            text: formatMsg("الذهبيون", [list]),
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
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("الذهبيون", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        if (!Array.isArray(s.goldenAdmins)) s.goldenAdmins = [];
                        if (!s.goldenAdmins.includes(tKey)) { s.goldenAdmins.push(tKey); saveData(); }
                        await sock.sendMessage(jid, {
                            text: formatMsg("الذهبيون", [`✅ تم إضافة @${tNum}.`]),
                            mentions: [tJid]
                        });
                        continue;
                    }

                    // ===== كتم =====
                    if (cmd === "كتم" || cmd.startsWith("كتم ")) {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        if (!isGroup) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("الكتم", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        if (!s.muted.includes(tKey)) { s.muted.push(tKey); saveData(); }
                        await sock.sendMessage(jid, { text: formatMsg("الكتم", [`👤 @${tNum}`, "✅ تم الكتم."]), mentions: [tJid] });
                        continue;
                    }
                    if (cmd === "يكفي" || cmd.startsWith("يكفي ")) {
                        if (!senderIsOwnerOrElite && !senderIsGolden) continue;
                        if (!isGroup) continue;
                        const fresh = await getGroupMeta(sock, jid, true);
                        const s = getGroupSettings(jid);
                        const tRaw = resolveTarget(ctx, text, fresh);
                        if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("الكتم", ["⚠️ حدد العضو."]) }); continue; }
                        const tKey = getUnifiedKey(fresh, tRaw);
                        const tJid = getActionableJid(fresh, tRaw);
                        const tNum = cleanNumber(tJid) || tKey;
                        s.muted = s.muted.filter(u => u !== tKey && u !== cleanKey(tRaw)); saveData();
                        await sock.sendMessage(jid, { text: formatMsg("الكتم", [`👤 @${tNum}`, "✅ تم فك الكتم."]), mentions: [tJid] });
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
                                await sock.sendMessage(jid, {
                                    text: formatMsg("🛡️ حماية الإشراف", [`⚠️ محاولة غير مصرح بها!`, `👤 @${senderNum}`, `⚡ تم سحب إشرافك.`]),
                                    mentions: [actSender]
                                });
                                continue;
                            }
                        }

                        if (isKick) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("الطرد", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                            if (isMemberAdmin(fresh, tJid) && !senderIsOwnerOrElite) { await sock.sendMessage(jid, { text: formatMsg("الطرد", ["⚠️ لا يمكن طرد مشرف."]) }); continue; }
                            await sendKickMessage(sock, jid);
                            await sock.groupParticipantsUpdate(jid, [tJid], "remove");
                            await sock.sendMessage(jid, { text: formatMsg("الطرد", [`👤 @${tNum}`, "⚡ تم الطرد."]), mentions: [tJid] });
                            continue;
                        }

                        if (isDemote) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("سحب", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                            if (!isMemberAdmin(fresh, tJid)) { await sock.sendMessage(jid, { text: formatMsg("سحب", [`⚠️ @${tNum} ليس مشرفاً.`]), mentions: [tJid] }); continue; }
                            await sock.groupParticipantsUpdate(jid, [tJid], "demote");
                            await sock.sendMessage(jid, { text: formatMsg("سحب", [`👤 @${tNum}`, "⚡ تم التنزيل."]), mentions: [tJid] });
                            continue;
                        }

                        if (isPromote) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("رفع", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || getUnifiedKey(fresh, tRaw);
                            if (isMemberAdmin(fresh, tJid)) { await sock.sendMessage(jid, { text: formatMsg("رفع", [`⚠️ @${tNum} مشرف بالفعل.`]), mentions: [tJid] }); continue; }
                            await sock.groupParticipantsUpdate(jid, [tJid], "promote");
                            await sock.sendMessage(jid, { text: formatMsg("رفع", [`👤 @${tNum}`, "👑 تمت الترقية."]), mentions: [tJid] });
                            continue;
                        }

                        if (isClose) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            await sock.groupSettingUpdate(jid, "announcement");
                            await sock.sendMessage(jid, { text: formatMsg("إغلاق", ["🔒 تم القفل."]) });
                            continue;
                        }
                        if (isOpen) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            await sock.groupSettingUpdate(jid, "not_announcement");
                            await sock.sendMessage(jid, { text: formatMsg("فتح", ["🔓 تم الفتح."]) });
                            continue;
                        }

                        if (isApproveAll || isApproveCount) {
                            if (!botHasAdmin) { await sock.sendMessage(jid, { text: formatMsg("⚠️", ["❌ البوت ليس مشرفاً."]) }); continue; }
                            try {
                                const pending = await sock.groupRequestParticipantsList(jid);
                                if (!pending || pending.length === 0) { await sock.sendMessage(jid, { text: formatMsg("👥", ["📂 لا توجد طلبات معلقة."]) }); continue; }
                                let targets = [];
                                if (isApproveAll) targets = pending;
                                else {
                                    const m = cmd.replace(/^قبول\s*/, "").trim().match(/^([0-9]+)/);
                                    const cnt = m ? parseInt(m[1], 10) : 0;
                                    if (!cnt || cnt <= 0) { await sock.sendMessage(jid, { text: formatMsg("👥", ["⚠️ مثال: .قبول 2"]) }); continue; }
                                    targets = [...pending].sort(() => 0.5 - Math.random()).slice(0, cnt);
                                }
                                const jidsToApprove = targets.map(r => r.jid || r.id || r);
                                await sock.groupRequestParticipantsUpdate(jid, jidsToApprove, "approve");
                                await sock.sendMessage(jid, { text: formatMsg("قبول", [`✅ تم قبول ${jidsToApprove.length}.`, `📊 متبقٍ: ${Math.max(0, pending.length - jidsToApprove.length)}`]) });
                            } catch { await sock.sendMessage(jid, { text: formatMsg("👥", ["❌ تعذّر."]) }); }
                            continue;
                        }

                        if (isWarn) {
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("إنذار", ["⚠️ حدد العضو."]) }); continue; }
                            const tJid = getActionableJid(fresh, tRaw);
                            const tKey = getUnifiedKey(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || tKey;
                            s.warnings[tKey] = (s.warnings[tKey] || 0) + 1;
                            const w = s.warnings[tKey]; saveData();
                            if (w >= 3) {
                                delete s.warnings[tKey]; saveData();
                                if (botHasAdmin) {
                                    await sendKickMessage(sock, jid);
                                    await sock.groupParticipantsUpdate(jid, [tJid], "remove");
                                    await sock.sendMessage(jid, { text: formatMsg("إنذار", [`👤 @${tNum}`, "3/3", "⚡ تم الطرد."]), mentions: [tJid] });
                                }
                            } else {
                                await sock.sendMessage(jid, { text: formatMsg("إنذار", [`👤 @${tNum}`, `${w}/3`]), mentions: [tJid] });
                            }
                            continue;
                        }

                        if (isMercy) {
                            const tRaw = resolveTarget(ctx, text, fresh);
                            if (!tRaw) { await sock.sendMessage(jid, { text: formatMsg("رحمة", ["⚠️ حدد العضو."]) }); continue; }
                            const m = cmd.replace(/^رحمه\s*/, "").match(/^([0-9]+)/);
                            const cnt = m ? Math.max(1, parseInt(m[1], 10)) : 1;
                            const tJid = getActionableJid(fresh, tRaw);
                            const tKey = getUnifiedKey(fresh, tRaw);
                            const tNum = cleanNumber(tJid) || tKey;
                            const oldW = s.warnings[tKey] || 0;
                            const newW = Math.max(0, oldW - cnt);
                            if (newW === 0) delete s.warnings[tKey]; else s.warnings[tKey] = newW;
                            saveData();
                            await sock.sendMessage(jid, { text: formatMsg("إزالة", [`👤 @${tNum}`, `➖ ${oldW - newW}`, `🔢 ${newW}/3`]), mentions: [tJid] });
                            continue;
                        }
                    }
                }

                // ===== الحماية =====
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
                        await sock.sendMessage(jid, { text: formatMsg("حماية الملصقات", [`👤 @${senderNum}`, "⚡ تم كتمك."]), mentions: [actSender] });
                    }
                    continue;
                }

                if (isContact) {
                    await sock.sendMessage(jid, { delete: msg.key }).catch(() => {});
                    const lockId = `${jid}:${senderKey}`;
                    if (!kickLocks.has(lockId)) {
                        kickLocks.add(lockId);
                        try {
                            await sendKickMessage(sock, jid);
                            await sock.groupParticipantsUpdate(jid, [actSender], "remove");
                            await sock.sendMessage(jid, { text: formatMsg("حماية جهات الاتصال", [`👤 @${senderNum}`, "⚡ تم الطرد."]), mentions: [actSender] });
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
                        await sendKickMessage(sock, jid);
                        await sock.groupParticipantsUpdate(jid, [actSender], "remove").catch(() => {});
                        await sock.sendMessage(jid, { text: formatMsg("إنذار روابط", [`👤 @${senderNum}`, "3/3", "⚡ تم الطرد."]), mentions: [actSender] });
                    } else {
                        await sock.sendMessage(jid, { text: formatMsg("إنذار روابط", [`👤 @${senderNum}`, `${w}/3`, "🗑️ حُذف."]), mentions: [actSender] });
                    }
                }
            } catch (e) { console.error("⚠️ خطأ:", e?.message || e); }
        }
    });

    return sock;
}

// ===== handleScan =====
async function handleScan(sock, msg, jid, kick, sender) {
    const reply = (text, mentions = []) => sock.sendMessage(jid, { text, mentions }, { quoted: msg }).catch(() => {});
    const meta = await sock.groupMetadata(jid).catch(() => null);
    if (!meta) return reply("❌ فشل جلب بيانات المجموعة.");

    const botId = jidNormalizedUser(sock.user?.id || "");
    const members = meta.participants.filter((p) => {
        const pJid = jidNormalizedUser(extractJid(p.id));
        if (pJid === botId) return false;
        if (kick && (p.admin === "admin" || p.admin === "superadmin")) return false;
        return true;
    });

    await reply(`🔎 جاري فحص الأجهزة المرتبطة لـ ${members.length} عضو...`);

    const counts = await getLinkedDevices(sock, members.map((p) => extractJid(p.id)));

    const linked = members.filter((p) => {
        const n = counts.get(extractJid(p.id)) || counts.get(jidNormalizedUser(extractJid(p.id))) || counts.get(cleanNumber(p.id)) || 0;
        return n > 0;
    });

    const total = linked.reduce((sum, p) => {
        const n = counts.get(extractJid(p.id)) || counts.get(jidNormalizedUser(extractJid(p.id))) || counts.get(cleanNumber(p.id)) || 0;
        return sum + n;
    }, 0);

    console.log(`[SCAN] members=${members.length} linked=${linked.length} devices=${total}`);

    if (linked.length === 0) {
        return reply(
            `🔎 نتيجة الفحص:\n\n` +
            `👥 الأعضاء المفحوصين: ${members.length}\n` +
            `🔌 لديهم أجهزة مرتبطة: 0\n` +
            `📱 مجموع الأجهزة: 0\n\n` +
            `✅ لا يوجد أعضاء لديهم أجهزة مرتبطة.`
        );
    }

    const lines = linked.map((p, i) => {
        const num = cleanNumber(p.id);
        const n = counts.get(extractJid(p.id)) || counts.get(jidNormalizedUser(extractJid(p.id))) || counts.get(cleanNumber(p.id)) || 0;
        const isAdm = p.admin === "admin" || p.admin === "superadmin";
        return `${i + 1}. @${num} — 🔌 ${n}${isAdm ? " 👑" : ""}`;
    });

    await reply(
        `🔎 نتيجة الفحص:\n\n` +
        `👥 الأعضاء المفحوصين: ${members.length}\n` +
        `🔌 لديهم أجهزة مرتبطة: ${linked.length}\n` +
        `📱 مجموع الأجهزة المرتبطة: ${total}\n` +
        `━━━━━━━━━━━━\n` +
        lines.join("\n"),
        linked.map((p) => extractJid(p.id))
    );

    if (!kick) return;

    let kicked = 0;
    for (const p of linked) {
        try {
            const n = counts.get(extractJid(p.id)) || counts.get(jidNormalizedUser(extractJid(p.id))) || counts.get(cleanNumber(p.id)) || 0;
            await sendKickMessage(sock, jid);
            await sock.groupParticipantsUpdate(jid, [extractJid(p.id)], "remove");
            kicked++;
            console.log(`[KICK] ${cleanNumber(p.id)}`);
            await delay(700);
        } catch (e) {
            console.error(`[KICK] فشل ${cleanNumber(p.id)}:`, e.message);
        }
    }

    await reply(`⚡ تم طرد ${kicked} من ${linked.length} عضو لديهم أجهزة مرتبطة.`);
}

// ===== Restore sessions =====
const processedMsgIds = new Set();
const kickLocks = new Set();
const stickerTracker = new Map();

async function restoreAllSessions() {
    let restored = 0;
    for (let i = 1; i <= MAX_SESSIONS; i++) {
        const sp = `./session_${i}`;
        if (fs.existsSync(path.join(sp, "creds.json"))) {
            console.log(`♻️ استعادة الجلسة #${i}...`);
            await startSession(i);
            restored++;
        }
    }
    if (fs.existsSync("./session") && !fs.existsSync("./session_1") && !activeSessions.has(1)) {
        try { fs.renameSync("./session", "./session_1"); await startSession(1); restored++; } catch {}
    }
    console.log(`✅ استعادة ${restored}/${MAX_SESSIONS}`);
}

// ===== Telegram (بدون زر فصل الجلسة) =====
const tgWaiting = new Map();
function tgMainCaption() {
    return `✨ 『 ${LINE} 』 ✨\n\n👋 *Welcome to ${BOT_NAME}*\n🔥 *The ultimate WhatsApp management tool.*\n\n👇 *Click "Link WhatsApp Account" to start.* 🥂`;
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
        try { await ctx.replyWithPhoto({ source: fs.createReadStream(TG_MENU_IMAGE) }, { caption, parse_mode: "Markdown", ...kb }); return; } catch {}
    }
    await ctx.reply(caption, extra).catch(() => {});
}
tgBot.command(["start", "menu"], async (ctx) => { await sendTgMainMenu(ctx, false); });
tgBot.action("btn_home", async (ctx) => { try { await ctx.answerCbQuery(); } catch {} await sendTgMainMenu(ctx, true); });
tgBot.action("link_new", async (ctx) => {
    try { await ctx.answerCbQuery(); } catch {}
    if (activeSessions.size >= MAX_SESSIONS) return ctx.reply(`❌ Max sessions (${MAX_SESSIONS}).`);
    tgWaiting.set(ctx.from.id, { step: "phone" });
    await ctx.reply(`📌 *How to link*\n\n📱 Send phone number with country code.\n📍 Example: \`967770000000\``, { parse_mode: "Markdown" });
});
tgBot.action("list_sessions", async (ctx) => {
    try { await ctx.answerCbQuery(); } catch {}
    let text;
    if (activeSessions.size === 0) text = `📊 *Bot Status*\n\n🔴 *No active sessions.*\n\n👥 *Active:* 0/${MAX_SESSIONS}`;
    else {
        const lines = [];
        for (const [id, s] of activeSessions) {
            lines.push(`#${id} • +${cleanNumber(s.sock.user?.id || "")} • ${s.sock.user ? "🟢 Online" : "🟡 Connecting"}`);
        }
        text = `📊 *Bot Status*\n\n${lines.join("\n")}\n\n👥 *Active:* ${activeSessions.size}/${MAX_SESSIONS}`;
    }
    const kb = Markup.inlineKeyboard([[Markup.button.callback("🏠 Back to Main Menu", "btn_home")]]);
    try { await ctx.editMessageCaption(text, { parse_mode: "Markdown", ...kb }); }
    catch { try { await ctx.editMessageText(text, { parse_mode: "Markdown", ...kb }); } catch { await ctx.reply(text, { parse_mode: "Markdown", ...kb }); } }
});
tgBot.action("tg_help", async (ctx) => {
    try { await ctx.answerCbQuery(); } catch {}
    const helpText = `💡 *Help*\n\n1️⃣ *🔗 Link:* Click, send phone with country code.\n2️⃣ *📊 Status:* View active sessions.\n3️⃣ *WhatsApp:* Use \`.اوامر\` inside groups.`;
    const kb = Markup.inlineKeyboard([[Markup.button.callback("🏠 Back to Main Menu", "btn_home")]]);
    try { await ctx.editMessageCaption(helpText, { parse_mode: "Markdown", ...kb }); }
    catch { try { await ctx.editMessageText(helpText, { parse_mode: "Markdown", ...kb }); } catch { await ctx.reply(helpText, { parse_mode: "Markdown", ...kb }); } }
});
tgBot.on("text", async (ctx) => {
    const userId = ctx.from.id, text = ctx.message.text.trim();
    if (text.startsWith("/")) return;
    const state = tgWaiting.get(userId);
    if (!state) return;
    if (state.step === "phone") {
        const phone = text.replace(/[^0-9]/g, "");
        if (phone.length < 9 || phone.length > 15) return ctx.reply("❌ Invalid. Example: 967770000000");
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

// ===== Start =====
(async () => {
    console.log(`🚀 تشغيل ${BOT_NAME}...`);
    tgBot.launch({ dropPendingUpdates: true }).then(() => console.log("🤖 Telegram online")).catch((e) => console.error("❌ TG:", e.message));
    restoreAllSessions().catch((e) => console.error("restore:", e));
})();
