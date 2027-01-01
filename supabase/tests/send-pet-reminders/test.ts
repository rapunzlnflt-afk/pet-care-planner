import { db, pushes } from "./fakes.ts";
const M = "../../migrations/";
await db.exec(await Deno.readTextFile("../pawfolio-chore-share/prelude.sql"));
const files = [...Deno.readDirSync(M)].map((f) => f.name).filter((f) => !/0002|0009|0010|0014|0015|0016/.test(f)).sort();
// gen_random_uuid() is built in, so the pgcrypto line isn't needed here.
for (const f of files) await db.exec((await Deno.readTextFile(M + f)).replace(/create extension[^;]*;/gi, ""));
await db.exec("grant all on all tables in schema public to anon, authenticated, service_role");
let tick: () => Promise<any>;
(Deno as any).serve = (h: any) => { tick = async () => (await h(new Request("http://x"))).json(); };
await import("../../functions/send-pet-reminders/index.ts");

let bad = 0, n = 0;
const ok = (c: unknown, m: string) => { n++; if (!c) bad++; console.log((c ? "ok   " : "FAIL ") + m); };
const q = async (s: string, p: unknown[] = []) => (await db.query<any>(s, p)).rows;
const U = "00000000-0000-4000-8000-000000000001", V = "00000000-0000-4000-8000-000000000002";
await q("insert into auth.users values ($1),($2)", [U, V]);
// Time passes by moving every stored time back.
const STAMPS: [string, string[]][] = [["pawfolio_dose_events", ["due_at", "taken_at", "notified_at", "logged_at", "repeat_next_at"]], ["pawfolio_reminders", ["fire_at", "delivered_at"]]];
let have16 = false;
async function advance(min: number) {
  for (const [t, cs] of STAMPS) await q(`update ${t} set ${cs.filter((c) => have16 || c !== "repeat_next_at").map((c) => `${c} = ${c} - interval '${min} min'`)}`);
}
async function reset(doses: [string, number][], extra = "") {
  await q("delete from pawfolio_dose_schedules"); await q("delete from pawfolio_reminders"); await q("delete from pawfolio_devices");
  await q("insert into pawfolio_devices (user_id, device_id, endpoint, p256dh, auth) values ($1, gen_random_uuid(), 'phone', 'k', 'a')", [U]);
  pushes.length = 0; const ids: string[] = []; let i = 0;
  for (const [label, dueIn] of doses) {
    const [s] = await q("insert into pawfolio_dose_schedules (user_id, source_id, label, subject_name, interval_min, anchor, fixed_times, timezone, enabled) values ($1,$2,$3,'Biscuit',720,'from_last_dose','{08:00}','America/Chicago',true) returning id", [U, ++i, label]);
    const [e] = await q(`insert into pawfolio_dose_events (schedule_id, due_at) values ($1, now() + $2 * interval '1 min') returning id`, [s.id, dueIn]);
    ids.push(e.id);
  }
  return ids;
}
// Run the 2-minute cron for a while; list minute (relative to start) and title of each push.
async function run(from: number, to: number) {
  const log: string[] = [];
  for (let m = from; m <= to; m += 2) {
    const k = pushes.length; const r = await tick();
    if (r.error || r.repeats?.error || r.doses?.errors?.length) log.push(`${m} ERROR ${JSON.stringify(r)}`);
    for (const p of pushes.slice(k)) log.push(`${m} ${p.payload.title}`);
    await advance(2);
  }
  return log;
}
const as = (role: string, u: string, sql: string, p: unknown[] = []) => db.transaction(async (tx: any) => {
  await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [u]); await tx.query(`set local role ${role}`); return (await tx.query(sql, p)).rows;
});
const eq = (a: string[], b: string[], m: string) => { ok(JSON.stringify(a) === JSON.stringify(b), m); if (JSON.stringify(a) !== JSON.stringify(b)) console.log("   got ", a, "\n   want", b); };

// New worker before 0016 is applied: first reminder still goes out once.
await reset([["Med A", 30]]);
{ const a = await tick(); await tick(); ok(pushes.length === 1 && a.repeats.error && !pushes[0].payload.snooze?.length, "worker without the migration: first reminder still sent, once"); }

const sql16 = await Deno.readTextFile(M + "0016_pawfolio_dose_repeats.sql");
await db.exec(sql16); await db.exec(sql16); have16 = true;

await reset([["Med A", 30]]);
eq(await run(-30, 88), ["-30 💊 Dose due: Med A", "0 💊 Due now: Med A", "20 💊 Not recorded yet: Med A", "40 💊 Not recorded yet: Med A", "60 💊 Not recorded yet: Med A"], "one dose: 30 min early, due, +20, +40, +60, then stops");
ok(new Set(pushes.map((p) => p.payload.tag)).size === 5, "every repeat has its own tag, so a phone alerts again");
ok(pushes.every((p) => p.payload.snooze.length === 1), "each carries the Got it token");

let ids = await reset([["Med A", 30], ["Med B", 31], ["Med C", 33]]);
let log = await run(-30, 88);
eq(log.filter((l) => +l.split(" ")[0] >= 0), ["0 💊 3 doses due now", "20 💊 3 doses not recorded yet", "40 💊 3 doses not recorded yet", "60 💊 3 doses not recorded yet"], "doses minutes apart stay in one repeat");

ids = await reset([["Med A", 30], ["Med B", 30]]);
await run(-30, 4);
await as("authenticated", U, "select pawfolio_log_dose(p_event_id => $1, p_taken => true)", [ids[0]]);
eq(await run(6, 24), ["20 💊 Not recorded yet: Med B"], "one given: only the other repeats");
await q("update pawfolio_dose_events set status='skipped', logged_at=now() where id=$1", [ids[1]]);
eq(await run(26, 88), [], "all given or skipped: no more repeats");

ids = await reset([["Med A", 30]]); await run(-30, 4);
await as("authenticated", U, "select pawfolio_log_dose(p_event_id => $1, p_taken => true)", [ids[0]]); await advance(2);
await as("authenticated", U, "select pawfolio_undo_dose($1)", [ids[0]]);
eq(await run(8, 30), ["20 💊 Not recorded yet: Med A"], "undo: repeats carry on");

ids = await reset([["Med A", 30]]); await run(-30, 4);
let [r] = await as("authenticated", U, "select pawfolio_snooze_doses($1) v", [ids]);
ok(r.v.paused === 1 && Math.abs(new Date(r.v.next_at).getTime() - Date.now() - 30 * 60000) < 60000, "Got it: next reminder is 30 minutes away");
ok((await q("select status from pawfolio_dose_events where id=$1", [ids[0]]))[0].status === "pending", "Got it does not mark the dose given");
eq(await run(6, 88), ["36 💊 Not recorded yet: Med A", "56 💊 Not recorded yet: Med A"], "after Got it at +6: quiet until +36, then every 20 minutes");

ids = await reset([["Med A", 30]]); await run(-30, 68);
[r] = await as("authenticated", U, "select pawfolio_snooze_doses($1) v", [ids]);
eq(await run(70, 90), ["86 💊 Not recorded yet: Med A"], "late Got it: still reminds before the dose is marked missed");

ids = await reset([["Med A", 30]]); await run(-30, -26);
await as("authenticated", V, "select pawfolio_snooze_doses($1)", [ids]);
ok((await q("select repeat_next_at n from pawfolio_dose_events where id=$1", [ids[0]]))[0].n === null, "another account cannot pause these doses");
let denied = 0; for (const s of ["select pawfolio_snooze_doses('{}')", "select * from pawfolio_claim_dose_repeats()"]) await as("anon", V, s).catch(() => denied++);
await as("authenticated", U, "select * from pawfolio_claim_dose_repeats()").catch(() => denied++);
ok(denied === 3, "signed-out callers and apps cannot run the private functions");
[r] = await as("anon", "", "select pawfolio_snooze_doses_by_token($1) v", [pushes[0].payload.snooze]);
ok(r.v.paused === 1, "notification button pauses by its token");
[r] = await as("anon", "", "select pawfolio_snooze_doses_by_token($1) v", [ids]);
ok(r.v.paused === 0, "a dose id is not accepted as a token");

ids = await reset([["Med A", 30]]);
await q("insert into pawfolio_dose_events (schedule_id, due_at, status, taken_at, logged_at) select id, now() - interval '3 hours', 'taken', now() - interval '3 hours', now() - interval '3 hours' from pawfolio_dose_schedules");
eq((await run(-30, 88)).slice(1), [], "dose held as too soon after the last one: no repeats");

await reset([["Med A", 30]]); await run(-30, -30); await advance(63);
eq(await run(35, 88), ["35 💊 Not recorded yet: Med A", "55 💊 Not recorded yet: Med A"], "after an outage: one catch-up, no burst");
await reset([["Med A", 30]]); await run(-30, -2); pushes.length = 0; await Promise.all([tick!(), tick!()]);
ok(pushes.length === 1, "overlapping runs send a repeat once");
await reset([["Med A", 30]]); await q("delete from pawfolio_devices"); eq(await run(-30, 88), [], "phone reminders off: nothing sent, no errors");
console.log(`\n${n - bad}/${n} passed`); Deno.exit(bad ? 1 : 0);
