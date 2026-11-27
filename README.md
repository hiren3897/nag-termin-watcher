# nag-termin-watcher

Checks the Klagenfurt NAG Timeacle queue ("Fremdenrecht Verlängerung" → "Verlängerung" → "Daueraufenthalt - EU") every 5 minutes and books the earliest slot in `WINDOW_START`..`WINDOW_END` (set in `.github/workflows/watch.yml`).

- Form data and the ntfy topic are repo secrets: `FIRST_NAME`, `LAST_NAME`, `EMAIL`, `PHONE`, `NTFY_TOPIC`.
- After a booking the workflow disables itself.
- Manual run: Actions → watch → Run workflow (`mode`: check | dry-run | book).
- Local: `MODE=check node watch.mjs`
