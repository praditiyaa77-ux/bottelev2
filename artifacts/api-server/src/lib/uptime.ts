import cron from "node-cron";
import type TelegramBot from "node-telegram-bot-api";

const TARGETS: { name: string; url: string }[] = [
  { name: "FanConverter", url: "https://fanconverter.qzz.io" },
];

interface SiteStatus {
  name: string;
  url: string;
  up: boolean;
  responseTime: number;
  statusCode: number;
  lastChecked: number;
}

const statusMap = new Map<string, SiteStatus>();

export async function checkSite(url: string): Promise<{ up: boolean; responseTime: number; statusCode: number }> {
  const start = Date.now();
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
      redirect: "follow",
    });
    return { up: res.status < 500, responseTime: Date.now() - start, statusCode: res.status };
  } catch {
    return { up: false, responseTime: -1, statusCode: 0 };
  }
}

export async function checkAllSites(): Promise<SiteStatus[]> {
  const results: SiteStatus[] = [];
  for (const t of TARGETS) {
    const r = await checkSite(t.url);
    const status: SiteStatus = { ...t, ...r, lastChecked: Date.now() };
    statusMap.set(t.url, status);
    results.push(status);
  }
  return results;
}

export function getLastStatuses(): SiteStatus[] {
  return TARGETS.map((t) => statusMap.get(t.url) ?? { ...t, up: false, responseTime: -1, statusCode: 0, lastChecked: 0 });
}

export function getServerHealth() {
  const mem = process.memoryUsage();
  const uptime = process.uptime();
  const h = Math.floor(uptime / 3600);
  const m = Math.floor((uptime % 3600) / 60);
  const s = Math.floor(uptime % 60);
  return {
    uptimeStr: `${h}j ${m}m ${s}d`,
    rss: (mem.rss / 1024 / 1024).toFixed(1),
    heapUsed: (mem.heapUsed / 1024 / 1024).toFixed(1),
    heapTotal: (mem.heapTotal / 1024 / 1024).toFixed(1),
    external: (mem.external / 1024 / 1024).toFixed(1),
  };
}

export function startUptimeCron(bot: TelegramBot, adminId: string) {
  const prevUp = new Map<string, boolean>();

  cron.schedule("*/5 * * * *", async () => {
    for (const t of TARGETS) {
      const r = await checkSite(t.url);
      const was = prevUp.get(t.url);
      const now = r.up;

      const status: SiteStatus = { ...t, ...r, lastChecked: Date.now() };
      statusMap.set(t.url, status);

      if (was !== undefined && was !== now) {
        if (!now) {
          bot.sendMessage(adminId, `🔴 *${t.name} DOWN!*\n\`${t.url}\`\n\nTidak bisa diakses sejak beberapa saat lalu.`, { parse_mode: "Markdown" }).catch(() => {});
        } else {
          bot.sendMessage(adminId, `🟢 *${t.name} kembali online!*\n\`${t.url}\`\n⚡ Response: ${r.responseTime}ms`, { parse_mode: "Markdown" }).catch(() => {});
        }
      }
      prevUp.set(t.url, now);
    }
  });
}
