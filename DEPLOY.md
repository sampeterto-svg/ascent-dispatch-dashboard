# Deploy the Ascent Dispatch Dashboard

The dashboard is a plain Node server (zero npm dependencies). It needs:

- An **always-on process** (so the daily scheduler runs).
- A **persistent disk** at `/data` (so Gmail accounts + app passwords + service account survive restarts).

## Option 1 — Render (simplest, web UI, no CLI)

1. Put this code in a GitHub repo (see below).
2. Go to https://render.com → **New → Blueprint** and select your repo.
   Render reads `render.yaml` automatically.
3. Render creates a web service on the **Starter** plan ($7/mo) with a 1 GB disk mounted at `/data`.
4. After deploy, open the service URL → run the normal setup:
   - Settings → paste Service Account JSON → Save.
   - Share the Google Sheet with the service account email (Editor).
   - **+ Add Gmail Account** for each mailbox.
5. Set **Auto send** on in Settings with your daily time.

Notes:
- Render free tier spins down after 15 min of no traffic and has no disk → do not use it for this app.
- The scheduler uses in-process `setInterval`. On the Starter plan the service stays awake, so auto-send fires.

## Option 2 — Fly.io (free tier, needs flyctl)

Free tier gives 3 always-on shared VMs + 3 GB volumes. Requires the `flyctl` CLI.

1. Install flyctl: https://fly.io/docs/hands-on/install-flyctl/
2. `fly auth signup` (or `fly auth login`).
3. In this folder: `fly launch --no-deploy` (accept defaults; it detects the Dockerfile).
4. Create a volume: `fly volumes create ascent_data --size 1 --region <your-region>`.
5. Add to `fly.toml`:
   ```
   [mounts]
     source = "ascent_data"
     destination = "/data"
   [env]
     DATA_DIR = "/data"
   ```
6. `fly deploy`.
7. Open the app URL and run the normal setup (service account, sheet share, Gmail accounts).

## Pushing to GitHub (needed for Render)

This repo has no remote yet. To create one with the connected GitHub account:

1. Create an empty repo on GitHub (e.g. `ascent-dispatch-dashboard`), private recommended
   (it will hold your service account? No — `data/` is gitignored; only code is pushed).
2. In this folder:
   ```
   git add -A
   git commit -m "Ascent dispatch dashboard"
   git remote add origin https://github.com/<you>/ascent-dispatch-dashboard.git
   git push -u origin main
   ```
3. Then connect Render to that repo.

## Security notes

- `data/` is gitignored: service account JSON, accounts (with app passwords) and config never get pushed.
- On the host, data lives only on the mounted disk `/data`.
- Set the service account JSON and Gmail app passwords through the dashboard UI after deploy, not in code.
- Never commit `.env` or anything under `data/`.
