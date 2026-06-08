import TelegramBot from "node-telegram-bot-api";
import AdmZip from "adm-zip";
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from "fs";
import { join } from "path";
import { logger } from "./logger";
import {
  getVercelToken,
  vUploadFile,
  vDeployFiles,
  walkDir,
  deployStateLabel,
} from "./vercel";

const PUBLIC_TOKEN = process.env.PUBLIC_DEPLOY_BOT_TOKEN || "";
const ADMIN_CHAT_ID = "8430290683";
const RATE_LIMIT_MS = 5 * 60 * 1000;

interface UserState {
  step: "idle" | "waiting_name" | "waiting_zip";
  projectName: string;
  lastDeploy: number;
}

const states = new Map<number, UserState>();

function getState(chatId: number): UserState {
  if (!states.has(chatId)) {
    states.set(chatId, { step: "idle", projectName: "", lastDeploy: 0 });
  }
  return states.get(chatId)!;
}

let bot: TelegramBot | null = null;
let adminBot: TelegramBot | null = null;

export function startPublicDeployBot(adminBotInstance: TelegramBot) {
  if (!PUBLIC_TOKEN) {
    logger.warn("PUBLIC_DEPLOY_BOT_TOKEN tidak diset, public deploy bot tidak berjalan");
    return;
  }
  if (!getVercelToken()) {
    logger.warn("VERCEL_TOKEN tidak diset, public deploy bot tidak berjalan");
    return;
  }

  adminBot = adminBotInstance;
  bot = new TelegramBot(PUBLIC_TOKEN, { polling: true });
  logger.info("Public deploy bot started");

  bot.setMyCommands([
    { command: "start", description: "Mulai / lihat panduan" },
    { command: "deploy", description: "Deploy project ZIP ke Vercel" },
    { command: "cancel", description: "Batalkan proses" },
  ]).catch(() => {});

  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const name = msg.from?.first_name || "kamu";
    const state = getState(chatId);
    state.step = "idle";

    await bot!.sendMessage(
      chatId,
      [
        `🚀 *Deploy Bot — Powered by Vercel*`,
        ``,
        `Halo *${name}*! Kamu bisa deploy project web ke Vercel langsung dari sini.`,
        ``,
        `*📦 Cara pakai:*`,
        `1. Ketik /deploy`,
        `2. Kirim nama project (contoh: \`my-portfolio\`)`,
        `3. Kirim file ZIP berisi project kamu`,
        `4. Bot deploy otomatis ke Vercel 🎉`,
        ``,
        `*✅ Syarat file ZIP:*`,
        `• File HTML/CSS/JS langsung di root ZIP`,
        `• Ukuran ZIP max: 50MB`,
        `• Per file max: 5MB`,
        ``,
        `Ketik /deploy untuk mulai!`,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );
  });

  bot.onText(/\/cancel/, async (msg) => {
    const state = getState(msg.chat.id);
    state.step = "idle";
    state.projectName = "";
    await bot!.sendMessage(msg.chat.id, "❌ Proses dibatalkan. Ketik /deploy untuk mulai lagi.");
  });

  bot.onText(/\/deploy/, async (msg) => {
    const chatId = msg.chat.id;
    const state = getState(chatId);

    const now = Date.now();
    if (state.lastDeploy > 0 && now - state.lastDeploy < RATE_LIMIT_MS) {
      const remaining = Math.ceil((RATE_LIMIT_MS - (now - state.lastDeploy)) / 1000);
      await bot!.sendMessage(
        chatId,
        `⏳ Tunggu *${remaining} detik* lagi sebelum deploy berikutnya.\n_(Batas: 1 deploy per 5 menit)_`,
        { parse_mode: "Markdown" },
      );
      return;
    }

    state.step = "waiting_name";
    state.projectName = "";
    await bot!.sendMessage(
      chatId,
      [
        `📝 *Langkah 1/2 — Nama Project*`,
        ``,
        `Kirim nama project kamu (huruf kecil + strip, contoh: \`my-site\`):`,
        `_(ketik /cancel untuk batal)_`,
      ].join("\n"),
      { parse_mode: "Markdown" },
    );
  });

  bot.on("message", async (msg) => {
    const chatId = msg.chat.id;
    const state = getState(chatId);
    const text = msg.text?.trim();

    if (state.step === "waiting_name" && text && !text.startsWith("/")) {
      const projectName = text
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");

      if (!projectName) {
        await bot!.sendMessage(chatId, "❌ Nama tidak valid. Gunakan huruf, angka, dan strip saja.");
        return;
      }
      state.projectName = projectName;
      state.step = "waiting_zip";
      await bot!.sendMessage(
        chatId,
        [
          `✅ Project: \`${projectName}\``,
          ``,
          `📦 *Langkah 2/2 — Kirim File ZIP*`,
          ``,
          `Kirim file *.zip* berisi project kamu:`,
          `_(ketik /cancel untuk batal)_`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );
      return;
    }

    if (state.step === "waiting_zip" && msg.document) {
      const doc = msg.document;
      const isZip =
        doc.mime_type === "application/zip" ||
        doc.mime_type === "application/x-zip-compressed" ||
        (doc.file_name || "").endsWith(".zip");

      if (!isZip) {
        await bot!.sendMessage(chatId, "❌ Harus file *ZIP*. Kirim ulang file .zip kamu.", {
          parse_mode: "Markdown",
        });
        return;
      }

      state.step = "idle";
      const projectName = state.projectName;
      state.lastDeploy = Date.now();

      const wait = await bot!.sendMessage(
        chatId,
        [
          `⏳ *Memproses deploy…*`,
          ``,
          `📦 Project: \`${projectName}\``,
          `📁 File: \`${doc.file_name || "upload.zip"}\``,
          `📏 Ukuran: ${((doc.file_size || 0) / 1024).toFixed(1)} KB`,
        ].join("\n"),
        { parse_mode: "Markdown" },
      );

      const tmpBase = `/tmp/pubdeploy_${chatId}_${Date.now()}`;
      const zipPath = `${tmpBase}.zip`;
      const extractPath = `${tmpBase}_extracted`;

      try {
        const fileUrl = await bot!.getFileLink(doc.file_id);
        const zipRes = await fetch(fileUrl);
        if (!zipRes.ok) throw new Error("Gagal download file dari Telegram");
        writeFileSync(zipPath, Buffer.from(await zipRes.arrayBuffer()));

        mkdirSync(extractPath, { recursive: true });
        const zip = new AdmZip(zipPath);
        zip.extractAllTo(extractPath, true);

        // Strip single root folder (common when user zips a project folder)
        let deployBase = extractPath;
        try {
          const top = readdirSync(extractPath);
          if (top.length === 1 && statSync(join(extractPath, top[0])).isDirectory()) {
            deployBase = join(extractPath, top[0]);
          }
        } catch {}

        const files = walkDir(deployBase);
        if (files.length === 0) throw new Error("ZIP kosong atau tidak ada file yang bisa di-deploy.");

        const tooBig = files.filter((f) => f.size > 5 * 1024 * 1024);
        if (tooBig.length > 0) {
          throw new Error(`File terlalu besar (>5MB): ${tooBig.map((f) => f.file).join(", ")}`);
        }

        await bot!.editMessageText(
          [`⏳ *Mengupload ${files.length} file ke Vercel…*`, ``, `📦 Project: \`${projectName}\``].join("\n"),
          { chat_id: chatId, message_id: wait.message_id, parse_mode: "Markdown" },
        ).catch(() => {});

        for (const f of files) {
          await vUploadFile(f.sha, join(deployBase, f.file));
        }

        const result = await vDeployFiles(projectName, files);

        try { rmSync(zipPath); rmSync(extractPath, { recursive: true }); } catch {}

        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `✅ *Deploy Berhasil!*`,
            ``,
            `📦 Project: \`${projectName}\``,
            `🌐 URL: https://${result.url}`,
            `📊 Status: ${deployStateLabel(result.readyState)}`,
            ``,
            `⏱️ Build selesai dalam 1-3 menit.`,
            `🔗 Kunjungi URL di atas setelah build selesai.`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );

        if (adminBot) {
          const name = msg.from?.first_name || "User";
          const username = msg.from?.username ? ` (@${msg.from.username})` : "";
          adminBot.sendMessage(
            ADMIN_CHAT_ID,
            [
              `🔺 *Public Deploy Baru*`,
              ``,
              `👤 ${name}${username} — ID: \`${chatId}\``,
              `📦 Project: \`${projectName}\``,
              `🌐 URL: https://${result.url}`,
              `📁 Files: ${files.length}`,
            ].join("\n"),
            { parse_mode: "Markdown" },
          ).catch(() => {});
        }

        logger.info({ chatId, projectName, url: result.url }, "Public deploy success");
      } catch (e) {
        try {
          if (existsSync(zipPath)) rmSync(zipPath);
          if (existsSync(extractPath)) rmSync(extractPath, { recursive: true });
        } catch {}
        await bot!.deleteMessage(chatId, wait.message_id).catch(() => {});
        await bot!.sendMessage(
          chatId,
          [
            `❌ *Deploy Gagal*`,
            ``,
            `\`${e instanceof Error ? e.message : String(e)}\``,
            ``,
            `Coba lagi dengan /deploy.`,
          ].join("\n"),
          { parse_mode: "Markdown" },
        );
        logger.error({ chatId, projectName, err: e }, "Public deploy error");
      }
      return;
    }
  });
}
