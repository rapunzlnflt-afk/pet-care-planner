// End-to-end contract test for Pet Chores: migration 0014 + pawfolio-chore-share.
// Usage: node e2e.mjs <fnUrl> <hookBase>
// Owner calls go through the /__rpc hook as a signed-in user with RLS on (what
// supabase-js .rpc() does in the app); family calls go through the function.
import { createHash, randomBytes, randomUUID } from 'crypto';
const [FN, HOOK] = process.argv.slice(2);
let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log('FAIL', name, extra); } };
const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const fn = (body) => post(FN, body);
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
const tok = { dad: tokenNew(), ava: tokenNew(), leo: tokenNew() };
const people = (over = {}) => [
  { id: 'm1', name: 'Mom', color: '#5B5BD6', owner: true, link: 'keep' },
  { id: 'm2', name: 'Dad', color: '#d9822b', link: over.m2 ?? hash(tok.dad) },
  { id: 'm3', name: 'Ava', color: '#d6457a', link: over.m3 ?? hash(tok.ava) },
  ...(over.noLeo ? [] : [{ id: 'm4', name: 'Leo', color: '#2f9e65', link: over.m4 ?? hash(tok.leo) }]),
];
const chores = (over = {}) => [
  { id: 'c1', name: 'Feed Biscuit', icon: '🍽️', pet: 'Biscuit', freq: 'daily', slots: [{ label: 'Breakfast', time: '07:00' }, { label: 'Dinner', time: '17:30' }], who: 'm3' },
  { id: 'c2', name: 'Wash pet beds', icon: '🛏️', pet: null, freq: 'weekly', weekday: DOW, who: 'm1' },
  { id: 'c3', name: 'Heartworm chew', icon: '💊', pet: 'Biscuit', freq: 'weekly', weekday: (DOW + 2) % 7, who: 'any' },
  { id: 'c4', name: 'Brush Biscuit', icon: '🪥', pet: 'Biscuit', freq: 'every', everyN: 3, start: addDays(TODAY, -3), who: 'any' },
  ...(over.noC5 ? [] : [{ id: 'c5', name: 'Trim nails', icon: '✂️', pet: 'Maple', freq: 'every', everyN: 3, start: addDays(TODAY, -1), who: 'any' }]),
];
const sync = (user, p = people(), c = chores(), tz = TZ, label = 'Mom') =>
  rpc(user, 'pawfolio_chores_sync', { p_owner_label: label, p_timezone: tz, p_pets: ['Biscuit', 'Maple'], p_people: p, p_chores: c });

// --- transport
{ const r = await fetch(FN, { method: 'OPTIONS' }); t('options 204', r.status === 204); t('cors', r.headers.get('access-control-allow-origin') === '*'); }
t('GET 405', (await fetch(FN)).status === 405);
{ const r = await fetch(FN, { method: 'POST', body: '{nope' }); t('bad json 400', r.status === 400); }

// --- owner sync (RLS, security invoker)
{ const r = await sync(A); t('sync ok', r.data && r.data.ok === true, JSON.stringify(r)); }
{ const r = await sync(A); t('sync again idempotent', r.data && r.data.ok === true, JSON.stringify(r)); }
{ const rows = await sql(`select count(*)::int n from pawfolio_chores where owner_user = '${A}'`); t('5 chores stored', rows[0].n === 5); }
{ const rows = await sql(`select local_id, token_hash is not null h, revoked_at from pawfolio_chore_people where owner_user = '${A}' order by local_id`);
  t('owner row has no link', rows[0].local_id === 'm1' && !rows[0].h); t('3 links', rows.filter((r) => r.h).length === 3); }

// --- link: state
const ava = await fn({ action: 'state', token: tok.ava });
t('ava state 200', ava.s === 200, JSON.stringify(ava));
const S = ava.j.state;
t('me Ava', S.me.label === 'Ava' && S.me.key === 'm3');
t('owner Mom', S.owner === 'Mom');
t('pets', JSON.stringify(S.pets) === '["Biscuit","Maple"]');
t('today in household tz', S.today === TODAY, S.today + ' vs ' + TODAY);
t('timezone', S.timezone === TZ);
t('5 chores', S.chores.length === 5);
t('people keys only', S.people.map((p) => p.key).join() === 'm1,m2,m3,m4' && S.people.every((p) => !('id' in p)));
{ const ids = (await sql(`select id::text, owner_user::text, token_hash from pawfolio_chore_people`)).flatMap((r) => [r.id, r.owner_user, r.token_hash]).filter(Boolean);
  const blob = JSON.stringify(ava.j); t('no row ids, owner id or hashes in state', ids.every((x) => !blob.includes(x)), ids.filter((x) => blob.includes(x)).join()); }
const cid = Object.fromEntries(S.chores.map((c) => [c.name, c.id]));

{ const r = await fn({ action: 'state', token: tokenNew() }); t('unknown token 403', r.s === 403 && r.j.error === 'link_inactive'); }
{ const r = await fn({ action: 'state', token: 'short' }); t('short token 403', r.s === 403 && r.j.error === 'link_inactive'); }
{ const r = await fn({ action: 'zap', token: tok.ava }); t('unknown action', r.s === 400 && r.j.error === 'unknown_action'); }

// --- done + dedupe
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: cid['Feed Biscuit'], slot: 0 });
  t('ava done', r.s === 200 && r.j.result.outcome === 'done' && r.j.result.mine === true && r.j.result.label === 'Ava', JSON.stringify(r.j));
  const d = r.j.state.done.find((x) => x.chore_id === cid['Feed Biscuit'] && x.slot === 0);
  t('state shows it, can undo', d && d.mine && d.can_undo && d.by === 'm3' && d.label === 'Ava' && d.day === TODAY, JSON.stringify(d)); }
{ const r = await fn({ action: 'done', token: tok.dad, chore_id: cid['Feed Biscuit'], slot: 0 });
  t('dad second tap -> already by Ava', r.s === 200 && r.j.result.outcome === 'already' && r.j.result.label === 'Ava' && r.j.result.mine === false, JSON.stringify(r.j));
  const d = r.j.state.done.find((x) => x.chore_id === cid['Feed Biscuit'] && x.slot === 0);
  t('dad cannot undo it', d && !d.mine && !d.can_undo); }
{ const taps = await Promise.all([...Array(6)].map((_, i) => fn({ action: 'done', token: i % 2 ? tok.dad : tok.leo, chore_id: cid['Feed Biscuit'], slot: 1 })));
  t('6 simultaneous taps all 200', taps.every((r) => r.s === 200), taps.map((r) => r.s).join());
  t('exactly one done', taps.filter((r) => r.j.result.outcome === 'done').length === 1, taps.map((r) => r.j.result.outcome).join());
  const n = await sql(`select count(*)::int n from pawfolio_chore_done d join pawfolio_chores c on c.id = d.chore_id where c.local_id = 'c1' and d.slot = 1`);
  t('one row for dinner', n[0].n === 1); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: cid['Feed Biscuit'], slot: 2 }); t('no such time -> not_due', r.j.result.outcome === 'not_due'); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: cid['Feed Biscuit'], slot: -1 }); t('negative slot rejected', r.s === 400 || r.j.result.outcome === 'not_due', JSON.stringify(r.j)); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: cid['Heartworm chew'], slot: 0 }); t('weekly not today -> not_due', r.j.result.outcome === 'not_due'); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: cid['Trim nails'], slot: 0 }); t('every-3 not today -> not_due', r.j.result.outcome === 'not_due'); }
{ const r = await fn({ action: 'done', token: tok.leo, chore_id: cid['Brush Biscuit'], slot: 0 }); t('every-3 due today -> done', r.j.result.outcome === 'done'); }
{ const r = await fn({ action: 'done', token: tok.leo, chore_id: cid['Wash pet beds'], slot: 1 }); t('weekly slot 1 -> not_due', r.j.result.outcome === 'not_due'); }
{ const r = await fn({ action: 'done', token: tok.leo, chore_id: cid['Wash pet beds'], slot: 0 }); t('weekly today -> done', r.j.result.outcome === 'done'); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: 'nope', slot: 0 }); t('bad chore id 400', r.s === 400 && r.j.error === 'bad_request'); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: randomUUID(), slot: 0 }); t('unknown chore 400', r.s === 400 && r.j.error === 'done_failed'); }

// another household cannot be reached from A's links
const tokB = tokenNew();
await sync(B, [{ id: 'x1', name: 'Pat', owner: true, link: 'keep' }, { id: 'x2', name: 'Sam', link: hash(tokB) }],
  [{ id: 'k1', name: 'Feed Rex', icon: '🍽️', pet: 'Rex', freq: 'daily', slots: [{ label: '', time: '08:00' }], who: 'any' }], 'UTC', 'Pat');
const bChore = (await fn({ action: 'state', token: tokB })).j.state.chores[0].id;
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: bChore, slot: 0 }); t('other household chore refused', r.s === 400 && /household/.test(r.j.message || ''), JSON.stringify(r.j)); }
{ const s = (await fn({ action: 'state', token: tokB })).j.state; t('B sees only B', s.chores.length === 1 && s.people.length === 2 && s.done.length === 0 && s.owner === 'Pat'); }

// --- undo (own, 5 minutes)
const avaDone = (await fn({ action: 'state', token: tok.ava })).j.state.done.find((x) => x.chore_id === cid['Feed Biscuit'] && x.slot === 0);
{ const r = await fn({ action: 'undo', token: tok.dad, done_id: avaDone.id }); t('dad cannot undo Ava', r.s === 400 && /not your/.test(r.j.message || ''), JSON.stringify(r.j)); }
{ const r = await fn({ action: 'undo', token: tok.ava, done_id: 'x' }); t('undo bad id 400', r.s === 400); }
{ const r = await fn({ action: 'undo', token: tok.ava, done_id: avaDone.id });
  t('ava undo', r.s === 200 && r.j.result.outcome === 'undone');
  t('gone from state', !r.j.state.done.some((x) => x.id === avaDone.id)); }
{ const r = await fn({ action: 'done', token: tok.ava, chore_id: cid['Feed Biscuit'], slot: 0 }); t('redo after undo', r.j.result.outcome === 'done');
  await sql(`update pawfolio_chore_done set done_at = now() - interval '6 minutes' where id = '${r.j.result.done_id}'`);
  const u = await fn({ action: 'undo', token: tok.ava, done_id: r.j.result.done_id });
  t('undo after 5 min -> too_late', u.s === 200 && u.j.result.outcome === 'too_late');
  const d = u.j.state.done.find((x) => x.id === r.j.result.done_id); t('can_undo false after window', d && d.mine && !d.can_undo); }
{ const r = await fn({ action: 'undo', token: tok.ava, done_id: randomUUID() }); t('undo unknown -> not_found', r.j.result.outcome === 'not_found'); }

// --- owner pull + owner check-offs
{ const r = await rpc(A, 'pawfolio_chores_pull', { p_since: addDays(TODAY, -7) });
  const p = r.data; t('pull ok', p && Array.isArray(p.done) && Array.isArray(p.people), JSON.stringify(r));
  t('pull uses local ids', p.done.every((d) => typeof d.chore === 'string' && /^c\d$/.test(d.chore)) && p.done.some((d) => d.by === 'm3' && d.label === 'Ava'));
  const pe = Object.fromEntries(p.people.map((x) => [x.id, x]));
  t('link statuses', pe.m1.link === 'none' && pe.m2.link === 'on' && pe.m3.link === 'on');
  t('last seen stamped', !!pe.m3.last_seen_at && !pe.m1.last_seen_at); }
{ const r = await rpc(A, 'pawfolio_chore_done_owner', { p_chore: 'c1', p_slot: 0, p_day: TODAY, p_done_at: new Date().toISOString() });
  t('owner tap after Ava -> already by Ava', r.data.outcome === 'already' && r.data.done.label === 'Ava' && r.data.done.by === 'm3', JSON.stringify(r)); }
let ownerRow;
{ const r = await rpc(A, 'pawfolio_chore_done_owner', { p_chore: 'c1', p_slot: 0, p_day: addDays(TODAY, -1), p_done_at: new Date(Date.now() + 3600e3).toISOString() });
  ownerRow = r.data.done;
  t('owner offline tap uploads', r.data.outcome === 'done' && ownerRow.label === 'Mom' && ownerRow.by === 'm1', JSON.stringify(r));
  t('future time clamped', new Date(ownerRow.at).getTime() <= Date.now() + 5000); }
{ const r = await fn({ action: 'state', token: tok.leo }); t('family sees Mom\'s tap', r.j.state.done.some((d) => d.label === 'Mom' && d.by === 'm1' && !d.mine)); }
{ const r = await rpc(A, 'pawfolio_chore_done_owner', { p_chore: 'nope', p_slot: 0, p_day: TODAY }); t('owner unknown chore', r.data.outcome === 'no_chore'); }
{ const r = await rpc(A, 'pawfolio_chore_undo_owner', { p_done: ownerRow.id }); t('owner undo', r.data.outcome === 'undone'); }
{ const r = await rpc(B, 'pawfolio_chore_undo_owner', { p_done: avaDone.id }); t('B cannot undo A rows', r.data.outcome === 'not_found'); }

// --- turn off, new link, remove
await sync(A, people({ m2: 'off' }));
{ const r = await fn({ action: 'state', token: tok.dad }); t('turned off -> link_off with owner', r.s === 403 && r.j.error === 'link_off' && r.j.owner === 'Mom', JSON.stringify(r)); }
{ const r = await fn({ action: 'done', token: tok.dad, chore_id: cid['Brush Biscuit'], slot: 0 }); t('turned off cannot tap', r.s === 403 && r.j.error === 'link_off'); }
await sync(A, people({ m2: 'off' }));
{ const r = await fn({ action: 'state', token: tok.dad }); t('off stays off on next sync', r.j.error === 'link_off'); }
const dad2 = tokenNew();
await sync(A, people({ m2: hash(dad2) }));
{ const r = await fn({ action: 'state', token: tok.dad }); t('old link dead after new link', r.s === 403 && r.j.error === 'link_inactive'); }
{ const r = await fn({ action: 'state', token: dad2 }); t('new link works', r.s === 200 && r.j.state.me.label === 'Dad'); }
await sync(A, people({ m2: 'keep', noLeo: true }));
{ const r = await fn({ action: 'state', token: dad2 }); t('keep leaves link on', r.s === 200); }
{ const r = await fn({ action: 'state', token: tok.leo }); t('removed person -> link_inactive', r.s === 403 && r.j.error === 'link_inactive'); }
{ const p = (await rpc(A, 'pawfolio_chores_pull', { p_since: addDays(TODAY, -7) })).data;
  t('removed person history keeps name', p.done.some((d) => d.label === 'Leo' && d.by === null)); }
await sync(A, people({ m2: 'keep', noLeo: true }), chores({ noC5: true }));
{ const r = await fn({ action: 'state', token: tok.ava }); t('deleted chore gone', r.j.state.chores.length === 4 && !r.j.state.chores.some((c) => c.name === 'Trim nails')); }
{ const n = await sql(`select count(*)::int n from pawfolio_chore_done d where not exists (select 1 from pawfolio_chores c where c.id = d.chore_id)`); t('no orphan check-offs', n[0].n === 0); }

// --- RLS and privileges
{ const r = await as(B, `select count(*)::int n from pawfolio_chores`); t('B sees own chores only', r.rows && r.rows[0].n === 1, JSON.stringify(r)); }
{ const r = await as(B, `select count(*)::int n from pawfolio_chore_people where owner_user = '${A}'`); t('B cannot read A people', r.rows[0].n === 0); }
{ const r = await as(B, `select count(*)::int n from pawfolio_chore_done where owner_user = '${A}'`); t('B cannot read A check-offs', r.rows[0].n === 0); }
{ const r = await as(B, `update pawfolio_chores set name = 'hacked' where owner_user = '${A}' returning id`); t('B cannot update A chores', r.rows && r.rows.length === 0, JSON.stringify(r)); }
{ const r = await as(B, `insert into pawfolio_chores (owner_user, local_id, name, freq, slots) values ('${A}', 'zz', 'x', 'daily', '[{"time":"08:00"}]')`); t('B cannot insert as A', !!r.error && r.error.code === '42501', JSON.stringify(r)); }
{ const p = (await sql(`select id from pawfolio_chore_people where owner_user = '${A}' and local_id = 'm3'`))[0].id;
  const r = await as(B, `select public.pawfolio_chore_done_as_member('${p}', '${cid['Brush Biscuit']}', 0)`); t('clients cannot call member fn', !!r.error && r.error.code === '42501', JSON.stringify(r));
  const u = await as(B, `select public.pawfolio_chore_undo_as_member('${p}', '${avaDone.id}')`); t('clients cannot call member undo', !!u.error && u.error.code === '42501'); }
{ const r = await sync(B, [{ id: 'x1', name: 'Pat', owner: true, link: 'keep' }, { id: 'x9', name: 'Thief', link: hash(tok.ava) }], [], 'UTC', 'Pat');
  t('cannot claim another household\'s link hash', !!r.error, JSON.stringify(r));
  const s = await fn({ action: 'state', token: tok.ava }); t('Ava link still Mom\'s', s.j.state.owner === 'Mom'); }
{ await sync(B, [{ id: 'x1', name: 'Pat', owner: true, link: 'keep' }], [], 'Not/AZone', 'Pat');
  const r = await sql(`select timezone from pawfolio_chore_households where owner_user = '${B}'`); t('bad timezone falls back to UTC', r[0].timezone === 'UTC'); }
{ const r = await rpc(A, 'pawfolio_chores_sync', { p_owner_label: 'Mom', p_timezone: TZ, p_pets: [], p_people: {}, p_chores: [] }); t('bad payload refused', !!r.error); }
{ const r = await rpc(A, 'pawfolio_chores_sync', { p_owner_label: 'Mom', p_timezone: TZ, p_pets: [], p_people: people(), p_chores: [{ id: 'bad', name: 'x', freq: 'daily', slots: [] }] }); t('daily chore needs a time', !!r.error); }

console.log(`fn: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
