# nag-termin-watcher

Checks the Klagenfurt NAG Timeacle queue ("Fremdenrecht Verlängerung" → "Verlängerung" → "Daueraufenthalt - EU") and books the earliest slot from `WINDOW_START` up to (not including) `WINDOW_END` (a day or a day and time) (set in `worker/wrangler.toml` and `.github/workflows/watch.yml`).

- `worker/`: Cloudflare Worker, cron every 5 min. Checks the API; on a free slot it sends an ntfy alert and starts the GitHub workflow. Secrets: `GH_TOKEN` (fine-grained, this repo, Actions read/write), `NTFY_TOPIC`. Deploy: `cd worker && npx wrangler deploy`.
- `.github/workflows/watch.yml`: books through the real page with Playwright. Also runs hourly as a backup.

- Form data and the ntfy topic are repo secrets: `FIRST_NAME`, `LAST_NAME`, `EMAIL`, `PHONE`, `NTFY_TOPIC`.
- After a booking the workflow disables itself.
- Manual run: Actions → watch → Run workflow (`mode`: check | dry-run | book).
- Local: `MODE=check node watch.mjs`
