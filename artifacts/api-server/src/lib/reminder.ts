import fs from "fs";
import path from "path";
import cron from "node-cron";
import type TelegramBot from "node-telegram-bot-api";

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), ".data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const FILE = path.join(DATA_DIR, ".reminders.json");

export interface Reminder {
  id: string;
  text: string;
  fireAt: number;
  created: number;
}

function load(): Reminder[] {
  try { return JSON.parse(fs.readFileSync(FILE, "utf-8")); } catch { return []; }
}
function save(data: Reminder[]) {
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

export function addReminder(text: string, fireAt: number): Reminder {
  const list = load();
  const id = (Date.now() % 100000).toString(36) + Math.random().toString(36).slice(2, 4);
  const r: Reminder = { id, text, fireAt, created: Date.now() };
  list.push(r);
  save(list);
  return r;
}

export function listReminders(): Reminder[] {
  return load().filter((r) => r.fireAt > Date.now()).sort((a, b) => a.fireAt - b.fireAt);
}

export function deleteReminder(id: string): boolean {
  const list = load();
  const next = list.filter((r) => r.id !== id);
  if (next.length === list.length) return false;
  save(next);
  return true;
}

export function parseReminderInput(input: string): { fireAt: number; text: string } | null {
  const rel = input.match(/^(\d+)(m|h|d)\s+(.+)$/i);
  if (rel) {
    const val = parseInt(rel[1]);
    const unit = rel[2].toLowerCase();
    const text = rel[3].trim();
    const ms = unit === "m" ? val * 60_000 : unit === "h" ? val * 3_600_000 : val * 86_400_000;
    return { fireAt: Date.now() + ms, text };
  }
  const abs = input.match(/^(\d{1,2}):(\d{2})\s+(.+)$/);
  if (abs) {
    const h = parseInt(abs[1]);
    const m = parseInt(abs[2]);
    const text = abs[3].trim();
    const now = new Date();
    const target = new Date(now);
    target.setHours(h, m, 0, 0);
    if (target.getTime() <= Date.now()) target.setDate(target.getDate() + 1);
    return { fireAt: target.getTime(), text };
  }
  return null;
}

export function startReminderCron(bot: TelegramBot, adminId: string) {
  cron.schedule("* * * * *", () => {
    const list = load();
    const now = Date.now();
    const due = list.filter((r) => r.fireAt <= now);
    if (due.length === 0) return;
    save(list.filter((r) => r.fireAt > now));
    for (const r of due) {
      bot.sendMessage(adminId, `⏰ *Pengingat!*\n\n${r.text}`, { parse_mode: "Markdown" }).catch(() => {});
    }
  });
}
