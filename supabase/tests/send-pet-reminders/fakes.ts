// Test doubles for supabase-js and web-push. Queries run on PGlite (real
// Postgres in WASM) with the real migrations; pushes are only recorded.
import { PGlite } from "npm:@electric-sql/pglite";
export const db = new PGlite();
export const pushes: { to: string; payload: any }[] = [];
export default {
  setVapidDetails() {},
  sendNotification(sub: { endpoint: string }, payload: string) { pushes.push({ to: sub.endpoint, payload: JSON.parse(payload) }); return Promise.resolve(); },
};
const S = "pawfolio_dose_schedules";
class Q {
  op = "select"; cols = "*"; wh: string[] = []; p: unknown[] = []; tail = ""; row: any; one = false;
  constructor(public t: string) {}
  ph(v: unknown) { this.p.push(v); return `$${this.p.length}`; }
  // Only the embedded "schedules!inner(...)" join is used by this function.
  c(c: string) { return c.startsWith(S + ".") ? "s." + c.split(".")[1] : "t." + c; }
  select(c: string) { this.cols = c; return this; }
  insert(r: any) { this.op = "insert"; this.row = r; return this; }
  update(r: any) { this.op = "update"; this.row = r; return this; }
  delete() { this.op = "delete"; return this; }
  f(c: string, o: string, v: unknown) { this.wh.push(`${this.c(c)} ${o} ${this.ph(v)}`); return this; }
  eq(c: string, v: unknown) { return this.f(c, "=", v); }
  gt(c: string, v: unknown) { return this.f(c, ">", v); }
  gte(c: string, v: unknown) { return this.f(c, ">=", v); }
  lte(c: string, v: unknown) { return this.f(c, "<=", v); }
  is(c: string, _: null) { this.wh.push(`${this.c(c)} is null`); return this; }
  not(c: string, _o: string, _: null) { this.wh.push(`${this.c(c)} is not null`); return this; }
  in(c: string, v: unknown[]) { this.wh.push(`${this.c(c)} = any(${this.ph(v)})`); return this; }
  order(c: string, o?: any) { this.tail += `${this.tail ? "," : " order by"} t.${c} ${o?.ascending === false ? "desc" : "asc"}`; return this; }
  limit(n: number) { this.tail += ` limit ${n}`; return this; }
  maybeSingle() { this.one = true; return this; }
  async run() {
    const join = this.cols.includes(S + "!inner"), w = this.wh.length ? " where " + this.wh.join(" and ") : "";
    let sql: string;
    if (this.op === "select") {
      const own = this.cols.replace(/,?\s*\w+!inner\([^)]*\)/, "").split(",").map((x) => "t." + x.trim()).join(", ");
      sql = `select ${own}${join ? `, to_jsonb(s) as ${S}` : ""} from ${this.t} t${join ? ` join ${S} s on s.id = t.schedule_id` : ""}${w}${this.tail}`;
    } else if (this.op === "delete") sql = `delete from ${this.t} t${w}`;
    else {
      const ks = Object.keys(this.row), vs = ks.map((k) => this.ph(this.row[k]));
      sql = this.op === "insert" ? `insert into ${this.t} (${ks}) values (${vs})` : `update ${this.t} t set ${ks.map((k, i) => `${k} = ${vs[i]}`)}${w}`;
    }
    try { const r = await db.query<any>(sql, this.p); return { data: this.one ? r.rows[0] ?? null : r.rows, error: null }; }
    catch (e: any) { return { data: null, error: { code: e.code, message: e.message } }; }
  }
  then(a: any, b: any) { return this.run().then(a, b); }
}
export function createClient() {
  return {
    from: (t: string) => new Q(t),
    async rpc(fn: string, args: Record<string, unknown>) {
      const ks = Object.keys(args), call = `public.${fn}(${ks.map((k, i) => `${k} => $${i + 1}`)})`;
      try {
        const r = await db.query<any>(fn.includes("claim") ? `select * from ${call}` : `select ${call} as v`, ks.map((k) => args[k]));
        return { data: fn.includes("claim") ? r.rows : r.rows[0].v, error: null };
      } catch (e: any) { return { data: null, error: { code: e.code, message: e.message } }; }
    },
  };
}
