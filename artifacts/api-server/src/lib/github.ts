const BASE = "https://api.github.com";

function getToken(): string {
  const t = process.env.GITHUB_PERSONAL_ACCESS_TOKEN || process.env.GITHUB_TOKEN || "";
  if (!t) throw new Error("GITHUB_PERSONAL_ACCESS_TOKEN (atau GITHUB_TOKEN) belum diset di environment secrets.");
  return t;
}

export function getGithubToken(): string {
  return process.env.GITHUB_PERSONAL_ACCESS_TOKEN || process.env.GITHUB_TOKEN || "";
}

async function ghFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...((options.headers as Record<string, string>) || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let msg = `GitHub ${res.status}`;
    try {
      const j = JSON.parse(body);
      if (j.message) msg += `: ${j.message}`;
    } catch {}
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export interface GhRepo {
  name: string;
  full_name: string;
  private: boolean;
  description: string | null;
  html_url: string;
  updated_at: string;
  default_branch: string;
}

export interface GhItem {
  name: string;
  path: string;
  type: "file" | "dir";
  sha: string;
  size: number;
}

export interface GhFile {
  name: string;
  path: string;
  content: string;
  sha: string;
  size: number;
  encoding: string;
  html_url: string;
}

export interface GhCommit {
  sha: string;
  commit: { message: string; author: { name: string; date: string } };
  html_url: string;
}

export interface GhIssue {
  number: number;
  html_url: string;
  title: string;
}

export interface GhProfile {
  login: string;
  name: string | null;
  bio: string | null;
  avatar_url: string;
  html_url: string;
  public_repos: number;
  followers: number;
  following: number;
  created_at: string;
  email: string | null;
  location: string | null;
  blog: string | null;
  company: string | null;
}

export async function ghGetAuthUser(): Promise<{ login: string }> {
  return ghFetch<{ login: string }>("/user");
}

export async function ghGetProfile(): Promise<GhProfile> {
  return ghFetch<GhProfile>("/user");
}

export async function ghRenameRepo(owner: string, repo: string, newName: string): Promise<GhRepo> {
  return ghFetch<GhRepo>(`/repos/${owner}/${repo}`, {
    method: "PATCH",
    body: JSON.stringify({ name: newName }),
  });
}

export async function ghStarRepo(owner: string, repo: string): Promise<void> {
  await ghFetch(`/user/starred/${owner}/${repo}`, { method: "PUT" });
}

export async function ghUnstarRepo(owner: string, repo: string): Promise<void> {
  await ghFetch(`/user/starred/${owner}/${repo}`, { method: "DELETE" });
}

export async function ghIsStarred(owner: string, repo: string): Promise<boolean> {
  const res = await fetch(`https://api.github.com/user/starred/${owner}/${repo}`, {
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  return res.status === 204;
}

export async function ghSearchRepos(q: string, page = 1): Promise<{ items: GhRepo[]; total_count: number }> {
  return ghFetch<{ items: GhRepo[]; total_count: number }>(
    `/search/repositories?q=${encodeURIComponent(q)}&sort=updated&per_page=8&page=${page}`,
  );
}

export async function ghListRepos(page = 1): Promise<GhRepo[]> {
  return ghFetch<GhRepo[]>(`/user/repos?sort=updated&per_page=10&page=${page}`);
}

export async function ghGetContents(
  owner: string,
  repo: string,
  path: string,
): Promise<GhItem[] | GhFile> {
  const p = path ? `/${path}` : "";
  return ghFetch<GhItem[] | GhFile>(`/repos/${owner}/${repo}/contents${p}`);
}

export async function ghUpdateFile(
  owner: string,
  repo: string,
  path: string,
  content: string,
  sha: string,
  message: string,
): Promise<void> {
  await ghFetch(`/repos/${owner}/${repo}/contents/${path}`, {
    method: "PUT",
    body: JSON.stringify({
      message,
      content: Buffer.from(content).toString("base64"),
      sha,
    }),
  });
}

export async function ghCreateFile(
  owner: string,
  repo: string,
  path: string,
  content: string,
  message: string,
): Promise<void> {
  await ghFetch(`/repos/${owner}/${repo}/contents/${path}`, {
    method: "PUT",
    body: JSON.stringify({
      message,
      content: Buffer.from(content).toString("base64"),
    }),
  });
}

export async function ghUploadBuffer(
  owner: string,
  repo: string,
  filePath: string,
  buffer: Buffer,
  message: string,
): Promise<void> {
  let sha: string | undefined;
  try {
    const existing = await ghFetch<{ sha: string } | unknown[]>(`/repos/${owner}/${repo}/contents/${filePath}`);
    if (!Array.isArray(existing) && (existing as { sha: string }).sha) {
      sha = (existing as { sha: string }).sha;
    }
  } catch {}
  const body: Record<string, unknown> = { message, content: buffer.toString("base64") };
  if (sha) body.sha = sha;
  await ghFetch(`/repos/${owner}/${repo}/contents/${filePath}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function ghCreateRepo(
  name: string,
  isPrivate: boolean,
  description?: string,
): Promise<GhRepo> {
  return ghFetch<GhRepo>("/user/repos", {
    method: "POST",
    body: JSON.stringify({ name, private: isPrivate, description: description || "", auto_init: true }),
  });
}

export async function ghCreateIssue(
  owner: string,
  repo: string,
  title: string,
  body?: string,
): Promise<GhIssue> {
  return ghFetch<GhIssue>(`/repos/${owner}/${repo}/issues`, {
    method: "POST",
    body: JSON.stringify({ title, body: body || "" }),
  });
}

export async function ghGetCommits(owner: string, repo: string): Promise<GhCommit[]> {
  return ghFetch<GhCommit[]>(`/repos/${owner}/${repo}/commits?per_page=10`);
}

export interface GhWorkflow {
  id: number;
  name: string;
  path: string;
  state: string;
}

export interface GhWorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

export async function ghListWorkflows(owner: string, repo: string): Promise<GhWorkflow[]> {
  const res = await ghFetch<{ workflows: GhWorkflow[] }>(`/repos/${owner}/${repo}/actions/workflows`);
  return res.workflows || [];
}

export async function ghTriggerWorkflow(
  owner: string,
  repo: string,
  workflowId: number | string,
  ref = "main",
): Promise<void> {
  await ghFetch(`/repos/${owner}/${repo}/actions/workflows/${workflowId}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref }),
  });
}

export async function ghGetWorkflowRuns(
  owner: string,
  repo: string,
  workflowId: number | string,
): Promise<GhWorkflowRun[]> {
  const res = await ghFetch<{ workflow_runs: GhWorkflowRun[] }>(
    `/repos/${owner}/${repo}/actions/workflows/${workflowId}/runs?per_page=3`,
  );
  return res.workflow_runs || [];
}

export async function ghDeleteFile(
  owner: string,
  repo: string,
  path: string,
  sha: string,
  message: string,
): Promise<void> {
  await ghFetch(`/repos/${owner}/${repo}/contents/${path}`, {
    method: "DELETE",
    body: JSON.stringify({ message, sha }),
  });
}

export async function ghDeleteRepo(owner: string, repo: string): Promise<void> {
  await ghFetch(`/repos/${owner}/${repo}`, { method: "DELETE" });
}

export async function ghGetRepoSize(owner: string, repo: string): Promise<number> {
  const r = await ghFetch<{ size: number }>(`/repos/${owner}/${repo}`);
  return r.size; // in KB
}

export async function ghDownloadZipball(owner: string, repo: string, ref = "HEAD"): Promise<Buffer> {
  const res = await fetch(`${BASE}/repos/${owner}/${repo}/zipball/${ref}`, {
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "follow",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let msg = `GitHub ${res.status}`;
    try {
      const j = JSON.parse(body);
      if (j.message) msg += `: ${j.message}`;
    } catch {}
    throw new Error(msg);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}
