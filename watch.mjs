// Watches the Klagenfurt NAG Timeacle queue for an earlier appointment and books it.
//
// Env:
//   WINDOW_START   first acceptable day, inclusive (YYYY-MM-DD)
//   WINDOW_END     first slot that is too late, exclusive (YYYY-MM-DD or YYYY-MM-DD HH:MM)
//   MODE           check | dry-run | book
//                  check   = only report slots in the window
//                  dry-run = walk the booking UI, fill the form, do NOT click "Book appointment"
//                  book    = book the earliest slot in the window
//   TEST_SLOT      dry-run only: "YYYY-MM-DD HH:mm" to walk the UI with (any open slot)
//   FIRST_NAME, LAST_NAME, EMAIL, PHONE   booking form data
//   NTFY_TOPIC     optional ntfy.sh topic for push notifications

const API = 'https://timeacle.com/api/booking';
const START_URL = 'https://timeacle.com/booking/company/magistrat-klagenfurt/branch/passamt-und-nag?lang=en';
const QUEUE_ID = 12144; // "Fremdenrecht Verlängerung" -> "Verlängerung"
const SERVICE = { id: '11388', name: 'Daueraufenthalt - EU', amount: 1, description: null };
const UI_PATH = ['Fremdenrecht Verlängerung', 'Verlängerung', 'Daueraufenthalt - EU'];

const env = process.env;
const MODE = env.MODE ?? 'check';
const WINDOW_START = env.WINDOW_START ?? '2026-12-07';
const WINDOW_END = env.WINDOW_END ?? '2027-01-07';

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

/** Returns all open slots in the window, earliest first, as "YYYY-MM-DD HH:mm". */
async function findSlots() {
  const slots = [];
  for (const month of monthsBetween(WINDOW_START, WINDOW_END)) {
    const { bookableDates } = await api('getBookableDates', { month });
    for (const day of bookableDates.filter((d) => d >= WINDOW_START && d <= WINDOW_END.slice(0, 10))) {
      const { bookableTimes } = await api('getBookableTimes', { day });
      slots.push(...bookableTimes.map((t) => `${day} ${t}`).filter((s) => s < WINDOW_END));
    }
  }
  return slots.sort();
}

async function notify(title, message) {
  console.log(`[notify] ${title}: ${message}`);
  if (!env.NTFY_TOPIC) return;
  await fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
    method: 'POST',
    headers: { Title: title, Priority: 'urgent', Tags: 'calendar' },
    body: message,
  }).catch((e) => console.error('ntfy failed', e.message));
}

/** "2027-01-13 09:30" -> /13 Jan 2027, 09:30/i as the slot button shows it. */
function slotLabelRegex(slot) {
  const [day, time] = slot.split(' ');
  const d = new Date(`${day}T00:00:00Z`);
  const mon = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  return new RegExp(`\\b0?${d.getUTCDate()}\\s+${mon}\\w*\\s+${d.getUTCFullYear()},?\\s+${time}`, 'i');
}

async function bookViaUi(slot, { submit }) {
  for (const k of ['FIRST_NAME', 'LAST_NAME', 'EMAIL', 'PHONE']) {
    if (!env[k]) throw new Error(`missing env ${k}`);
  }
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ locale: 'en-GB' });
  try {
    await page.goto(START_URL, { waitUntil: 'networkidle' });
    for (const label of UI_PATH) {
      await page.getByText(label, { exact: true }).first().click();
      await page.waitForLoadState('networkidle');
    }

    // An earlier slot is always first in "Next Available Appointments".
    const slotButton = page.getByRole('button', { name: slotLabelRegex(slot) }).first();
    await slotButton.waitFor({ timeout: 20000 }).catch(() => {
      throw new Error(`slot ${slot} not shown in "Next Available Appointments"`);
    });
    await slotButton.click();

    await page.getByLabel(/first name/i).fill(env.FIRST_NAME);
    await page.getByLabel(/last name/i).fill(env.LAST_NAME);
    await page.getByLabel(/^email/i).fill(env.EMAIL);
    await page.getByLabel(/phone/i).fill(env.PHONE);
    for (const box of await page.getByRole('checkbox').all()) await box.check();

    const bookButton = page.getByRole('button', { name: /book appointment/i });
    await bookButton.waitFor();
    if (!(await bookButton.isEnabled())) throw new Error('"Book appointment" is still disabled after filling the form');
    await page.screenshot({ path: 'form-filled.png', fullPage: true });

    if (!submit) return { dryRun: true };

    const responsePromise = page.waitForResponse((r) => r.url().includes('/bookAppointmentTicket'));
    await bookButton.click();
    const response = await responsePromise;
    const body = await response.json().catch(() => ({}));
    await page.waitForTimeout(3000);
    await page.screenshot({ path: 'booking-result.png', fullPage: true });
    return { status: response.status(), body };
  } finally {
    await browser.close();
  }
}

async function main() {
  console.log(`mode=${MODE} window=[${WINDOW_START}, ${WINDOW_END})`);
  const slots = await findSlots();
  console.log(`slots in window: ${slots.length ? slots.join(', ') : 'none'}`);

  if (MODE === 'dry-run') {
    const slot = env.TEST_SLOT ?? slots[0];
    if (!slot) throw new Error('dry-run needs TEST_SLOT when the window has no slots');
    await bookViaUi(slot, { submit: false });
    console.log(`dry-run OK: form for ${slot} filled, "Book appointment" enabled, not clicked`);
    return;
  }
  if (!slots.length) return;

  if (MODE === 'check') {
    await notify('NAG slot free!', `Earliest: ${slots[0]}. Book: ${START_URL}`);
    return;
  }

  // MODE === 'book': try slots earliest first; someone else may take one first.
  for (const slot of slots) {
    try {
      const result = await bookViaUi(slot, { submit: true });
      console.log('booking response', result.status, JSON.stringify(result.body));
      if (result.status === 200 && (result.body.ticket || result.body.verificationRequired)) {
        const extra = result.body.verificationRequired ? ' Timeacle wants e-mail verification: check your inbox NOW.' : '';
        await notify('NAG appointment BOOKED', `Booked ${slot}.${extra} Then cancel the 7 Jan appointment.`);
        console.log('BOOKED');
        // Tells the workflow to disable itself so it never books a second slot.
        if (env.GITHUB_OUTPUT) (await import('node:fs')).appendFileSync(env.GITHUB_OUTPUT, 'booked=true\n');
        return;
      }
    } catch (e) {
      console.error(`booking ${slot} failed: ${e.message}`);
    }
  }
  await notify('NAG slot seen, booking FAILED', `Slots: ${slots.join(', ')}. Book by hand: ${START_URL}`);
  process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
