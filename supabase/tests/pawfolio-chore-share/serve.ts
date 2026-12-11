// Runs the real function with the fake client. Test hooks (never in production):
//   POST /__sql {sql}                    superuser SQL
//   POST /__as  {user, sql, params?}     SQL as that signed-in owner (role authenticated, RLS on)
//   POST /__rpc {user, fn, args}         an owner RPC as that user, like supabase-js .rpc()
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
const out = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });
async function asUser(user: string, sql: string, params: unknown[] = []) {
  const db = (globalThis as any).__db;
  return await db.transaction(async (tx: any) => {
    await tx.query("insert into auth.users (id) values ($1) on conflict do nothing", [user]);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
    await tx.query("set local role authenticated");
    return await tx.query(sql, params);
  });
}
const origServe = Deno.serve;
(Deno as any).serve = (h: any) => origServe({ port: Number(Deno.env.get("PORT") ?? 8788), hostname: "127.0.0.1", onListen: () => console.log("fn up") },
  async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (req.method === "OPTIONS" && path.startsWith("/__")) return new Response(null, { status: 204, headers: CORS });
    if (path === "/__sql") {
      const { sql } = await req.json(); const r = await (globalThis as any).__db.query(sql);
      return out(r.rows);
    }
    if (path === "/__as") {
      const { user, sql, params } = await req.json();
      try { return out({ rows: (await asUser(user, sql, params)).rows }); }
      catch (e: any) { return out({ error: { code: e.code, message: e.message } }); }
    }
    if (path === "/__rpc") {
      const { user, fn, args } = await req.json();
      if (!/^pawfolio_[a-z0-9_]+$/.test(fn)) return out({ error: { message: "bad fn" } }, 400);
      const ks = Object.keys(args || {});
      try {
        const r = await asUser(user, `select public.${fn}(${ks.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as v`,
          ks.map((k) => { const v = args[k]; return v !== null && typeof v === "object" ? JSON.stringify(v) : v; }));
        return out({ data: r.rows[0]?.v ?? null, error: null });
      } catch (e: any) { return out({ data: null, error: { code: e.code, message: e.message } }); }
    }
    return h(req);
  });
// FN_FILE picks which function to run (the legacy copy tests SQL-before-function).
await import(Deno.env.get("FN_FILE") ?? "../../functions/pawfolio-chore-share/index.ts");
