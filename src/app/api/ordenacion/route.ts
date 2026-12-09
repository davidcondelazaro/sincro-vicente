import { createClient } from "@/lib/supabase/server";
import { workerClient } from "@/lib/mhd-importer/jobs";
import { startRun } from "@/lib/collection-order/runner";

// Pantalla «Ordenación de productos»: pasadas (GET), lanzar una (POST, todas o solo unas colecciones de prueba) y
// detener la que esté en marcha (PATCH). Con sesión: el proxy deja pasar solo a usuarios con sesión.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function user() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user;
}

export async function GET() {
  if (!await user()) return Response.json({ error: "Sin sesión" }, { status: 401 });
  const db = workerClient(process.env);
  const { data, error } = await db.from("collection_order_runs").select("id,origin,status,phase,only_handles,products_read,collection_index,collections_checked,collections_changed,collections_skipped,products_moved,errors,created_by,created_at,started_at,finished_at,last_activity_at,total:collections").order("created_at", { ascending: false }).limit(20);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const runs = (data ?? []).map(({ total, ...run }) => ({ ...run, collections_total: Array.isArray(total) ? total.length : 0 }));
  const { data: job } = await db.rpc("collection_order_night_active");
  return Response.json({ runs, nightly: job === true });
}

export async function POST(request: Request) {
  const current = await user();
  if (!current) return Response.json({ error: "Sin sesión" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { handles?: string };
  const handles = String(body.handles ?? "").split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  const result = await startRun(workerClient(process.env), { origin: handles.length ? "prueba" : "manual", onlyHandles: handles, createdBy: current.email ?? null });
  return Response.json(result, { status: result.ok ? 200 : 409 });
}

export async function PATCH(request: Request) {
  if (!await user()) return Response.json({ error: "Sin sesión" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { id?: string };
  if (!body.id) return Response.json({ error: "Falta id" }, { status: 400 });
  const { error } = await workerClient(process.env).from("collection_order_runs").update({ status: "stopped", finished_at: new Date().toISOString(), lease_until: null }).eq("id", body.id).in("status", ["queued", "running"]);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true });
}
