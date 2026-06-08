import axios from "axios";
import { logger } from "./logger";

function resolveBaseUrl(): string {
  const raw = (process.env.UMAMI_BASE_URL || "https://api.umami.is").replace(/\/+$/, "");
  // cloud.umami.is adalah dashboard, API-nya ada di api.umami.is
  if (raw === "https://cloud.umami.is" || raw === "http://cloud.umami.is") {
    logger.warn("UMAMI_BASE_URL diset ke cloud.umami.is — otomatis diganti ke https://api.umami.is");
    return "https://api.umami.is";
  }
  return raw;
}

const BASE_URL = resolveBaseUrl();
const API_KEY = process.env.UMAMI_API_KEY || "";
const WEBSITE_ID = process.env.UMAMI_WEBSITE_ID || "";

function authHeader() {
  return { "x-umami-api-key": API_KEY };
}

export interface UmamiStats {
  pageviews: number;
  visitors: number;
  visits: number;
  bounces: number;
  totaltime: number;
  comparison: {
    pageviews: number;
    visitors: number;
    visits: number;
    bounces: number;
    totaltime: number;
  };
}

export interface UmamiMetric {
  x: string;
  y: number;
}

export interface UmamiPageviewChart {
  pageviews: Array<{ x: string; y: number }>;
  sessions: Array<{ x: string; y: number }>;
}

function getTimeRange(period: "today" | "week" | "month") {
  const now = new Date();
  let startAt: number;
  const endAt = now.getTime();

  if (period === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    startAt = start.getTime();
  } else if (period === "week") {
    const start = new Date(now);
    start.setDate(now.getDate() - 7);
    start.setHours(0, 0, 0, 0);
    startAt = start.getTime();
  } else {
    const start = new Date(now);
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
    startAt = start.getTime();
  }

  return { startAt, endAt };
}

export async function getStatsRaw(startAt: number, endAt: number): Promise<UmamiStats> {
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/stats`, {
    headers: authHeader(),
    params: { startAt, endAt },
  });
  return res.data;
}

export async function getStats(period: "today" | "week" | "month" = "today"): Promise<UmamiStats> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/stats`, {
    headers: authHeader(),
    params: { startAt, endAt },
  });
  logger.info({ period }, "Umami stats fetched");
  return res.data;
}

export async function getTopPages(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "url", limit: 10 },
  });
  return res.data;
}

export async function getTopReferrers(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "referrer", limit: 10 },
  });
  return res.data;
}

export async function getTopDevices(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "device", limit: 10 },
  });
  return res.data;
}

export async function getTopBrowsers(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "browser", limit: 10 },
  });
  return res.data;
}

export async function getTopOS(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "os", limit: 10 },
  });
  return res.data;
}

export async function getTopCountries(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "country", limit: 10 },
  });
  return res.data;
}

export async function getActiveVisitors(): Promise<number> {
  try {
    const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/active`, {
      headers: authHeader(),
      timeout: 8000,
    });
    return res.data?.visitors ?? res.data?.x ?? 0;
  } catch (e) {
    logger.warn({ err: e }, "getActiveVisitors gagal, return 0");
    return 0;
  }
}

export async function getTopCities(period: "today" | "week" | "month" = "today"): Promise<UmamiMetric[]> {
  const { startAt, endAt } = getTimeRange(period);
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/metrics`, {
    headers: authHeader(),
    params: { startAt, endAt, type: "city", limit: 15 },
  });
  return res.data;
}

export async function getPageviewsChart(period: "today" | "week" | "month" = "today"): Promise<UmamiPageviewChart> {
  const { startAt, endAt } = getTimeRange(period);
  const unit = period === "today" ? "hour" : "day";
  const res = await axios.get(`${BASE_URL}/v1/websites/${WEBSITE_ID}/pageviews`, {
    headers: authHeader(),
    params: { startAt, endAt, unit, timezone: "Asia/Jakarta" },
  });
  return res.data;
}
