// Pawfolio — Web Push delivery worker (Supabase Edge Function, Deno runtime).
//
// Schedule this on a 2-minute cron via pg_cron, on the ODD minutes (see
// supabase/migrations/0002_reminder_cron.sql -- MedRecords' send-reminders
// takes the even minutes so the two never compete for a worker slot).
// It looks up reminders whose fire_at has passed and have not yet been
// delivered, sends a Web Push to every device the owning user has registered,
// and stamps delivered_at.
//
// Required environment variables (set with `supabase secrets set ...`):
//   SUPABASE_URL                — auto-populated for Edge Functions
//   SUPABASE_SERVICE_ROLE_KEY   — service-role key, bypasses RLS
//   VAPID_PUBLIC_KEY            — same value as the client's VAPID_PUBLIC_KEY
//   VAPID_PRIVATE_KEY           — VAPID private key (keep secret)
//   VAPID_SUBJECT               — mailto:you@example.com
//
// Deploy:   supabase functions deploy send-pet-reminders --no-verify-jwt
// Secrets:  supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:...
// Schedule: run supabase/migrations/0002_reminder_cron.sql (see also
//           PUSH_SETUP.md step 5). Always pass timeout_milliseconds to
//           net.http_post -- an unbounded call keeps pg_net's transaction
//           open, which blocks autovacuum project-wide and trips the Disk IO
//           budget.

// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import webpush from "https://esm.sh/web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com";

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

interface ReminderRow {
  id: string;
  user_id: string;
  device_id: string;
  source: "vet-visit" | "medication" | "vaccination" | "dose";
  source_id: number;
  pet_name: string | null;
  title: string;
  body: string | null;
  fire_at: string;
  dose_event_id: string | null;
}

interface DeviceRow {
  device_id: string;
  endpoint: string;
  p256dh: string | null;
  auth: string | null;
}

// ---------------------------------------------------------------------------
// Dose tracking (0003_pawfolio_dose_schedules.sql). Ported from MedRecords'
// send-reminders, which has run on real devices. Two cheap, idempotent steps
// per tick, and deliberately no new cron job:
//   1. pawfolio_dose_sweep() records overdue doses as missed and makes sure
//      every enabled schedule has exactly one pending dose.
//   2. materializeDoseReminders() turns pending doses that are now due into
//      pawfolio_reminders rows; the unique index on dose_event_id makes the
//      insert safe to attempt every tick.
// Then sendRepeats() (0016) reminds the owner again about doses still not
// recorded: when due, then every 20 minutes until an hour after.
// ---------------------------------------------------------------------------
interface DueDoseRow {
  id: string;
  due_at: string;
  pawfolio_dose_schedules: {
    user_id: string;
    source_id: number;
    label: string;
    subject_name: string | null;
    dose_amount?: string | null;
    dose_how?: string | null;
    timezone: string | null;
    shared: boolean;
  };
}

function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** "2:14 PM" in the schedule's own timezone. */
function formatLocalClock(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(instant);
}

async function sweepDoses(): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc("pawfolio_dose_sweep", { p_limit: 500 });
  if (error) return { error: error.message };
  return (data ?? {}) as Record<string, unknown>;
}

// v3.39.0: dose reminders go out this long before the dose is due. The text
// still reads "Due 6:00 PM". Doses can be given up to 90 minutes early.
const DOSE_EARLY_MS = 30 * 60 * 1000;

// v3.44.0: iPhones can drop some of several pushes that arrive in the same
// second, so doses that come due together go out as ONE push.
// v3.58.0: amount ("2 tablets (40 mg)") is in sitter pushes only.
// v3.61.0: how ("With food") follows the amount, also sitter pushes only.
interface DoseItem { id: string; label: string; pet: string; when: string; amount?: string; how?: string }

/** One combined "N doses due" push for doses that came due together. */
export function combinedDoseText(items: DoseItem[]): { title: string; body: string } {
  const pets: string[] = [];
  const byPet = new Map<string, string[]>();
  for (const it of items) {
    const pet = it.pet.trim();
    if (!byPet.has(pet)) { byPet.set(pet, []); pets.push(pet); }
    const amt = (it.amount || "").trim(), how = (it.how || "").trim();
    byPet.get(pet)!.push((it.label.trim() || "medication") + (amt ? ` ${amt}` : "") + (how ? ` · ${how}` : ""));
  }
  // "With food, Keep refrigerated" has its own commas, so meds are split with ";" then.
  const sep = items.some((it) => (it.how || "").trim()) ? "; " : ", ";
  const parts = pets.map((p) => (p ? `${p}: ` : "") + byPet.get(p)!.join(sep));
  const whens = [...new Set(items.map((it) => it.when.trim()).filter(Boolean))];
  let body: string;
  if (pets.length === 1) {
    body = (pets[0] ? `${pets[0]} — ` : "") + byPet.get(pets[0])!.join(sep);
  } else {
    body = parts.join(" · ");
  }
  if (whens.length === 1) body += ` · ${whens[0]}`;
  return { title: `💊 ${items.length} doses due`, body };
}

async function materializeDoseReminders(now: Date): Promise<{ created: number; skipped: number; errors: string[] }> {
  const errors: string[] = [];
  let created = 0;
  let skipped = 0;

  const { data: dueDoses, error: dueErr } = await supabase
    .from("pawfolio_dose_events")
    .select("id, due_at, pawfolio_dose_schedules!inner(user_id, source_id, label, subject_name, dose_amount, dose_how, timezone, shared)")
    .eq("status", "pending")
    .is("notified_at", null)
    .lte("due_at", new Date(now.getTime() + DOSE_EARLY_MS).toISOString())
    .eq("pawfolio_dose_schedules.enabled", true)
    .order("due_at", { ascending: true })
    .limit(200);
  if (dueErr) return { created, skipped, errors: [`due dose lookup: ${dueErr.message}`] };
  if (!dueDoses || dueDoses.length === 0) return { created, skipped, errors };
  const rows = dueDoses as unknown as DueDoseRow[];

  // pawfolio_reminders.device_id is NOT NULL. For a dose it is informational
  // only (delivery fans out to every device the user owns), so the most
  // recently updated device is a valid stamp.
  const userIds = [...new Set(rows.map((r) => r.pawfolio_dose_schedules.user_id))];
  const { data: devices, error: devErr } = await supabase
    .from("pawfolio_devices")
    .select("user_id, device_id, updated_at")
    .in("user_id", userIds)
    .order("updated_at", { ascending: false });
  if (devErr) return { created, skipped, errors: [`device lookup: ${devErr.message}`] };
  const deviceByUser = new Map<string, string>();
  for (const d of (devices ?? []) as Array<{ user_id: string; device_id: string }>) {
    if (!deviceByUser.has(d.user_id)) deviceByUser.set(d.user_id, d.device_id);
  }

  // Shared medication: sitters get the push straight away (they have no
  // pawfolio_reminders rows of their own). Runs once, since notified_at is
  // stamped below. v3.44.0: one push per owner, combining doses due together.
  const sitterDoses = new Map<string, DoseItem[]>();
  for (const row of rows) {
    const schedule = row.pawfolio_dose_schedules;
    if (!schedule.shared) continue;
    const timeZone = isValidTimeZone(schedule.timezone) ? schedule.timezone : "UTC";
    const list = sitterDoses.get(schedule.user_id) ?? [];
    list.push({ id: row.id, label: schedule.label, pet: schedule.subject_name ?? "", amount: (schedule.dose_amount ?? "").trim(), how: (schedule.dose_how ?? "").trim(), when: `Due ${formatLocalClock(new Date(row.due_at), timeZone)}` });
    sitterDoses.set(schedule.user_id, list);
  }
  for (const [owner, items] of sitterDoses) {
    if (items.length === 1) {
      const it = items[0];
      await sendToMembers(owner, null, JSON.stringify({
        title: `💊 Dose due: ${it.label}`,
        body: (it.pet ? `${it.pet} — ` : "") + (it.amount ? `${it.amount} · ` : "") + (it.how ? `${it.how} · ` : "") + it.when,
        tag: `dose-${it.id}`,
        url: `./doses.html#dose=${it.id}`,
        source: "dose",
        doseEventId: it.id,
      }));
    } else {
      const t = combinedDoseText(items);
      await sendToMembers(owner, null, JSON.stringify({
        ...t,
        tag: `doses-${items[0].id}`,
        url: "./doses.html",
        source: "dose",
        doseEventIds: items.map((it) => it.id),
      }));
    }
  }

  for (const row of rows) {
    const schedule = row.pawfolio_dose_schedules;
    const deviceId = deviceByUser.get(schedule.user_id);
    const timeZone = isValidTimeZone(schedule.timezone) ? schedule.timezone : "UTC";

    if (!deviceId) {
      // Owner's phone reminders are off. The dose is still tracked in the app.
      skipped++;
      if (schedule.shared) {
        await supabase.from("pawfolio_dose_events").update({ notified_at: new Date().toISOString() }).eq("id", row.id);
      }
      continue;
    }
    const { error: insErr } = await supabase.from("pawfolio_reminders").insert({
      user_id: schedule.user_id,
      device_id: deviceId,
      source: "dose",
      source_id: schedule.source_id,
      pet_name: schedule.subject_name,
      title: schedule.label,
      body: `Due ${formatLocalClock(new Date(row.due_at), timeZone)}`,
      fire_at: new Date(new Date(row.due_at).getTime() - DOSE_EARLY_MS).toISOString(),
      dose_event_id: row.id,
    });
    if (insErr) {
      // 23505 = already queued on an earlier tick; expected.
      if ((insErr as any).code === "23505" || /duplicate key/i.test(insErr.message)) {
        skipped++;
      } else {
        errors.push(`dose ${row.id}: insert failed: ${insErr.message}`);
        continue;
      }
    } else {
      created++;
    }
    const { error: stampErr } = await supabase
      .from("pawfolio_dose_events")
      .update({ notified_at: new Date().toISOString() })
      .eq("id", row.id);
    if (stampErr) errors.push(`dose ${row.id}: notified_at failed: ${stampErr.message}`);
  }
  return { created, skipped, errors };
}

// ---------------------------------------------------------------------------
// Sitter sharing (0004_pawfolio_dose_sharing.sql).
// ---------------------------------------------------------------------------

/** Push to every active sitter of this owner's current link, except one. */
async function sendToMembers(ownerUser: string, exceptMember: string | null, payload: string): Promise<number> {
  const { data: groups } = await supabase
    .from("pawfolio_dose_groups")
    .select("id")
    .eq("owner_user", ownerUser)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString());
  const gid = (groups ?? [])[0]?.id;
  if (!gid) return 0;
  const { data: members } = await supabase
    .from("pawfolio_dose_members")
    .select("id, endpoint, p256dh, auth")
    .eq("group_id", gid)
    .is("removed_at", null)
    .not("endpoint", "is", null);
  let sent = 0;
  for (const m of (members ?? []) as Array<{ id: string; endpoint: string; p256dh: string; auth: string }>) {
    if (m.id === exceptMember) continue;
    try {
      await webpush.sendNotification({ endpoint: m.endpoint, keys: { p256dh: m.p256dh, auth: m.auth } }, payload);
      sent++;
    } catch (e) {
      const status = (e as any)?.statusCode || 0;
      if (status === 404 || status === 410) {
        await supabase.from("pawfolio_dose_members").update({ endpoint: null, p256dh: null, auth: null }).eq("id", m.id);
      }
    }
  }
  return sent;
}

/** Push to every phone the owner has Pawfolio reminders on. */
async function sendToOwner(ownerUser: string, payload: string): Promise<number> {
  const { data: devices } = await supabase
    .from("pawfolio_devices")
    .select("endpoint, p256dh, auth")
    .eq("user_id", ownerUser);
  let sent = 0;
  for (const d of (devices ?? []) as DeviceRow[]) {
    if (!d.p256dh || !d.auth) continue;
    try {
      await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload);
      sent++;
    } catch (e) {
      const status = (e as any)?.statusCode || 0;
      if (status === 404 || status === 410) await supabase.from("pawfolio_devices").delete().eq("endpoint", d.endpoint);
    }
  }
  return sent;
}

/** "Given by Dana at 2:14 PM" to everyone else, for doses of shared medications
 *  logged in the last two hours. Same tag as the due push, so Android
 *  replaces it; iOS may show both, and the newer one carries the truth. */
async function sendFollowUps(): Promise<{ sent: number; errors: string[] }> {
  const since = new Date(Date.now() - 2 * 3600000).toISOString();
  // Held for the 5-minute undo window, so an undone tap is never announced.
  const settled = new Date(Date.now() - 5 * 60000).toISOString();
  const { data, error } = await supabase
    .from("pawfolio_dose_events")
    .select("id, status, taken_at, logged_at, actor_label, actor_member, pawfolio_dose_schedules!inner(user_id, label, subject_name, timezone, shared)")
    .is("followup_sent_at", null)
    .gte("logged_at", since)
    .lte("logged_at", settled)
    .in("status", ["taken", "skipped"])
    .eq("pawfolio_dose_schedules.shared", true)
    .limit(100);
  if (error) return { sent: 0, errors: [`followup lookup: ${error.message}`] };
  let sent = 0;
  for (const ev of (data ?? []) as any[]) {
    const s = ev.pawfolio_dose_schedules;
    const tz = isValidTimeZone(s.timezone) ? s.timezone : "UTC";
    const who = (ev.actor_label || "").trim() || "someone";
    const at = formatLocalClock(new Date(ev.taken_at || ev.logged_at), tz);
    const verb = ev.status === "taken" ? "Given" : "Skipped";
    const base = {
      title: `✓ ${s.label} ${ev.status === "taken" ? "given" : "skipped"}`,
      body: (s.subject_name ? `${s.subject_name} — ` : "") + `${verb} by ${who} at ${at}`,
      tag: `dose-${ev.id}`,
      source: "dose",
      doseEventId: ev.id,
    };
    // Stamp first: a follow-up is a courtesy, and sending it twice is worse
    // than occasionally not sending it.
    const { error: stampErr } = await supabase.from("pawfolio_dose_events")
      .update({ followup_sent_at: new Date().toISOString() }).eq("id", ev.id).is("followup_sent_at", null);
    if (stampErr) continue;
    sent += await sendToMembers(s.user_id, ev.actor_member, JSON.stringify({ ...base, url: `./doses.html#dose=${ev.id}` }));
    // A sitter logged it: tell the owner. The owner logged it: they know.
    if (ev.actor_member) sent += await sendToOwner(s.user_id, JSON.stringify({ ...base, url: `./index.html#dose=${ev.id}` }));
  }
  return { sent, errors: [] };
}

interface RepeatRow {
  event_id: string;
  user_id: string;
  label: string;
  subject_name: string | null;
  timezone: string | null;
  due_at: string;
  repeat_token: string;
}

/** v3.64.0: remind the owner again about doses nobody has recorded. The SQL
 *  claims each repeat before it is sent, so it goes out at most once. Each
 *  repeat has its own tag: a phone may update a same-tag notification without
 *  alerting. The service worker clears the older one for the same doses. */
async function sendRepeats(now: Date): Promise<{ sent: number; error?: string }> {
  const { data, error } = await supabase.rpc("pawfolio_claim_dose_repeats", { p_now: now.toISOString() });
  if (error) return { sent: 0, error: error.message };
  const byUser = new Map<string, RepeatRow[]>();
  for (const r of (data ?? []) as RepeatRow[]) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  let sent = 0;
  for (const [owner, rows] of byUser) {
    const items: DoseItem[] = rows.map((r) => ({
      id: r.event_id,
      label: r.label?.trim() || "medication",
      pet: r.subject_name?.trim() ?? "",
      when: `Due ${formatLocalClock(new Date(r.due_at), isValidTimeZone(r.timezone) ? r.timezone : "UTC")}`,
    }));
    const late = rows.some((r) => now.getTime() - new Date(r.due_at).getTime() > 5 * 60000);
    const one = items.length === 1 ? items[0] : null;
    const text = one
      ? { title: `💊 ${late ? "Not recorded yet" : "Due now"}: ${one.label}`, body: (one.pet ? `${one.pet} — ` : "") + one.when }
      : { title: `💊 ${items.length} doses ${late ? "not recorded yet" : "due now"}`, body: combinedDoseText(items).body };
    sent += await sendToOwner(owner, JSON.stringify({
      ...text,
      tag: `dose-again-${items[0].id}-${crypto.randomUUID()}`,
      url: one ? `./index.html#dose=${one.id}` : "./index.html",
      source: "dose",
      doseEventId: one ? one.id : null,
      doseEventIds: items.map((it) => it.id),
      snooze: rows.map((r) => r.repeat_token),
    }));
  }
  return { sent };
}

/** Tokens for the "Got it" button on the first reminder. None (so no button)
 *  if they can't be read; the reminder itself must still go out. */
async function snoozeTokens(reminders: ReminderRow[]): Promise<string[]> {
  const ids = reminders.map((r) => r.dose_event_id).filter(Boolean) as string[];
  if (!ids.length) return [];
  const { data } = await supabase.from("pawfolio_dose_events").select("repeat_token").in("id", ids);
  return ((data ?? []) as Array<{ repeat_token: string }>).map((r) => r.repeat_token);
}

/** What a phone shows for a dose. iOS ignores notification action buttons,
 *  so the tap target is the one-tap confirm screen. */
function dosePayload(reminder: ReminderRow, snooze: string[]): string {
  const label = reminder.title?.trim() || "medication";
  const pet = reminder.pet_name?.trim() ?? "";
  return JSON.stringify({
    title: `💊 Dose due: ${label}`,
    body: (pet ? `${pet} — ` : "") + (reminder.body?.trim() || "Tap to record this dose."),
    tag: `dose-${reminder.dose_event_id ?? reminder.source_id}`,
    url: reminder.dose_event_id ? `./index.html#dose=${reminder.dose_event_id}` : "./index.html",
    source: reminder.source,
    sourceId: reminder.source_id,
    doseEventId: reminder.dose_event_id,
    snooze,
  });
}

/** v3.44.0: one push for several dose reminders that are due together. */
function combinedDosePayload(reminders: ReminderRow[], snooze: string[]): string {
  const items: DoseItem[] = reminders.map((r) => ({
    id: r.dose_event_id ?? String(r.source_id),
    label: r.title?.trim() || "medication",
    pet: r.pet_name?.trim() ?? "",
    when: r.body?.trim() ?? "",
  }));
  const t = combinedDoseText(items);
  return JSON.stringify({
    ...t,
    tag: `doses-${items[0].id}`,
    // No #dose= here: opening the app shows the "doses due" popup with all of them.
    url: "./index.html",
    source: "dose",
    doseEventIds: reminders.map((r) => r.dose_event_id).filter(Boolean),
    snooze,
  });
}

async function deliverOne(reminder: ReminderRow): Promise<{ ok: boolean; error?: string }> {
  // Title and body are pre-rendered by the client in the user's local timezone;
  // the worker delivers them as-is and never re-formats dates server-side.
  const payload = reminder.source === "dose" ? dosePayload(reminder, await snoozeTokens([reminder])) : JSON.stringify({
    title: reminder.title || "Pawfolio reminder",
    body: reminder.body || "",
    tag: `${reminder.source}-${reminder.source_id}`,
    url: "./index.html",
    source: reminder.source,
    sourceId: reminder.source_id,
  });
  return deliverPayload(reminder.user_id, payload);
}

async function deliverPayload(userId: string, payload: string): Promise<{ ok: boolean; error?: string }> {
  // A user may install the PWA on several phones — deliver to all of them.
  const { data: devices, error: devErr } = await supabase
    .from("pawfolio_devices")
    .select("device_id, endpoint, p256dh, auth")
    .eq("user_id", userId);
  if (devErr) return { ok: false, error: `device lookup failed: ${devErr.message}` };
  if (!devices || devices.length === 0) return { ok: false, error: "no devices for user" };

  const results = await Promise.allSettled(
    (devices as DeviceRow[]).map(async (d) => {
      if (!d.p256dh || !d.auth) throw new Error("missing keys");
      await webpush.sendNotification(
        { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
        payload,
      );
    }),
  );

  // Drop expired/invalid subscriptions so the client re-subscribes next open.
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === "rejected") {
      const status = (r.reason && (r.reason as any).statusCode) || 0;
      if (status === 404 || status === 410) {
        await supabase.from("pawfolio_devices").delete().eq("endpoint", devices[i].endpoint);
      }
    }
  }

  const anySent = results.some((r) => r.status === "fulfilled");
  if (anySent) return { ok: true };
  const firstErr = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  return { ok: false, error: firstErr?.reason?.message ?? "all sends failed" };
}

Deno.serve(async (_req) => {
  const now = new Date();
  // Doses first: retire overdue ones, then queue pushes for the ones now due,
  // so the delivery pass below sends them like any other reminder.
  const sweep = await sweepDoses();
  const doses = await materializeDoseReminders(now);
  const followups = await sendFollowUps();
  const repeats = await sendRepeats(now);

  const nowIso = now.toISOString();
  const { data: due, error } = await supabase
    .from("pawfolio_reminders")
    .select("id, user_id, device_id, source, source_id, pet_name, title, body, fire_at, dose_event_id")
    .is("delivered_at", null)
    .lte("fire_at", nowIso)
    .order("fire_at", { ascending: true })
    .limit(200);
  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
  if (!due || due.length === 0) {
    return new Response(JSON.stringify({ delivered: 0, sweep, doses, followups, repeats }), { status: 200 });
  }

  let delivered = 0;
  let failed = 0;
  let superseded = 0;
  const doseByUser = new Map<string, ReminderRow[]>();
  async function stamp(list: ReminderRow[], result: { ok: boolean; error?: string }) {
    const ids = list.map((r) => r.id);
    if (result.ok) {
      delivered += list.length;
      await supabase
        .from("pawfolio_reminders")
        .update({ delivered_at: new Date().toISOString(), delivery_error: null })
        .in("id", ids);
    } else {
      failed += list.length;
      await supabase
        .from("pawfolio_reminders")
        .update({ delivery_error: result.error ?? "unknown" })
        .in("id", ids);
    }
  }
  for (const reminder of due as ReminderRow[]) {
    // A queued dose push is only valid while the dose is still pending. If it
    // was given, skipped or missed between ticks, don't tell anyone to give it.
    if (reminder.source === "dose" && reminder.dose_event_id) {
      const { data: event } = await supabase
        .from("pawfolio_dose_events")
        .select("status")
        .eq("id", reminder.dose_event_id)
        .maybeSingle();
      const status = (event as { status: string } | null)?.status;
      if (status !== "pending") {
        superseded++;
        await supabase
          .from("pawfolio_reminders")
          .update({ delivered_at: new Date().toISOString(), delivery_error: `superseded: dose ${status ?? "deleted"}` })
          .eq("id", reminder.id);
        continue;
      }
    }
    // v3.44.0: hold dose reminders back so ones due together go out as one push.
    if (reminder.source === "dose") {
      const list = doseByUser.get(reminder.user_id) ?? [];
      list.push(reminder);
      doseByUser.set(reminder.user_id, list);
      continue;
    }
    await stamp([reminder], await deliverOne(reminder));
  }
  for (const list of doseByUser.values()) {
    await stamp(list, list.length === 1 ? await deliverOne(list[0]) : await deliverPayload(list[0].user_id, combinedDosePayload(list, await snoozeTokens(list))));
  }

  return new Response(JSON.stringify({ delivered, failed, superseded, considered: due.length, sweep, doses, followups, repeats }), {
    headers: { "content-type": "application/json" },
    status: 200,
  });
});
