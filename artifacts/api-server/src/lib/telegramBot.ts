import TelegramBot from "node-telegram-bot-api";
import cron from "node-cron";
import { mkdirSync, createWriteStream, rmSync, existsSync } from "fs";
import path from "path";
import AdmZip from "adm-zip";
import {
  getStats,
  getStatsRaw,
  getTopPages,
  getTopReferrers,
  getTopDevices,
  getTopCountries,
  getTopCities,
  getTopBrowsers,
  getTopOS,
  getActiveVisitors,
  getPageviewsChart,
} from "./umami";
import {
  getActiveSessions,
  getLiveChatSessions,
  setCsOnline,
  setCsOffline,
  setCsSchedule,
  clearCsSchedule,
  getCsScheduleStatus,
  sendLiveChatMessage,
  endLiveChatFromAdmin,
  blockLiveChatUser,
  unblockLiveChatUser,
} from "./csBot";
import { logger } from "./logger";
import {
  ghGetAuthUser,
  ghListRepos,
  ghGetContents,
  ghUpdateFile,
  ghCreateFile,
  ghCreateRepo,
  ghCreateIssue,
  ghGetCommits,
  ghDeleteFile,
  ghDeleteRepo,
  ghGetProfile,
  ghRenameRepo,
  ghStarRepo,
  ghUnstarRepo,
  ghIsStarred,
  ghSearchRepos,
  ghUploadBuffer,
  ghListWorkflows,
  ghTriggerWorkflow,
  ghGetWorkflowRuns,
  getGithubToken,
  ghGetRepoSize,
  ghDownloadZipball,
  type GhItem,
  type GhRepo,
  type GhFile,
  type GhWorkflow,
} from "./github";
import { chatWithDev, clearDevHistory, getDevHistoryLength } from "./groq";
import {
  detectArchiveType,
  isArchive,
  extractArchive,
  stripRootFolder,
  listFiles as listExtractedFiles,
  readFile as readExtractedFile,
  archiveLabel,
} from "./archiveExtract";
import {
  getVercelToken,
  vListProjects,
  vListDeployments,
  vGetDeployment,
  vDeployFromGitHub,
  vUploadFile,
  vDeployFiles,
  vTriggerRedeploy,
  vDeleteDeployment,
  vDeleteProject,
  walkDir,
  deployStateLabel,
  type VercelProject,
  type VercelDeployment,
} from "./vercel";
import { addReminder, listReminders, deleteReminder, parseReminderInput, startReminderCron } from "./reminder";
import { addNote, listNotes, deleteNote } from "./notes";
import { checkAllSites, getLastStatuses, getServerHealth, startUptimeCron } from "./uptime";
import {
  runShell,
  isAllowedCommand,
  formatShellOutput,
  runTerminalCommand,
  gitStatus,
  gitInit,
  gitAddAll,
  gitCommit,
  gitLog,
  gitRemoteSet,
  gitRemoteGet,
  gitPush,
  gitPull,
  gitSetBranch,
  gitClone,
  getClonePath,
} from "./shell";

const ADMIN_CHAT_ID = "8430290683";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";

let bot: TelegramBot | null = null;

function getPeriodLabel(period: "today" | "week" | "month"): string {
  if (period === "today") return "Hari Ini";
  if (period === "week") return "7 Hari Terakhir";
  return "Bulan Ini";
}

function formatNumber(n: number): string {
  if (!n) return "0";
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "K";
  return n.toString();
}

function formatDuration(seconds: number): string {
  if (!seconds) return "0 detik";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m > 0) return `${m} mnt ${s} dtk`;
  return `${s} detik`;
}

function changeArrow(change: number): string {
  if (change > 0) return `▲${change}`;
  if (change < 0) return `▼${Math.abs(change)}`;
  return `→0`;
}

function buildSparkline(data: Array<{ x: string; y: number }>): string {
  const bars = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
  if (!data || data.length === 0) return "─";
  const values = data.map((d) => d.y);
  const max = Math.max(...values, 1);
  return values
    .slice(-20)
    .map((v) => bars[Math.round((v / max) * (bars.length - 1))])
    .join("");
}

async function buildOverviewMessage(period: "today" | "week" | "month"): Promise<string> {
  const [statsRes, activeRes, chartRes] = await Promise.allSettled([
    getStats(period),
    getActiveVisitors(),
    getPageviewsChart(period),
  ]);

  if (statsRes.status === "rejected") {
    const err = statsRes.reason instanceof Error ? statsRes.reason.message : String(statsRes.reason);
    throw new Error(`Gagal ambil statistik Umami: ${err}`);
  }

  const stats = statsRes.value;
  const active = activeRes.status === "fulfilled" ? activeRes.value : 0;
  const chart = chartRes.status === "fulfilled" ? chartRes.value : { pageviews: [], sessions: [] };

  const label = getPeriodLabel(period);
  const spark = buildSparkline(chart.pageviews);
  const bounceRate =
    stats.visits > 0 ? ((stats.bounces / stats.visits) * 100).toFixed(1) : "0.0";
  const avgDuration =
    stats.visits > 0
      ? formatDuration(Math.round(stats.totaltime / stats.visits))
      : "0 detik";

  const cmp = stats.comparison;

  return (
    `📊 *fanconverter.qzz.io — ${label}*\n\n` +
    `👥 Pengunjung: *${formatNumber(stats.visitors)}* (${changeArrow(cmp.visitors)})\n` +
    `📄 Pageviews: *${formatNumber(stats.pageviews)}* (${changeArrow(cmp.pageviews)})\n` +
    `🔗 Kunjungan: *${formatNumber(stats.visits)}* (${changeArrow(cmp.visits)})\n` +
    `↩️ Bounce Rate: *${bounceRate}%*\n` +
    `⏱️ Rata-rata durasi: *${avgDuration}*\n` +
    `🟢 Aktif sekarang: *${active} pengunjung*\n\n` +
    `📈 Tren pageviews:\n\`${spark}\``
  );
}

async function buildPagesMessage(period: "today" | "week" | "month"): Promise<string> {
  const pages = await getTopPages(period);
  const label = getPeriodLabel(period);

  if (!pages || pages.length === 0) {
    return `📑 *Halaman Teratas — ${label}*\n\nBelum ada data.`;
  }

  const rows = pages
    .slice(0, 10)
    .map((p, i) => `${i + 1}. \`${p.x || "/"}\` — *${formatNumber(p.y)}*`)
    .join("\n");

  return `📑 *Halaman Teratas — ${label}*\n\n${rows}`;
}

async function buildReferrersMessage(period: "today" | "week" | "month"): Promise<string> {
  const refs = await getTopReferrers(period);
  const label = getPeriodLabel(period);

  if (!refs || refs.length === 0) {
    return `🔗 *Sumber Traffic — ${label}*\n\nBelum ada data.`;
  }

  const rows = refs
    .slice(0, 10)
    .map((r, i) => `${i + 1}. ${r.x || "Direct"} — *${formatNumber(r.y)}*`)
    .join("\n");

  return `🔗 *Sumber Traffic — ${label}*\n\n${rows}`;
}

async function buildDevicesMessage(period: "today" | "week" | "month"): Promise<string> {
  const devices = await getTopDevices(period);
  const label = getPeriodLabel(period);

  const deviceEmoji: Record<string, string> = {
    desktop: "🖥️",
    mobile: "📱",
    tablet: "📟",
  };

  if (!devices || devices.length === 0) {
    return `📱 *Perangkat — ${label}*\n\nBelum ada data.`;
  }

  const total = devices.reduce((sum, d) => sum + d.y, 0) || 1;
  const rows = devices
    .map((d) => {
      const pct = ((d.y / total) * 100).toFixed(1);
      const emoji = deviceEmoji[d.x?.toLowerCase()] ?? "💻";
      return `${emoji} ${d.x} — *${formatNumber(d.y)}* (${pct}%)`;
    })
    .join("\n");

  return `📱 *Perangkat — ${label}*\n\n${rows}`;
}

async function buildComparisonMessage(type: "week" | "month"): Promise<string> {
  const now = new Date();

  let currStart: Date, currEnd: Date, prevStart: Date, prevEnd: Date, label: string;

  if (type === "week") {
    currEnd = now;
    currStart = new Date(now);
    currStart.setDate(now.getDate() - 7);
    currStart.setHours(0, 0, 0, 0);

    prevEnd = new Date(currStart);
    prevStart = new Date(currStart);
    prevStart.setDate(prevStart.getDate() - 7);
    prevStart.setHours(0, 0, 0, 0);

    label = "Minggu Ini vs Minggu Lalu";
  } else {
    currEnd = now;
    currStart = new Date(now.getFullYear(), now.getMonth(), 1);

    prevEnd = new Date(currStart);
    prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    label = "Bulan Ini vs Bulan Lalu";
  }

  const [curr, prev] = await Promise.all([
    getStatsRaw(currStart.getTime(), currEnd.getTime()),
    getStatsRaw(prevStart.getTime(), prevEnd.getTime()),
  ]);

  function diff(a: number, b: number): string {
    if (b === 0) return a > 0 ? "🆕 baru" : "─";
    const pct = (((a - b) / b) * 100).toFixed(1);
    if (a > b) return `▲ ${pct}%`;
    if (a < b) return `▼ ${Math.abs(Number(pct))}%`;
    return "→ sama";
  }

  function row(label: string, curr: number, prev: number): string {
    return `${label}\n  Sekarang: *${formatNumber(curr)}* | Sebelumnya: *${formatNumber(prev)}* (${diff(curr, prev)})`;
  }

  const currBounce = curr.visits > 0 ? ((curr.bounces / curr.visits) * 100).toFixed(1) : "0.0";
  const prevBounce = prev.visits > 0 ? ((prev.bounces / prev.visits) * 100).toFixed(1) : "0.0";
  const bounceDir =
    Number(currBounce) < Number(prevBounce)
      ? `▼ lebih baik`
      : Number(currBounce) > Number(prevBounce)
        ? `▲ lebih buruk`
        : `→ sama`;

  return (
    `📊 *Perbandingan — ${label}*\n\n` +
    row("👥 Pengunjung:", curr.visitors, prev.visitors) + "\n\n" +
    row("📄 Pageviews:", curr.pageviews, prev.pageviews) + "\n\n" +
    row("🔗 Kunjungan:", curr.visits, prev.visits) + "\n\n" +
    `↩️ Bounce Rate:\n  Sekarang: *${currBounce}%* | Sebelumnya: *${prevBounce}%* (${bounceDir})`
  );
}

async function buildBrowsersMessage(period: "today" | "week" | "month"): Promise<string> {
  const [browsers, os] = await Promise.all([
    getTopBrowsers(period),
    getTopOS(period),
  ]);
  const label = getPeriodLabel(period);

  const browserEmoji: Record<string, string> = {
    chrome: "🟡",
    firefox: "🦊",
    safari: "🧭",
    edge: "🔵",
    opera: "🔴",
    samsung: "📱",
    ie: "🪟",
  };

  const osEmoji: Record<string, string> = {
    windows: "🪟",
    macos: "🍎",
    ios: "📱",
    android: "🤖",
    linux: "🐧",
    chromeos: "🟡",
  };

  let text = `🖥️ *Browser & OS — ${label}*\n\n`;

  if (browsers && browsers.length > 0) {
    const totalB = browsers.reduce((sum, b) => sum + b.y, 0) || 1;
    text += `*Browser:*\n`;
    text += browsers
      .slice(0, 6)
      .map((b) => {
        const pct = ((b.y / totalB) * 100).toFixed(1);
        const emoji = browserEmoji[b.x?.toLowerCase()] ?? "🌐";
        return `${emoji} ${b.x} — *${formatNumber(b.y)}* (${pct}%)`;
      })
      .join("\n");
  } else {
    text += `*Browser:* belum ada data`;
  }

  text += `\n\n`;

  if (os && os.length > 0) {
    const totalO = os.reduce((sum, o) => sum + o.y, 0) || 1;
    text += `*Sistem Operasi:*\n`;
    text += os
      .slice(0, 6)
      .map((o) => {
        const pct = ((o.y / totalO) * 100).toFixed(1);
        const emoji = osEmoji[o.x?.toLowerCase()] ?? "💻";
        return `${emoji} ${o.x} — *${formatNumber(o.y)}* (${pct}%)`;
      })
      .join("\n");
  } else {
    text += `*Sistem Operasi:* belum ada data`;
  }

  return text;
}

async function buildCountriesMessage(period: "today" | "week" | "month"): Promise<string> {
  const countries = await getTopCountries(period);
  const label = getPeriodLabel(period);

  if (!countries || countries.length === 0) {
    return `🌍 *Negara Pengunjung — ${label}*\n\nBelum ada data.`;
  }

  const total = countries.reduce((sum, c) => sum + c.y, 0) || 1;
  const rows = countries
    .slice(0, 10)
    .map((c, i) => {
      const pct = ((c.y / total) * 100).toFixed(1);
      return `${i + 1}. ${c.x} — *${formatNumber(c.y)}* (${pct}%)`;
    })
    .join("\n");

  return `🌍 *Negara Pengunjung — ${label}*\n\n${rows}`;
}

async function buildCitiesMessage(period: "today" | "week" | "month"): Promise<string> {
  const cities = await getTopCities(period);
  const label = getPeriodLabel(period);

  if (!cities || cities.length === 0) {
    return `🏙️ *Kota Pengunjung — ${label}*\n\nBelum ada data kota.`;
  }

  const total = cities.reduce((sum, c) => sum + c.y, 0) || 1;
  const rows = cities
    .slice(0, 15)
    .map((c, i) => {
      const pct = ((c.y / total) * 100).toFixed(1);
      return `${i + 1}. ${c.x || "Tidak Diketahui"} — *${formatNumber(c.y)}* (${pct}%)`;
    })
    .join("\n");

  return `🏙️ *Kota Pengunjung — ${label}*\n\n${rows}\n\n_Catatan: Data kota berdasarkan IP, bukan lokasi persis pengunjung._`;
}

function buildSessionsMessage(): string {
  const list = getActiveSessions();
  if (list.length === 0) {
    return `💬 *Sesi CS Aktif*\n\nTidak ada sesi aktif saat ini.`;
  }

  const status = getCsScheduleStatus();
  let statusLine = "";
  if (status === "offline-manual") statusLine = "🔴 Status: *Offline (manual)*\n\n";
  else if (status === "online-always") statusLine = "🟢 Status: *Online*\n\n";
  else if (status.startsWith("offline-schedule:")) statusLine = `🔴 Status: *Offline* (jadwal: ${status.substring(status.indexOf(":") + 1)})\n\n`;
  else if (status.startsWith("online-schedule:")) statusLine = `🟢 Status: *Online* (jadwal: ${status.substring(status.indexOf(":") + 1)})\n\n`;

  const rows = list.map((s, i) => {
    const name = s.username ? `${s.firstName} (@${s.username})` : s.firstName;
    const waktu = s.startedAt.toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      timeStyle: "short",
      dateStyle: "short",
    });
    const badge = s.escalated ? "🆘 Eskalasi" : `🤖 AI ${s.aiReplies}/3`;
    return [
      `${i + 1}. *${name}*`,
      `   🆔 \`${s.chatId}\`  |  ${badge}`,
      `   💬 ${s.messageCount} pesan  |  🕐 ${waktu}`,
    ].join("\n");
  }).join("\n\n");

  return `💬 *Sesi CS Aktif — ${list.length} sesi*\n\n${statusLine}${rows}`;
}

async function sendSessionsWithButtons(targetChatId: number): Promise<void> {
  const liveSessions = getLiveChatSessions();
  const aiSessions = getActiveSessions();
  const status = getCsScheduleStatus();

  let statusLine = "";
  if (status === "offline-manual") statusLine = "🔴 Status: *Offline (manual)*";
  else if (status === "online-always") statusLine = "🟢 Status: *Online*";
  else if (status.startsWith("offline-schedule:")) statusLine = `🔴 Status: *Offline* (jadwal: ${status.substring(status.indexOf(":") + 1)})`;
  else if (status.startsWith("online-schedule:")) statusLine = `🟢 Status: *Online* (jadwal: ${status.substring(status.indexOf(":") + 1)})`;

  const totalLive = liveSessions.length;
  const totalAi = aiSessions.filter((s) => !s.escalated).length;
  const totalEscalated = aiSessions.filter((s) => s.escalated).length;

  if (totalLive === 0 && aiSessions.length === 0) {
    await bot!.sendMessage(
      targetChatId,
      `💬 *Sesi CS Aktif*\n\n${statusLine}\n\nTidak ada sesi aktif saat ini.`,
      { parse_mode: "Markdown" },
    );
    return;
  }

  await bot!.sendMessage(
    targetChatId,
    [
      `💬 *Sesi CS Aktif*`,
      ``,
      statusLine,
      ``,
      `🟢 Live Chat: *${totalLive}* sesi`,
      `🤖 AI: *${totalAi}* sesi`,
      `🆘 Eskalasi: *${totalEscalated}* sesi`,
    ].join("\n"),
    { parse_mode: "Markdown" },
  );

  for (const lc of liveSessions) {
    const name = lc.username ? `${lc.firstName} (@${lc.username})` : lc.firstName;
    const waktu = lc.startedAt.toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      timeStyle: "short",
      dateStyle: "short",
    });
    await bot!.sendMessage(
      targetChatId,
      [
        `💬 *Live Chat — ${name}*`,
        `${"─".repeat(30)}`,
        ``,
        `🆔 \`${lc.chatId}\``,
        `🕐 ${waktu}`,
        ``,
        `${"─".repeat(30)}`,
        `_Balas: /reply ${lc.chatId} pesan_`,
      ].join("\n"),
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "☕ Sedang Istirahat", callback_data: `lc_break:${lc.chatId}` },
              { text: "⏳ Sedang Ramai", callback_data: `lc_busy:${lc.chatId}` },
            ],
            [
              { text: "❌ Akhiri Sesi", callback_data: `lc_end:${lc.chatId}` },
            ],
          ],
        },
      },
    );
  }

  const escalated = aiSessions.filter((s) => s.escalated);
  if (escalated.length > 0) {
    const rows = escalated.map((s, i) => {
      const name = s.username ? `${s.firstName} (@${s.username})` : s.firstName;
      const waktu = s.startedAt.toLocaleString("id-ID", {
        timeZone: "Asia/Jakarta",
        timeStyle: "short",
        dateStyle: "short",
      });
      return [
        `${i + 1}. *${name}*`,
        `   🆔 \`${s.chatId}\`  |  💬 ${s.messageCount} pesan  |  🕐 ${waktu}`,
        `   _Balas: /reply ${s.chatId} pesan_`,
      ].join("\n");
    }).join("\n\n");

    await bot!.sendMessage(
      targetChatId,
      `🆘 *Eskalasi Menunggu Balasan*\n\n${rows}`,
      { parse_mode: "Markdown" },
    );
  }
}

function csStatusMessage(): string {
  const status = getCsScheduleStatus();
  if (status === "offline-manual") {
    return `🔴 *CS Bot: Offline* (dimatikan manual)\n\nGunakan /csonline untuk mengaktifkan kembali.`;
  }
  if (status === "online-always") {
    return `🟢 *CS Bot: Online* (selalu aktif)\n\nGunakan /csoffline untuk mematikan atau /csschedule untuk atur jadwal.`;
  }
  const colonIdx = status.indexOf(":");
  const state = status.substring(0, colonIdx);
  const sched = status.substring(colonIdx + 1);
  if (state === "offline-schedule") {
    return `🔴 *CS Bot: Offline* (di luar jam jadwal)\n⏰ Jadwal aktif: *${sched}*\n\nGunakan /csonline untuk override.`;
  }
  return `🟢 *CS Bot: Online* (sesuai jadwal)\n⏰ Jadwal aktif: *${sched}*`;
}

function mainMenuKeyboard() {
  return {
    reply_markup: {
      keyboard: [
        [{ text: "📊 Overview" }, { text: "📑 Halaman Teratas" }],
        [{ text: "🔗 Sumber Traffic" }, { text: "📱 Perangkat" }],
        [{ text: "🌍 Negara" }, { text: "🏙️ Kota" }],
        [{ text: "🖥️ Browser & OS" }, { text: "📈 Perbandingan" }],
        [{ text: "🟢 Pengunjung Aktif" }, { text: "💬 Sesi CS" }],
      ],
      resize_keyboard: true,
      persistent: true,
    },
  };
}

function periodKeyboard(action: string) {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: "Hari Ini", callback_data: `${action}:today` },
          { text: "7 Hari", callback_data: `${action}:week` },
          { text: "Bulan Ini", callback_data: `${action}:month` },
        ],
      ],
    },
  };
}

function comparisonKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: "Minggu Ini vs Minggu Lalu", callback_data: "compare:week" },
        ],
        [
          { text: "Bulan Ini vs Bulan Lalu", callback_data: "compare:month" },
        ],
      ],
    },
  };
}

type Period = "today" | "week" | "month";
type Action = "overview" | "pages" | "referrers" | "devices" | "countries" | "cities" | "browsers" | "compare";

export function getBotInstance(): TelegramBot | null {
  return bot;
}

export function startBot() {
  if (!TOKEN) {
    logger.error("TELEGRAM_BOT_TOKEN tidak ditemukan, bot tidak akan berjalan");
    return;
  }

  bot = new TelegramBot(TOKEN, { polling: true });
  logger.info("Telegram bot started with polling");

  bot.setMyCommands([
    { command: "start", description: "Tampilkan menu utama" },
    { command: "overview", description: "Statistik umum website" },
    { command: "pages", description: "Halaman teratas" },
    { command: "referrers", description: "Sumber traffic" },
    { command: "devices", description: "Perangkat pengunjung" },
    { command: "countries", description: "Negara pengunjung" },
    { command: "cities", description: "Kota pengunjung" },
    { command: "active", description: "Pengunjung aktif sekarang" },
    { command: "sessions", description: "Lihat sesi CS aktif (admin)" },
    { command: "csstatus", description: "Status CS bot (admin)" },
    { command: "csonline", description: "Aktifkan CS bot (admin)" },
    { command: "csoffline", description: "Matikan CS bot (admin)" },
    { command: "csschedule", description: "Atur jadwal CS: HH:MM HH:MM (admin)" },
    { command: "csdebug", description: "Cek state jadwal CS saat ini (admin)" },
    { command: "gh", description: "GitHub Manager — repo, file, issue" },
    { command: "deploy", description: "Trigger GitHub Actions workflow" },
    { command: "cancel", description: "Batalkan operasi GitHub aktif" },
    { command: "ai", description: "Tanya AI (coding, debug, brainstorm)" },
    { command: "aiclear", description: "Hapus riwayat percakapan AI" },
    { command: "remind", description: "Set pengingat: /remind 2h teks atau /remind 14:30 teks" },
    { command: "reminders", description: "Daftar pengingat aktif" },
    { command: "note", description: "Simpan catatan cepat: /note teks" },
    { command: "notes", description: "Lihat semua catatan" },
    { command: "uptime", description: "Cek status website" },
    { command: "health", description: "Cek kesehatan server bot" },
    { command: "terminal", description: "Terminal interaktif: cd, ls, dan semua perintah — CWD persisten" },
    { command: "tq", description: "Keluar dari mode terminal interaktif" },
    { command: "shell", description: "Jalankan perintah shell/git: /shell git status" },
    { command: "gitpush", description: "Push project ke GitHub (wizard interaktif)" },
    { command: "clone", description: "Clone repo GitHub ke workspace: /clone <url> [folder]" },
    { command: "pull", description: "git pull — update repo dari remote (opsional: /pull [folder])" },
    { command: "vdeploy", description: "Deploy ke Vercel — dari GitHub repo atau kirim file ZIP" },
    { command: "help", description: "Daftar semua perintah" },
  ]).catch((e) => logger.error(e, "Gagal set bot commands"));

  bot.onText(/\/start/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) {
      bot!.sendMessage(msg.chat.id, "⛔ Bot ini hanya dapat digunakan oleh developer.");
      return;
    }
    const name = msg.from?.first_name || "kamu";
    bot!.sendMessage(
      msg.chat.id,
      [
        `👋 Halo *${name}*!`,
        ``,
        `Saya bot analytics untuk *fanconverter.qzz.io*.`,
        `Pilih menu di bawah untuk melihat statistik, atau ketik /help untuk daftar perintah.`,
      ].join("\n"),
      { parse_mode: "Markdown", ...mainMenuKeyboard() },
    );
  });

  bot.onText(/\/help/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(
      msg.chat.id,
      [
        `📋 *Daftar Perintah — Analytics Bot*`,
        ``,
        `*📊 Statistik Website:*`,
        `/overview — Statistik umum`,
        `/pages — Halaman teratas`,
        `/referrers — Sumber traffic`,
        `/devices — Perangkat pengunjung`,
        `/countries — Negara pengunjung`,
        `/cities — Kota pengunjung`,
        `/active — Pengunjung aktif sekarang`,
        ``,
        `*💬 Manajemen CS Bot (admin):*`,
        `/sessions — Lihat sesi CS aktif`,
        `/csstatus — Status CS bot`,
        `/csonline — Aktifkan CS bot`,
        `/csoffline — Matikan CS bot`,
        `/csschedule 09:00 22:00 — Atur jadwal online`,
        `/csschedule hapus — Hapus jadwal (24 jam)`,
        `/reply [chatId] [pesan] — Balas ke user CS`,
        ``,
        `*🖥️ Shell & Git:*`,
        `/shell [perintah] — Jalankan perintah (contoh: /shell git status)`,
        `/gitpush — Wizard push project ke GitHub`,
        `/clone [url] [folder] — Clone repo GitHub ke workspace`,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );
  });

  bot.onText(/\/overview/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, "Pilih periode:", periodKeyboard("overview"));
  });
  bot.onText(/\/pages/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, "Pilih periode:", periodKeyboard("pages"));
  });
  bot.onText(/\/referrers/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, "Pilih periode:", periodKeyboard("referrers"));
  });
  bot.onText(/\/devices/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, "Pilih periode:", periodKeyboard("devices"));
  });
  bot.onText(/\/countries/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, "Pilih periode:", periodKeyboard("countries"));
  });

  bot.onText(/\/cities/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, "Pilih periode:", periodKeyboard("cities"));
  });

  bot.onText(/\/active/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    try {
      const active = await getActiveVisitors();
      bot!.sendMessage(msg.chat.id, `🟢 *Pengunjung aktif sekarang:* ${active}`, {
        parse_mode: "Markdown",
      });
    } catch (e) {
      bot!.sendMessage(msg.chat.id, "❌ Gagal mengambil data. Coba lagi nanti.");
      logger.error(e, "Error getting active visitors");
    }
  });

  bot.onText(/\/sessions/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    await sendSessionsWithButtons(msg.chat.id);
  });

  bot.onText(/\/csstatus/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    bot!.sendMessage(msg.chat.id, csStatusMessage(), { parse_mode: "Markdown" });
  });

  bot.onText(/\/csonline/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    setCsOnline();
    bot!.sendMessage(msg.chat.id, `✅ *CS Bot diaktifkan.*\nBot CS sekarang menerima pesan dari pengguna.`, { parse_mode: "Markdown" });
  });

  bot.onText(/\/csoffline/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    setCsOffline();
    bot!.sendMessage(msg.chat.id, `🔴 *CS Bot dimatikan.*\nPengguna yang chat akan mendapat pesan offline.`, { parse_mode: "Markdown" });
  });

  let schedWizardStartHour: number | null = null;

  function buildHourKeyboard(prefix: string): TelegramBot.InlineKeyboardButton[][] {
    const rows: TelegramBot.InlineKeyboardButton[][] = [];
    for (let base = 0; base < 24; base += 6) {
      const row: TelegramBot.InlineKeyboardButton[] = [];
      for (let h = base; h < base + 6; h++) {
        row.push({ text: `${String(h).padStart(2, "0")}:00`, callback_data: `${prefix}:${h}` });
      }
      rows.push(row);
    }
    return rows;
  }

  bot.onText(/\/csschedule/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    schedWizardStartHour = null;
    bot!.sendMessage(
      msg.chat.id,
      `⏰ *Atur Jadwal CS Bot*\n\nPilih *jam mulai* (CS mulai online):`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            ...buildHourKeyboard("cs_sch_sh"),
            [{ text: "🗑️ Hapus Jadwal (aktif 24 jam)", callback_data: "cs_sch_del" }],
          ],
        },
      },
    );
  });

  bot.onText(/\/csdebug/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const status = getCsScheduleStatus();
    const dtParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(new Date());
    const get = (t: string) => dtParts.find((p) => p.type === t)?.value ?? "00";
    const h = String(parseInt(get("hour")) % 24).padStart(2, "0");
    const jamWIB = `${h}:${get("minute")}:${get("second")}`;
    const isOnline = !status.startsWith("offline");
    bot!.sendMessage(
      msg.chat.id,
      [
        `🛠️ *Debug CS Schedule*`,
        ``,
        `🕐 Jam WIB sekarang: \`${jamWIB}\``,
        `📊 Status: \`${status}\``,
        `🔆 CS Bot: *${isOnline ? "🟢 ONLINE" : "🔴 OFFLINE"}*`,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );
  });

  // ── GitHub Integration ─────────────────────────────────────────────────────

  let ghOwner = "";

  const ghState: {
    step: string;
    repo: string;
    path: string;
    sha: string;
    pendingPath: string;
    pendingContent: string;
    pendingTitle: string;
    listing: GhItem[];
    repoListing: GhRepo[];
    reposPage: number;
    pendingUploadName: string;
  } = {
    step: "idle",
    repo: "", path: "", sha: "",
    pendingPath: "", pendingContent: "", pendingTitle: "",
    listing: [], repoListing: [], reposPage: 1,
    pendingUploadName: "",
  };

  function ghReset() {
    Object.assign(ghState, {
      step: "idle", path: "", sha: "",
      pendingPath: "", pendingContent: "", pendingTitle: "",
    });
  }

  async function ghSendError(chatId: number, e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    await bot!.sendMessage(chatId, `❌ *GitHub Error:*\n\`${msg}\``, { parse_mode: "Markdown" });
  }

  async function ghShowMenu(chatId: number) {
    await bot!.sendMessage(
      chatId,
      `🐙 *GitHub Manager*\n\nLogin sebagai: \`${ghOwner || "?"}\``,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "📋 Lihat Repos", callback_data: "gh_repos" }, { text: "🔍 Cari Repo", callback_data: "gh_search" }],
            [{ text: "🆕 Buat Repo Baru", callback_data: "gh_newrepo" }, { text: "👤 Profil", callback_data: "gh_profile" }],
          ],
        },
      },
    );
  }

  async function ghShowRepos(chatId: number, page = 1) {
    try {
      const repos = await ghListRepos(page);
      ghState.repoListing = repos;
      ghState.reposPage = page;
      if (repos.length === 0) {
        await bot!.sendMessage(chatId, "📭 Tidak ada repo ditemukan.");
        return;
      }
      const rows: TelegramBot.InlineKeyboardButton[][] = repos.map((r) => [{
        text: `${r.private ? "🔒" : "🌐"} ${r.name}`,
        callback_data: `gh_r:${r.name}`,
      }]);
      const nav: TelegramBot.InlineKeyboardButton[] = [];
      if (page > 1) nav.push({ text: "⬅️ Prev", callback_data: `gh_rp:${page - 1}` });
      if (repos.length === 10) nav.push({ text: "Next ➡️", callback_data: `gh_rp:${page + 1}` });
      if (nav.length > 0) rows.push(nav);
      rows.push([{ text: "🏠 Menu", callback_data: "gh_menu" }]);
      await bot!.sendMessage(chatId, `📋 *Repos kamu* (halaman ${page}):`, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: rows },
      });
    } catch (e) {
      await ghSendError(chatId, e);
    }
  }

  async function ghShowRepo(chatId: number, repoName: string) {
    ghState.repo = repoName;
    ghState.path = "";
    // Cek status starred paralel dengan mengirim pesan
    const isStarred = ghOwner
      ? await ghIsStarred(ghOwner, repoName).catch(() => false)
      : false;
    const starBtn = isStarred
      ? { text: "⭐ Unstar", callback_data: "gh_unstar" }
      : { text: "☆ Star", callback_data: "gh_star" };
    await bot!.sendMessage(chatId, `📁 *${repoName}*`, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "📂 Browse Files", callback_data: "gh_browse" },
            { text: "📜 Commits", callback_data: "gh_commits" },
          ],
          [
            { text: "🔗 Link Repo", callback_data: "gh_link" },
            starBtn,
          ],
          [
            { text: "✏️ Rename Repo", callback_data: "gh_rename" },
            { text: "🐛 Buat Issue", callback_data: "gh_issue" },
          ],
          [{ text: "📥 Download ZIP", callback_data: `gh_zip:${ghOwner}:${repoName}` }],
          [{ text: "🗑️ Delete Repo", callback_data: "gh_delrepo" }],
          [{ text: "◀️ Repos", callback_data: "gh_repos" }],
        ],
      },
    });
  }

  async function ghShowFile(chatId: number, file: GhFile) {
    ghState.sha = file.sha;
    ghState.path = file.path;
    const raw = Buffer.from(file.content, "base64").toString("utf-8");
    const preview = raw.length > 2800 ? raw.substring(0, 2800) + "\n\n…(terpotong)" : raw;
    const kb = (file.size / 1024).toFixed(1);
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    await bot!.sendMessage(
      chatId,
      `📄 <b>${esc(file.name)}</b> (${kb} KB)\n\n<pre>${esc(preview)}</pre>`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✏️ Edit", callback_data: "gh_edit" },
              { text: "🗑️ Hapus", callback_data: "gh_del" },
            ],
            [{ text: "◀️ Kembali", callback_data: "gh_browse" }],
          ],
        },
      },
    );
  }

  async function ghBrowse(chatId: number) {
    try {
      const contents = await ghGetContents(ghOwner, ghState.repo, ghState.path);
      if (!Array.isArray(contents)) {
        await ghShowFile(chatId, contents as GhFile);
        return;
      }
      const sorted = [...contents].sort((a, b) => {
        if (a.type === b.type) return a.name.localeCompare(b.name);
        return a.type === "dir" ? -1 : 1;
      });
      ghState.listing = sorted;
      const rows: TelegramBot.InlineKeyboardButton[][] = sorted.slice(0, 12).map((item, i) => [{
        text: `${item.type === "dir" ? "📁" : "📄"} ${item.name}`,
        callback_data: `gh_i:${i}`,
      }]);
      const nav: TelegramBot.InlineKeyboardButton[] = [];
      if (ghState.path) {
        const parent = ghState.path.includes("/")
          ? ghState.path.substring(0, ghState.path.lastIndexOf("/"))
          : "";
        nav.push({ text: "⬆️ Naik", callback_data: `gh_up:${parent}` });
      }
      nav.push({ text: "📝 File Baru", callback_data: "gh_newfile" });
      rows.push(nav);
      rows.push([{ text: "📤 Upload File", callback_data: "gh_upload" }]);
      rows.push([{ text: "◀️ Repo", callback_data: "gh_back_repo" }]);
      const pathDisplay = ghState.path || "(root)";
      const extra = sorted.length > 12 ? `\n_(${sorted.length} item, tampil 12 teratas)_` : "";
      await bot!.sendMessage(
        chatId,
        `📂 *${ghState.repo}* / \`${pathDisplay}\`${extra}`,
        { parse_mode: "Markdown", reply_markup: { inline_keyboard: rows } },
      );
    } catch (e) {
      await ghSendError(chatId, e);
    }
  }

  bot.onText(/\/gh/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    ghReset();
    try {
      if (!ghOwner) {
        const u = await ghGetAuthUser();
        ghOwner = u.login;
      }
      await ghShowMenu(msg.chat.id);
    } catch (e) {
      await ghSendError(msg.chat.id, e);
    }
  });

  bot.onText(/\/cancel/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    if (ghState.step !== "idle") {
      ghReset();
      bot!.sendMessage(msg.chat.id, "✅ Operasi GitHub dibatalkan.");
    }
  });

  // ── AI Assistant ─────────────────────────────────────────────────────────────

  let aiChatMode = false;

  bot.onText(/\/ai(?:\s+([\s\S]+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const prompt = match?.[1]?.trim();
    if (!prompt) {
      const histLen = getDevHistoryLength();
      await bot!.sendMessage(
        msg.chat.id,
        [
          `🤖 *AI Assistant*`,
          ``,
          `Kirim: \`/ai <pesan>\``,
          `Atau aktifkan chat mode: \`/aichat\``,
          histLen > 0 ? `📝 Riwayat: ${histLen} pesan` : "",
          aiChatMode ? `\n✅ Chat mode sedang *aktif*` : "",
        ].filter(Boolean).join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }
    await bot!.sendChatAction(msg.chat.id, "typing");
    try {
      const reply = await chatWithDev(prompt);
      await bot!.sendMessage(msg.chat.id, reply, { parse_mode: "Markdown" }).catch(() =>
        bot!.sendMessage(msg.chat.id, reply),
      );
    } catch (e) {
      await bot!.sendMessage(msg.chat.id, `❌ AI Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  bot.onText(/\/aichat/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    aiChatMode = !aiChatMode;
    bot!.sendMessage(
      msg.chat.id,
      aiChatMode
        ? `🤖 *AI Chat Mode aktif!*\nSemua pesanmu diteruskan ke AI.\nKetik /aichat lagi untuk nonaktifkan.`
        : `🤖 AI Chat Mode *dinonaktifkan.*`,
      { parse_mode: "Markdown" },
    );
  });

  bot.onText(/\/aiclear/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    clearDevHistory();
    bot!.sendMessage(msg.chat.id, "🗑️ Riwayat percakapan AI dihapus.");
  });

  // ── Reminder ─────────────────────────────────────────────────────────────────

  bot.onText(/\/remind(?:\s+([\s\S]+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const input = match?.[1]?.trim();
    if (!input) {
      await bot!.sendMessage(
        msg.chat.id,
        `⏰ *Cara pakai /remind:*\n\n\`/remind 2h deploy ke production\`\n\`/remind 30m cek log server\`\n\`/remind 14:30 meeting zoom\`\n\n_Format: angka + m/h/d, atau HH:MM (WIB)_`,
        { parse_mode: "Markdown" },
      );
      return;
    }
    const parsed = parseReminderInput(input);
    if (!parsed) {
      await bot!.sendMessage(msg.chat.id, "❌ Format waktu tidak valid.\nContoh: `2h`, `30m`, `1d`, `14:30`", { parse_mode: "Markdown" });
      return;
    }
    addReminder(parsed.text, parsed.fireAt);
    const eta = new Date(parsed.fireAt).toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      dateStyle: "short",
      timeStyle: "short",
    });
    await bot!.sendMessage(
      msg.chat.id,
      `✅ *Pengingat disimpan!*\n\n📌 ${parsed.text}\n⏰ ${eta} WIB`,
      { parse_mode: "Markdown" },
    );
  });

  bot.onText(/\/reminders/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const list = listReminders();
    if (list.length === 0) {
      bot!.sendMessage(msg.chat.id, "📭 Tidak ada pengingat aktif.");
      return;
    }
    const lines = list.map((r, i) => {
      const eta = new Date(r.fireAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "short" });
      return `${i + 1}. *${r.text}*\n   ⏰ ${eta} WIB`;
    });
    const kb = list.map((r) => [{ text: `🗑️ ${r.text.substring(0, 25)}`, callback_data: `rem_del:${r.id}` }]);
    bot!.sendMessage(
      msg.chat.id,
      `⏰ *Pengingat Aktif (${list.length}):*\n\n${lines.join("\n\n")}`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } },
    );
  });

  // ── Quick Notes ───────────────────────────────────────────────────────────────

  bot.onText(/\/note(?:\s+([\s\S]+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const text = match?.[1]?.trim();
    if (!text) {
      await bot!.sendMessage(
        msg.chat.id,
        `📌 *Cara pakai /note:*\n\n\`/note ini catatan penting\`\n\`/note https://link-menarik.com\`\n\`/note Bearer token123\`\n\nLihat semua catatan: /notes`,
        { parse_mode: "Markdown" },
      );
      return;
    }
    const note = addNote(text);
    await bot!.sendMessage(msg.chat.id, `✅ *Catatan #${note.id} disimpan!*\n\n\`${text}\``, { parse_mode: "Markdown" });
  });

  bot.onText(/\/notes/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const list = listNotes();
    if (list.length === 0) {
      bot!.sendMessage(msg.chat.id, "📭 Tidak ada catatan tersimpan.\nGunakan `/note <teks>` untuk menambah.", { parse_mode: "Markdown" });
      return;
    }
    const lines = list.map((n) => {
      const date = new Date(n.created).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta" });
      return `*#${n.id}* · ${date}\n\`${n.text.substring(0, 150)}\``;
    });
    const kb = list.map((n) => [{
      text: `🗑️ #${n.id}: ${n.text.substring(0, 20)}`,
      callback_data: `note_del:${n.id}`,
    }]);
    bot!.sendMessage(
      msg.chat.id,
      `📌 *Catatan Tersimpan (${list.length}):*\n\n${lines.join("\n\n")}`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: kb } },
    );
  });

  // ── Uptime Monitor ────────────────────────────────────────────────────────────

  bot.onText(/\/uptime/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    await bot!.sendMessage(msg.chat.id, "⏳ Memeriksa website...");
    try {
      const results = await checkAllSites();
      const lines = results.map((s) => {
        const icon = s.up ? "🟢" : "🔴";
        const rt = s.responseTime > 0 ? `${s.responseTime}ms` : "timeout";
        const code = s.statusCode > 0 ? ` (HTTP ${s.statusCode})` : "";
        return `${icon} *${s.name}*${code}\n   ⚡ ${rt} · ${s.url}`;
      });
      await bot!.sendMessage(
        msg.chat.id,
        `🌐 *Status Website*\n\n${lines.join("\n\n")}\n\n_Auto-monitor setiap 5 menit_`,
        { parse_mode: "Markdown" },
      );
    } catch (e) {
      await bot!.sendMessage(msg.chat.id, `❌ Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  // ── Server Health ─────────────────────────────────────────────────────────────

  bot.onText(/\/health/, (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const h = getServerHealth();
    const sites = getLastStatuses();
    const siteLines = sites.map((s) =>
      `${s.up ? "🟢" : s.lastChecked === 0 ? "⚪" : "🔴"} ${s.name}: ${s.responseTime > 0 ? `${s.responseTime}ms` : s.lastChecked === 0 ? "belum dicek" : "timeout"}`,
    );
    bot!.sendMessage(
      msg.chat.id,
      [
        `🖥️ *Server Health*`,
        ``,
        `⏱️ Uptime bot: \`${h.uptimeStr}\``,
        `💾 RAM (RSS): \`${h.rss} MB\``,
        `🧠 Heap: \`${h.heapUsed} / ${h.heapTotal} MB\``,
        ``,
        `🌐 *Website Status:*`,
        ...siteLines,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );
  });

  // ── Deploy Trigger ────────────────────────────────────────────────────────────

  const deployState: {
    repoListing: GhRepo[];
    workflowListing: GhWorkflow[];
    selectedRepo: string;
    selectedWorkflowId: number;
    selectedWorkflowName: string;
    selectedRef: string;
  } = {
    repoListing: [],
    workflowListing: [],
    selectedRepo: "",
    selectedWorkflowId: 0,
    selectedWorkflowName: "",
    selectedRef: "main",
  };

  bot.onText(/\/deploy/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    try {
      if (!ghOwner) {
        const u = await ghGetAuthUser();
        ghOwner = u.login;
      }
      const repos = await ghListRepos(1);
      deployState.repoListing = repos;
      if (repos.length === 0) {
        await bot!.sendMessage(msg.chat.id, "📭 Tidak ada repo ditemukan.");
        return;
      }
      const rows: TelegramBot.InlineKeyboardButton[][] = repos.map((r, i) => [{
        text: `${r.private ? "🔒" : "🌐"} ${r.name}`,
        callback_data: `dep_r:${i}`,
      }]);
      rows.push([{ text: "❌ Batal", callback_data: "dep_cancel" }]);
      await bot!.sendMessage(msg.chat.id, "🚀 *Deploy — Pilih Repo:*", {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: rows },
      });
    } catch (e) {
      await bot!.sendMessage(msg.chat.id, `❌ Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  // ── Start Background Services ─────────────────────────────────────────────────

  startReminderCron(bot, ADMIN_CHAT_ID);
  startUptimeCron(bot, ADMIN_CHAT_ID);

  // ── Message Handler ─────────────────────────────────────────────────────────

  bot.on("message", async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) {
      if (msg.text && !msg.text.startsWith("/")) {
        bot!.sendMessage(msg.chat.id, "⛔ Bot ini hanya dapat digunakan oleh developer.");
      }
      return;
    }
    const text = msg.text;
    const chatId = msg.chat.id;

    // Handle AI chat mode
    if (aiChatMode && text && !text.startsWith("/")) {
      await bot!.sendChatAction(chatId, "typing");
      try {
        const reply = await chatWithDev(text);
        await bot!.sendMessage(chatId, reply, { parse_mode: "Markdown" }).catch(() =>
          bot!.sendMessage(chatId, reply),
        );
      } catch (e) {
        await bot!.sendMessage(chatId, `❌ AI Error: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    // Handle GitHub multi-step input (intercept before command check)
    if (text && ghState.step !== "idle" && !text.startsWith("/")) {
      if (ghState.step === "edit_content") {
        try {
          await ghUpdateFile(ghOwner, ghState.repo, ghState.path, text, ghState.sha, `Update ${ghState.path} via Telegram`);
          const saved = ghState.path;
          ghReset();
          await bot!.sendMessage(chatId, `✅ *File berhasil diupdate!*\n\`${saved}\``, { parse_mode: "Markdown" });
        } catch (e) { await ghSendError(chatId, e); ghReset(); }
        return;
      }
      if (ghState.step === "newfile_path") {
        ghState.pendingPath = text.trim();
        ghState.step = "newfile_content";
        await bot!.sendMessage(chatId, `📄 Path: \`${text.trim()}\`\n\nSekarang kirim *isi file*:`, { parse_mode: "Markdown" });
        return;
      }
      if (ghState.step === "newfile_content") {
        try {
          const fullPath = ghState.path
            ? `${ghState.path}/${ghState.pendingPath}`
            : ghState.pendingPath;
          await ghCreateFile(ghOwner, ghState.repo, fullPath, text, `Create ${fullPath} via Telegram`);
          ghReset();
          await bot!.sendMessage(chatId, `✅ *File berhasil dibuat!*\n\`${fullPath}\``, { parse_mode: "Markdown" });
        } catch (e) { await ghSendError(chatId, e); ghReset(); }
        return;
      }
      if (ghState.step === "newrepo_name") {
        ghState.pendingTitle = text.trim();
        ghState.step = "newrepo_priv";
        await bot!.sendMessage(chatId, `Repo: \`${text.trim()}\`\n\nPilih visibilitas:`, {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[
            { text: "🌐 Public", callback_data: "gh_rvis:0" },
            { text: "🔒 Private", callback_data: "gh_rvis:1" },
          ]] },
        });
        return;
      }
      if (ghState.step === "issue_title") {
        ghState.pendingTitle = text.trim();
        ghState.step = "issue_body";
        await bot!.sendMessage(chatId, `📌 Judul: *${text.trim()}*\n\nKirim *isi issue* (atau kirim \`-\` untuk kosong):`, { parse_mode: "Markdown" });
        return;
      }
      if (ghState.step === "issue_body") {
        try {
          const body = text.trim() === "-" ? undefined : text.trim();
          const issue = await ghCreateIssue(ghOwner, ghState.repo, ghState.pendingTitle, body);
          const num = issue.number;
          const url = issue.html_url;
          ghReset();
          await bot!.sendMessage(chatId, `✅ *Issue #${num} dibuat!*\n${url}`, { parse_mode: "Markdown" });
        } catch (e) { await ghSendError(chatId, e); ghReset(); }
        return;
      }
      if (ghState.step === "rename_repo") {
        const oldName = ghState.repo;
        const newName = text.trim().replace(/\s+/g, "-");
        if (!/^[a-zA-Z0-9._-]+$/.test(newName)) {
          await bot!.sendMessage(
            chatId,
            `❌ Nama repo tidak valid.\nHanya boleh huruf, angka, titik, underscore, dan tanda hubung.\n\nCoba lagi:`,
          );
          return;
        }
        const wait = await bot!.sendMessage(chatId, `⏳ Renaming \`${oldName}\` → \`${newName}\`…`, { parse_mode: "Markdown" });
        try {
          const updated = await ghRenameRepo(ghOwner, oldName, newName);
          ghState.repo = updated.name;
          ghReset();
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          await bot!.sendMessage(
            chatId,
            [
              `✅ *Repo berhasil direname!*`,
              ``,
              `\`${oldName}\` → \`${updated.name}\``,
              ``,
              `🔗 ${updated.html_url}`,
            ].join("\n"),
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "📁 Lihat Repo", callback_data: "gh_back_repo" }]] },
            },
          );
        } catch (e) { await bot!.deleteMessage(chatId, wait.message_id).catch(() => {}); await ghSendError(chatId, e); ghReset(); }
        return;
      }
      if (ghState.step === "upload_file") {
        await bot!.sendMessage(
          chatId,
          `📤 Kirim *file* (bukan teks) untuk diupload ke \`${ghState.repo || "repo"}\`.\n_(ketik /cancel untuk batal)_`,
          { parse_mode: "Markdown" },
        );
        return;
      }
      if (ghState.step === "search_repo") {
        const query = text.trim();
        ghReset();
        const wait = await bot!.sendMessage(chatId, `🔍 Mencari \`${query}\`…`, { parse_mode: "Markdown" });
        try {
          const { items, total_count } = await ghSearchRepos(query);
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          if (items.length === 0) {
            await bot!.sendMessage(chatId, `🔍 Tidak ada repo ditemukan untuk: *${query}*`, { parse_mode: "Markdown" });
            return;
          }
          const rows: TelegramBot.InlineKeyboardButton[][] = items.map((r, i) => [{
            text: `${r.private ? "🔒" : "🌐"} ${r.full_name}`,
            callback_data: `gh_sr:${i}`,
          }]);
          rows.push([{ text: "🏠 Menu", callback_data: "gh_menu" }]);
          // Simpan hasil search ke repoListing untuk navigasi
          ghState.repoListing = items;
          await bot!.sendMessage(
            chatId,
            `🔍 *Hasil pencarian "${query}"* (${total_count} repo ditemukan, menampilkan ${items.length}):`,
            { parse_mode: "Markdown", reply_markup: { inline_keyboard: rows } },
          );
        } catch (e) { await bot!.deleteMessage(chatId, wait.message_id).catch(() => {}); await ghSendError(chatId, e); }
        return;
      }
    }

    if (!text || text.startsWith("/")) return;

    if (text === "📊 Overview") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("overview"));
    } else if (text === "📑 Halaman Teratas") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("pages"));
    } else if (text === "🔗 Sumber Traffic") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("referrers"));
    } else if (text === "📱 Perangkat") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("devices"));
    } else if (text === "🌍 Negara") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("countries"));
    } else if (text === "🏙️ Kota") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("cities"));
    } else if (text === "🖥️ Browser & OS") {
      bot!.sendMessage(chatId, "Pilih periode:", periodKeyboard("browsers"));
    } else if (text === "📈 Perbandingan") {
      bot!.sendMessage(chatId, "Pilih perbandingan:", comparisonKeyboard());
    } else if (text === "💬 Sesi CS") {
      if (chatId.toString() !== ADMIN_CHAT_ID) return;
      await sendSessionsWithButtons(chatId);
    } else if (text === "🟢 Pengunjung Aktif") {
      try {
        const active = await getActiveVisitors();
        bot!.sendMessage(chatId, `🟢 *Pengunjung aktif sekarang:* ${active}`, {
          parse_mode: "Markdown",
        });
      } catch (e) {
        bot!.sendMessage(chatId, "❌ Gagal mengambil data. Coba lagi nanti.");
        logger.error(e, "Error active visitors keyboard");
      }
    }
  });

  bot.on("callback_query", async (query) => {
    if (!query.data || !query.message) return;
    if (query.from.id.toString() !== ADMIN_CHAT_ID) {
      await bot!.answerCallbackQuery(query.id, { text: "⛔ Tidak diizinkan." });
      return;
    }
    const parts = query.data.split(":");
    const action = parts[0];
    const chatId = query.message.chat.id;

    if (action === "cs_sch_sh") {
      schedWizardStartHour = parseInt(parts[1]);
      const sh = schedWizardStartHour;
      const shLabel = `${String(sh).padStart(2, "0")}:00`;
      await bot!.answerCallbackQuery(query.id, { text: `✅ Jam mulai: ${shLabel}` });
      await bot!.editMessageText(
        `⏰ *Atur Jadwal CS Bot*\n\n✅ Jam mulai dipilih: *${shLabel} WIB*\n\nSekarang pilih *jam selesai* (CS mulai offline):`,
        {
          chat_id: chatId,
          message_id: query.message.message_id,
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: buildHourKeyboard("cs_sch_eh") },
        },
      );
      return;
    }

    if (action === "cs_sch_eh") {
      const eh = parseInt(parts[1]);
      const sh = schedWizardStartHour ?? 9;
      const shLabel = `${String(sh).padStart(2, "0")}:00`;
      const ehLabel = `${String(eh).padStart(2, "0")}:00`;
      setCsSchedule(sh, 0, eh, 0);
      logger.info({ sh, eh }, "csschedule saved via wizard");
      await bot!.answerCallbackQuery(query.id, { text: `✅ Jadwal disimpan!` });
      await bot!.editMessageText(
        [
          `✅ *Jadwal CS Berhasil Diatur!*`,
          ``,
          `⏰ Online: *${shLabel} – ${ehLabel} WIB*`,
          ``,
          `Bot CS akan otomatis online pukul ${shLabel} dan offline pukul ${ehLabel} setiap harinya.`,
          `Gunakan /csdebug untuk cek status.`,
        ].join("\n"),
        {
          chat_id: chatId,
          message_id: query.message.message_id,
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [] },
        },
      );
      return;
    }

    if (action === "cs_sch_del") {
      clearCsSchedule();
      await bot!.answerCallbackQuery(query.id, { text: "✅ Jadwal dihapus." });
      await bot!.editMessageText(
        `✅ *Jadwal CS Dihapus*\n\nBot CS sekarang aktif *24 jam nonstop*.\nGunakan /csoffline untuk matikan manual.`,
        {
          chat_id: chatId,
          message_id: query.message.message_id,
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [] },
        },
      );
      return;
    }

    if (action === "lc_break" || action === "lc_busy" || action === "lc_end") {
      const userChatId = parseInt(parts[1]);

      if (action === "lc_end") {
        await bot!.answerCallbackQuery(query.id, { text: "Sesi diakhiri." });
        await endLiveChatFromAdmin(userChatId);
        await bot!.editMessageReplyMarkup(
          { inline_keyboard: [] },
          { chat_id: query.message.chat.id, message_id: query.message.message_id },
        ).catch(() => {});
        await bot!.sendMessage(
          ADMIN_CHAT_ID,
          `✅ Sesi live chat dengan \`${userChatId}\` telah diakhiri.`,
          { parse_mode: "Markdown" },
        );
      } else {
        const isBreak = action === "lc_break";
        const autoMsg = isBreak
          ? [
              `☕ *Developer Sedang Istirahat*`,
              ``,
              `Maaf, developer sedang dalam waktu istirahat saat ini.`,
              `Pesan kamu sudah diterima dan akan dibalas setelah jam istirahat selesai.`,
              ``,
              `Terima kasih atas kesabaranmu! 🙏`,
            ].join("\n")
          : [
              `⏳ *Antrean Sedang Ramai*`,
              ``,
              `Maaf, saat ini sesi live chat sedang ramai.`,
              `Developer sudah menerima pesanmu dan akan merespons lebih lama dari biasanya.`,
              ``,
              `Terima kasih atas kesabaranmu! 🙏`,
            ].join("\n");

        await bot!.answerCallbackQuery(query.id, {
          text: isBreak ? "Pesan istirahat dikirim." : "Pesan antrean ramai dikirim.",
        });
        await sendLiveChatMessage(userChatId, autoMsg);
        blockLiveChatUser(userChatId);
        await bot!.editMessageReplyMarkup(
          { inline_keyboard: [] },
          { chat_id: query.message.chat.id, message_id: query.message.message_id },
        ).catch(() => {});
        await bot!.sendMessage(
          ADMIN_CHAT_ID,
          `✅ Balasan otomatis terkirim ke \`${userChatId}\`.\n_User diblokir sementara hingga kamu membalas manual atau akhiri sesi._`,
          { parse_mode: "Markdown" },
        );
      }
      return;
    }

    // ── GitHub callbacks ──────────────────────────────────────────────────────
    if (action.startsWith("gh_")) {
      await bot!.answerCallbackQuery(query.id).catch(() => {});

      if (action === "gh_menu") {
        await ghShowMenu(chatId);
        return;
      }

      if (action === "gh_repos") {
        await ghShowRepos(chatId, 1);
        return;
      }

      if (action === "gh_rp") {
        await ghShowRepos(chatId, parseInt(parts[1] || "1"));
        return;
      }

      if (action === "gh_r") {
        const repoName = parts.slice(1).join(":");
        if (!repoName) {
          await bot!.sendMessage(chatId, "⚠️ Sesi /gh habis. Ketik /gh untuk mulai ulang.");
          return;
        }
        if (!ghOwner) {
          try { const u = await ghGetAuthUser(); ghOwner = u.login; } catch (e) { await ghSendError(chatId, e); return; }
        }
        await ghShowRepo(chatId, repoName);
        return;
      }

      if (action === "gh_browse") {
        if (!ghState.repo) {
          await bot!.sendMessage(chatId, "⚠️ Sesi /gh habis. Ketik /gh dan pilih repo dulu.");
          return;
        }
        if (!ghOwner) {
          try { const u = await ghGetAuthUser(); ghOwner = u.login; } catch (e) { await ghSendError(chatId, e); return; }
        }
        await ghBrowse(chatId);
        return;
      }

      if (action === "gh_up") {
        if (!ghState.repo) {
          await bot!.sendMessage(chatId, "⚠️ Sesi /gh habis. Ketik /gh dan pilih repo dulu.");
          return;
        }
        ghState.path = parts.slice(1).join(":");
        await ghBrowse(chatId);
        return;
      }

      if (action === "gh_i") {
        const item = ghState.listing[parseInt(parts[1] || "0")];
        if (!item) {
          // Listing cleared after restart — re-fetch the current folder
          if (!ghState.repo) {
            await bot!.sendMessage(chatId, "⚠️ Sesi /gh habis. Ketik /gh untuk mulai ulang.");
          } else {
            if (!ghOwner) {
              try { const u = await ghGetAuthUser(); ghOwner = u.login; } catch {}
            }
            await ghBrowse(chatId);
          }
          return;
        }
        if (item.type === "dir") {
          ghState.path = item.path;
          await ghBrowse(chatId);
        } else {
          try {
            const file = await ghGetContents(ghOwner, ghState.repo, item.path);
            if (!Array.isArray(file)) await ghShowFile(chatId, file as GhFile);
          } catch (e) { await ghSendError(chatId, e); }
        }
        return;
      }

      if (action === "gh_edit") {
        ghState.step = "edit_content";
        await bot!.sendMessage(
          chatId,
          `✏️ *Edit file:* \`${ghState.path}\`\n\nKirim konten baru sebagai pesan:\n_(ketik /cancel untuk batal)_`,
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_del") {
        try {
          const fname = ghState.path;
          const parentPath = fname.includes("/")
            ? fname.substring(0, fname.lastIndexOf("/"))
            : "";
          await ghDeleteFile(ghOwner, ghState.repo, fname, ghState.sha, `Delete ${fname} via Telegram`);
          ghState.path = parentPath;
          await bot!.sendMessage(chatId, `🗑️ *File dihapus:* \`${fname}\``, { parse_mode: "Markdown" });
          await ghBrowse(chatId);
        } catch (e) { await ghSendError(chatId, e); }
        return;
      }

      if (action === "gh_commits") {
        try {
          const commits = await ghGetCommits(ghOwner, ghState.repo);
          if (commits.length === 0) {
            await bot!.sendMessage(chatId, "📭 Belum ada commit.");
            return;
          }
          const lines = commits.map((c, i) => {
            const cmsg = c.commit.message.split("\n")[0].substring(0, 55);
            const sha = c.sha.substring(0, 7);
            const date = new Date(c.commit.author.date).toLocaleDateString("id-ID");
            return `${i + 1}. \`${sha}\` ${cmsg}\n   👤 ${c.commit.author.name} · ${date}`;
          });
          await bot!.sendMessage(
            chatId,
            [`📜 *Commits — ${ghState.repo}*`, "", ...lines].join("\n"),
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "◀️ Repo", callback_data: "gh_back_repo" }]] },
            },
          );
        } catch (e) { await ghSendError(chatId, e); }
        return;
      }

      if (action === "gh_newfile") {
        ghState.step = "newfile_path";
        await bot!.sendMessage(
          chatId,
          `📝 *File Baru di* \`${ghState.repo}${ghState.path ? "/" + ghState.path : ""}\`\n\nKirim nama file (contoh: \`readme.md\` atau \`src/utils.ts\`):\n_(ketik /cancel untuk batal)_`,
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_upload") {
        ghState.step = "upload_file";
        const dir = ghState.path || "root";
        await bot!.sendMessage(
          chatId,
          [
            `📤 *Upload File ke GitHub*`,
            ``,
            `📂 Repo: \`${ghState.repo}\``,
            `📁 Folder: \`${dir}\``,
            ``,
            `Kirim file yang ingin diupload (gambar, teks, atau file lainnya):`,
            `_(ketik /cancel untuk batal)_`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_newrepo") {
        ghState.step = "newrepo_name";
        await bot!.sendMessage(
          chatId,
          `🆕 *Buat Repo Baru*\n\nKirim nama repo:\n_(ketik /cancel untuk batal)_`,
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_rvis") {
        const isPrivate = parts[1] === "1";
        try {
          const repo = await ghCreateRepo(ghState.pendingTitle, isPrivate);
          const savedName = repo.name;
          ghReset();
          await bot!.sendMessage(
            chatId,
            `✅ *Repo \`${savedName}\` berhasil dibuat!*\n🔗 ${repo.html_url}`,
            { parse_mode: "Markdown" },
          );
        } catch (e) { await ghSendError(chatId, e); ghReset(); }
        return;
      }

      if (action === "gh_issue") {
        ghState.step = "issue_title";
        await bot!.sendMessage(
          chatId,
          `🐛 *Buat Issue — ${ghState.repo}*\n\nKirim *judul issue*:\n_(ketik /cancel untuk batal)_`,
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_back_repo") {
        if (!ghState.repo) {
          await bot!.sendMessage(chatId, "⚠️ Sesi /gh habis. Ketik /gh dan pilih repo dulu.");
          return;
        }
        if (!ghOwner) {
          try { const u = await ghGetAuthUser(); ghOwner = u.login; } catch (e) { await ghSendError(chatId, e); return; }
        }
        await ghShowRepo(chatId, ghState.repo);
        return;
      }

      if (action === "gh_profile") {
        try {
          const p = await ghGetProfile();
          const joined = new Date(p.created_at).toLocaleDateString("id-ID", { year: "numeric", month: "long", day: "numeric" });
          await bot!.sendMessage(
            chatId,
            [
              `👤 *Profil GitHub*`,
              ``,
              `🔑 Username: \`${p.login}\``,
              p.name ? `📛 Nama: ${p.name}` : null,
              p.email ? `📧 Email: ${p.email}` : null,
              p.location ? `📍 Lokasi: ${p.location}` : null,
              p.company ? `🏢 Perusahaan: ${p.company}` : null,
              p.bio ? `💬 Bio: ${p.bio}` : null,
              p.blog ? `🌐 Website: ${p.blog}` : null,
              ``,
              `📊 *Statistik:*`,
              `📦 Public Repos: ${p.public_repos}`,
              `👥 Followers: ${p.followers}`,
              `➡️ Following: ${p.following}`,
              ``,
              `📅 Bergabung: ${joined}`,
              `🔗 ${p.html_url}`,
            ].filter((l) => l !== null).join("\n"),
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "🏠 Menu GitHub", callback_data: "gh_menu" }]] },
            },
          );
        } catch (e) { await ghSendError(chatId, e); }
        return;
      }

      if (action === "gh_link") {
        const repo = ghState.repo;
        if (!repo || !ghOwner) {
          await bot!.sendMessage(chatId, "❌ Pilih repo dulu.");
          return;
        }
        await bot!.sendMessage(
          chatId,
          [
            `🔗 *Link Repo: ${repo}*`,
            ``,
            `🌐 *HTML URL:*`,
            `https://github.com/${ghOwner}/${repo}`,
            ``,
            `📦 *Clone HTTPS:*`,
            `\`https://github.com/${ghOwner}/${repo}.git\``,
            ``,
            `🔑 *Clone SSH:*`,
            `\`git@github.com:${ghOwner}/${repo}.git\``,
          ].join("\n"),
          {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [[{ text: "◀️ Kembali", callback_data: "gh_back_repo" }]] },
          },
        );
        return;
      }

      if (action === "gh_rename") {
        const repo = ghState.repo;
        if (!repo) {
          await bot!.sendMessage(chatId, "❌ Pilih repo dulu.");
          return;
        }
        ghState.step = "rename_repo";
        await bot!.sendMessage(
          chatId,
          [
            `✏️ *Rename Repo*`,
            ``,
            `Repo saat ini: \`${repo}\``,
            ``,
            `Kirim *nama baru* untuk repo ini:`,
            `_(hanya huruf, angka, dan tanda hubung)_`,
            `_(ketik /cancel untuk batal)_`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_star") {
        const repo = ghState.repo;
        if (!repo || !ghOwner) return;
        try {
          await ghStarRepo(ghOwner, repo);
          await bot!.sendMessage(chatId, `⭐ *${repo}* berhasil di-star!`, {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [[{ text: "◀️ Kembali", callback_data: "gh_back_repo" }]] },
          });
        } catch (e) { await ghSendError(chatId, e); }
        return;
      }

      if (action === "gh_unstar") {
        const repo = ghState.repo;
        if (!repo || !ghOwner) return;
        try {
          await ghUnstarRepo(ghOwner, repo);
          await bot!.sendMessage(chatId, `☆ *${repo}* berhasil di-unstar.`, {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [[{ text: "◀️ Kembali", callback_data: "gh_back_repo" }]] },
          });
        } catch (e) { await ghSendError(chatId, e); }
        return;
      }

      if (action === "gh_search") {
        ghState.step = "search_repo";
        await bot!.sendMessage(
          chatId,
          [
            `🔍 *Cari Repo GitHub*`,
            ``,
            `Ketik kata kunci pencarian:`,
            `_(contoh: \`telegram bot\`, \`react dashboard\`)_`,
            `_(ketik /cancel untuk batal)_`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }

      if (action === "gh_sr") {
        const repo = ghState.repoListing[parseInt(parts[1] || "0")];
        if (repo) {
          // Untuk search result, repo bisa milik orang lain — extract owner dari full_name
          const [owner, repoName] = repo.full_name.split("/");
          if (owner !== ghOwner) {
            // Repo milik orang lain — tampilkan info saja (tidak bisa manage)
            await bot!.sendMessage(
              chatId,
              [
                `📁 *${repo.full_name}*`,
                repo.description ? `\n💬 ${repo.description}` : ``,
                ``,
                `${repo.private ? "🔒 Private" : "🌐 Public"}`,
                `📅 Diupdate: ${new Date(repo.updated_at).toLocaleDateString("id-ID")}`,
                ``,
                `🔗 https://github.com/${repo.full_name}`,
                ``,
                `📦 Clone: \`https://github.com/${repo.full_name}.git\``,
              ].join("\n"),
              {
                parse_mode: "Markdown",
                reply_markup: {
                  inline_keyboard: [
                    [{ text: "📥 Download ZIP", callback_data: `gh_zip:${owner}:${repoName}` }],
                    [{ text: "⭐ Star Repo", callback_data: `gh_sr_star:${owner}:${repoName}` }],
                    [{ text: "🏠 Menu", callback_data: "gh_menu" }],
                  ],
                },
              },
            );
          } else {
            await ghShowRepo(chatId, repoName);
          }
        }
        return;
      }

      if (action === "gh_sr_star") {
        // Star repo dari hasil search (mungkin milik orang lain)
        const owner = parts[1];
        const repoName = parts[2];
        if (!owner || !repoName) return;
        try {
          await ghStarRepo(owner, repoName);
          await bot!.sendMessage(chatId, `⭐ *${owner}/${repoName}* berhasil di-star!`, {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [[{ text: "🏠 Menu", callback_data: "gh_menu" }]] },
          });
        } catch (e) { await ghSendError(chatId, e); }
        return;
      }

      if (action === "gh_delrepo") {
        const repo = ghState.repo;
        if (!repo) {
          await bot!.sendMessage(chatId, "❌ Pilih repo dulu dari daftar.");
          return;
        }
        await bot!.sendMessage(
          chatId,
          [
            `⚠️ *HAPUS REPO — Konfirmasi*`,
            ``,
            `Kamu akan menghapus repo:`,
            `🗑️ \`${ghOwner}/${repo}\``,
            ``,
            `*Ini tidak bisa dibatalkan!* Semua kode, commit, issue, dan release akan hilang permanen.`,
            ``,
            `Ketik nama repo untuk konfirmasi, atau tekan Batal:`,
          ].join("\n"),
          {
            parse_mode: "Markdown",
            reply_markup: {
              inline_keyboard: [
                [{ text: "✅ Ya, hapus repo ini", callback_data: `gh_delrepo_confirm` }],
                [{ text: "❌ Batal", callback_data: "gh_back_repo" }],
              ],
            },
          },
        );
        return;
      }

      if (action === "gh_delrepo_confirm") {
        const repo = ghState.repo;
        if (!repo) {
          await bot!.sendMessage(chatId, "❌ Tidak ada repo yang dipilih.");
          return;
        }
        // Pastikan ghOwner terisi (bisa kosong kalau callback datang tanpa lewat /gh dulu)
        if (!ghOwner) {
          try {
            const u = await ghGetAuthUser();
            ghOwner = u.login;
          } catch (e) {
            await bot!.sendMessage(chatId, `❌ Gagal ambil info user GitHub: ${e instanceof Error ? e.message : String(e)}`);
            return;
          }
        }
        const wait = await bot!.sendMessage(chatId, `⏳ Menghapus repo \`${ghOwner}/${repo}\`…`, { parse_mode: "Markdown" });
        try {
          await ghDeleteRepo(ghOwner, repo);
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          ghState.repo = "";
          await bot!.sendMessage(
            chatId,
            [
              `✅ *Repo berhasil dihapus!*`,
              ``,
              `🗑️ \`${ghOwner}/${repo}\` sudah dihapus dari GitHub.`,
            ].join("\n"),
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "📋 Kembali ke Daftar Repo", callback_data: "gh_repos" }]] },
            },
          );
          logger.info({ owner: ghOwner, repo }, "GitHub repo deleted");
        } catch (e) {
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          const errMsg = e instanceof Error ? e.message : String(e);
          const is404 = errMsg.includes("404");
          const is403 = errMsg.includes("403");
          await bot!.sendMessage(
            chatId,
            [
              `❌ *Gagal menghapus repo \`${repo}\`*`,
              ``,
              `\`\`\``,
              errMsg,
              `\`\`\``,
              ``,
              is404
                ? [
                    `*Penyebab 404:*`,
                    `• Repo \`${ghOwner}/${repo}\` tidak ditemukan`,
                    `• Atau token belum punya scope \`delete_repo\``,
                    ``,
                    `*Cara fix:*`,
                    `1. Buka GitHub → Settings → Developer settings → Personal access tokens`,
                    `2. Edit token → centang scope \`delete_repo\``,
                    `3. Simpan dan update \`GITHUB_PERSONAL_ACCESS_TOKEN\` di Replit`,
                  ].join("\n")
                : is403
                  ? `⚠️ Token tidak punya izin. Tambahkan scope \`delete_repo\` di GitHub token settings.`
                  : ``,
            ].join("\n"),
            { parse_mode: "Markdown" },
          );
          logger.error({ owner: ghOwner, repo, err: errMsg }, "GitHub repo delete error");
        }
        return;
      }

      if (action === "gh_zip") {
        const owner = parts[1];
        const repoName = parts[2];
        if (!owner || !repoName) return;
        const wait = await bot!.sendMessage(chatId, `⏳ Mengecek ukuran repo \`${owner}/${repoName}\`…`, { parse_mode: "Markdown" });
        try {
          const sizeKB = await ghGetRepoSize(owner, repoName);
          const sizeMB = sizeKB / 1024;
          if (sizeMB > 40) {
            await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
            await bot!.sendMessage(
              chatId,
              [
                `⚠️ *Repo terlalu besar untuk diunduh*`,
                ``,
                `📦 \`${owner}/${repoName}\` — ukuran ~${sizeMB.toFixed(1)} MB`,
                ``,
                `Telegram membatasi ukuran file bot maksimal 50 MB (terkompresi). Repo ini kemungkinan melebihi batas setelah di-ZIP.`,
                ``,
                `💡 Alternatif: kunjungi langsung di GitHub:`,
                `https://github.com/${owner}/${repoName}/archive/HEAD.zip`,
              ].join("\n"),
              { parse_mode: "Markdown" },
            );
            return;
          }
          await bot!.editMessageText(
            `⏳ Mengunduh ZIP \`${owner}/${repoName}\` (~${sizeMB.toFixed(1)} MB)…`,
            { chat_id: chatId, message_id: wait.message_id, parse_mode: "Markdown" },
          );
          const zipBuf = await ghDownloadZipball(owner, repoName);
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          await bot!.sendDocument(
            chatId,
            zipBuf,
            {
              caption: `📦 *${owner}/${repoName}* — ${(zipBuf.length / 1024 / 1024).toFixed(2)} MB`,
              parse_mode: "Markdown",
            },
            { filename: `${repoName}.zip`, contentType: "application/zip" },
          );
          logger.info({ owner, repo: repoName, sizeMB: (zipBuf.length / 1024 / 1024).toFixed(2) }, "GitHub ZIP downloaded");
        } catch (e) {
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          await ghSendError(chatId, e);
        }
        return;
      }

      return;
    }
    // ──────────────────────────────────────────────────────────────────────────

    // ── Deploy callbacks ──────────────────────────────────────────────────────
    if (action.startsWith("dep_")) {
      await bot!.answerCallbackQuery(query.id);

      if (action === "dep_cancel") {
        await bot!.sendMessage(chatId, "❌ Deploy dibatalkan.");
        return;
      }

      if (action === "dep_r") {
        const repo = deployState.repoListing[parseInt(parts[1] || "0")];
        if (!repo) return;
        deployState.selectedRepo = repo.name;
        try {
          const workflows = await ghListWorkflows(ghOwner, repo.name);
          deployState.workflowListing = workflows;
          if (workflows.length === 0) {
            await bot!.sendMessage(chatId, `📭 Repo *${repo.name}* tidak punya GitHub Actions workflow.\n\nPastikan ada file di \`.github/workflows/\``, { parse_mode: "Markdown" });
            return;
          }
          const rows: TelegramBot.InlineKeyboardButton[][] = workflows.map((w, i) => [{
            text: `⚙️ ${w.name}`,
            callback_data: `dep_w:${i}`,
          }]);
          rows.push([{ text: "❌ Batal", callback_data: "dep_cancel" }]);
          await bot!.sendMessage(chatId, `🚀 *${repo.name}* — Pilih Workflow:`, {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: rows },
          });
        } catch (e) {
          await bot!.sendMessage(chatId, `❌ Error: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }

      if (action === "dep_w") {
        const wf = deployState.workflowListing[parseInt(parts[1] || "0")];
        if (!wf) return;
        deployState.selectedWorkflowId = wf.id;
        deployState.selectedWorkflowName = wf.name;
        try {
          const runs = await ghGetWorkflowRuns(ghOwner, deployState.selectedRepo, wf.id);
          const lastRun = runs[0];
          const lastInfo = lastRun
            ? `\n\nRun terakhir: \`${lastRun.conclusion || lastRun.status}\` · ${new Date(lastRun.created_at).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })}`
            : "";
          await bot!.sendMessage(
            chatId,
            `🚀 *Konfirmasi Deploy*\n\nRepo: \`${deployState.selectedRepo}\`\nWorkflow: \`${wf.name}\`\nRef: \`main\`${lastInfo}\n\n⚠️ Yakin mau trigger workflow ini?`,
            {
              parse_mode: "Markdown",
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: "✅ Ya, Trigger!", callback_data: "dep_ok" },
                    { text: "❌ Batal", callback_data: "dep_cancel" },
                  ],
                ],
              },
            },
          );
        } catch (e) {
          await bot!.sendMessage(chatId, `❌ Error: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }

      if (action === "dep_ok") {
        try {
          await ghTriggerWorkflow(ghOwner, deployState.selectedRepo, deployState.selectedWorkflowId);
          await bot!.sendMessage(
            chatId,
            `✅ *Workflow berhasil di-trigger!*\n\nRepo: \`${deployState.selectedRepo}\`\nWorkflow: \`${deployState.selectedWorkflowName}\`\n\nCek progress di GitHub Actions.`,
            { parse_mode: "Markdown" },
          );
        } catch (e) {
          const errMsg = e instanceof Error ? e.message : String(e);
          const is422 = errMsg.includes("422");
          const is403 = errMsg.includes("403");
          await bot!.sendMessage(
            chatId,
            [
              `❌ *Gagal trigger workflow!*`,
              ``,
              `\`${errMsg}\``,
              ``,
              is422 || is403
                ? [
                    `⚠️ *Kemungkinan penyebab:* Token GitHub tidak punya scope \`workflow\`.`,
                    ``,
                    `*Cara fix:*`,
                    `1. Buka GitHub → Settings → Developer settings → Personal access tokens`,
                    `2. Edit token → centang scope *workflow*`,
                    `3. Simpan dan update \`GITHUB_PERSONAL_ACCESS_TOKEN\` di secrets`,
                  ].join("\n")
                : `Pastikan repo punya file workflow di \`.github/workflows/\` dan ada event \`workflow_dispatch\`.`,
            ].join("\n"),
            { parse_mode: "Markdown" },
          );
        }
        return;
      }

      return;
    }

    // ── Reminder callbacks ────────────────────────────────────────────────────
    if (action === "rem_del") {
      await bot!.answerCallbackQuery(query.id);
      const deleted = deleteReminder(parts[1] || "");
      await bot!.sendMessage(chatId, deleted ? "🗑️ Pengingat dihapus." : "❌ Pengingat tidak ditemukan.");
      return;
    }

    // ── Note callbacks ────────────────────────────────────────────────────────
    if (action === "note_del") {
      await bot!.answerCallbackQuery(query.id);
      const deleted = deleteNote(parseInt(parts[1] || "0"));
      await bot!.sendMessage(chatId, deleted ? "🗑️ Catatan dihapus." : "❌ Catatan tidak ditemukan.");
      return;
    }
    // ──────────────────────────────────────────────────────────────────────────

    const period = parts[1] as Period;

    await bot!.answerCallbackQuery(query.id, { text: "Memuat data..." });

    try {
      let text = "";

      if (action === "overview") {
        text = await buildOverviewMessage(period);
      } else if (action === "pages") {
        text = await buildPagesMessage(period);
      } else if (action === "referrers") {
        text = await buildReferrersMessage(period);
      } else if (action === "devices") {
        text = await buildDevicesMessage(period);
      } else if (action === "countries") {
        text = await buildCountriesMessage(period);
      } else if (action === "cities") {
        text = await buildCitiesMessage(period);
      } else if (action === "browsers") {
        text = await buildBrowsersMessage(period);
      } else if (action === "compare") {
        text = await buildComparisonMessage(parts[1] as "week" | "month");
      }

      if (text) {
        await bot!.sendMessage(chatId, text, { parse_mode: "Markdown" });
      }
    } catch (e) {
      await bot!.sendMessage(chatId, "❌ Gagal mengambil data dari Umami. Coba lagi nanti.");
      logger.error(e, `Error handling callback ${query.data}`);
    }
  });

  bot.on("polling_error", (err) => {
    logger.error(err, "Telegram polling error");
  });

  cron.schedule(
    "35 8 * * *",
    async () => {
      logger.info("Mengirim laporan harian ke admin");
      try {
        const [overview, pages, refs] = await Promise.all([
          buildOverviewMessage("today"),
          buildPagesMessage("today"),
          buildReferrersMessage("today"),
        ]);

        const header =
          `🌅 *Laporan Harian — fanconverter.qzz.io*\n` +
          `📅 ${new Date().toLocaleDateString("id-ID", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Jakarta" })}\n\n`;

        await bot!.sendMessage(ADMIN_CHAT_ID, header + overview, { parse_mode: "Markdown" });
        await bot!.sendMessage(ADMIN_CHAT_ID, pages, { parse_mode: "Markdown" });
        await bot!.sendMessage(ADMIN_CHAT_ID, refs, { parse_mode: "Markdown" });

        logger.info("Laporan harian berhasil dikirim");
      } catch (e) {
        logger.error(e, "Gagal mengirim laporan harian");
      }
    },
    { timezone: "Asia/Jakarta" },
  );

  logger.info("Cron laporan harian dijadwalkan jam 08:35 WIB");

  let lastSpikeAlert = 0;
  const SPIKE_COOLDOWN_MS = 60 * 60 * 1000;

  cron.schedule(
    "*/30 * * * *",
    async () => {
      try {
        const now = Date.now();
        const windowMs = 30 * 60 * 1000;

        const currStart = now - windowMs;
        const currStats = await getStatsRaw(currStart, now);
        const currPV = currStats.pageviews;

        let totalPV = 0;
        for (let d = 1; d <= 7; d++) {
          const dayMs = d * 24 * 60 * 60 * 1000;
          const s = await getStatsRaw(currStart - dayMs, now - dayMs);
          totalPV += s.pageviews;
        }
        const avgPV = totalPV / 7;

        if (avgPV >= 1 && currPV >= avgPV * 2) {
          if (now - lastSpikeAlert < SPIKE_COOLDOWN_MS) return;
          lastSpikeAlert = now;

          const waktu = new Date().toLocaleString("id-ID", {
            timeZone: "Asia/Jakarta",
            timeStyle: "short",
            dateStyle: "medium",
          });

          await bot!.sendMessage(
            ADMIN_CHAT_ID,
            [
              `🚀 *Lonjakan Traffic Terdeteksi!*`,
              ``,
              `Website *fanconverter.qzz.io* sedang ramai!`,
              ``,
              `📊 *30 menit terakhir:* ${currPV} pageviews`,
              `📉 *Rata-rata biasanya:* ${avgPV.toFixed(1)} pageviews`,
              `📈 *Kenaikan:* ${((currPV / avgPV) * 100 - 100).toFixed(0)}% dari normal`,
              ``,
              `🕐 *Terdeteksi pada:* ${waktu}`,
            ].join("\n"),
            { parse_mode: "Markdown" },
          );

          logger.info({ currPV, avgPV }, "Traffic spike alert dikirim");
        }
      } catch (e) {
        logger.error(e, "Error cek spike traffic");
      }
    },
    { timezone: "Asia/Jakarta" },
  );

  logger.info("Cron spike detector aktif (setiap 30 menit)");

  // ── /shell — Jalankan perintah shell ────────────────────────────────────────
  bot.onText(/\/shell(?:\s+(.+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const chatId = msg.chat.id;
    const cmd = match?.[1]?.trim();

    if (!cmd) {
      await bot!.sendMessage(
        chatId,
        [
          `🖥️ *Shell — Panduan Penggunaan*`,
          ``,
          `Kirim perintah setelah /shell, contoh:`,
          `\`/shell git status\``,
          `\`/shell git log\``,
          `\`/shell git add -A\``,
          `\`/shell git remote -v\``,
          `\`/shell ls\``,
          ``,
          `Atau gunakan /gitpush untuk wizard push ke GitHub.`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (!isAllowedCommand(cmd)) {
      await bot!.sendMessage(
        chatId,
        `⛔ Perintah tidak diizinkan.\n\nHanya perintah git, ls, cat, echo, node, pnpm yang diperbolehkan.`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    const workdir = process.env.SHELL_WORKDIR || "/home/runner/workspace";
    const wait = await bot!.sendMessage(chatId, `⏳ Menjalankan: \`${cmd.slice(0, 60)}\`…`, { parse_mode: "Markdown" });

    try {
      const result = await runShell(cmd, workdir);
      const text = formatShellOutput(result, cmd);
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      await bot!.sendMessage(chatId, text, { parse_mode: "Markdown" });
    } catch (e) {
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      await bot!.sendMessage(chatId, `❌ Error menjalankan perintah: ${String(e)}`);
      logger.error(e, "Shell command error");
    }
  });

  // ── /gitpush — Wizard push ke GitHub ────────────────────────────────────────
  const gitPushState: Map<
    number,
    {
      step: "idle" | "remote" | "branch" | "commit_msg";
      remote?: string;
      branch?: string;
    }
  > = new Map();

  async function showGitPushMenu(chatId: number) {
    const workdir = process.env.SHELL_WORKDIR || "/home/runner/workspace";

    // Cek apakah git sudah diinit
    const gitDirCheck = await runShell("git rev-parse --is-inside-work-tree", workdir);
    const isGitRepo = gitDirCheck.code === 0;

    const [status, remote, log] = await Promise.all([
      isGitRepo ? gitStatus(workdir) : Promise.resolve(""),
      isGitRepo ? gitRemoteGet(workdir) : Promise.resolve(""),
      isGitRepo ? gitLog(3, workdir) : Promise.resolve(""),
    ]);

    const hasRemote = !!remote;
    const hasCommit = log !== "Belum ada commit." && !!log;
    const statusLines = status.split("\n").slice(0, 8).join("\n");

    // Checklist panduan
    const step1 = isGitRepo ? "✅" : "❌";
    const step2 = hasRemote ? "✅" : "⚠️";
    const step3 = hasCommit ? "✅" : "⚠️";

    const lines = [
      `🚀 *Git Push Wizard*`,
      ``,
      `📂 *Workdir:* \`${workdir}\``,
      ``,
      `*Checklist:*`,
      `${step1} 1. Git repo sudah di-init`,
      `${step2} 2. Remote origin: ${remote ? `\`${remote.slice(0, 50)}\`` : "_(belum diset)_"}`,
      `${step3} 3. Ada commit`,
      ``,
    ];

    if (!isGitRepo) {
      lines.push(`⚠️ *Belum ada git repo di folder ini.*`, `Tekan *🔄 Init Repo* dulu.`, ``);
    } else if (!hasRemote) {
      lines.push(`⚠️ *Remote belum diset.*`, `Tekan *🔗 Set Remote* dan masukkan URL repo GitHub Anda.`, ``);
    } else if (statusLines && statusLines !== "✅ Working tree bersih, tidak ada perubahan.") {
      lines.push(`📊 *Perubahan belum di-commit:*`, `\`\`\``, statusLines, `\`\`\``, ``);
      lines.push(`Tekan *➕ git add -A* lalu *💬 Commit* sebelum push.`, ``);
    }

    if (log) {
      lines.push(`📜 *Commit terakhir:*`, `\`\`\``, log, `\`\`\``);
    }

    await bot!.sendMessage(chatId, lines.join("\n"), {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "📋 Status", callback_data: "gp_status" },
            { text: "📜 Log", callback_data: "gp_log" },
          ],
          [
            { text: "➕ git add -A", callback_data: "gp_add" },
            { text: "💬 Commit", callback_data: "gp_commit" },
          ],
          [
            { text: "🔗 Set Remote", callback_data: "gp_setremote" },
            { text: "🌿 Set Branch", callback_data: "gp_setbranch" },
          ],
          [{ text: "🚀 Push ke GitHub", callback_data: "gp_push" }],
          [{ text: "🔄 Init Repo", callback_data: "gp_init" }],
          [{ text: "🔄 Refresh", callback_data: "gp_refresh" }],
        ],
      },
    });
  }

  bot.onText(/\/gitpush/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    gitPushState.set(msg.chat.id, { step: "idle" });
    await showGitPushMenu(msg.chat.id).catch((e) => {
      bot!.sendMessage(msg.chat.id, `❌ ${String(e)}`);
      logger.error(e, "gitpush menu error");
    });
  });

  bot.on("callback_query", async (query) => {
    if (query.message?.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const action = query.data || "";
    const chatId = query.message!.chat.id;
    const workdir = process.env.SHELL_WORKDIR || "/home/runner/workspace";

    if (!action.startsWith("gp_")) return;

    await bot!.answerCallbackQuery(query.id).catch(() => {});

    if (action === "gp_status") {
      const s = await gitStatus(workdir);
      await bot!.sendMessage(chatId, `📋 *Git Status:*\n\`\`\`\n${s}\n\`\`\``, { parse_mode: "Markdown" });
    }

    if (action === "gp_log") {
      const l = await gitLog(10, workdir);
      await bot!.sendMessage(chatId, `📜 *Git Log:*\n\`\`\`\n${l}\n\`\`\``, { parse_mode: "Markdown" });
    }

    if (action === "gp_add") {
      const r = await gitAddAll(workdir);
      await bot!.sendMessage(chatId, r, { parse_mode: "Markdown" });
    }

    if (action === "gp_init") {
      const r = await gitInit(workdir);
      await bot!.sendMessage(chatId, `🔄 \`git init\`\n\`\`\`\n${r}\n\`\`\``, { parse_mode: "Markdown" });
    }

    if (action === "gp_commit") {
      const state = gitPushState.get(chatId) || { step: "idle" };
      state.step = "commit_msg";
      gitPushState.set(chatId, state);
      await bot!.sendMessage(
        chatId,
        `💬 *Commit Message*\n\nKirim pesan commit:\n_(ketik /cancel untuk batal)_`,
        { parse_mode: "Markdown" },
      );
    }

    if (action === "gp_setremote") {
      const state = gitPushState.get(chatId) || { step: "idle" };
      state.step = "remote";
      gitPushState.set(chatId, state);
      await bot!.sendMessage(
        chatId,
        `🔗 *Set Remote URL*\n\nKirim URL GitHub repo, contoh:\n\`https://github.com/username/repo.git\`\n\n_(ketik /cancel untuk batal)_`,
        { parse_mode: "Markdown" },
      );
    }

    if (action === "gp_setbranch") {
      const state = gitPushState.get(chatId) || { step: "idle" };
      state.step = "branch";
      gitPushState.set(chatId, state);
      await bot!.sendMessage(
        chatId,
        `🌿 *Set Branch*\n\nKirim nama branch (contoh: \`main\`, \`master\`, \`dev\`):\n_(ketik /cancel untuk batal)_`,
        { parse_mode: "Markdown" },
      );
    }

    if (action === "gp_refresh") {
      await showGitPushMenu(chatId).catch(() => {});
    }

    if (action === "gp_push") {
      const state = gitPushState.get(chatId) || { step: "idle" };
      const branch = state.branch || "main";
      const token = getGithubToken();

      // Validasi: cek git init
      const gitCheck = await runShell("git rev-parse --is-inside-work-tree", workdir);
      if (gitCheck.code !== 0) {
        await bot!.sendMessage(
          chatId,
          `❌ *Folder ini bukan git repo!*\n\nTekan *🔄 Init Repo* dulu untuk inisialisasi git.`,
          { parse_mode: "Markdown" },
        );
        return;
      }

      // Validasi: cek remote origin
      const remote = await gitRemoteGet(workdir);
      if (!remote) {
        await bot!.sendMessage(
          chatId,
          [
            `❌ *Remote origin belum diset!*`,
            ``,
            `Tekan *🔗 Set Remote* dan masukkan URL repo GitHub, contoh:`,
            `\`https://github.com/username/nama-repo.git\``,
            ``,
            `Pastikan repo sudah dibuat di GitHub terlebih dahulu.`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }

      // Validasi: cek ada commit
      const log = await gitLog(1, workdir);
      if (!log || log === "Belum ada commit.") {
        await bot!.sendMessage(
          chatId,
          [
            `❌ *Belum ada commit!*`,
            ``,
            `Lakukan langkah berikut dulu:`,
            `1️⃣ Tekan *➕ git add -A*`,
            `2️⃣ Tekan *💬 Commit* dan masukkan pesan commit`,
            `3️⃣ Baru tekan *🚀 Push ke GitHub*`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        return;
      }

      const wait = await bot!.sendMessage(
        chatId,
        `⏳ Pushing ke \`${remote.slice(0, 50)}\` branch \`${branch}\`…`,
        { parse_mode: "Markdown" },
      );
      try {
        const result = await gitPush(branch, workdir, token);
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        const isError = result.toLowerCase().includes("error") || result.toLowerCase().includes("fatal") || result.includes("❌");
        const icon = isError ? "❌" : "✅";
        await bot!.sendMessage(
          chatId,
          [
            `${icon} *Git Push Result:*`,
            `\`\`\``,
            result.slice(0, 2500),
            `\`\`\``,
            !isError ? `\n🎉 Project berhasil di-push ke GitHub!` : ``,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `❌ *Push gagal!*`,
            ``,
            `\`\`\``,
            String(e).slice(0, 1000),
            `\`\`\``,
            ``,
            `*Tips:*`,
            `• Pastikan \`GITHUB_TOKEN\` punya akses ke repo ini (scope: \`repo\`)`,
            `• Pastikan URL remote sudah benar (\`/shell git remote -v\`)`,
            `• Coba set ulang remote dengan tombol 🔗 Set Remote`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        logger.error(e, "git push error");
      }
    }
  });

  // Handle multi-step gitpush input
  bot.on("message", async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const text = msg.text?.trim();
    if (!text || text.startsWith("/")) return;

    const chatId = msg.chat.id;
    const state = gitPushState.get(chatId);
    if (!state || state.step === "idle") return;

    const workdir = process.env.SHELL_WORKDIR || "/home/runner/workspace";

    if (state.step === "remote") {
      state.step = "idle";
      gitPushState.set(chatId, state);
      const r = await gitRemoteSet(text, workdir);
      await bot!.sendMessage(chatId, r, { parse_mode: "Markdown" });
    }

    if (state.step === "branch") {
      state.branch = text;
      state.step = "idle";
      gitPushState.set(chatId, state);
      const r = await gitSetBranch(text, workdir);
      await bot!.sendMessage(chatId, r, { parse_mode: "Markdown" });
    }

    if (state.step === "commit_msg") {
      state.step = "idle";
      gitPushState.set(chatId, state);
      const wait = await bot!.sendMessage(chatId, `⏳ Membuat commit…`, { parse_mode: "Markdown" });
      try {
        const r = await gitCommit(text, workdir);
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `✅ *Commit berhasil!*\n\`\`\`\n${r.slice(0, 2000)}\n\`\`\``, { parse_mode: "Markdown" });
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ Commit gagal: ${String(e)}`);
      }
    }
  });

  // ── /clone — Clone repo GitHub ke workspace ──────────────────────────────────
  bot.onText(/\/clone(?:\s+(.+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const chatId = msg.chat.id;
    const args = match?.[1]?.trim();

    if (!args) {
      await bot!.sendMessage(
        chatId,
        [
          `📥 *Clone Repo GitHub*`,
          ``,
          `Format penggunaan:`,
          `\`/clone https://github.com/user/repo\``,
          `\`/clone https://github.com/user/repo nama-folder\``,
          ``,
          `Contoh:`,
          `\`/clone https://github.com/saya/project\``,
          `\`/clone https://github.com/saya/project project-baru\``,
          ``,
          `ℹ️ Untuk repo *private*, pastikan \`GITHUB_TOKEN\` sudah diset.`,
          `Hasil clone akan ditempatkan di direktori \`CLONE_DIR\` (default: workspace).`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    const parts = args.split(/\s+/);
    const repoUrl = parts[0];
    const repoName =
      parts[1] ||
      repoUrl
        .replace(/\.git$/, "")
        .split("/")
        .pop() ||
      "cloned-repo";

    if (!repoUrl.startsWith("https://") && !repoUrl.startsWith("git@")) {
      await bot!.sendMessage(chatId, `❌ URL tidak valid. Gunakan format \`https://github.com/user/repo\``);
      return;
    }

    const destPath = getClonePath(repoName);
    const token = getGithubToken();

    const wait = await bot!.sendMessage(
      chatId,
      `⏳ Sedang meng-clone *${repoName}*…\n\nIni mungkin membutuhkan beberapa saat.`,
      { parse_mode: "Markdown" },
    );

    try {
      const { output, clonedPath } = await gitClone(repoUrl, destPath, token);
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});

      // Tampilkan isi folder hasil clone
      const lsResult = await runShell(`ls -1 "${clonedPath}"`, clonedPath);
      const fileList = lsResult.stdout
        ? lsResult.stdout.split("\n").slice(0, 20).map((f) => `  • ${f}`).join("\n")
        : "  _(kosong)_";

      await bot!.sendMessage(
        chatId,
        [
          `✅ *Clone berhasil!*`,
          ``,
          `📂 *Repo:* \`${repoName}\``,
          `📍 *Lokasi:* \`${clonedPath}\``,
          ``,
          `📋 *Isi folder:*`,
          fileList,
          ``,
          `💡 Sekarang kamu bisa:`,
          `• Edit file dengan \`/shell cat ${repoName}/README.md\``,
          `• Push balik dengan \`/gitpush\` setelah ganti SHELL\\_WORKDIR ke folder ini`,
          `• Atau gunakan \`/shell git -C ${repoName} log --oneline\` untuk lihat log`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );

      logger.info({ repoName, clonedPath }, "git clone sukses");
    } catch (e) {
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      const errMsg = String(e).slice(0, 1000);
      await bot!.sendMessage(
        chatId,
        [
          `❌ *Clone gagal!*`,
          ``,
          `\`\`\``,
          errMsg,
          `\`\`\``,
          ``,
          `*Tips:*`,
          `• Pastikan URL repo benar`,
          `• Untuk repo private, set \`GITHUB_TOKEN\` di environment`,
          `• Pastikan folder tujuan belum ada`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      logger.error(e, "git clone error");
    }
  });
  // ── /vdeploy — Deploy ke Vercel ──────────────────────────────────────────────

  const vercelState: {
    step: string;
    pendingProjectName: string;
    pendingOrg: string;
    pendingRepo: string;
    pendingRef: string;
    projectListing: VercelProject[];
    deployListing: VercelDeployment[];
    deleteListing: VercelDeployment[];
    pendingZipPath: string;
  } = {
    step: "idle",
    pendingProjectName: "", pendingOrg: "", pendingRepo: "", pendingRef: "main",
    projectListing: [], deployListing: [], deleteListing: [], pendingZipPath: "",
  };

  async function showVercelMenu(chatId: number) {
    const token = getVercelToken();
    if (!token) {
      await bot!.sendMessage(
        chatId,
        [
          `🔺 *Vercel Deploy*`,
          ``,
          `❌ *VERCEL_TOKEN belum diset!*`,
          ``,
          `Cara mendapatkan token:`,
          `1. Buka https://vercel.com/account/tokens`,
          `2. Buat token baru (Full Account)`,
          `3. Tambahkan ke Replit Secrets sebagai \`VERCEL_TOKEN\``,
          `4. Restart bot`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }
    await bot!.sendMessage(
      chatId,
      `🔺 *Vercel Deploy Manager*\n\nPilih aksi:`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "📋 Lihat Projects", callback_data: "vd_projects" },
              { text: "🕐 Deployment Terakhir", callback_data: "vd_recent" },
            ],
            [
              { text: "🐙 Deploy dari GitHub", callback_data: "vd_github" },
              { text: "📦 Deploy dari ZIP", callback_data: "vd_zip" },
            ],
            [
              { text: "🗑️ Hapus Deployment", callback_data: "vd_delete_list" },
            ],
          ],
        },
      },
    );
  }

  bot.onText(/\/vdeploy/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    vercelState.step = "idle";
    await showVercelMenu(msg.chat.id);
  });

  // Callback handler Vercel
  bot.on("callback_query", async (query) => {
    if (!query.data || !query.message) return;
    if (query.from.id.toString() !== ADMIN_CHAT_ID) {
      await bot!.answerCallbackQuery(query.id, { text: "⛔ Tidak diizinkan." });
      return;
    }
    const action = query.data.split(":")[0];
    const chatId = query.message.chat.id;

    if (!action.startsWith("vd_")) return;
    await bot!.answerCallbackQuery(query.id).catch(() => {});

    if (action === "vd_projects") {
      const wait = await bot!.sendMessage(chatId, "⏳ Memuat projects…");
      try {
        const projects = await vListProjects(10);
        vercelState.projectListing = projects;
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        if (projects.length === 0) {
          await bot!.sendMessage(chatId, "📭 Tidak ada project Vercel ditemukan.");
          return;
        }
        const rows: TelegramBot.InlineKeyboardButton[][] = projects.map((p, i) => [{
          text: `🔺 ${p.name}${p.link?.repo ? ` (${p.link.repo})` : ""}`,
          callback_data: `vd_p:${i}`,
        }]);
        rows.push([{ text: "🏠 Menu", callback_data: "vd_menu" }]);
        await bot!.sendMessage(chatId, `📋 *Vercel Projects (${projects.length}):*`, {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: rows },
        });
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (action === "vd_p") {
      const idx = parseInt(query.data.split(":")[1] || "0");
      const project = vercelState.projectListing[idx];
      if (!project) return;
      const wait = await bot!.sendMessage(chatId, `⏳ Memuat deployment ${project.name}…`);
      try {
        const deploys = await vListDeployments(project.id, 5);
        vercelState.deployListing = deploys;
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        const lines = [
          `🔺 *Project: ${project.name}*`,
          project.link?.repo ? `🔗 Repo: \`${project.link.org}/${project.link.repo}\`` : "",
          ``,
          `*5 Deployment Terakhir:*`,
          ...deploys.map((d, i) =>
            `${i + 1}. ${deployStateLabel(d.state)} — \`${new Date(d.created).toLocaleString("id-ID")}\``
          ),
        ].filter(Boolean);
        const rows: TelegramBot.InlineKeyboardButton[][] = [
          [{ text: "🚀 Redeploy (Deployment Terakhir)", callback_data: `vd_redeploy:${deploys[0]?.id || ""}` }],
          [{ text: "◀️ Kembali", callback_data: "vd_projects" }],
        ];
        await bot!.sendMessage(chatId, lines.join("\n"), {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: rows },
        });
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (action === "vd_redeploy") {
      const deployId = query.data.split(":")[1];
      if (!deployId) return;
      const wait = await bot!.sendMessage(chatId, "⏳ Memulai redeploy…");
      try {
        const result = await vTriggerRedeploy(deployId);
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `✅ *Redeploy dimulai!*`,
            ``,
            `🆔 ID: \`${result.id}\``,
            `🌐 URL: https://${result.url}`,
            `📊 Status: ${deployStateLabel(result.readyState)}`,
            ``,
            `Cek status: /vdeploy lalu lihat Deployment Terakhir`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (action === "vd_recent") {
      const wait = await bot!.sendMessage(chatId, "⏳ Memuat deployment terakhir…");
      try {
        const deploys = await vListDeployments(undefined, 8);
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        if (deploys.length === 0) {
          await bot!.sendMessage(chatId, "📭 Belum ada deployment.");
          return;
        }
        const lines = [
          `🕐 *Deployment Terakhir:*`,
          ``,
          ...deploys.map((d, i) =>
            `${i + 1}. *${d.name}* — ${deployStateLabel(d.state)}\n   🕒 ${new Date(d.created).toLocaleString("id-ID")}\n   🌐 https://${d.url}`
          ),
        ];
        await bot!.sendMessage(chatId, lines.join("\n"), {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "🏠 Menu", callback_data: "vd_menu" }]] },
        });
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (action === "vd_github") {
      vercelState.step = "vd_gh_project";
      await bot!.sendMessage(
        chatId,
        [
          `🐙 *Deploy dari GitHub ke Vercel*`,
          ``,
          `Kirim nama project Vercel (bebas, misal \`my-app\`):`,
          `_(ketik /cancel untuk batal)_`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (action === "vd_zip") {
      vercelState.step = "vd_zip_name";
      await bot!.sendMessage(
        chatId,
        [
          `📦 *Deploy ZIP ke Vercel*`,
          ``,
          `Langkah 1: Kirim nama project Vercel (bebas, misal \`my-site\`):`,
          `_(ketik /cancel untuk batal)_`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (action === "vd_delete_list") {
      const wait = await bot!.sendMessage(chatId, "⏳ Memuat daftar deployment…");
      try {
        const deploys = await vListDeployments(undefined, 10);
        vercelState.deleteListing = deploys;
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        if (deploys.length === 0) {
          await bot!.sendMessage(chatId, "📭 Belum ada deployment.");
          return;
        }
        const rows: TelegramBot.InlineKeyboardButton[][] = deploys.map((d, i) => [{
          text: `🗑️ ${d.name} — ${deployStateLabel(d.state)} (${new Date(d.created).toLocaleDateString("id-ID")})`,
          callback_data: `vd_del_confirm:${i}`,
        }]);
        rows.push([{ text: "◀️ Kembali", callback_data: "vd_menu" }]);
        await bot!.sendMessage(
          chatId,
          `🗑️ *Hapus Deployment*\n\nPilih deployment yang ingin dihapus:`,
          { parse_mode: "Markdown", reply_markup: { inline_keyboard: rows } },
        );
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (action === "vd_del_confirm") {
      const idx = parseInt(query.data.split(":")[1] || "0");
      const deploy = vercelState.deleteListing[idx];
      if (!deploy) return;
      await bot!.sendMessage(
        chatId,
        [
          `⚠️ *Konfirmasi Hapus Deployment*`,
          ``,
          `📦 Project: \`${deploy.name}\``,
          `🆔 ID: \`${deploy.id}\``,
          `🌐 URL: https://${deploy.url}`,
          `📊 Status: ${deployStateLabel(deploy.state)}`,
          ``,
          `Deployment yang dihapus *tidak bisa dikembalikan*.`,
          `Yakin ingin menghapus?`,
        ].join("\n"),
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "✅ Ya, Hapus!", callback_data: `vd_del_ok:${idx}` },
                { text: "❌ Batal", callback_data: "vd_delete_list" },
              ],
            ],
          },
        },
      );
      return;
    }

    if (action === "vd_del_ok") {
      const idx = parseInt(query.data.split(":")[1] || "0");
      const deploy = vercelState.deleteListing[idx];
      if (!deploy) return;
      const wait = await bot!.sendMessage(chatId, `⏳ Menghapus deployment \`${deploy.name}\`…`, { parse_mode: "Markdown" });
      try {
        await vDeleteDeployment(deploy.id);
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `✅ *Deployment berhasil dihapus!*`,
            ``,
            `📦 \`${deploy.name}\``,
            `🆔 \`${deploy.id}\``,
          ].join("\n"),
          {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [[{ text: "🏠 Menu", callback_data: "vd_menu" }]] },
          },
        );
        logger.info({ id: deploy.id, name: deploy.name }, "Vercel deployment deleted");
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(chatId, `❌ Gagal hapus: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }

    if (action === "vd_menu") {
      await showVercelMenu(chatId);
      return;
    }
  });

  // Vercel text input handler
  bot.on("message", async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const text = msg.text?.trim();
    const chatId = msg.chat.id;

    if (!text || text.startsWith("/")) return;
    if (!vercelState.step.startsWith("vd_")) return;

    if (vercelState.step === "vd_gh_project") {
      vercelState.pendingProjectName = text;
      vercelState.step = "vd_gh_org";
      await bot!.sendMessage(
        chatId,
        `✅ Project: \`${text}\`\n\nLangkah 2: Kirim *GitHub username/org* pemilik repo:`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (vercelState.step === "vd_gh_org") {
      vercelState.pendingOrg = text;
      vercelState.step = "vd_gh_repo";
      await bot!.sendMessage(
        chatId,
        `✅ Org: \`${text}\`\n\nLangkah 3: Kirim *nama repo* GitHub:`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (vercelState.step === "vd_gh_repo") {
      vercelState.pendingRepo = text;
      vercelState.step = "vd_gh_ref";
      await bot!.sendMessage(
        chatId,
        `✅ Repo: \`${text}\`\n\nLangkah 4: Kirim *branch/tag* yang akan di-deploy (contoh: \`main\`, \`master\`, \`v1.0\`):`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (vercelState.step === "vd_gh_ref") {
      vercelState.pendingRef = text;
      vercelState.step = "idle";
      const { pendingProjectName: project, pendingOrg: org, pendingRepo: repo, pendingRef: ref } = vercelState;
      const wait = await bot!.sendMessage(
        chatId,
        [
          `⏳ *Memulai deploy ke Vercel…*`,
          ``,
          `📦 Project: \`${project}\``,
          `🐙 Repo: \`${org}/${repo}@${ref}\``,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      try {
        const result = await vDeployFromGitHub(project, org, repo, ref);
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `✅ *Deploy dimulai!*`,
            ``,
            `🆔 ID: \`${result.id}\``,
            `🌐 URL: https://${result.url}`,
            `📊 Status: ${deployStateLabel(result.readyState)}`,
            ``,
            `Build biasanya selesai dalam 1-3 menit.`,
            `Cek status: /vdeploy → 🕐 Deployment Terakhir`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        logger.info({ project, org, repo, ref, id: result.id }, "Vercel deploy from GitHub started");
      } catch (e) {
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `❌ *Deploy gagal!*`,
            ``,
            `\`\`\``,
            String(e instanceof Error ? e.message : e).slice(0, 800),
            `\`\`\``,
            ``,
            `*Tips:*`,
            `• Pastikan repo \`${org}/${repo}\` sudah terhubung ke project Vercel`,
            `• Cek apakah token Vercel punya akses ke org/repo tersebut`,
            `• Coba hubungkan repo ke project dulu via dashboard Vercel`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        logger.error(e, "Vercel GitHub deploy error");
      }
      return;
    }

    if (vercelState.step === "vd_zip_name") {
      vercelState.pendingProjectName = text;
      vercelState.step = "vd_zip_wait";
      await bot!.sendMessage(
        chatId,
        [
          `✅ Project: \`${text}\``,
          ``,
          `Langkah 2: *Kirim file ZIP* yang ingin di-deploy ke Vercel.`,
          `_(ZIP akan di-extract lalu setiap file di-upload ke Vercel)_`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }
  });

  // Document (ZIP) handler untuk deploy Vercel
  bot.on("document", async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;

    // Handle GitHub file upload (single file or archive)
    if (ghState.step === "upload_file") {
      const doc = msg.document;
      if (!doc) return;
      const chatId = msg.chat.id;
      if (!ghState.repo) {
        ghReset();
        await bot!.sendMessage(chatId, "❌ Tidak ada repo yang dipilih. Gunakan /gh untuk memilih repo terlebih dahulu.");
        return;
      }
      if (!ghOwner) {
        try {
          const u = await ghGetAuthUser();
          ghOwner = u.login;
        } catch (e) {
          ghReset();
          await ghSendError(chatId, e);
          return;
        }
      }
      const fileName = doc.file_name || `upload_${Date.now()}`;
      const mime = doc.mime_type || "";
      const archive = isArchive(fileName, mime);
      const label = archive ? archiveLabel(fileName) : "file";
      ghState.step = "idle";

      const tmpBase = `/tmp/gh_upload_${chatId}_${Date.now()}`;
      const rawPath = `${tmpBase}_raw`;
      const extractDir = `${tmpBase}_extracted`;

      const wait = await bot!.sendMessage(
        chatId,
        archive
          ? `⏳ Mendownload & mengekstrak *${label}* \`${fileName}\`…`
          : `⏳ Mengupload \`${fileName}\` ke \`${ghState.repo}\`…`,
        { parse_mode: "Markdown" },
      );

      try {
        // Download from Telegram
        const fileUrl = await bot!.getFileLink(doc.file_id);
        const res = await fetch(fileUrl);
        if (!res.ok) throw new Error("Gagal download file dari Telegram");
        const rawBuf = Buffer.from(await res.arrayBuffer());
        const { writeFileSync: wfs, rmSync: rms } = await import("fs");
        wfs(rawPath, rawBuf);

        if (archive) {
          // ── Archive: extract → upload all files ─────────────────────────
          await extractArchive(rawPath, extractDir, fileName, mime);
          const deployBase = stripRootFolder(extractDir);
          const files = listExtractedFiles(deployBase);

          if (files.length === 0) throw new Error("Arsip kosong, tidak ada file yang bisa diupload.");

          const tooLarge = files.filter((f) => f.size > 100 * 1024 * 1024);
          if (tooLarge.length > 0) {
            throw new Error(`File melebihi batas GitHub 100MB: ${tooLarge.map((f) => f.rel).join(", ")}`);
          }

          await bot!.editMessageText(
            [
              `📤 *Mengupload ${files.length} file ke GitHub…*`,
              ``,
              `📦 Arsip: \`${fileName}\` *(${label})*`,
              `📂 Repo: \`${ghState.repo}/${ghState.path || ""}\``,
            ].join("\n"),
            { chat_id: chatId, message_id: wait.message_id, parse_mode: "Markdown" },
          ).catch(() => {});

          let done = 0;
          const errors: string[] = [];
          for (const f of files) {
            try {
              const buf = readExtractedFile(f.abs);
              const repoPath = ghState.path ? `${ghState.path}/${f.rel}` : f.rel;
              await ghUploadBuffer(ghOwner, ghState.repo, repoPath, buf, `Upload ${f.rel} via Telegram`);
            } catch (e) {
              errors.push(`${f.rel}: ${e instanceof Error ? e.message : String(e)}`);
            }
            done++;
            if (done % 5 === 0 || done === files.length) {
              await bot!.editMessageText(
                [
                  `📤 *Upload ${done}/${files.length}…*`,
                  `📦 \`${fileName}\``,
                  errors.length > 0 ? `⚠️ ${errors.length} error` : "",
                ].filter(Boolean).join("\n"),
                { chat_id: chatId, message_id: wait.message_id, parse_mode: "Markdown" },
              ).catch(() => {});
            }
          }

          try { rms(rawPath); rms(extractDir, { recursive: true }); } catch {}

          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          const errBlock = errors.length > 0
            ? `\n\n⚠️ *${errors.length} file gagal:*\n${errors.slice(0, 5).map((e) => `• ${e}`).join("\n")}`
            : "";
          await bot!.sendMessage(
            chatId,
            [
              `✅ *${done - errors.length}/${files.length} file berhasil diupload!*`,
              `📦 \`${fileName}\` *(${label})*`,
              `📂 \`${ghState.repo}/${ghState.path || ""}\``,
              errBlock,
            ].filter(Boolean).join("\n"),
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "📂 Lihat Folder", callback_data: "gh_browse" }]] },
            },
          );
          logger.info({ repo: ghState.repo, path: ghState.path, fileName, total: files.length, errors: errors.length }, "GitHub archive uploaded");
        } else {
          // ── Single file upload ───────────────────────────────────────────
          const fullPath = ghState.path ? `${ghState.path}/${fileName}` : fileName;
          await ghUploadBuffer(ghOwner, ghState.repo, fullPath, rawBuf, `Upload ${fileName} via Telegram`);
          try { rms(rawPath); } catch {}
          await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
          await bot!.sendMessage(
            chatId,
            `✅ *File berhasil diupload!*\n\`${fullPath}\``,
            {
              parse_mode: "Markdown",
              reply_markup: { inline_keyboard: [[{ text: "📂 Lihat Folder", callback_data: "gh_browse" }]] },
            },
          );
          logger.info({ repo: ghState.repo, path: fullPath }, "GitHub single file uploaded");
        }
      } catch (e) {
        try {
          const { rmSync: rms2, existsSync: efs } = await import("fs");
          if (efs(rawPath)) rms2(rawPath);
          if (efs(extractDir)) rms2(extractDir, { recursive: true });
        } catch {}
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await ghSendError(chatId, e);
        ghReset();
      }
      return;
    }

    if (vercelState.step !== "vd_zip_wait") return;

    const doc = msg.document;
    const chatId = msg.chat.id;

    if (!doc) return;

    const isZip =
      doc.mime_type === "application/zip" ||
      doc.mime_type === "application/x-zip-compressed" ||
      (doc.file_name || "").endsWith(".zip");

    if (!isZip) {
      await bot!.sendMessage(chatId, "❌ File harus berformat *ZIP*. Coba kirim ulang file .zip kamu.", { parse_mode: "Markdown" });
      return;
    }

    vercelState.step = "idle";
    const projectName = vercelState.pendingProjectName;
    const wait = await bot!.sendMessage(
      chatId,
      [
        `⏳ *Memproses ZIP untuk deploy ke Vercel…*`,
        ``,
        `📦 Project: \`${projectName}\``,
        `📁 File: \`${doc.file_name || "upload.zip"}\``,
        `📏 Ukuran: ${(doc.file_size! / 1024).toFixed(1)} KB`,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );

    const tmpBase = `/tmp/vdeploy_${Date.now()}`;
    const zipPath = `${tmpBase}.zip`;
    const extractPath = `${tmpBase}_extracted`;

    try {
      // 1. Download ZIP dari Telegram
      await bot!.sendMessage(chatId, "📥 Mengunduh ZIP dari Telegram…");
      const fileUrl = await bot!.getFileLink(doc.file_id);
      const zipRes = await fetch(fileUrl);
      if (!zipRes.ok) throw new Error("Gagal download file dari Telegram");
      const arrayBuf = await zipRes.arrayBuffer();
      const { writeFileSync } = await import("fs");
      writeFileSync(zipPath, Buffer.from(arrayBuf));

      // 2. Extract ZIP
      await bot!.sendMessage(chatId, "📂 Meng-extract ZIP…");
      mkdirSync(extractPath, { recursive: true });
      const zip = new AdmZip(zipPath);
      zip.extractAllTo(extractPath, true);

      // 3. Walk directory, hitung file (strip single root folder if any)
      let scanBase = extractPath;
      try {
        const { readdirSync: rds, statSync: sts } = await import("fs");
        const top = rds(extractPath);
        if (top.length === 1 && sts(`${extractPath}/${top[0]}`).isDirectory()) {
          scanBase = `${extractPath}/${top[0]}`;
        }
      } catch {}
      const files = walkDir(scanBase);
      if (files.length === 0) throw new Error("ZIP kosong atau tidak ada file yang bisa di-deploy.");

      // Filter file terlalu besar (>5MB per file)
      const tooBig = files.filter((f) => f.size > 5 * 1024 * 1024);
      if (tooBig.length > 0) {
        throw new Error(`File terlalu besar (>5MB): ${tooBig.map((f) => f.file).join(", ")}`);
      }

      await bot!.sendMessage(chatId, `📤 Mengupload ${files.length} file ke Vercel…`);

      // 4. Upload semua file ke Vercel
      const { join } = await import("path");
      let uploaded = 0;
      for (const f of files) {
        const fullPath = join(scanBase, f.file);
        await vUploadFile(f.sha, fullPath);
        uploaded++;
        if (uploaded % 10 === 0) {
          await bot!.sendMessage(chatId, `📤 Upload progress: ${uploaded}/${files.length}…`);
        }
      }

      // 5. Create deployment
      await bot!.sendMessage(chatId, "🚀 Membuat deployment…");
      const result = await vDeployFiles(projectName, files);

      // Cleanup
      try { rmSync(zipPath); rmSync(extractPath, { recursive: true }); } catch {}

      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      await bot!.sendMessage(
        chatId,
        [
          `✅ *Deploy ZIP berhasil!*`,
          ``,
          `📦 Project: \`${projectName}\``,
          `🆔 ID: \`${result.id}\``,
          `🌐 URL: https://${result.url}`,
          `📊 Status: ${deployStateLabel(result.readyState)}`,
          `📁 Files: ${files.length} file di-upload`,
          ``,
          `Build biasanya selesai dalam 1-3 menit.`,
          `Cek status: /vdeploy → 🕐 Deployment Terakhir`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      logger.info({ projectName, files: files.length, id: result.id }, "Vercel ZIP deploy success");
    } catch (e) {
      // Cleanup on error
      try { if (existsSync(zipPath)) rmSync(zipPath); if (existsSync(extractPath)) rmSync(extractPath, { recursive: true }); } catch {}
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      await bot!.sendMessage(
        chatId,
        [
          `❌ *Deploy ZIP gagal!*`,
          ``,
          `\`\`\``,
          String(e instanceof Error ? e.message : e).slice(0, 800),
          `\`\`\``,
          ``,
          `*Tips:*`,
          `• Pastikan ZIP tidak terlalu besar (max ~50MB)`,
          `• Setiap file tidak boleh lebih dari 5MB`,
          `• Pastikan ZIP berisi file HTML/JS/CSS di root atau folder index`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      logger.error(e, "Vercel ZIP deploy error");
    }
  });

  // ── /pull — git pull untuk update repo dari remote ───────────────────────────
  bot.onText(/\/pull(?:\s+(.+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const chatId = msg.chat.id;
    const folderArg = match?.[1]?.trim();
    const defaultWorkdir = process.env.SHELL_WORKDIR || "/home/runner/workspace";

    // Resolve target directory
    let targetDir = defaultWorkdir;
    if (folderArg) {
      // Bisa path absolut atau nama folder relatif dari workspace
      targetDir = folderArg.startsWith("/") ? folderArg : `${defaultWorkdir}/${folderArg}`;
    }

    // Cek apakah folder valid dan git repo
    const gitCheck = await runShell("git rev-parse --is-inside-work-tree", targetDir);
    if (gitCheck.code !== 0) {
      await bot!.sendMessage(
        chatId,
        [
          `❌ *Folder bukan git repo!*`,
          ``,
          `📂 Folder: \`${targetDir}\``,
          ``,
          `*Cara pakai:*`,
          `• \`/pull\` — pull di \`SHELL_WORKDIR\` (${defaultWorkdir})`,
          `• \`/pull nama-folder\` — pull di subfolder workspace`,
          `• \`/pull /path/absolut\` — pull di path tertentu`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    // Cek remote
    const remote = await gitRemoteGet(targetDir);
    if (!remote) {
      await bot!.sendMessage(
        chatId,
        [
          `❌ *Remote origin belum diset!*`,
          ``,
          `Tidak bisa pull tanpa remote. Set dulu dengan:`,
          `\`/shell git remote add origin https://github.com/user/repo.git\``,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    const wait = await bot!.sendMessage(
      chatId,
      `⏳ Menjalankan \`git pull\` di \`${targetDir}\`…`,
      { parse_mode: "Markdown" },
    );

    try {
      const result = await gitPull(targetDir);
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});

      const isError = result.startsWith("❌");
      const icon = isError ? "❌" : "✅";

      // Ambil status setelah pull
      const [status, log] = await Promise.all([
        isError ? Promise.resolve("") : gitStatus(targetDir),
        isError ? Promise.resolve("") : gitLog(3, targetDir),
      ]);

      const lines = [
        `${icon} *Git Pull Result:*`,
        ``,
        `📂 \`${targetDir}\``,
        `🔗 \`${remote.slice(0, 50)}\``,
        ``,
        `\`\`\``,
        result,
        `\`\`\``,
      ];

      if (!isError && log) {
        lines.push(``, `📜 *Commit terakhir:*`, `\`\`\``, log, `\`\`\``);
      }

      await bot!.sendMessage(chatId, lines.join("\n"), { parse_mode: "Markdown" });
      logger.info({ targetDir, result }, "git pull executed");
    } catch (e) {
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      await bot!.sendMessage(
        chatId,
        [
          `❌ *Pull gagal!*`,
          ``,
          `\`\`\``,
          String(e).slice(0, 1000),
          `\`\`\``,
          ``,
          `*Tips:*`,
          `• Pastikan tidak ada konflik lokal (\`/shell git status\`)`,
          `• Coba stash dulu: \`/shell git stash\``,
          `• Atau reset: \`/shell git fetch origin && git reset --hard origin/main\``,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      logger.error(e, "git pull error");
    }
  });

  // ── /terminal — Terminal interaktif dengan CWD persisten ────────────────────
  const DEFAULT_TERM_CWD = process.env.SHELL_WORKDIR || "/home/runner/workspace";
  const terminalCwd: Map<number, string> = new Map();
  const terminalMode = new Set<number>(); // chats currently in interactive mode

  function getTCwd(chatId: number) {
    return terminalCwd.get(chatId) || DEFAULT_TERM_CWD;
  }

  function fmtPrompt(cwd: string) {
    const home = process.env.HOME || "/root";
    return cwd.startsWith(home) ? cwd.replace(home, "~") : cwd;
  }

  function termQuickButtons(inMode = false): TelegramBot.ReplyMarkup {
    return {
      inline_keyboard: [
        [
          { text: "ls -la", callback_data: "term_run:ls -la" },
          { text: "pwd", callback_data: "term_run:pwd" },
          { text: "git status", callback_data: "term_run:git status" },
        ],
        [
          { text: "git log", callback_data: "term_run:git log --oneline -8" },
          { text: "df -h", callback_data: "term_run:df -h" },
          { text: "free -h", callback_data: "term_run:free -h" },
        ],
        ...(inMode
          ? [[{ text: "🔴 Keluar Mode Terminal", callback_data: "term_exit_mode" }]]
          : [[{ text: "🟢 Masuk Mode Terminal", callback_data: "term_enter_mode" }]]),
      ],
    };
  }

  async function runTerm(chatId: number, cmd: string) {
    const cwd = getTCwd(chatId);
    const wait = await bot!.sendMessage(
      chatId,
      `\`${fmtPrompt(cwd)} $ ${cmd.slice(0, 80)}\``,
      { parse_mode: "Markdown" },
    );
    try {
      const result = await runTerminalCommand(cmd, cwd);
      if (result.newCwd !== cwd) terminalCwd.set(chatId, result.newCwd);
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});

      const combined = [result.stdout, result.stderr].filter(Boolean).join("\n");
      const icon = result.code === 0 ? "✅" : "❌";
      const newCwdLine = result.newCwd !== cwd ? `\n📂 → \`${fmtPrompt(result.newCwd)}\`` : "";
      const promptLine = `${icon} \`${fmtPrompt(result.newCwd)} $ ${cmd.slice(0, 60)}\`${newCwdLine}`;

      if (!combined) {
        await bot!.sendMessage(chatId, `${promptLine}\n_tidak ada output_`, {
          parse_mode: "Markdown",
          reply_markup: termQuickButtons(),
        });
        return;
      }

      const inMode = terminalMode.has(chatId);
      if (combined.length <= 3800) {
        const escaped = combined.replace(/`/g, "'");
        await bot!.sendMessage(
          chatId,
          `${promptLine}\n\n\`\`\`\n${escaped}\n\`\`\``,
          { parse_mode: "Markdown", reply_markup: termQuickButtons(inMode) },
        );
      } else {
        const header = `# Terminal: ${fmtPrompt(result.newCwd)} $ ${cmd}\n# Exit code: ${result.code}\n\n`;
        const fileBuf = Buffer.from(header + combined, "utf-8");
        await bot!.sendMessage(chatId, `${promptLine}\n_(output panjang — dikirim sebagai file)_`, {
          parse_mode: "Markdown",
          reply_markup: termQuickButtons(inMode),
        });
        await bot!.sendDocument(
          chatId,
          fileBuf,
          { caption: `📄 Output: \`${cmd.slice(0, 50)}\``, parse_mode: "Markdown" },
          { filename: `output_${Date.now()}.txt`, contentType: "text/plain" },
        );
      }
      logger.info({ cmd, cwd, newCwd: result.newCwd, code: result.code }, "Terminal cmd executed");
    } catch (e) {
      await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
      await bot!.sendMessage(chatId, `❌ Error: ${String(e).slice(0, 500)}`);
      logger.error(e, "Terminal command error");
    }
  }

  bot.onText(/\/terminal(?:\s+([\s\S]+))?/, async (msg, match) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const chatId = msg.chat.id;
    const cmd = match?.[1]?.trim();

    if (!cmd) {
      const cwd = getTCwd(chatId);
      const inMode = terminalMode.has(chatId);
      await bot!.sendMessage(
        chatId,
        [
          `🖥️ *Terminal Interaktif*`,
          ``,
          `📂 CWD: \`${fmtPrompt(cwd)}\``,
          `Status: ${inMode ? "🟢 *Mode Aktif* — ketik perintah langsung di chat" : "⚪ Mode Tidak Aktif"}`,
          ``,
          inMode
            ? `Ketik perintah apa saja langsung di chat (tanpa /terminal).\nKetik \`exit\` atau /tq untuk keluar mode.`
            : `Gunakan \`/terminal [perintah]\` atau tekan *🟢 Masuk Mode* untuk mode interaktif penuh.`,
          ``,
          `Contoh: \`/terminal ls -la\`, \`/terminal cd src\`, \`/terminal npm run dev\``,
        ].join("\n"),
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "📂 ls -la", callback_data: "term_run:ls -la" },
                { text: "📍 pwd", callback_data: "term_run:pwd" },
              ],
              [
                { text: "🌿 git status", callback_data: "term_run:git status" },
                { text: "📜 git log", callback_data: "term_run:git log --oneline -10" },
              ],
              [
                { text: "💾 df -h", callback_data: "term_run:df -h" },
                { text: "🧠 free -h", callback_data: "term_run:free -h" },
              ],
              [
                { text: "🔄 ps aux", callback_data: "term_run:ps aux" },
                { text: "🏠 cd ~", callback_data: "term_run:cd ~" },
              ],
              [
                { text: "📦 pnpm list", callback_data: "term_run:pnpm list --depth=0" },
                { text: "🌐 env | grep PORT", callback_data: "term_run:env | grep -i port" },
              ],
              inMode
                ? [{ text: "🔴 Keluar Mode Terminal", callback_data: "term_exit_mode" }]
                : [{ text: "🟢 Masuk Mode Terminal", callback_data: "term_enter_mode" }],
            ],
          },
        },
      );
      return;
    }

    await runTerm(chatId, cmd);
  });

  bot.on("callback_query", async (query) => {
    if (!query.data) return;
    if (query.message?.chat.id.toString() !== ADMIN_CHAT_ID) return;

    if (query.data === "term_enter_mode") {
      await bot!.answerCallbackQuery(query.id, { text: "🟢 Mode terminal aktif!" });
      const chatId = query.message!.chat.id;
      terminalMode.add(chatId);
      const cwd = getTCwd(chatId);
      await bot!.sendMessage(
        chatId,
        [
          `🟢 *Mode Terminal Aktif*`,
          ``,
          `📂 \`${fmtPrompt(cwd)}\``,
          ``,
          `Sekarang ketik perintah apa saja langsung di chat:`,
          `\`ls -la\``,
          `\`cd src\``,
          `\`cat package.json\``,
          `\`git status\``,
          ``,
          `Ketik \`exit\` atau /tq untuk keluar mode.`,
        ].join("\n"),
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "🔴 Keluar Mode Terminal", callback_data: "term_exit_mode" }]] },
        },
      );
      return;
    }

    if (query.data === "term_exit_mode") {
      await bot!.answerCallbackQuery(query.id, { text: "🔴 Mode terminal dinonaktifkan." });
      const chatId = query.message!.chat.id;
      terminalMode.delete(chatId);
      await bot!.sendMessage(
        chatId,
        `🔴 *Mode terminal dinonaktifkan.*\n\nGunakan \`/terminal [perintah]\` atau /terminal untuk buka panel lagi.`,
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "🟢 Masuk Mode Terminal", callback_data: "term_enter_mode" }]] },
        },
      );
      return;
    }

    if (query.data.startsWith("term_run:")) {
      await bot!.answerCallbackQuery(query.id);
      const cmd = query.data.slice("term_run:".length);
      const chatId = query.message!.chat.id;
      await runTerm(chatId, cmd);
    }
  });

  // ── Intercept pesan biasa saat mode terminal aktif ───────────────────────────
  bot.on("message", async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    if (!terminalMode.has(msg.chat.id)) return;
    const text = msg.text?.trim();
    if (!text) return;
    if (text.startsWith("/")) return; // biarkan command handler yang tangani

    // Perintah keluar
    if (text === "exit" || text === "quit") {
      terminalMode.delete(msg.chat.id);
      await bot!.sendMessage(
        msg.chat.id,
        `🔴 *Mode terminal dinonaktifkan.*\n\nGunakan /terminal untuk buka panel lagi.`,
        {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: "🟢 Masuk Mode Terminal", callback_data: "term_enter_mode" }]] },
        },
      );
      return;
    }

    await runTerm(msg.chat.id, text);
  });

  // ── /tq — keluar mode terminal ───────────────────────────────────────────────
  bot.onText(/\/tq/, async (msg) => {
    if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
    const chatId = msg.chat.id;
    if (!terminalMode.has(chatId)) {
      await bot!.sendMessage(chatId, `ℹ️ Mode terminal tidak sedang aktif.`);
      return;
    }
    terminalMode.delete(chatId);
    await bot!.sendMessage(
      chatId,
      `🔴 *Mode terminal dinonaktifkan.*\n\nGunakan /terminal untuk buka panel lagi.`,
      {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "🟢 Masuk Mode Terminal", callback_data: "term_enter_mode" }]] },
      },
    );
  });
  // ─────────────────────────────────────────────────────────────────────────────
}

export function stopBot() {
  if (bot) {
    bot.stopPolling();
    bot = null;
  }
}
