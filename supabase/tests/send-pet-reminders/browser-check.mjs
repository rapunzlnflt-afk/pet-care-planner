// Phone-size check of the doses popup and the notification code, sample data
// only. Every outside request is blocked; supabase-js is an in-page stub.
//   python3 -m http.server 8100 --bind 127.0.0.1   (repo root)
//   node browser-check.mjs <screenshot dir>         (needs playwright + chromium)
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/')('playwright');
const OUT = process.argv[2] || '.', APP = 'http://127.0.0.1:8100';
let bad = 0; const ok = (c, m) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + m); };
const STUB = `
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const id = i => '0000000' + i + '-0000-4000-8000-000000000000';
const D = window.__db = window.__db || { calls: [], fail: false,
  s: [1,2,3].map(i => ({ id: 's' + i, source_id: i, timezone: 'America/Chicago' })),
  e: [1,2,3].map(i => ({ id: id(i), schedule_id: 's' + i, due_at: ago(window.__late || 22), status: 'pending' })) };
function q(t){ const f = { one: false }; const p = { then(a, b){
    let d = t.endsWith('schedules') ? D.s : t.endsWith('events') ? D.e : [];
    if(f.eq) d = d.filter(x => x[f.eq[0]] === f.eq[1] || x[f.eq[0]] === undefined);
    if(f.one) d = d[0] ? { ...d[0], pawfolio_dose_schedules: { label: 'Prednisone', subject_name: 'Biscuit', source_id: 1 } } : null;
    return Promise.resolve({ data: d, error: null }).then(a, b); } };
  for(const k of ['select','insert','update','upsert','delete','in','is','not','neq','order','limit','lte','gte','gt']) p[k] = () => p;
  p.eq = (c, v) => { f.eq = [c, v]; return p; }; p.maybeSingle = p.single = () => { f.one = true; return p; }; return p; }
export function createClient(){ const user = { id: 'u1' }; return {
  auth: { getSession: async () => ({ data: { session: { user } } }), signInAnonymously: async () => ({ data: { user } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe(){} } } }) },
  from: q, rpc: async (fn, a) => { D.calls.push([fn, a]);
    if(D.fail) return { data: null, error: { message: 'offline' } };
    if(fn === 'pawfolio_log_dose'){ const e = D.e.find(x => x.id === a.p_event_id); e.status = 'taken'; e.taken_at = e.logged_at = new Date().toISOString(); return { data: { outcome: 'logged', taken_at: e.taken_at } }; }
    if(fn === 'pawfolio_snooze_doses') return { data: { paused: a.p_event_ids.length, next_at: ago(-30) } };
    return { data: {} }; } }; }`;
const med = (i, name, dosage) => ({ __id: i, name, dosage, petName: 'Biscuit', doseTimes: ['11:23'], frequency: 'Daily' });
const seed = (late) => `window.__late = ${late}; if(!sessionStorage.__s){ sessionStorage.__s = 1; localStorage.clear();
  localStorage.setItem('petPlannerData_v1', ${JSON.stringify(JSON.stringify({ schemaVersion: 1, pets: [{ __id: 1001, name: 'Biscuit', species: 'Dog' }], medications: [med(1, 'Prednisone', '1 tablet'), med(2, 'Benadryl', '1 tablet'), med(3, 'Famotidine', '1 tablet')] }))});
  for(const [k, v] of Object.entries({ pawfolioPushEnabled: '1', petPlannerFirstSeen: '2026-12-31', petPlannerSeenWelcome: '2026-12-31', pawfolioLicense: '{"status":"free","decidedOn":"2026-12-31"}', pawfolioDemoNoticeDone: '1' })) localStorage.setItem(k, v); }`;
const b = await chromium.launch(); const errs = [];
async function open(late = 22, hash = '', opts = {}) {
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: 'America/Chicago', serviceWorkers: 'block', ...opts });
  await c.route('**/*', r => { const u = r.request().url(); return u.startsWith(APP) ? r.continue() : u.includes('supabase-js') ? r.fulfill({ contentType: 'application/javascript', body: STUB }) : r.abort(); });
  await c.addInitScript(seed(late));
  const p = await c.newPage(); p.on('pageerror', e => errs.push(String(e)));
  await p.clock.install({ time: new Date('2026-12-31T17:45:00Z') });
  await p.goto(APP + '/index.html' + hash); await p.clock.runFor(2000);
  return p;
}
const btn = '#pf-dose-sheet [data-snooze]';
let p = await open(); await p.waitForSelector(btn);
await p.screenshot({ path: OUT + '/popup.png' });
ok(await p.locator('#pf-dose-sheet .pf-due-card').evaluate(e => e.scrollHeight <= e.clientHeight), 'three doses fit on the phone without scrolling');
await p.locator('[data-row="0"] [data-g]').click(); await p.waitForSelector('[data-row="0"] .pf-dose-status');
await p.locator(btn).click(); await p.waitForSelector('.pf-dose-toast');
let calls = await p.evaluate(() => window.__db.calls.filter(c => c[0] === 'pawfolio_snooze_doses'));
ok(calls.length === 1 && calls[0][1].p_event_ids.length === 2, 'Got it pauses only the doses still open');
ok(!(await p.locator('#pf-dose-sheet').count()), 'popup closes'); console.log('     ' + await p.locator('.pf-dose-toast').innerText());
await p.screenshot({ path: OUT + '/toast.png', animations: 'disabled' });
const box = await p.locator('.pf-remind-toast').evaluate(async e => { await Promise.all(e.getAnimations().map(a => a.finished)); const r = e.getBoundingClientRect(); return [r.left + r.width / 2 - innerWidth / 2, r.top + r.height / 2 - innerHeight / 2, r.left]; });
ok(Math.abs(box[0]) < 2 && Math.abs(box[1]) < 2 && box[2] > 0, 'next-reminder message sits in the middle of the screen');
await p.locator('.pf-remind-toast').click(); ok(!(await p.locator('.pf-remind-toast').count()), 'a tap closes it');
p = await open(); await p.waitForSelector(btn); await p.evaluate(() => { window.__db.fail = true; }); await p.locator(btn).click(); await p.waitForSelector('.pf-dose-toast');
ok(await p.locator(btn).isEnabled(), 'no connection: popup stays and says so');
p = await open(); await p.waitForSelector(btn);
for (const i of [0, 1, 2]) { await p.locator(`[data-row="${i}"] [data-g]`).click(); await p.waitForSelector(`[data-row="${i}"] .pf-dose-status`); }
ok(!(await p.locator(btn).count()), 'all given: button goes away');
p = await open(85); await p.waitForSelector('#pf-dose-sheet'); ok(!(await p.locator(btn).count()), 'too late for another reminder: button not offered');
p = await open(22, '#dose=00000001-0000-4000-8000-000000000000'); await p.waitForSelector(btn); await p.screenshot({ path: OUT + '/single.png' }); ok(true, 'single-dose screen has the button');

// The real service worker, with pushes made up here. Its network is replaced.
// Notifications need full Chromium, not the headless shell (CHROME=path to use a given one).
const fb = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--headless=new'] } : { channel: 'chromium' });
const c = await fb.newContext({ permissions: ['notifications'] }); const w = await c.newPage(); await w.route('**/*', r => r.request().url().startsWith(APP) ? r.continue() : r.abort());
const got = c.waitForEvent('serviceworker'); await w.goto(APP + '/NOTIFICATIONS.md'); await c.grantPermissions(['notifications'], { origin: APP });
await w.evaluate(() => navigator.serviceWorker.register('/sw.js')); const sw = await got;
await w.evaluate(() => navigator.serviceWorker.ready.then(() => 1));
const r = await sw.evaluate(async () => {
  const wait = () => new Promise(r => setTimeout(r, 400)), list = () => self.registration.getNotifications();
  const push = async o => { self.dispatchEvent(new PushEvent('push', { data: JSON.stringify(o) })); await wait(); };
  const calls = []; let fail = false; self.fetch = async (u, o) => { calls.push([u, o.body]); if (fail) throw new Error('off'); return new Response('{}'); };
  const d = { source: 'dose', url: './index.html', snooze: ['t1'] }, out = {};
  await push({ ...d, title: 'first', tag: 'doses-a', doseEventIds: ['a', 'b'] });
  await push({ ...d, title: 'visit', tag: 'vet-visit-1', source: 'vet-visit', snooze: undefined });
  await push({ ...d, title: 'again', tag: 'dose-again-1', doseEventIds: ['a', 'b'] });
  out.perm = Notification.permission;
  out.titles = (await list()).map(n => n.title).sort();
  const n = (await list()).find(x => x.title === 'again'); if (!n) return out; out.actions = n.actions.map(a => a.title); out.plain = (await list()).find(x => x.title === 'visit').actions.length;
  self.dispatchEvent(new NotificationEvent('notificationclick', { notification: n, action: 'snooze' })); await wait();
  out.calls = calls; return out;
});
if (!r.actions) { console.log(r); process.exit(1); }
ok(r.titles.join() === 'again,visit', 'repeat clears the earlier reminder for those doses, nothing else');
ok(r.actions.join() === 'Got it,Open Pawfolio' && r.plain === 0, 'buttons on dose reminders only');
ok(r.calls.length === 1 && r.calls[0][0].endsWith('pawfolio_snooze_doses_by_token') && r.calls[0][1] === '{"p_tokens":["t1"]}', 'Got it button calls the pause');
ok(!errs.length, 'no page errors ' + errs.slice(0, 3).join(' | '));
await b.close(); await fb.close(); process.exit(bad ? 1 : 0);
