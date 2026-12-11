// End-to-end test for skips (v3.63.0): migration 0015 + pawfolio-chore-share.
// Usage: node e2e-skip.mjs <fnUrl> <hookBase>   (fresh database; run.sh pass 1b)
// Covers: skip with every reason, Other needs a note, 60-char note limit, bad
// reasons, one done-or-skip per chore/time/day both ways, 5-minute undo, not_due,
// old clients (pull v1, state without v) never see skips, owner mark/pull v2,
// trackFrom kept when an old app syncs without it, privileges and constraints.
import { createHash, randomBytes, randomUUID } from 'crypto';
const [FN, HOOK] = process.argv.slice(2);
let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra); } };
const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const fn = (body) => post(FN, body);
const fn2 = (body) => post(FN, { v: 2, ...body });
const sql = async (q) => (await post(HOOK + '/__sql', { sql: q })).j;
const as = async (user, q, params) => (await post(HOOK + '/__as', { user, sql: q, params })).j;
const rpc = async (user, f, args) => (await post(HOOK + '/__rpc', { user, fn: f, args })).j;
const tokenNew = () => randomBytes(32).toString('base64url');
const hash = (s) => createHash('sha256').update(s).digest('hex');
const TZ = 'America/New_York';
const dayIn = (tz, ms = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const TODAY = dayIn(TZ);
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const DOW = new Date(TODAY + 'T12:00:00Z').getUTCDay();
const A = randomUUID(), B = randomUUID();
const tok = { dad: tokenNew(), ava: tokenNew() };
const people = [
  { id: 'm1', name: 'Mom', color: '#5B5BD6', owner: true, link: 'keep' },
  { id: 'm2', name: 'Dad', color: '#d9822b', link: hash(tok.dad) },
  { id: 'm3', name: 'Ava', color: '#d6457a', link: hash(tok.ava) },
];
const SLOTS = [['Breakfast', '07:00'], ['Lunch', '12:00'], ['Dinner', '17:30'], ['Late', '21:00']].map(([label, time]) => ({ label, time }));
const chores = (trackFrom) => [
  { id: 'c1', name: 'Feed Biscuit', icon: '🍽️', pet: 'Biscuit', freq: 'daily', slots: SLOTS, who: 'any', ...(trackFrom === undefined ? {} : { trackFrom }) },
  { id: 'c2', name: 'Walk Maple', icon: '🦮', pet: 'Maple', freq: 'daily', slots: SLOTS, who: 'any' },
  { id: 'c3', name: 'Heartworm chew', icon: '💊', pet: 'Biscuit', freq: 'weekly', weekday: (DOW + 2) % 7, who: 'any' },
];
const sync = (c) => rpc(A, 'pawfolio_chores_sync', { p_owner_label: 'Mom', p_timezone: TZ, p_pets: ['Biscuit', 'Maple'], p_people: people, p_chores: c });
const skip = (token, chore, slot, reason, note) => fn2({ action: 'skip', token, chore_id: chore, slot, reason, note });

// --- trackFrom (stored, and kept when a v3.62.0 app syncs without it)
{ const r = await sync(chores(addDays(TODAY, -2))); t('sync with trackFrom', r.data && r.data.ok, JSON.stringify(r)); }
{ const r = await sql(`select local_id, track_from::text tf from pawfolio_chores where owner_user = '${A}' order by local_id`);
  t('trackFrom stored', r[0].tf === addDays(TODAY, -2) && r[1].tf === null, JSON.stringify(r)); }
await sync(chores());
{ const r = await sql(`select track_from::text tf from pawfolio_chores where owner_user = '${A}' and local_id = 'c1'`); t('old app sync keeps trackFrom', r[0].tf === addDays(TODAY, -2)); }
await sync(chores('not-a-date'));
{ const r = await sql(`select track_from::text tf from pawfolio_chores where owner_user = '${A}' and local_id = 'c1'`); t('bad trackFrom ignored', r[0].tf === addDays(TODAY, -2), JSON.stringify(r)); }

const st = (await fn2({ action: 'state', token: tok.ava })).j.state;
t('state ok', !!st && st.chores.length === 3);
t('history_days 7', st.history_days === 7);
const cid = Object.fromEntries(st.chores.map((c) => [c.name, c.id]));
t('state has track_from', st.chores.find((c) => c.name === 'Feed Biscuit').track_from === addDays(TODAY, -2));

// --- skip with each reason (c1 slots 0-3 and c2 slots 0-2)
const cases = [['weather', 'c1', 0], ['sick', 'c1', 1], ['vet', 'c1', 2], ['away', 'c1', 3], ['supplies', 'c2', 0], ['not_needed', 'c2', 1]];
const ids = {};
for (const [reason, c, slot] of cases) {
  const r = await skip(tok.dad, cid[c === 'c1' ? 'Feed Biscuit' : 'Walk Maple'], slot, reason);
  t('skip ' + reason, r.s === 200 && r.j.result.outcome === 'done' && r.j.result.status === 'skipped' && r.j.result.reason === reason && r.j.result.label === 'Dad', JSON.stringify(r.j));
  ids[reason] = r.j.result.done_id;
}
// Other: note required, max 60, trimmed
{ const r = await skip(tok.ava, cid['Walk Maple'], 2, 'other'); t('other without note refused', r.s === 400 && r.j.error === 'bad_reason', JSON.stringify(r.j)); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 2, 'other', '   '); t('other with blank note refused', r.s === 400 && r.j.error === 'bad_reason'); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 2, 'other', 'x'.repeat(61)); t('61-char note refused', r.s === 400 && r.j.error === 'bad_reason'); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 2, 'storm'); t('unknown reason refused', r.s === 400 && r.j.error === 'bad_reason'); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 2); t('missing reason refused', r.s === 400 && r.j.error === 'bad_reason'); }
{ const n = await sql(`select count(*)::int n from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.local_id = 'c2' and d.slot = 2`); t('refused skips wrote nothing', n[0].n === 0); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 2, 'other', '  Too icy on the path  ');
  t('other with note', r.s === 200 && r.j.result.outcome === 'done' && r.j.result.reason === 'other' && r.j.result.note === 'Too icy on the path', JSON.stringify(r.j));
  ids.other = r.j.result.done_id;
  const d = r.j.state.done.find((x) => x.id === ids.other); t('state shows skip with note', d && d.status === 'skipped' && d.reason === 'other' && d.note === 'Too icy on the path' && d.mine && d.can_undo); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 3, 'other', 'y'.repeat(60)); t('60-char note ok', r.j.result.outcome === 'done'); }
// member function directly (server also validates, not just the function)
{ const p = (await sql(`select id from pawfolio_chore_people where owner_user = '${A}' and local_id = 'm3'`))[0].id;
  const bad = await sql(`select public.pawfolio_chore_mark_as_member('${p}', '${cid['Heartworm chew']}', 0, 'skipped', 'other', null) v`).catch(() => null);
  t('SQL refuses other without note', !bad || !Array.isArray(bad) || bad.length === 0 || !bad[0] || bad[0].v == null, JSON.stringify(bad)); }

// --- dedupe both ways
{ const r = await fn2({ action: 'done', token: tok.ava, chore_id: cid['Feed Biscuit'], slot: 0 });
  t('done after skip -> already skipped by Dad', r.j.result.outcome === 'already' && r.j.result.status === 'skipped' && r.j.result.reason === 'weather' && r.j.result.label === 'Dad', JSON.stringify(r.j)); }
{ const r = await skip(tok.ava, cid['Feed Biscuit'], 0, 'vet'); t('skip after skip -> already', r.j.result.outcome === 'already' && r.j.result.reason === 'weather'); }
// a fresh daily chore for done-then-skip and races
await sync([...chores(addDays(TODAY, -2)), { id: 'c4', name: 'Fresh water', icon: '💧', pet: null, freq: 'daily', slots: SLOTS, who: 'any' }]);
const water = (await fn2({ action: 'state', token: tok.ava })).j.state.chores.find((c) => c.name === 'Fresh water').id;
{ const d = await fn2({ action: 'done', token: tok.ava, chore_id: water, slot: 0 }); t('done', d.j.result.outcome === 'done' && d.j.result.status === 'done');
  const r = await skip(tok.dad, water, 0, 'weather'); t('skip after done -> already done by Ava', r.j.result.outcome === 'already' && r.j.result.status === 'done' && r.j.result.label === 'Ava', JSON.stringify(r.j)); }
{ const taps = await Promise.all([...Array(6)].map((_, i) => i % 2 ? skip(tok.dad, water, 1, 'sick') : fn2({ action: 'done', token: tok.ava, chore_id: water, slot: 1 })));
  t('race: all 200', taps.every((r) => r.s === 200));
  t('race: exactly one winner', taps.filter((r) => r.j.result.outcome === 'done').length === 1, taps.map((r) => r.j.result.outcome).join());
  const n = await sql(`select count(*)::int n from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.local_id = 'c4' and d.slot = 1`); t('race: one row', n[0].n === 1); }

// --- not_due
{ const r = await skip(tok.ava, cid['Heartworm chew'], 0, 'vet'); t('skip not-due chore -> not_due', r.j.result.outcome === 'not_due'); }
{ const r = await skip(tok.ava, cid['Feed Biscuit'], 9, 'vet'); t('skip no such time -> not_due', r.j.result.outcome === 'not_due'); }
{ const r = await skip(tok.ava, randomUUID(), 0, 'vet'); t('skip unknown chore -> skip_failed', r.s === 400 && r.j.error === 'skip_failed', JSON.stringify(r.j)); }

// --- undo a skip (own, 5 minutes)
{ const r = await fn2({ action: 'undo', token: tok.ava, done_id: ids.weather }); t('ava cannot undo Dad skip', r.s === 400); }
{ const r = await fn2({ action: 'undo', token: tok.ava, done_id: ids.other }); t('undo own skip', r.j.result.outcome === 'undone' && !r.j.state.done.some((d) => d.id === ids.other)); }
{ const r = await skip(tok.ava, cid['Walk Maple'], 2, 'not_needed'); t('re-skip after undo', r.j.result.outcome === 'done');
  await sql(`update pawfolio_chore_done set done_at = now() - interval '6 minutes' where id = '${r.j.result.done_id}'`);
  const u = await fn2({ action: 'undo', token: tok.ava, done_id: r.j.result.done_id }); t('undo skip after 5 min -> too_late', u.j.result.outcome === 'too_late'); }

// --- old clients never see skips
{ const r = await fn({ action: 'state', token: tok.ava });
  t('state without v omits skips', r.s === 200 && r.j.state.done.length > 0 && r.j.state.done.every((d) => !('status' in d)) &&
    !r.j.state.done.some((d) => d.chore_id === cid['Feed Biscuit']), JSON.stringify(r.j.state.done.map((d) => d.chore_id))); }
{ const r = await fn({ action: 'done', token: tok.dad, chore_id: water, slot: 2 }); t('old page done still works', r.j.result.outcome === 'done' && !('status' in r.j.result)); }
{ const r = await rpc(A, 'pawfolio_chores_pull', { p_since: addDays(TODAY, -6) });
  t('pull v1 has no skips', r.data && r.data.done.length > 0 && r.data.done.every((d) => !('status' in d) || d.status !== 'skipped') && !r.data.done.some((d) => d.chore === 'c1'), JSON.stringify(r).slice(0, 300)); }
{ const r = await rpc(A, 'pawfolio_chores_pull_v2', { p_since: addDays(TODAY, -6) }); const d = r.data && r.data.done;
  t('pull v2 has skips with reasons', d && d.filter((x) => x.status === 'skipped').length >= 7 && d.some((x) => x.chore === 'c1' && x.slot === 0 && x.reason === 'weather' && x.label === 'Dad'), JSON.stringify(r).slice(0, 300));
  t('pull v2 done rows', d && d.some((x) => x.chore === 'c4' && x.status === 'done')); }

// --- owner mark (offline upload)
{ const r = await rpc(A, 'pawfolio_chore_mark_owner', { p_chore: 'c4', p_slot: 3, p_day: TODAY, p_at: new Date().toISOString(), p_status: 'skipped', p_reason: 'away', p_note: null });
  t('owner skip', r.data && r.data.outcome === 'done' && r.data.done.status === 'skipped' && r.data.done.reason === 'away' && r.data.done.by === 'm1', JSON.stringify(r)); }
{ const r = await rpc(A, 'pawfolio_chore_mark_owner', { p_chore: 'c4', p_slot: 3, p_day: TODAY, p_at: new Date().toISOString(), p_status: 'done', p_reason: null, p_note: null });
  t('owner done after own skip -> already', r.data.outcome === 'already' && r.data.done.status === 'skipped'); }
{ const r = await rpc(A, 'pawfolio_chore_mark_owner', { p_chore: 'c1', p_slot: 0, p_day: addDays(TODAY, -1), p_at: new Date().toISOString() });
  t('owner done (default status)', r.data.outcome === 'done' && r.data.done.status === 'done' && r.data.done.reason === null); }
{ const r = await rpc(A, 'pawfolio_chore_mark_owner', { p_chore: 'c1', p_slot: 1, p_day: addDays(TODAY, -1), p_at: new Date().toISOString(), p_status: 'skipped', p_reason: 'other', p_note: null });
  t('owner other without note refused', !!r.error, JSON.stringify(r)); }
{ const r = await rpc(A, 'pawfolio_chore_mark_owner', { p_chore: 'nope', p_slot: 0, p_day: TODAY, p_at: null, p_status: 'done', p_reason: null, p_note: null }); t('owner unknown chore', r.data.outcome === 'no_chore'); }
{ const r = await rpc(B, 'pawfolio_chore_mark_owner', { p_chore: 'c1', p_slot: 0, p_day: TODAY, p_at: null, p_status: 'done', p_reason: null, p_note: null }); t('other owner cannot mark', r.data.outcome !== 'done', JSON.stringify(r)); }
{ const r = await rpc(B, 'pawfolio_chores_pull_v2', { p_since: addDays(TODAY, -6) }); t('B pull v2 sees nothing of A', !r.data || !(r.data.done || []).length, JSON.stringify(r)); }
{ const r = await rpc(A, 'pawfolio_chore_undo_owner', { p_done: ids.weather }); t('owner can undo any skip', r.data.outcome === 'undone'); }
// legacy owner done_owner still dedupes against skips
{ const r = await rpc(A, 'pawfolio_chore_done_owner', { p_chore: 'c1', p_slot: 1, p_day: TODAY, p_done_at: new Date().toISOString() });
  t('v3.62.0 done_owner after skip -> already', r.data.outcome === 'already' && r.data.done.label === 'Dad', JSON.stringify(r)); }

// --- privileges and constraints
{ const p = (await sql(`select id from pawfolio_chore_people where owner_user = '${A}' and local_id = 'm3'`))[0].id;
  const r = await as(B, `select public.pawfolio_chore_mark_as_member('${p}', '${water}', 0, 'done', null, null)`); t('clients cannot call mark_as_member', !!r.error && r.error.code === '42501', JSON.stringify(r)); }
{ const r = await as(A, `update pawfolio_chore_done set reason = 'storm' where owner_user = '${A}' returning id`); t('constraint: bad reason', !!r.error, JSON.stringify(r)); }
{ const r = await as(A, `update pawfolio_chore_done set status = 'skipped', reason = null where owner_user = '${A}' returning id`); t('constraint: skip needs reason', !!r.error); }
{ const r = await as(A, `update pawfolio_chore_done set status = 'done', reason = 'vet' where owner_user = '${A}' and status = 'skipped' returning id`); t('constraint: done has no reason', !!r.error); }
{ const r = await sql(`select count(*)::int n from pawfolio_chore_done where status = 'done' and (reason is not null or note is not null)`); t('no done rows with reasons', r[0].n === 0); }

console.log(`skip: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
