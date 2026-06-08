import TelegramBot from "node-telegram-bot-api";
import { askGroq, type ChatMessage } from "./groq";
import { logger } from "./logger";
import fs from "fs";
import path from "path";

const CS_TOKEN = process.env.CS_BOT_TOKEN || "";
const ADMIN_CHAT_ID = "8430290683";
const MAX_AI_REPLIES = 3;

const STATE_FILE = path.resolve(
  process.env.CS_STATE_DIR || process.env.DATA_DIR || path.join(process.cwd(), ".data"),
  ".cs_state.json",
);

interface ScheduleState {
  manualOffline: boolean;
  schedule: { startHour: number; startMin: number; endHour: number; endMin: number } | null;
  offlineMessage: string;
}

function loadPersistedState(): Partial<ScheduleState> {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, "utf-8");
      return JSON.parse(raw);
    }
  } catch (e) {
    logger.warn("Gagal load cs schedule state dari file, pakai default.");
  }
  return {};
}

function saveState(): void {
  try {
    fs.writeFileSync(
      STATE_FILE,
      JSON.stringify({
        manualOffline: scheduleState.manualOffline,
        schedule: scheduleState.schedule,
      }),
      "utf-8",
    );
  } catch (e) {
    logger.warn("Gagal simpan cs schedule state ke file.");
  }
}

interface UserSession {
  chatId: number;
  username: string;
  firstName: string;
  messages: ChatMessage[];
  aiReplies: number;
  escalated: boolean;
  startedAt: Date;
}

const sessions = new Map<number, UserSession>();
const usernameToChat = new Map<string, number>();

interface LiveChatSession {
  chatId: number;
  username: string;
  firstName: string;
  startedAt: Date;
}

const liveChats = new Map<number, LiveChatSession>();
const blockedLiveChats = new Set<number>();
const inactivityTimers = new Map<number, ReturnType<typeof setTimeout>>();

const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;

function clearInactivityTimer(chatId: number): void {
  const t = inactivityTimers.get(chatId);
  if (t) {
    clearTimeout(t);
    inactivityTimers.delete(chatId);
  }
}

async function autoCloseInactiveSession(chatId: number): Promise<void> {
  if (!liveChats.has(chatId) || !csBot) return;
  const lc = liveChats.get(chatId)!;
  liveChats.delete(chatId);
  blockedLiveChats.delete(chatId);
  inactivityTimers.delete(chatId);

  const name = lc.username ? `${lc.firstName} (@${lc.username})` : lc.firstName;

  await csBot.sendMessage(
    chatId,
    [
      `⏰ *Sesi Live Chat Otomatis Ditutup*`,
      ``,
      `Sesi live chat ditutup karena tidak ada respons dalam *15 menit*.`,
      ``,
      `Jika masih butuh bantuan, tekan *💬 Live Chat dengan Developer* untuk memulai sesi baru.`,
    ].join("\n"),
    { parse_mode: "Markdown", ...mainKeyboard() },
  );

  if (adminBot) {
    await adminBot.sendMessage(
      ADMIN_CHAT_ID,
      [
        `⏰ *Sesi Auto-Closed*`,
        ``,
        `Sesi live chat dengan *${name}* ditutup otomatis karena user tidak merespons dalam 15 menit.`,
        `🆔 Chat ID: \`${chatId}\``,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );
  }
}

function startInactivityTimer(chatId: number): void {
  clearInactivityTimer(chatId);
  const t = setTimeout(() => autoCloseInactiveSession(chatId), INACTIVITY_TIMEOUT_MS);
  inactivityTimers.set(chatId, t);
}

const _defaultOfflineMsg =
  "🔴 *CS Bot Sedang Offline*\n\n" +
  "Maaf, layanan customer service sedang tidak tersedia saat ini.\n\n" +
  "Silakan kembali pada jam operasional atau tekan tombol:\n\n" +
  "*🆘 Hubungi Developer*\n\n" +
  "Untuk meninggalkan pesan kepada tim kami.";

const _persisted = loadPersistedState();
const scheduleState: ScheduleState = {
  manualOffline: _persisted.manualOffline ?? false,
  schedule: _persisted.schedule ?? null,
  offlineMessage: _defaultOfflineMsg,
};

function getJakartaMinutes(): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = parseInt(parts.find((p) => p.type === "hour")!.value) % 24;
  const m = parseInt(parts.find((p) => p.type === "minute")!.value);
  return h * 60 + m;
}

function isOffline(): boolean {
  if (scheduleState.manualOffline) return true;
  if (!scheduleState.schedule) return false;
  const cur = getJakartaMinutes();
  const start = scheduleState.schedule.startHour * 60 + scheduleState.schedule.startMin;
  const end = scheduleState.schedule.endHour * 60 + scheduleState.schedule.endMin;
  return cur < start || cur >= end;
}

export interface SessionInfo {
  chatId: number;
  username: string;
  firstName: string;
  aiReplies: number;
  escalated: boolean;
  startedAt: Date;
  messageCount: number;
}

export function isInLiveChat(chatId: number): boolean {
  return liveChats.has(chatId);
}

export function blockLiveChatUser(chatId: number): void {
  blockedLiveChats.add(chatId);
}

export function unblockLiveChatUser(chatId: number): void {
  blockedLiveChats.delete(chatId);
}

export function isLiveChatBlocked(chatId: number): boolean {
  return blockedLiveChats.has(chatId);
}

export async function sendLiveChatMessage(userChatId: number, text: string): Promise<void> {
  if (!csBot) return;
  await csBot.sendMessage(userChatId, text, { parse_mode: "Markdown" });
}

export async function endLiveChatFromAdmin(userChatId: number): Promise<void> {
  const lc = liveChats.get(userChatId);
  if (!lc || !csBot) return;
  liveChats.delete(userChatId);
  blockedLiveChats.delete(userChatId);
  clearInactivityTimer(userChatId);
  await csBot.sendMessage(
    userChatId,
    [
      `✅ *Sesi Live Chat Selesai*`,
      ``,
      `Developer telah mengakhiri sesi live chat.`,
      `Terima kasih sudah menghubungi kami! 🙏`,
      ``,
      `Tekan *🔄 Mulai Sesi Baru* jika ada pertanyaan lain.`,
    ].join("\n"),
    { parse_mode: "Markdown", ...mainKeyboard() },
  );
}

export function getActiveSessions(): SessionInfo[] {
  return Array.from(sessions.values()).map((s) => ({
    chatId: s.chatId,
    username: s.username,
    firstName: s.firstName,
    aiReplies: s.aiReplies,
    escalated: s.escalated,
    startedAt: s.startedAt,
    messageCount: s.messages.length,
  }));
}

export interface LiveChatInfo {
  chatId: number;
  username: string;
  firstName: string;
  startedAt: Date;
}

export function getLiveChatSessions(): LiveChatInfo[] {
  return Array.from(liveChats.values());
}

export function setCsOnline() {
  scheduleState.manualOffline = false;
  saveState();
}

export function setCsOffline(msg?: string) {
  scheduleState.manualOffline = true;
  if (msg) scheduleState.offlineMessage = msg;
  saveState();
}

export function setCsSchedule(
  startHour: number,
  startMin: number,
  endHour: number,
  endMin: number,
) {
  scheduleState.schedule = { startHour, startMin, endHour, endMin };
  scheduleState.manualOffline = false;
  saveState();
}

export function clearCsSchedule() {
  scheduleState.schedule = null;
  scheduleState.manualOffline = false;
  saveState();
}

export function getCsScheduleStatus(): string {
  if (scheduleState.manualOffline) return "offline-manual";
  if (!scheduleState.schedule) return "online-always";
  const { startHour, startMin, endHour, endMin } = scheduleState.schedule;
  const pad = (n: number) => String(n).padStart(2, "0");
  const label = `${pad(startHour)}:${pad(startMin)} – ${pad(endHour)}:${pad(endMin)} WIB`;
  return isOffline() ? `offline-schedule:${label}` : `online-schedule:${label}`;
}

let csBot: TelegramBot | null = null;
let adminBot: TelegramBot | null = null;


function mainKeyboard() {
  return {
    reply_markup: {
      keyboard: [
        [{ text: "💬 Live Chat dengan Developer" }],
        [{ text: "🆘 Hubungi Developer" }, { text: "🔄 Mulai Sesi Baru" }],
        [{ text: "❓ FAQ" }, { text: "📖 Cara Penggunaan" }],
      ],
      resize_keyboard: true,
      persistent: true,
    },
  };
}

function liveChatKeyboard() {
  return {
    reply_markup: {
      keyboard: [[{ text: "🔚 Akhiri Live Chat" }]],
      resize_keyboard: true,
      persistent: true,
    },
  };
}

function liveChatAdminButtons(userChatId: number) {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: "☕ Sedang Istirahat", callback_data: `lc_break:${userChatId}` },
          { text: "⏳ Sedang Ramai", callback_data: `lc_busy:${userChatId}` },
        ],
        [
          { text: "❌ Akhiri Sesi", callback_data: `lc_end:${userChatId}` },
        ],
      ],
    },
  };
}

function getOrCreateSession(msg: TelegramBot.Message): UserSession {
  const chatId = msg.chat.id;
  if (!sessions.has(chatId)) {
    const username = msg.from?.username ?? "";
    if (username) usernameToChat.set(username.toLowerCase(), chatId);
    sessions.set(chatId, {
      chatId,
      username,
      firstName: msg.from?.first_name ?? "Pengguna",
      messages: [],
      aiReplies: 0,
      escalated: false,
      startedAt: new Date(),
    });
  }
  return sessions.get(chatId)!;
}

function formatChatHistory(session: UserSession): string {
  if (session.messages.length === 0) return "_Belum ada percakapan._";
  return session.messages
    .map((m) => `${m.role === "user" ? "👤 User" : "🤖 AI"}: ${m.content}`)
    .join("\n\n");
}

function userLabel(session: UserSession): string {
  const parts: string[] = [session.firstName];
  if (session.username) parts.push(`(@${session.username})`);
  return parts.join(" ");
}

async function typing(chatId: number) {
  await csBot!.sendChatAction(chatId, "typing");
}

async function escalateToAdmin(session: UserSession) {
  session.escalated = true;

  const history = formatChatHistory(session);
  const waktu = session.startedAt.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const notif =
    `🆘 *Tiket CS Masuk*\n` +
    `${"─".repeat(30)}\n\n` +
    `👤 *Pengguna:* ${userLabel(session)}\n` +
    `🆔 *Chat ID:* \`${session.chatId}\`\n` +
    `🕐 *Waktu Mulai:* ${waktu}\n\n` +
    `${"─".repeat(30)}\n` +
    `📋 *Riwayat Percakapan:*\n\n` +
    `${history}\n\n` +
    `${"─".repeat(30)}\n` +
    `💬 *Balas ke pengguna:*\n` +
    `\`/reply ${session.chatId} pesan kamu\`\n` +
    (session.username ? `atau: \`/reply @${session.username} pesan kamu\`` : "");

  await adminBot!.sendMessage(ADMIN_CHAT_ID, notif, { parse_mode: "Markdown" });

  await csBot!.sendMessage(
    session.chatId,
    `✅ *Pertanyaan Diteruskan ke Developer*\n\n` +
    `Tim developer FanConverter telah menerima laporan kamu dan akan segera menghubungi kamu di sini.\n\n` +
    `⏳ Harap tunggu balasan dari tim kami.\n\n` +
    `Jika ingin mengajukan pertanyaan baru, tekan *🔄 Mulai Sesi Baru*.`,
    { parse_mode: "Markdown", ...mainKeyboard() },
  );
}

const FAQ_TEXT = [
  `❓ *FAQ — FanConverter*`,
  ``,
  `*Q: Apakah FanConverter gratis?*`,
  `A: Ya, 100% gratis tanpa biaya apapun.`,
  ``,
  `*Q: Apakah file saya aman?*`,
  `A: Sangat aman. File diproses langsung di browser kamu dan tidak pernah dikirim ke server manapun *(Zero Privacy Leak)*.`,
  ``,
  `*Q: Format apa saja yang didukung?*`,
  `A: JPG → PDF, PDF → Word, Word → PDF, Excel → PDF, PDF → Excel.`,
  ``,
  `*Q: Kenapa konversi gagal?*`,
  `A: Coba refresh halaman, gunakan browser terbaru (Chrome/Firefox), dan pastikan file tidak rusak atau terlalu besar.`,
  ``,
  `*Q: Berapa ukuran file maksimal?*`,
  `A: Rekomendasi maksimal 50MB untuk hasil terbaik.`,
  ``,
  `━━━━━━━━━━━━━━━━━━━━`,
  `Masih ada pertanyaan lain? Ketik langsung di sini dan saya siap membantu! 😊`,
].join("\n");

const CARA_PENGGUNAAN_TEXT = [
  `📖 *Cara Menggunakan FanConverter*`,
  ``,
  `1️⃣  Buka *fanconverter.qzz.io* di browser`,
  `2️⃣  Pilih jenis konversi yang diinginkan`,
  `     _(JPG ke PDF, PDF ke Word, dst.)_`,
  `3️⃣  Upload file dengan *drag & drop*`,
  `     atau klik tombol pilih file`,
  `4️⃣  Klik tombol *Konversi*`,
  `5️⃣  Tunggu proses selesai _(biasanya beberapa detik)_`,
  `6️⃣  Klik *Download* untuk menyimpan hasilnya`,
  ``,
  `━━━━━━━━━━━━━━━━━━━━`,
  `💡 *Tips Penting:*`,
  ``,
  `• Gunakan Chrome atau Firefox versi terbaru`,
  `• Pastikan JavaScript aktif di browser kamu`,
  `• Semua proses berjalan lokal — file kamu tidak dikirim ke server 🔒`,
  `• Jika tombol tidak merespons, coba refresh halaman`,
  ``,
  `━━━━━━━━━━━━━━━━━━━━`,
  `Ada kendala? Ceritakan di sini dan saya siap membantu! 😊`,
].join("\n");

export function startCsBot(analyticsBotRef: TelegramBot) {
  if (!CS_TOKEN) {
    logger.error("CS_BOT_TOKEN tidak ditemukan, CS bot tidak akan berjalan");
    return;
  }

  adminBot = analyticsBotRef;
  csBot = new TelegramBot(CS_TOKEN, { polling: true });
  logger.info("CS bot started with polling");

  csBot.setMyCommands([
    { command: "start", description: "Mulai / reset sesi baru" },
  ]).catch((e) => logger.error(e, "Gagal set CS bot commands"));

  csBot.onText(/\/start/, async (msg) => {
    if (sessions.has(msg.chat.id)) sessions.delete(msg.chat.id);
    const username = msg.from?.username ?? "";
    if (username) usernameToChat.set(username.toLowerCase(), msg.chat.id);
    const name = msg.from?.first_name ?? "kamu";

    await typing(msg.chat.id);
    await csBot!.sendMessage(
      msg.chat.id,
      [
        `👋 Halo, *${name}!*`,
        ``,
        `Selamat datang di Customer Service *FanConverter* 🎉`,
        ``,
        `Saya adalah asisten AI yang siap membantu kamu dengan segala pertanyaan dan kendala seputar *fanconverter.qzz.io*.`,
        ``,
        `━━━━━━━━━━━━━━━━━━━━`,
        `📌 *Informasi Sesi:*`,
        ``,
        `• AI dapat menjawab hingga *3 pesan* per sesi`,
        `• Jika masalah belum terselesaikan, gunakan tombol:`,
        ``,
        `  *🆘 Hubungi Developer*`,
        ``,
        `• Tim developer akan membalas langsung di sini`,
        ``,
        `━━━━━━━━━━━━━━━━━━━━`,
        `Silakan ceritakan kendala atau pertanyaan kamu! 💬`,
      ].join("\n"),
      { parse_mode: "Markdown", ...mainKeyboard() },
    );
  });

  csBot.on("message", async (msg) => {
    if (!msg.text || msg.text.startsWith("/")) return;
    const chatId = msg.chat.id;
    const text = msg.text;

    const username = msg.from?.username ?? "";
    if (username) usernameToChat.set(username.toLowerCase(), chatId);

    if (text === "🔚 Akhiri Live Chat") {
      if (blockedLiveChats.has(chatId)) {
        await typing(chatId);
        await csBot!.sendMessage(
          chatId,
          [
            `⏳ *Harap Tunggu Balasan Developer*`,
            ``,
            `Kamu tidak dapat mengakhiri sesi ini sekarang karena pesanmu sedang dalam antrian.`,
            `Sesi akan terbuka kembali setelah developer membalas atau mengakhiri sesi.`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }
      if (liveChats.has(chatId)) {
        liveChats.delete(chatId);
        clearInactivityTimer(chatId);
        const name = msg.from?.first_name ?? "Pengguna";
        await adminBot!.sendMessage(
          ADMIN_CHAT_ID,
          [
            `🔚 *Live Chat Diakhiri*`,
            ``,
            `*${name}${msg.from?.username ? ` (@${msg.from.username})` : ""}* telah mengakhiri sesi live chat.`,
            `🆔 Chat ID: \`${chatId}\``,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
      }
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        [
          `✅ *Sesi Live Chat Selesai*`,
          ``,
          `Terima kasih sudah menghubungi tim developer FanConverter! 🙏`,
          ``,
          `Ada pertanyaan lain? Pilih menu di bawah.`,
        ].join("\n"),
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
      return;
    }

    if (liveChats.has(chatId)) {
      if (blockedLiveChats.has(chatId)) {
        await typing(chatId);
        await csBot!.sendMessage(
          chatId,
          [
            `⏳ *Harap Tunggu Balasan Developer*`,
            ``,
            `Pesanmu sebelumnya sedang dalam antrian. Kamu tidak dapat mengirim pesan baru hingga developer membalas.`,
            ``,
            `Terima kasih atas kesabaranmu! 🙏`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }
      clearInactivityTimer(chatId);
      const lc = liveChats.get(chatId)!;
      const name = lc.username ? `${lc.firstName} (@${lc.username})` : lc.firstName;
      await adminBot!.sendMessage(
        ADMIN_CHAT_ID,
        [
          `💬 *Live Chat — ${name}*`,
          `🆔 \`${chatId}\``,
          ``,
          `${text}`,
          ``,
          `━━━━━━━━━━━━━━━━━━━━`,
          `_Balas: /reply ${chatId} pesan_`,
        ].join("\n"),
        { parse_mode: "Markdown", ...liveChatAdminButtons(chatId) },
      );
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        `✅ _Pesan terkirim ke developer._`,
        { parse_mode: "Markdown", ...liveChatKeyboard() },
      );
      return;
    }

    if (isOffline() && text !== "🆘 Hubungi Developer") {
      const status = getCsScheduleStatus();
      const jadwal = status.startsWith("offline-schedule:")
        ? `\n⏰ *Jam layanan:* ${status.substring(status.indexOf(":") + 1)}`
        : "";
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        scheduleState.offlineMessage + jadwal,
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
      return;
    }

    if (text === "💬 Live Chat dengan Developer") {
      if (isOffline()) {
        await typing(chatId);
        const status = getCsScheduleStatus();
        const jadwal = status.startsWith("offline-schedule:")
          ? `\n⏰ *Jam layanan:* ${status.substring(status.indexOf(":") + 1)}`
          : "";
        await csBot!.sendMessage(
          chatId,
          scheduleState.offlineMessage + jadwal,
          { parse_mode: "Markdown", ...mainKeyboard() },
        );
        return;
      }
      const name = msg.from?.first_name ?? "Pengguna";
      const uname = msg.from?.username ?? "";
      liveChats.set(chatId, {
        chatId,
        username: uname,
        firstName: name,
        startedAt: new Date(),
      });
      await adminBot!.sendMessage(
        ADMIN_CHAT_ID,
        [
          `🟢 *Live Chat Dimulai*`,
          ``,
          `*${name}${uname ? ` (@${uname})` : ""}* ingin live chat.`,
          `🆔 Chat ID: \`${chatId}\``,
          ``,
          `Pesan berikutnya dari user akan tampil di sini dengan tombol respons cepat.`,
          `Balas manual: /reply ${chatId} pesan kamu`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        [
          `💬 *Live Chat Terhubung!*`,
          ``,
          `Kamu sekarang terhubung langsung dengan developer FanConverter.`,
          `Tulis pesanmu dan developer akan membalas secepatnya.`,
          ``,
          `Tekan *🔚 Akhiri Live Chat* untuk mengakhiri sesi.`,
        ].join("\n"),
        { parse_mode: "Markdown", ...liveChatKeyboard() },
      );
      return;
    }

    if (text === "🆘 Hubungi Developer") {
      const session = getOrCreateSession(msg);
      if (session.escalated) {
        await typing(chatId);
        await csBot!.sendMessage(
          chatId,
          `⏳ *Pertanyaan kamu sudah diteruskan.*\n\nHarap tunggu balasan dari tim developer FanConverter ya! 🙏`,
          { parse_mode: "Markdown", ...mainKeyboard() },
        );
        return;
      }
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        `⏳ *Menghubungkan ke Developer...*\n\nMohon tunggu sebentar.`,
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
      await escalateToAdmin(session);
      return;
    }

    if (text === "🔄 Mulai Sesi Baru") {
      sessions.delete(chatId);
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        [
          `✅ *Sesi Baru Dimulai*`,
          ``,
          `Silakan ceritakan kendala atau pertanyaan kamu.`,
          `Saya siap membantu! 😊`,
        ].join("\n"),
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
      return;
    }

    if (text === "❓ FAQ") {
      await typing(chatId);
      await csBot!.sendMessage(chatId, FAQ_TEXT, { parse_mode: "Markdown", ...mainKeyboard() });
      return;
    }

    if (text === "📖 Cara Penggunaan") {
      await typing(chatId);
      await csBot!.sendMessage(chatId, CARA_PENGGUNAAN_TEXT, { parse_mode: "Markdown", ...mainKeyboard() });
      return;
    }

    const session = getOrCreateSession(msg);

    if (session.escalated) {
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        [
          `⏳ *Pertanyaan Sedang Diproses*`,
          ``,
          `Pertanyaan kamu sudah diteruskan ke developer dan sedang dalam antrian.`,
          `Harap tunggu balasan dari tim kami ya! 🙏`,
          ``,
          `Jika ingin mengajukan pertanyaan baru, tekan *🔄 Mulai Sesi Baru*.`,
        ].join("\n"),
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
      return;
    }

    session.messages.push({ role: "user", content: text });

    if (session.aiReplies >= MAX_AI_REPLIES) {
      await typing(chatId);
      await csBot!.sendMessage(
        chatId,
        `⚡ *Batas percakapan AI telah tercapai.*\n\nMenghubungkan kamu ke developer...`,
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
      await escalateToAdmin(session);
      return;
    }

    try {
      await typing(chatId);
      const reply = await askGroq(session.messages);
      session.messages.push({ role: "assistant", content: reply });
      session.aiReplies++;

      const sisa = MAX_AI_REPLIES - session.aiReplies;

      const footer =
        sisa === 0
          ? [
              ``,
              `━━━━━━━━━━━━━━━━━━━━`,
              `_Ini adalah balasan terakhir dari AI._`,
              `_Jika masalah belum terselesaikan, tekan tombol:_`,
              ``,
              `_🆘 Hubungi Developer_`,
            ].join("\n")
          : `\n\n_Sisa pertanyaan ke AI: ${sisa}_`;

      await csBot!.sendMessage(chatId, reply + footer, { parse_mode: "Markdown", ...mainKeyboard() });

      if (sisa === 0) {
        setTimeout(async () => {
          if (!session.escalated) {
            await csBot!.sendMessage(
              chatId,
              [
                `❓ *Apakah masalah kamu sudah terselesaikan?*`,
                ``,
                `Jika belum, tekan tombol di bawah dan tim FanConverter akan langsung membantu kamu. 🙏`,
                ``,
                `*🆘 Hubungi Developer*`,
              ].join("\n"),
              { parse_mode: "Markdown", ...mainKeyboard() },
            );
          }
        }, 2500);
      }
    } catch (e) {
      logger.error(e, "Error AI CS bot");
      await csBot!.sendMessage(
        chatId,
        [
          `❌ *Terjadi Gangguan*`,
          ``,
          `Maaf, asisten AI sedang mengalami gangguan. Silakan coba lagi sebentar lagi.`,
          ``,
          `Jika mendesak, tekan tombol berikut untuk langsung terhubung dengan tim kami:`,
          ``,
          `*🆘 Hubungi Developer*`,
        ].join("\n"),
        { parse_mode: "Markdown", ...mainKeyboard() },
      );
    }
  });

  csBot.on("polling_error", (err) => {
    logger.error(err, "CS bot polling error");
  });

  let prevOfflineState: boolean = isOffline();

  setInterval(async () => {
    if (!csBot) return;
    const nowOffline = isOffline();
    if (!prevOfflineState && nowOffline) {
      const activeLiveChats = Array.from(liveChats.values());
      if (activeLiveChats.length > 0) {
        const status = getCsScheduleStatus();
        const jadwalLabel = status.startsWith("offline-schedule:")
          ? status.substring(status.indexOf(":") + 1)
          : null;
        const onlineJam = jadwalLabel ? jadwalLabel.split("–")[0].trim() : null;

        for (const lc of activeLiveChats) {
          try {
            await csBot.sendMessage(
              lc.chatId,
              [
                `🔴 *Layanan CS Masuk Jam Offline*`,
                ``,
                `Maaf, layanan customer service kami saat ini telah memasuki jam offline.`,
                ...(onlineJam ? [`⏰ Layanan akan kembali online pukul *${onlineJam} WIB*.`] : []),
                ``,
                `Sesi live chat kamu tetap tersimpan dan akan dilanjutkan saat layanan kembali online.`,
                `Kamu juga dapat meninggalkan pesan — developer akan membalasnya segera setelah kembali.`,
              ].join("\n"),
              { parse_mode: "Markdown" },
            );
          } catch (e) {
            logger.warn({ chatId: lc.chatId }, "Gagal kirim notif offline ke live chat user");
          }
        }

        if (adminBot) {
          adminBot.sendMessage(
            ADMIN_CHAT_ID,
            [
              `🔴 *Jam Offline Dimulai*`,
              ``,
              `Notifikasi offline dikirim ke *${activeLiveChats.length}* sesi live chat aktif.`,
              `Sesi tetap terbuka dan dilanjutkan saat jam online kembali.`,
            ].join("\n"),
            { parse_mode: "Markdown" },
          ).catch(() => {});
        }
      }
    }
    prevOfflineState = nowOffline;
  }, 60 * 1000);

  logger.info("CS bot ready");
  return csBot;
}

export function registerAdminReplyHandler(analyticsBot: TelegramBot) {
  analyticsBot.onText(/\/reply (\d+) (.+)/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    if (!match) return;

    const targetChatId = parseInt(match[1]);
    const replyText = match[2];

    if (!csBot) {
      await analyticsBot.sendMessage(ADMIN_CHAT_ID, "❌ CS Bot tidak aktif saat ini.");
      return;
    }

    try {
      await csBot.sendMessage(
        targetChatId,
        [
          `💬 *Pesan dari Developer FanConverter*`,
          ``,
          replyText,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      const wasBlocked = blockedLiveChats.has(targetChatId);
      blockedLiveChats.delete(targetChatId);
      if (liveChats.has(targetChatId)) {
        startInactivityTimer(targetChatId);
      }
      await analyticsBot.sendMessage(
        ADMIN_CHAT_ID,
        `✅ Pesan berhasil dikirim ke \`${targetChatId}\`.${wasBlocked ? "\n_User sudah bisa kirim pesan kembali._" : ""}\n_Timer 15 menit dimulai — sesi akan otomatis ditutup jika user tidak merespons._`,
        { parse_mode: "Markdown" },
      );
    } catch (e) {
      logger.error(e, "Gagal kirim reply ke user");
      await analyticsBot.sendMessage(
        ADMIN_CHAT_ID,
        `❌ Gagal mengirim pesan. Kemungkinan user telah memblokir bot atau sesi sudah tidak aktif.`,
      );
    }
  });
}

export function stopCsBot() {
  if (csBot) {
    csBot.stopPolling();
    csBot = null;
  }
}
