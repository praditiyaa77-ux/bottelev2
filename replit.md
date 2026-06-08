# Bottlw — Bot Analisa & CS Telegram

Bot Telegram dual-function: analytics website fanconverter.qzz.io (via Umami) + CS bot dengan AI, plus GitHub manager dan fitur push project ke GitHub via shell.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — jalankan server (port 8080)
- `pnpm run typecheck` — typecheck semua packages
- `pnpm run build` — typecheck + build semua packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerasi API hooks dari OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema (dev only)

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Telegram: node-telegram-bot-api
- AI: Groq SDK (llama-3.3-70b-versatile)
- Analytics: Umami API
- Build: esbuild (ESM bundle)

## Where things live

- `artifacts/api-server/src/lib/telegramBot.ts` — Bot analitik utama (Umami, GitHub, AI, reminder, notes, uptime, shell/git)
- `artifacts/api-server/src/lib/csBot.ts` — Bot CS dengan live chat & AI auto-reply
- `artifacts/api-server/src/lib/github.ts` — GitHub REST API (CRUD file, repo, issue, workflows)
- `artifacts/api-server/src/lib/shell.ts` — Shell/git commands via child_process (fitur BARU)
- `artifacts/api-server/src/lib/groq.ts` — Groq AI integration
- `artifacts/api-server/src/lib/umami.ts` — Umami analytics API
- `artifacts/api-server/src/lib/uptime.ts` — Uptime monitor
- `artifacts/api-server/src/lib/reminder.ts` — Pengingat dengan cron
- `artifacts/api-server/src/lib/notes.ts` — Catatan cepat
- `artifacts/api-server/src/index.ts` — Entry point server

## Environment Secrets Required

| Nama | Keterangan |
|------|------------|
| `TELEGRAM_BOT_TOKEN` | Token bot analitik utama |
| `CS_BOT_TOKEN` | Token bot CS |
| `GITHUB_TOKEN` | GitHub Personal Access Token (untuk push) |
| `GROQ_API_KEY` | Groq AI API key |
| `UMAMI_BASE_URL` | URL Umami instance |
| `UMAMI_API_KEY` | API key Umami |
| `UMAMI_WEBSITE_ID` | Website ID di Umami |
| `DATABASE_URL` | Postgres connection string |
| `SHELL_WORKDIR` | (opsional) direktori kerja git, default: /home/runner/workspace |

## Fitur Bot Analitik (TELEGRAM_BOT_TOKEN)

### 📊 Statistik Website
- `/overview` — Statistik umum (hari ini/minggu/bulan)
- `/pages` — Halaman teratas
- `/referrers` — Sumber traffic
- `/devices` — Perangkat pengunjung
- `/countries` `/cities` `/browsers` — Demografi
- `/active` — Pengunjung aktif sekarang
- `/compare` — Perbandingan periode

### 🐙 GitHub Manager (`/gh`)
- Browse repo & file, edit/hapus file, buat repo & issue, lihat commits
- `/deploy` — Trigger GitHub Actions workflow

### 🖥️ Shell & Git Push (BARU)
- `/shell [perintah]` — Jalankan perintah shell (git, ls, pnpm, dll)
- `/gitpush` — Wizard interaktif: status, add, commit, set remote, push ke GitHub

### 🤖 AI Developer Assistant
- `/ai [pertanyaan]` — Chat dengan AI untuk coding/debug

### ⏰ Produktivitas
- `/remind` — Set pengingat
- `/note` — Catatan cepat
- `/uptime` — Status website
- `/health` — Kesehatan server

## Fitur Bot CS (CS_BOT_TOKEN)

- AI auto-reply untuk pertanyaan FanConverter (max 3 balasan)
- Eskalasi ke developer via live chat
- Toggle online/offline manual dan jadwal otomatis
- `/sessions` — Lihat sesi aktif

## Architecture decisions

- Groq SDK diinisialisasi lazy (tidak saat startup) agar server tidak crash jika key belum diset
- Shell commands dibatasi hanya prefix tertentu (git, ls, cat, echo, node, pnpm) untuk keamanan
- Git push menggunakan token dari env `GITHUB_TOKEN` yang di-embed ke remote URL
- CS state (online/offline/jadwal) disimpan ke file `.cs_state.json` agar persist saat restart
- Dua bot berjalan dalam 1 proses: bot analitik sebagai "admin bot" yang juga menerima reply admin ke user CS

## Gotchas

- Setelah ubah kode, jalankan `pnpm --filter @workspace/api-server run dev` untuk rebuild (esbuild)
- `SHELL_WORKDIR` default ke `/home/runner/workspace` — sesuaikan jika ingin push direktori lain
- GitHub push menggunakan HTTPS token auth, bukan SSH. Pastikan `GITHUB_TOKEN` punya scope `repo`
- Jika `/gitpush` gagal karena "author identity unknown", itu normal — bot sudah set `user.email` dan `user.name` otomatis saat commit

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
