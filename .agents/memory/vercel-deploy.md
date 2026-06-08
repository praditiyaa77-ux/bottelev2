---
name: Vercel deployment patterns
description: How the /vdeploy bot command works — ZIP vs GitHub deploy, gotchas
---

## Two deploy modes

**GitHub deploy** (`vDeployFromGitHub`): uses `POST /v13/deployments` with `gitSource: {type:"github", org, repo, ref}`. The GitHub repo **must already be connected** to the Vercel project in the Vercel dashboard, otherwise the deploy fails with a 400/403. Token needs repo scope on Vercel side.

**ZIP deploy** (`vDeployFiles`): 
1. Download ZIP from Telegram via `bot.getFileLink()`
2. Extract with `execSync("unzip ...")` to `/tmp/`
3. `walkDir()` to enumerate all files + compute SHA1
4. `vUploadFile()` per file to `POST /v2/files` (non-2xx is OK for duplicates)
5. `vDeployFiles()` sends file list to `POST /v13/deployments`
Per-file limit: 5MB. Good for static sites.

**Why:** Vercel API requires SHA1 pre-upload before creating deployment with file list.

**How to apply:** State machine in `vercelState` object; steps: idle → vd_gh_project → vd_gh_org → vd_gh_repo → vd_gh_ref (deploys), or idle → vd_zip_name → vd_zip_wait (waits for document).
