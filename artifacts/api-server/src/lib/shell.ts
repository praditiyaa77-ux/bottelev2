import { exec } from "child_process";
import { promisify } from "util";
import { resolve as resolvePath } from "path";
import { logger } from "./logger";

const execAsync = promisify(exec);

export interface ShellResult {
  stdout: string;
  stderr: string;
  code: number;
}

const WORKSPACE = process.env.SHELL_WORKDIR || process.cwd();
const GIT_USER_NAME = process.env.GIT_USER_NAME || "Telegram Bot";
const GIT_USER_EMAIL = process.env.GIT_USER_EMAIL || "bot@localhost";

const ALLOWED_PREFIXES = [
  "git ",
  "ls",
  "pwd",
  "cat ",
  "echo ",
  "node ",
  "pnpm ",
  "npm ",
];

export function isAllowedCommand(cmd: string): boolean {
  const trimmed = cmd.trim().toLowerCase();
  return ALLOWED_PREFIXES.some((p) => trimmed.startsWith(p));
}

export async function runShell(cmd: string, cwd = WORKSPACE): Promise<ShellResult> {
  logger.info({ cmd, cwd }, "Shell command executed");
  try {
    const { stdout, stderr } = await execAsync(cmd, {
      cwd,
      timeout: 60_000,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return { stdout: stdout.trim(), stderr: stderr.trim(), code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: (e.stdout || "").trim(),
      stderr: (e.stderr || "").trim(),
      code: typeof e.code === "number" ? e.code : 1,
    };
  }
}

export function formatShellOutput(result: ShellResult, cmd: string): string {
  const out = [result.stdout, result.stderr].filter(Boolean).join("\n");
  const icon = result.code === 0 ? "✅" : "❌";
  const truncated = out.length > 3000 ? out.slice(0, 3000) + "\n…(dipotong)" : out;
  return (
    `${icon} *Shell:* \`${cmd.slice(0, 80)}\`\n\n` +
    (truncated ? `\`\`\`\n${truncated}\n\`\`\`` : "_tidak ada output_")
  );
}

// ── Git helpers ───────────────────────────────────────────────────────────────

export async function gitStatus(cwd = WORKSPACE): Promise<string> {
  const r = await runShell("git status --short", cwd);
  if (!r.stdout && r.code === 0) return "✅ Working tree bersih, tidak ada perubahan.";
  return r.stdout || r.stderr || "Tidak ada output";
}

export async function gitInit(cwd = WORKSPACE): Promise<string> {
  const r = await runShell("git init", cwd);
  return r.stdout || r.stderr;
}

export async function gitAddAll(cwd = WORKSPACE): Promise<string> {
  const r = await runShell("git add -A", cwd);
  if (r.code === 0) return "✅ Semua perubahan berhasil di-stage.";
  return `❌ ${r.stderr}`;
}

export async function gitCommit(message: string, cwd = WORKSPACE): Promise<string> {
  const safe = message.replace(/"/g, '\\"');
  const r = await runShell(
    `git -c user.email="${GIT_USER_EMAIL}" -c user.name="${GIT_USER_NAME}" commit -m "${safe}"`,
    cwd,
  );
  if (r.code === 0) return r.stdout;
  if (r.stdout.includes("nothing to commit")) return "ℹ️ Tidak ada yang perlu di-commit.";
  return r.stderr || r.stdout;
}

export async function gitLog(n = 5, cwd = WORKSPACE): Promise<string> {
  const r = await runShell(
    `git log --oneline -${n}`,
    cwd,
  );
  if (!r.stdout) return "Belum ada commit.";
  return r.stdout;
}

export async function gitRemoteSet(url: string, cwd = WORKSPACE): Promise<string> {
  await runShell("git remote remove origin", cwd).catch(() => {});
  const r = await runShell(`git remote add origin ${url}`, cwd);
  if (r.code === 0) return `✅ Remote origin diset ke:\n\`${url}\``;
  return `❌ ${r.stderr}`;
}

export async function gitRemoteGet(cwd = WORKSPACE): Promise<string> {
  const r = await runShell("git remote get-url origin", cwd);
  if (r.code === 0) return r.stdout;
  return "";
}

export async function gitPush(branch = "main", cwd = WORKSPACE, token?: string): Promise<string> {
  let pushCmd = `git push -u origin ${branch}`;

  if (token) {
    const remoteUrl = await gitRemoteGet(cwd);
    if (remoteUrl.startsWith("https://github.com/")) {
      const authUrl = remoteUrl.replace("https://", `https://${token}@`);
      await runShell(`git remote set-url origin ${authUrl}`, cwd);
    }
  }

  const r = await runShell(pushCmd, cwd);
  if (r.code === 0) {
    return r.stdout || r.stderr || "✅ Push berhasil!";
  }
  return r.stderr || r.stdout || "❌ Push gagal.";
}

export async function gitSetBranch(branch: string, cwd = WORKSPACE): Promise<string> {
  const r = await runShell(`git checkout -B ${branch}`, cwd);
  if (r.code === 0) return `✅ Branch diset ke \`${branch}\``;
  return `❌ ${r.stderr}`;
}

export async function gitClone(
  repoUrl: string,
  destDir: string,
  token?: string,
): Promise<{ output: string; clonedPath: string }> {
  let url = repoUrl;

  if (token && url.startsWith("https://github.com/")) {
    url = url.replace("https://", `https://${token}@`);
  }

  const safeUrl = url.replace(/https:\/\/[^@]+@/, "https://***@");
  logger.info({ url: safeUrl, destDir }, "git clone started");

  const clonedPath = destDir;
  const r = await runShell(`git clone "${url}" "${clonedPath}"`, WORKSPACE);

  if (r.code === 0) {
    const out = r.stdout || r.stderr || "✅ Clone berhasil!";
    return { output: out, clonedPath };
  }

  const errMsg = (r.stderr || r.stdout || "Clone gagal.")
    .replace(/https:\/\/[^@]+@/g, "https://***@");
  throw new Error(errMsg);
}

export async function gitPull(cwd = WORKSPACE): Promise<string> {
  const r = await runShell("git pull --ff-only", cwd);
  if (r.code === 0) {
    const out = (r.stdout || r.stderr || "").trim();
    if (out.includes("Already up to date") || out.includes("Already up-to-date")) {
      return "✅ Sudah up-to-date, tidak ada perubahan baru.";
    }
    return out || "✅ Pull berhasil!";
  }
  return `❌ ${(r.stderr || r.stdout || "Pull gagal.").trim()}`;
}

export interface TerminalResult {
  stdout: string;
  stderr: string;
  code: number;
  newCwd: string;
}

export async function runTerminalCommand(cmd: string, cwd: string): Promise<TerminalResult> {
  const trimmed = cmd.trim();

  // Handle `cd` — resolve new path without spawning a shell
  const cdMatch = trimmed.match(/^cd(?:\s+(.+))?$/);
  if (cdMatch) {
    const target = cdMatch[1]?.trim() || process.env.HOME || "/";
    let newPath: string;
    if (target === "-") {
      newPath = cwd;
    } else if (target.startsWith("/") || target.startsWith("~")) {
      newPath = target.replace(/^~/, process.env.HOME || "/root");
    } else {
      newPath = resolvePath(cwd, target);
    }
    const check = await runShell(`test -d "${newPath}" && echo ok`, cwd);
    if (check.stdout === "ok") {
      return { stdout: "", stderr: "", code: 0, newCwd: newPath };
    }
    return {
      stdout: "",
      stderr: `cd: ${newPath}: No such file or directory`,
      code: 1,
      newCwd: cwd,
    };
  }

  logger.info({ cmd, cwd }, "Terminal command executed");
  try {
    const { stdout, stderr } = await execAsync(trimmed, {
      cwd,
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", TERM: "xterm-256color" },
    });
    return { stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), code: 0, newCwd: cwd };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: (e.stdout || "").trimEnd(),
      stderr: (e.stderr || "").trimEnd(),
      code: typeof e.code === "number" ? e.code : 1,
      newCwd: cwd,
    };
  }
}

export async function listClonedRepos(): Promise<string[]> {
  const cloneBase = process.env.CLONE_DIR || WORKSPACE;
  const r = await runShell(`ls -1 "${cloneBase}"`, WORKSPACE);
  if (r.code !== 0 || !r.stdout) return [];
  return r.stdout.split("\n").filter(Boolean);
}

export function getClonePath(repoName: string): string {
  const base = process.env.CLONE_DIR || WORKSPACE;
  return `${base}/${repoName}`;
}
