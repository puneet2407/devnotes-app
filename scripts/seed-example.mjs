// Fills a folder with sample data matching the mockups.
// Usage: pnpm build && node scripts/seed-example.mjs [folder]   (default: ./examples/devnotes)
//
// Deterministic: a scripted clock, counter-based ULIDs and a fixed timezone, so re-running it
// produces byte-identical files and `git status` stays clean.
import { Devnotes, SearchIndex } from '@devnotes/core';
import { rm } from 'node:fs/promises';

process.env.TZ = 'UTC'; // journal headings and note filenames use local time

let clock = new Date(0);
/** Set the clock to a local date and time, e.g. at('2026-10-21 19:02'). */
const at = (s) => { const [d, t] = s.split(' '); const [y, mo, da] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); clock = new Date(y, mo - 1, da, h, mi); };

// ULIDs: 10 chars of time from the clock + 16 chars of a counter, in Crockford base32.
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const enc = (n, len) => { let s = ''; for (let i = 0; i < len; i++) { s = B32[n % 32] + s; n = Math.floor(n / 32); } return s; };
let seq = 0;
const newId = () => enc(clock.getTime(), 10) + enc(++seq, 16);

const root = process.argv[2] ?? new URL('../examples/devnotes', import.meta.url).pathname;
await rm(root, { recursive: true, force: true });
const dn = new Devnotes({ root, now: () => clock, newId });
await dn.init();

at('2026-10-21 19:02');

const trail = await dn.createProject({
  name: 'Trail Monitor', path: '~/trail-monitor', tags: ['python'],
  what: "Python script that polls a park's trail status page every 60 seconds and alerts me when a closed trail reopens.",
});
await dn.updateProjectSection(trail.slug, 'Where it lives', '- Code: ~/trail-monitor\n- Python venv in ./venv');
await dn.updateProjectSection(trail.slug, 'How to run', '```bash\ncd ~/trail-monitor\nsource venv/bin/activate\npython trail_monitor.py\n```\nFresh setup: `pip install -r requirements.txt`');
await dn.updateProjectSection(trail.slug, 'Services and accounts', '- Alert email: app password in Keychain as ALERT_SMTP_PASS');
await dn.updateProjectSection(trail.slug, 'Where you left off', 'Polling works locally. Next: run it as a background job so it survives the MacBook sleeping, and stop duplicate alerts for the same trail.');

await dn.addLink(trail.slug, { title: 'Park trail status', url: 'https://trails.example.com', why: 'where the status comes from' });
for (const t of ['Run the monitor as a launchd job', 'Skip alerts for trails already seen', 'Write a README for future me']) await dn.addTodo(trail.slug, t);
const done = await dn.addTodo(trail.slug, 'Move secrets out of the script into Keychain');
at('2026-10-24 20:30');
await dn.setTodoDone(done.id);

at('2026-10-28 23:10');
const t1 = await dn.addTask(trail.slug, { title: 'Run the monitor as a launchd job' });
await dn.moveTask(t1.id, 'In progress');
await dn.addTask(trail.slug, { title: 'Skip alerts for trails already seen', column: 'This week' });
await dn.addTask(trail.slug, { title: 'Write a README for future me' });

await dn.addNote({ project: trail.slug, title: 'Why polling and not a scraper service', body: 'Kept it a local script: free, and fast enough at 60 seconds.', tags: ['decision'] });
at('2026-11-12 18:45');
await dn.addNote({ project: trail.slug, title: 'Selector broke after page update', body: 'Fix: read the status selector from config.json instead of hard-coding it.', tags: ['gotcha'] });

at('2026-11-14 20:15');
const shop = await dn.createProject({ name: 'BookNook', what: 'Online shop for second-hand books.' });
await dn.addTask(shop.slug, { title: 'Stripe webhook retries', column: 'This week' });
at('2026-12-16 21:40');
await dn.addJournalEntry({ project: shop.slug, source: 'session', text: 'Added retry handling for failed Stripe webhooks. 3 retries with backoff before flagging the order. Not deployed yet.' });
at('2026-12-16 22:05');
await dn.addJournalEntry({ project: trail.slug, text: 'Plist path is probably why launchd won\u2019t load the job.' });

const idx = new SearchIndex(dn);
console.log(`Seeded ${root} — ${await idx.rebuild()} searchable items`);
idx.close();
