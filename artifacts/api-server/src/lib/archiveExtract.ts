import AdmZip from "adm-zip";
import { mkdirSync, readdirSync, statSync, readFileSync } from "fs";
import { execSync } from "child_process";
import path from "path";
import * as tar from "tar";

export type ArchiveType = "zip" | "tar" | "7z" | "rar" | "unknown";

const ARCHIVE_EXTS: Record<string, ArchiveType> = {
  ".zip": "zip",
  ".tar": "tar",
  ".tar.gz": "tar",
  ".tgz": "tar",
  ".tar.bz2": "tar",
  ".tbz2": "tar",
  ".tar.xz": "tar",
  ".txz": "tar",
  ".7z": "7z",
  ".rar": "rar",
};

const ARCHIVE_MIMES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/x-tar",
  "application/gzip",
  "application/x-gzip",
  "application/x-bzip2",
  "application/x-7z-compressed",
  "application/vnd.rar",
  "application/x-rar-compressed",
]);

export function detectArchiveType(fileName: string, mimeType = ""): ArchiveType {
  const lower = fileName.toLowerCase();
  for (const [ext, type] of Object.entries(ARCHIVE_EXTS)) {
    if (lower.endsWith(ext)) return type;
  }
  if (ARCHIVE_MIMES.has(mimeType)) return "zip";
  return "unknown";
}

export function isArchive(fileName: string, mimeType = ""): boolean {
  return detectArchiveType(fileName, mimeType) !== "unknown";
}

export async function extractArchive(
  archivePath: string,
  destDir: string,
  fileName: string,
  mimeType = "",
): Promise<void> {
  const type = detectArchiveType(fileName, mimeType);
  mkdirSync(destDir, { recursive: true });

  if (type === "zip") {
    const zip = new AdmZip(archivePath);
    zip.extractAllTo(destDir, true);
    return;
  }

  if (type === "tar") {
    await tar.x({ file: archivePath, cwd: destDir });
    return;
  }

  if (type === "7z" || type === "rar") {
    const binaries = ["7z", "7za", "7zr"];
    for (const bin of binaries) {
      try {
        execSync(`${bin} x -o"${destDir}" "${archivePath}" -y`, { timeout: 60_000, stdio: "pipe" });
        return;
      } catch {}
    }
    throw new Error(
      `Format ${type.toUpperCase()} membutuhkan binary 7z di server.\n` +
      `Install dengan: \`apt install p7zip-full\` atau \`pkg install p7zip\``,
    );
  }

  throw new Error(`Format arsip tidak dikenali: ${path.basename(fileName)}`);
}

export function stripRootFolder(dir: string): string {
  try {
    const entries = readdirSync(dir);
    if (entries.length === 1) {
      const single = path.join(dir, entries[0]);
      if (statSync(single).isDirectory()) return single;
    }
  } catch {}
  return dir;
}

export interface ExtractedFile {
  rel: string;
  abs: string;
  size: number;
}

export function listFiles(dir: string, base = dir): ExtractedFile[] {
  const results: ExtractedFile[] = [];
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return results; }
  for (const entry of entries) {
    const full = path.join(dir, entry);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      results.push(...listFiles(full, base));
    } else {
      results.push({ rel: path.relative(base, full), abs: full, size: st.size });
    }
  }
  return results;
}

export function readFile(abs: string): Buffer {
  return readFileSync(abs);
}

export function archiveLabel(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) return "tar.bz2";
  if (lower.endsWith(".tar.xz") || lower.endsWith(".txz")) return "tar.xz";
  if (lower.endsWith(".tar")) return "tar";
  if (lower.endsWith(".7z")) return "7z";
  if (lower.endsWith(".rar")) return "RAR";
  if (lower.endsWith(".zip")) return "ZIP";
  return "arsip";
}
