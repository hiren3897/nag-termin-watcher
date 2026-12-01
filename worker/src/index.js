// Cloudflare Worker: every 5 minutes, checks the Klagenfurt NAG Timeacle queue for a slot in
// [WINDOW_START, WINDOW_END). When it finds one, it sends an ntfy alert and starts the GitHub
// workflow that books the slot through the real booking page.
//
// Secrets: GH_TOKEN (fine-grained, this repo only, Actions read/write), NTFY_TOPIC
// Vars (wrangler.toml): WINDOW_START, WINDOW_END, GH_REPO

const API = 'https://timeacle.com/api/booking';
const BOOKING_URL = 'https://timeacle.com/booking/company/magistrat-klagenfurt/branch/passamt-und-nag?lang=en';
const QUEUE_ID = 12144;
const SERVICE = { id: '11388', name: 'Daueraufenthalt - EU', amount: 1, description: null };

async function api(path, params) {
  const qs = new URLSearchParams({ queueId: QUEUE_ID, services: JSON.stringify([SERVICE]), ...params });
  const res = await fetch(`${API}/${path}?${qs}`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

function monthsBetween(start, endExclusive) {
  const months = [];
  const d = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
  while (d.toISOString().slice(0, 10) < endExclusive) {
    months.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return months;
}

async function findSlots(env) {
  const slots = [];
  for (const month of monthsBetween(env.WINDOW_START, env.WINDOW_END)) {
    const { bookableDates } = await api('getBookableDates', { month });
    for (const day of bookableDates.filter((d) => d >= env.WINDOW_START && d <= env.WINDOW_END.slice(0, 10))) {
      const { bookableTimes } = await api('getBookableTimes', { day });
      slots.push(...bookableTimes.map((t) => `${day} ${t}`).filter((s) => s < env.WINDOW_END));
    }
  }
  return slots.sort();
}

async function notify(env, title, message) {
  await fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
    method: 'POST',
    headers: { Title: title, Priority: 'urgent', Tags: 'calendar' },
    body: message,
  });
}

async function startBooking(env, slot) {
  // DISPATCH_MODE=dry-run is only for an end-to-end test: the workflow fills the form but does not book.
  const mode = env.DISPATCH_MODE ?? 'book';
  const inputs = mode === 'dry-run' ? { mode, test_slot: slot } : { mode };
  const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/watch.yml/dispatches`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'nag-termin-watcher',
    },
    body: JSON.stringify({ ref: 'main', inputs }),
  });
  // 204 = started. After a booking the workflow is disabled, so GitHub answers 422 here.
  return res.status;
}

async function run(env) {
  const slots = await findSlots(env);
  console.log(`window=[${env.WINDOW_START}, ${env.WINDOW_END}) slots=${slots.join(',') || 'none'}`);
  if (!slots.length) return { slots };
  const dispatch = await startBooking(env, slots[0]);
  const booking = dispatch === 204 ? 'Auto-booking started.' : `Auto-booking NOT started (GitHub ${dispatch}), book by hand!`;
  const title = env.DISPATCH_MODE === 'dry-run' ? 'TEST (ignore): NAG slot free!' : 'NAG slot free!';
  await notify(env, title, `Earliest: ${slots[0]}. ${booking} ${BOOKING_URL}`);
  return { slots, dispatch };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      run(env).catch(async (e) => {
        console.error(e);
        await notify(env, 'NAG watcher error', String(e.message ?? e)).catch(() => {});
      }),
    );
  },
};
