import { createHash } from "crypto";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { logger } from "./logger";

const BASE = "https://api.vercel.com";

export function getVercelToken(): string {
  return process.env.VERCEL_TOKEN || "";
}

async function vFetch<T = unknown>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const token = getVercelToken();
  if (!token) throw new Error("VERCEL_TOKEN belum diset di environment secrets.");

  const res = await fetch(`${BASE}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...((options.headers as Record<string, string>) || {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let msg = `Vercel API ${res.status}`;
    try {
      const j = JSON.parse(body);
      if (j.error?.message) msg += `: ${j.error.message}`;
      else if (j.message) msg += `: ${j.message}`;
    } catch {}
    throw new Error(msg);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export interface VercelProject {
  id: string;
  name: string;
  framework: string | null;
  link?: { type: string; repo?: string; org?: string; repoId?: number };
  targets?: { production?: { url: string; readyState?: string } };
  latestDeployments?: VercelDeployment[];
}

export interface VercelDeployment {
  id: string;
  url: string;
  state: "BUILDING" | "ERROR" | "INITIALIZING" | "QUEUED" | "READY" | "CANCELED" | string;
  name: string;
  created: number;
  ready?: number;
  source?: string;
  meta?: Record<string, string>;
}

export interface VercelDeployResult {
  id: string;
  url: string;
  name: string;
  readyState: string;
  inspectorUrl?: string;
}

export async function vListProjects(limit = 10): Promise<VercelProject[]> {
  const data = await vFetch<{ projects: VercelProject[] }>(`/v9/projects?limit=${limit}`);
  return data.projects || [];
}

export async function vGetProject(nameOrId: string): Promise<VercelProject> {
  return vFetch<VercelProject>(`/v9/projects/${encodeURIComponent(nameOrId)}`);
}

export async function vListDeployments(projectId?: string, limit = 5): Promise<VercelDeployment[]> {
  const q = projectId ? `&projectId=${projectId}` : "";
  const data = await vFetch<{ deployments: (VercelDeployment & { uid?: string })[] }>(`/v6/deployments?limit=${limit}${q}`);
  return (data.deployments || []).map((d) => ({ ...d, id: d.uid || d.id }));
}

export async function vGetDeployment(id: string): Promise<VercelDeployment> {
  return vFetch<VercelDeployment>(`/v13/deployments/${id}`);
}

export async function vDeployFromGitHub(
  projectName: string,
  org: string,
  repo: string,
  ref = "main",
  teamId?: string,
  framework?: string | null,
): Promise<VercelDeployResult> {
  const body: Record<string, unknown> = {
    name: projectName,
    gitSource: {
      type: "github",
      org,
      repo,
      ref,
    },
    target: "production",
    projectSettings: {
      framework: framework ?? null,
    },
  };
  if (teamId) body.teamId = teamId;

  const res = await vFetch<VercelDeployResult>(`/v13/deployments?skipAutoDetectionConfirmation=1`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return res;
}

export async function vTriggerRedeploy(deploymentId: string): Promise<VercelDeployResult> {
  return vFetch<VercelDeployResult>(`/v13/deployments`, {
    method: "POST",
    body: JSON.stringify({
      deploymentId,
      target: "production",
    }),
  });
}

export function deployStateLabel(state: string): string {
  const map: Record<string, string> = {
    READY: "✅ READY",
    BUILDING: "🔨 BUILDING",
    INITIALIZING: "⏳ INITIALIZING",
    QUEUED: "🕐 QUEUED",
    ERROR: "❌ ERROR",
    CANCELED: "🚫 CANCELED",
  };
  return map[state] ?? `❓ ${state}`;
}

// ── File-based deployment (dari ZIP yang di-extract) ──────────────────────────

export interface VercelFile {
  file: string;
  sha: string;
  size: number;
}

export function sha1File(filePath: string): string {
  const content = readFileSync(filePath);
  return createHash("sha1").update(content).digest("hex");
}

export function walkDir(dir: string, base = dir): VercelFile[] {
  const results: VercelFile[] = [];
  const entries = readdirSync(dir);
  for (const entry of entries) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkDir(full, base));
    } else {
      const rel = path.relative(base, full);
      results.push({
        file: rel,
        sha: sha1File(full),
        size: stat.size,
      });
    }
  }
  return results;
}

export async function vUploadFile(sha: string, filePath: string): Promise<void> {
  const content = readFileSync(filePath);
  const token = getVercelToken();
  if (!token) throw new Error("VERCEL_TOKEN belum diset");

  const res = await fetch(`${BASE}/v2/files`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
      "x-vercel-digest": sha,
      "Content-Length": String(content.length),
    },
    body: content,
  });

  if (!res.ok && res.status !== 200 && res.status !== 201) {
    const body = await res.text().catch(() => "");
    logger.warn({ sha, status: res.status, body }, "vUploadFile non-2xx but might be ok (duplicate)");
  }
}

export async function vDeleteDeployment(deploymentId: string): Promise<void> {
  await vFetch(`/v13/deployments/${deploymentId}`, { method: "DELETE" });
}

export async function vDeleteProject(projectNameOrId: string): Promise<void> {
  await vFetch(`/v9/projects/${encodeURIComponent(projectNameOrId)}`, { method: "DELETE" });
}

export async function vDeployFiles(
  projectName: string,
  files: VercelFile[],
  framework?: string,
): Promise<VercelDeployResult> {
  const body: Record<string, unknown> = {
    name: projectName,
    files,
    target: "production",
    projectSettings: {
      framework: framework || null,
    },
  };

  return vFetch<VercelDeployResult>(`/v13/deployments`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}
