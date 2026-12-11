// Pawfolio — To-Do List family links (Supabase Edge Function, Deno runtime).
// (The feature was called Pet Chores in v3.62.0; names in the database stay.)
//
// The ONLY way a family member's phone touches chore data. It holds the
// service-role key, checks the per-person token from the link, and allows a
// short list of actions. Family members get no table access and need no app,
// account or paid plan. They can check chores off; only the owner, in
// Pawfolio, changes chores, people and pets.
//
//   state { token, v? }                        -> today's chores + the last 7 days
//   done  { token, chore_id, slot }            -> check off one of today's chores
//   skip  { token, chore_id, slot, reason, note? } -> skip one, with a reason (v3.63.0)
//   undo  { token, done_id }                   -> undo your own check-off or skip (5 minutes)
//
// Pages from v3.63.0 send v: 2 and get skips (status/reason/note). Older pages
// (v3.62.0, still cached on some phones) don't, so they never show a skip as
// "Done". Needs migration 0015 (apply it before deploying this).
//
// A link that was turned off answers 403 { error: "link_off", owner } so the
// page can say "ask Mom to send a new one". An unknown token (never existed,
// or the person was removed) answers 403 { error: "link_inactive" }.
//
// Deploy: supabase functions deploy pawfolio-chore-share --no-verify-jwt
// (token-checked here; there is no user JWT on a family member's phone).

// deno-lint-ignore-file no-explicit-any
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const UNDO_MS = 5 * 60000; // matches pawfolio_chore_undo_as_member
const DAY_MS = 86400000;
const HISTORY_DAYS = 7;    // today and the 6 days before
const REASONS = ["weather", "sick", "vet", "away", "supplies", "not_needed", "other"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Person = { id: string; owner_user: string; local_id: string; label: string; color: string; revoked_at: string | null };

async function findPerson(token: unknown): Promise<Person | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const { data } = await supabase
    .from("pawfolio_chore_people")
    .select("id, owner_user, local_id, label, color, revoked_at")
    .eq("token_hash", await sha256Hex(token))
    .maybeSingle();
  return (data as Person) ?? null;
}

async function household(owner: string) {
  const { data } = await supabase
    .from("pawfolio_chore_households")
    .select("owner_label, pets, timezone")
    .eq("owner_user", owner)
    .maybeSingle();
  return (data as { owner_label: string; pets: string[]; timezone: string } | null) ??
    { owner_label: "Owner", pets: [], timezone: "UTC" };
}

// The household's local date, YYYY-MM-DD.
function localDay(tz: string, at = Date.now()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

// Chores, people (first names and colours only) and the last 7 days of
// check-offs. Person row ids stay on the server; the page gets each person's
// local key, and "mine"/"can_undo" for its own check-offs.
async function buildState(me: Person, v2: boolean) {
  const hh = await household(me.owner_user);
  const today = localDay(hh.timezone);
  const since = localDay(hh.timezone, Date.now() - (HISTORY_DAYS - 1) * DAY_MS);

  const [{ data: people }, { data: chores }] = await Promise.all([
    supabase.from("pawfolio_chore_people").select("id, local_id, label, color, is_owner")
      .eq("owner_user", me.owner_user).order("created_at"),
    supabase.from("pawfolio_chores").select("id, local_id, name, icon, pet_label, freq, slots, every_n, weekday, start_on, who, track_from")
      .eq("owner_user", me.owner_user).order("sort"),
  ]);
  const plist = (people ?? []) as any[];
  const keyOf: Record<string, string> = {};
  plist.forEach((p) => { keyOf[p.id] = p.local_id; });
  const clist = (chores ?? []) as any[];

  let done: any[] = [];
  if (clist.length) {
    const { data } = await supabase.from("pawfolio_chore_done")
      .select("id, chore_id, slot, day, person_id, actor_label, done_at, status, reason, note")
      .eq("owner_user", me.owner_user)
      .gte("day", since)
      .order("done_at", { ascending: false })
      .limit(1000);
    done = ((data ?? []) as any[]).filter((d) => v2 || d.status !== "skipped").map((d) => {
      const mine = d.person_id === me.id;
      const row: any = {
        id: d.id, chore_id: d.chore_id, slot: d.slot, day: d.day,
        by: d.person_id ? keyOf[d.person_id] ?? null : null,
        label: d.actor_label, at: d.done_at, mine,
        can_undo: mine && Date.now() - new Date(d.done_at).getTime() < UNDO_MS,
      };
      if (v2) { row.status = d.status || "done"; row.reason = d.reason ?? null; row.note = d.note ?? null; }
      return row;
    });
  }

  return {
    me: { key: me.local_id, label: me.label, color: me.color },
    owner: hh.owner_label,
    pets: Array.isArray(hh.pets) ? hh.pets.filter((p) => typeof p === "string") : [],
    timezone: hh.timezone,
    today,
    undo_minutes: UNDO_MS / 60000,
    history_days: HISTORY_DAYS,
    people: plist.map((p) => ({ key: p.local_id, label: p.label, color: p.color, owner: !!p.is_owner })),
    chores: clist.map((c) => ({
      id: c.id, name: c.name, icon: c.icon, pet: c.pet_label, freq: c.freq,
      slots: c.freq === "daily" ? c.slots : [], every_n: c.every_n, weekday: c.weekday,
      start_on: c.start_on, who: c.who, track_from: c.track_from ?? null,
    })),
    done,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  if (!body || typeof body !== "object") return json({ error: "bad_request" }, 400);
  const action = body.action;

  const me = await findPerson(body.token);
  if (!me) return json({ error: "link_inactive" }, 403);
  if (me.revoked_at) {
    const hh = await household(me.owner_user);
    return json({ error: "link_off", owner: hh.owner_label }, 403);
  }

  await supabase.from("pawfolio_chore_people").update({ last_seen_at: new Date().toISOString() }).eq("id", me.id);

  const v2 = Number(body.v) >= 2;

  if (action === "state") {
    return json({ state: await buildState(me, v2) });
  }

  if (action === "done" || action === "skip") {
    const slot = Number(body.slot ?? 0);
    if (typeof body.chore_id !== "string" || !UUID.test(body.chore_id) || !Number.isInteger(slot)) {
      return json({ error: "bad_request" }, 400);
    }
    const args: Record<string, unknown> = { p_person: me.id, p_chore: body.chore_id, p_slot: slot, p_status: "done" };
    if (action === "skip") {
      const note = typeof body.note === "string" ? body.note.trim() : "";
      if (typeof body.reason !== "string" || !REASONS.includes(body.reason) || note.length > 60 ||
          (body.reason === "other" && !note)) {
        return json({ error: "bad_reason" }, 400);
      }
      args.p_status = "skipped"; args.p_reason = body.reason; args.p_note = note || null;
    }
    const { data, error } = await supabase.rpc("pawfolio_chore_mark_as_member", args);
    if (error) return json({ error: action === "skip" ? "skip_failed" : "done_failed", message: error.message }, 400);
    const result = { ...(data as any) };
    if (!v2) { delete result.status; delete result.reason; delete result.note; }
    return json({ result, state: await buildState(me, v2 || action === "skip") });
  }

  if (action === "undo") {
    if (typeof body.done_id !== "string" || !UUID.test(body.done_id)) return json({ error: "bad_request" }, 400);
    const { data, error } = await supabase.rpc("pawfolio_chore_undo_as_member", {
      p_person: me.id, p_done: body.done_id,
    });
    if (error) return json({ error: "undo_failed", message: error.message }, 400);
    return json({ result: data, state: await buildState(me, v2) });
  }

  return json({ error: "unknown_action" }, 400);
});
