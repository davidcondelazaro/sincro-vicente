import { createClient } from "@/lib/supabase/server";
import { marginPct } from "@/lib/mhd-importer/margin";

// Precios retenidos por el freno de margen (mhd_margin_holds, 2026-12-10) con la sesión del usuario. GET: lo retenido
// con su título y lo que trae ahora MHD, y las aprobaciones. POST { codigo }: «Publicar igualmente» con el PVP y el coste
// que trae ahora MHD (la vuelta siguiente lo publica y, si estaba en borrador por el freno, lo activa). DELETE { codigo }:
// quita la aprobación (si sigue sin margen, la vuelta siguiente lo vuelve a frenar).
export const dynamic = "force-dynamic";

async function session() {
  const db = await createClient();
  const { data } = await db.auth.getUser();
  return data.user ? { db, email: data.user.email ?? null } : null;
}

const money = (value: unknown) => value === null || value === undefined ? null : Math.round(Number(value) * 100) / 100;

export async function GET() {
  const auth = await session();
  if (!auth) return Response.json({ error: "Sin sesión" }, { status: 401 });
  const [holds, approvals, setting] = await Promise.all([
    auth.db.from("mhd_margin_holds").select("*").order("since", { ascending: false }).limit(1000),
    auth.db.from("mhd_margin_approvals").select("*").order("approved_at", { ascending: false }).limit(1000),
    auth.db.from("store_settings").select("value").eq("key", "margin_min_pct").maybeSingle(),
  ]);
  if (holds.error) return Response.json({ error: holds.error.message }, { status: 500 });
  if (approvals.error) return Response.json({ error: approvals.error.message }, { status: 500 });
  const codes = [...new Set([...(holds.data ?? []), ...(approvals.data ?? [])].map((row) => row.codigo as string))];
  const [products, catalog] = codes.length ? await Promise.all([
    auth.db.from("store_shopify_ids").select("codigo,product_id,title,status,handle").in("codigo", codes),
    auth.db.from("mhd_catalog_products").select("codigo,pvp,triple_neto,iva").in("codigo", codes),
  ]) : [{ data: [] }, { data: [] }];
  const product = new Map((products.data ?? []).map((row) => [row.codigo as string, row]));
  const mhd = new Map((catalog.data ?? []).map((row) => [row.codigo as string, { pvp: money(row.pvp), cost: money(row.triple_neto), iva: row.iva === null ? 21 : Number(row.iva), margin: marginPct(row.pvp, row.triple_neto, row.iva ?? 21) }]));
  return Response.json({
    minPct: Number(setting.data?.value ?? 1),
    holds: (holds.data ?? []).map((row) => ({ ...row, product: product.get(row.codigo) ?? null, mhd: mhd.get(row.codigo) ?? null })),
    approvals: (approvals.data ?? []).map((row) => ({ ...row, product: product.get(row.codigo) ?? null, mhd: mhd.get(row.codigo) ?? null })),
  });
}

export async function POST(request: Request) {
  const auth = await session();
  if (!auth) return Response.json({ error: "Sin sesión" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { codigo?: string };
  if (!body.codigo) return Response.json({ error: "Falta el código." }, { status: 400 });
  const { data: row, error } = await auth.db.from("mhd_catalog_products").select("pvp,triple_neto").eq("codigo", body.codigo).maybeSingle();
  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (!row || !(Number(row.pvp) > 0)) return Response.json({ error: "MHD no trae precio para este producto: no hay nada que publicar." }, { status: 400 });
  const approval = { codigo: body.codigo, price: money(row.pvp), cost: Number(row.triple_neto) > 0 ? money(row.triple_neto) : null, approved_by: auth.email, approved_at: new Date().toISOString() };
  const { error: saveError } = await auth.db.from("mhd_margin_approvals").upsert(approval);
  if (saveError) return Response.json({ error: saveError.message }, { status: 500 });
  return Response.json({ ok: true, approval });
}

export async function DELETE(request: Request) {
  const auth = await session();
  if (!auth) return Response.json({ error: "Sin sesión" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { codigo?: string };
  if (!body.codigo) return Response.json({ error: "Falta el código." }, { status: 400 });
  const { error } = await auth.db.from("mhd_margin_approvals").delete().eq("codigo", body.codigo);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true });
}
