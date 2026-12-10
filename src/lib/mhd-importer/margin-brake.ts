import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "./alerts";
import { draftAction, MARGIN_DEFAULTS } from "./margin";
import { rememberShopifyStatus } from "./shopify-ids";
import { shopifyGraphql, type ShopifyConfig } from "./store-filters";

// Freno de margen, segunda parte (David, 2026-12-10; docs/SINCRONIZACIONES_MHD.md › Freno de margen). Corre en el paso
// de precio y stock, después de enviar los precios (la primera parte, retener un precio nuevo sin margen, la hace
// price-stock-sync.ts con decidePrice):
//   1. Con lo publicado (precio y último coste): los activos sin margen pasan a borrador y los borradores puestos por el
//      freno que ya tienen margen (o se aprobaron con «Publicar igualmente») vuelven a activo.
//   2. Productos que llegan con el PVP o el triple neto a 0 o vacío: se quedan como estaban y se avisa.
//   3. mhd_margin_holds guarda lo retenido para la página «Precios retenidos» y el resumen; los cambios van a
//      mhd_sync_events (sync «margen») y lo nuevo llega por correo al momento.
// Seguro: si de golpe hubiera que pasar a borrador más de `margin_draft_max` productos, sería un dato roto de MHD (un
// coste mal puesto en todo el catálogo): no se pasa ninguno y se avisa. Retener precios no tiene tope (no quita nada).
export type Withheld = { codigo: string; product_id: string; variant_id: string; price: number; cost: number | null; iva: number; shopPrice: number | null; shopCost: number | null; reason: "sin-margen" | "sin-coste"; newMarginPct: number | null };
type Hold = { codigo: string; product_id: string; variant_id: string | null; drafted: boolean; drafted_at: string | null; withheld_price: number | null; withheld_cost: number | null; anomaly: string | null; shop_price: number | null; shop_cost: number | null; iva: number | null; margin_pct: number | null; new_margin_pct: number | null; since: string };
type StateRow = { codigo: string; product_id: string; variant_id: string; status: string; price: number; cost: number; iva: number; margin_pct: number | null; approved: boolean };
type Anomaly = { codigo: string; product_id: string; variant_id: string; status: string; pvp: number | null; triple_neto: number | null; sent_price: number | null; sent_cost: number | null };
type UserError = { message: string };
const PAGE = 1000, CONCURRENCY = 5;

async function numberSetting(db: SupabaseClient, key: string, fallback: number) {
  const { data } = await db.from("store_settings").select("value").eq("key", key).maybeSingle();
  const value = Number(data?.value);
  return data && Number.isFinite(value) && value >= 0 ? value : fallback;
}
export const marginMinPct = (db: SupabaseClient) => numberSetting(db, "margin_min_pct", MARGIN_DEFAULTS.minPct);

async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if (((data ?? []) as T[]).length < PAGE) return rows;
  }
}

async function setStatus(shopify: ShopifyConfig, productId: string, status: "ACTIVE" | "DRAFT") {
  const result = await shopifyGraphql<{ productUpdate: { userErrors: UserError[] } }>(shopify, `mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { message } } }`, { p: { id: productId, status } });
  if (result.productUpdate.userErrors.length) throw new Error(result.productUpdate.userErrors.map((item) => item.message).join("; "));
}

async function pool<T>(items: T[], work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => { while (next < items.length) await work(items[next++]); }));
}

const euros = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${Number(value).toFixed(2).replace(".", ",")} €`;
const pct = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${String(value).replace(".", ",")} %`;

// `withheld`: lo que price-stock-sync no ha publicado en esta vuelta. `complete`: la vuelta ha mirado todos los cambios
// (no solo unos códigos), así que lo retenido que ya no sale se puede dar por resuelto.
export async function applyMarginBrake(deps: { db: SupabaseClient; shopify: ShopifyConfig }, options: { run: string; withheld: Withheld[]; complete: boolean; dryRun?: boolean }) {
  const { db, shopify } = deps;
  const [minPct, draftMax] = await Promise.all([marginMinPct(db), numberSetting(db, "margin_draft_max", MARGIN_DEFAULTS.draftMax)]);
  const summary = { minPct, withheld: options.withheld.length, toDraft: 0, drafted: 0, activated: 0, anomalies: 0, holds: 0, braked: false, errors: [] as string[], draftCodes: [] as string[], activatedCodes: [] as string[] };

  const holds = await allRows<Hold>((from, to) => db.from("mhd_margin_holds").select("*").order("codigo").range(from, to));
  const before = new Map(holds.map((hold) => [hold.codigo, hold]));
  const draftedByBrake = holds.filter((hold) => hold.drafted).map((hold) => hold.codigo);
  const [state, anomalies] = await Promise.all([
    allRows<StateRow>((from, to) => db.rpc("mhd_margin_state", { p_run: options.run, p_min: minPct, p_codigos: draftedByBrake }).range(from, to)),
    allRows<Anomaly>((from, to) => db.rpc("mhd_price_anomalies", { p_run: options.run }).range(from, to)),
  ]);
  summary.anomalies = anomalies.length;

  // 1. Borrador y vuelta a activo.
  const actions = state.map((row) => ({ row, action: draftAction({ status: row.status, marginPct: row.margin_pct === null ? null : Number(row.margin_pct), approved: row.approved, draftedByBrake: before.get(row.codigo)?.drafted ?? false }, minPct) }));
  const toDraft = actions.filter((item) => item.action === "borrador").map((item) => item.row);
  const toActivate = actions.filter((item) => item.action === "activar").map((item) => item.row);
  summary.toDraft = toDraft.length;
  const drafted = new Set<string>(), activated = new Set<string>();
  if (toDraft.length > draftMax) {
    summary.braked = true;
    if (!options.dryRun) {
      await db.from("mhd_sync_events").insert({ sync: "margen", kind: "freno", detail: { toDraft: toDraft.length, draftMax, sample: toDraft.slice(0, 20).map((row) => row.codigo) } });
      await sendAlert(db, { key: "margen:freno", quietMinutes: 12 * 60, recipientsKey: "margin_emails", subject: `Freno de margen parado: ${toDraft.length} productos sin margen de golpe`, lines: [`Habría que pasar a borrador ${toDraft.length} productos activos sin margen (el tope es ${draftMax}). Parece un dato roto de MHD (costes o precios mal puestos en muchos productos), así que no se ha pasado ninguno.`, "Los precios nuevos sin margen sí se siguen reteniendo.", ...toDraft.slice(0, 15).map((row) => `${row.codigo}: precio ${euros(row.price)} · coste ${euros(row.cost)} · margen ${pct(row.margin_pct)}`), "Si es real, sube margin_draft_max en Configuración."], href: "/precios-retenidos" });
    }
  } else if (!options.dryRun) {
    await pool(toDraft, async (row) => {
      try { await setStatus(shopify, row.product_id, "DRAFT"); await rememberShopifyStatus(db, row.product_id, "DRAFT"); drafted.add(row.codigo); }
      catch (caught) { summary.errors.push(`Borrador ${row.codigo}: ${caught instanceof Error ? caught.message : String(caught)}`); }
    });
  }
  if (!options.dryRun) await pool(toActivate, async (row) => {
    try { await setStatus(shopify, row.product_id, "ACTIVE"); await rememberShopifyStatus(db, row.product_id, "ACTIVE"); activated.add(row.codigo); }
    catch (caught) { summary.errors.push(`Activar ${row.codigo}: ${caught instanceof Error ? caught.message : String(caught)}`); }
  });
  summary.drafted = drafted.size; summary.activated = activated.size;
  summary.draftCodes = (options.dryRun && !summary.braked ? toDraft.map((row) => row.codigo) : [...drafted]).slice(0, 200);
  summary.activatedCodes = (options.dryRun ? toActivate.map((row) => row.codigo) : [...activated]).slice(0, 200);
  if (options.dryRun) return { ...summary, sample: { toDraft: toDraft.slice(0, 50), toActivate: toActivate.slice(0, 50), withheld: options.withheld.slice(0, 50), anomalies: anomalies.slice(0, 50) } };

  // 2. Lo retenido, tal como queda tras la vuelta. Lo que no viene en esta lectura conserva lo que tenía.
  const holdCodes = holds.map((hold) => hold.codigo);
  const inRead = new Set<string>();
  for (let i = 0; i < holdCodes.length; i += 500) {
    const { data } = await db.from("mhd_catalog_products").select("codigo").eq("last_seen_run_id", options.run).in("codigo", holdCodes.slice(i, i + 500));
    for (const row of data ?? []) inRead.add(row.codigo as string);
  }
  const stateBy = new Map(state.map((row) => [row.codigo, row]));
  const withheldBy = new Map(options.withheld.map((item) => [item.codigo, item]));
  const anomalyBy = new Map(anomalies.map((item) => [item.codigo, item]));
  const now = new Date().toISOString();
  const codes = new Set([...holdCodes, ...withheldBy.keys(), ...anomalyBy.keys(), ...drafted]);
  const upserts: Hold[] = [], removals: string[] = [];
  for (const codigo of codes) {
    const old = before.get(codigo), seen = inRead.has(codigo) || withheldBy.has(codigo) || anomalyBy.has(codigo) || stateBy.has(codigo);
    const row = stateBy.get(codigo), wh = withheldBy.get(codigo), an = anomalyBy.get(codigo);
    const isDrafted = drafted.has(codigo) || (Boolean(old?.drafted) && !activated.has(codigo));
    const keepWithheld = !seen || !options.complete;
    const withheldPrice = wh ? wh.price : keepWithheld ? old?.withheld_price ?? null : null;
    const anomaly = an ? (Number(an.pvp ?? 0) <= 0 ? "sin-pvp" : "sin-coste") : seen ? null : old?.anomaly ?? null;
    if (!isDrafted && withheldPrice === null && anomaly === null) { if (old) removals.push(codigo); continue; }
    const product = row ?? wh ?? an ?? old!;
    upserts.push({
      codigo, product_id: product.product_id, variant_id: product.variant_id ?? old?.variant_id ?? null,
      drafted: isDrafted, drafted_at: drafted.has(codigo) ? now : isDrafted ? old?.drafted_at ?? now : null,
      withheld_price: withheldPrice, withheld_cost: wh ? wh.cost : withheldPrice !== null ? old?.withheld_cost ?? null : null,
      anomaly, shop_price: row?.price ?? wh?.shopPrice ?? an?.sent_price ?? old?.shop_price ?? null, shop_cost: row?.cost ?? wh?.shopCost ?? an?.sent_cost ?? old?.shop_cost ?? null,
      iva: row?.iva ?? wh?.iva ?? old?.iva ?? null, margin_pct: row?.margin_pct ?? old?.margin_pct ?? null, new_margin_pct: wh ? wh.newMarginPct : withheldPrice !== null ? old?.new_margin_pct ?? null : null,
      since: old?.since ?? now,
    });
  }
  for (let i = 0; i < upserts.length; i += 500) {
    const { error } = await db.from("mhd_margin_holds").upsert(upserts.slice(i, i + 500).map((hold) => ({ ...hold, updated_at: now })));
    if (error) summary.errors.push(`Guardar retenidos: ${error.message}`);
  }
  for (let i = 0; i < removals.length; i += 500) await db.from("mhd_margin_holds").delete().in("codigo", removals.slice(i, i + 500));
  summary.holds = upserts.length;

  // 3. Registro y aviso de lo nuevo (lo que ya estaba retenido igual no se repite).
  const same = (a: unknown, b: unknown) => (a === null || a === undefined) ? (b === null || b === undefined) : (b !== null && b !== undefined && Number(a) === Number(b));
  const newWithheld = options.withheld.filter((item) => !same(before.get(item.codigo)?.withheld_price, item.price) || !same(before.get(item.codigo)?.withheld_cost, item.cost));
  const newAnomalies = anomalies.filter((item) => !before.get(item.codigo)?.anomaly);
  const events = [
    ...newWithheld.map((item) => ({ sync: "margen", kind: "retenido", codigo: item.codigo, detail: { motivo: item.reason, mhd: item.price, coste: item.cost, publicado: item.shopPrice, margen_nuevo: item.newMarginPct } })),
    ...[...drafted].map((codigo) => ({ sync: "margen", kind: "borrador", codigo, detail: { precio: stateBy.get(codigo)?.price, coste: stateBy.get(codigo)?.cost, margen: stateBy.get(codigo)?.margin_pct } })),
    ...[...activated].map((codigo) => ({ sync: "margen", kind: "activado", codigo, detail: { precio: stateBy.get(codigo)?.price, coste: stateBy.get(codigo)?.cost, margen: stateBy.get(codigo)?.margin_pct, aprobado: stateBy.get(codigo)?.approved } })),
    ...newAnomalies.map((item) => ({ sync: "margen", kind: Number(item.pvp ?? 0) <= 0 ? "sin-pvp" : "sin-coste", codigo: item.codigo, detail: { pvp: item.pvp, triple_neto: item.triple_neto, publicado: item.sent_price, coste: item.sent_cost } })),
  ];
  for (let i = 0; i < events.length; i += 1000) await db.from("mhd_sync_events").insert(events.slice(i, i + 1000));

  const alertCodes = [...new Set([...drafted, ...newWithheld.map((item) => item.codigo), ...newAnomalies.map((item) => item.codigo)])].sort();
  if (alertCodes.length) {
    const { data: titles } = await db.from("store_shopify_ids").select("codigo,title").in("codigo", alertCodes.slice(0, 500));
    const title = new Map((titles ?? []).map((row) => [row.codigo as string, String(row.title ?? "")]));
    const name = (codigo: string) => `${codigo} ${title.get(codigo)?.slice(0, 60) ?? ""}`.trim();
    const lines = [
      `Margen mínimo: ${pct(minPct)} sobre el precio sin IVA (coste = triple neto de MHD).`,
      ...(drafted.size ? ["", `Pasados a borrador (el precio publicado no cubre el coste; vuelven solos cuando MHD los mande con margen): ${drafted.size}`, ...[...drafted].slice(0, 40).map((codigo) => `· ${name(codigo)}: precio ${euros(stateBy.get(codigo)?.price)} · coste ${euros(stateBy.get(codigo)?.cost)} · margen ${pct(stateBy.get(codigo)?.margin_pct)}`)] : []),
      ...(newWithheld.length ? ["", `Precio nuevo de MHD sin publicar (se mantiene el que había): ${newWithheld.length}`, ...newWithheld.slice(0, 40).map((item) => `· ${name(item.codigo)}: MHD ${euros(item.price)} · se queda ${euros(item.shopPrice)} · coste ${euros(item.cost)}${item.reason === "sin-coste" ? " · MHD no manda triple neto" : ` · margen con el precio de MHD ${pct(item.newMarginPct)}`}`)] : []),
      ...(newAnomalies.length ? ["", `Llegan de MHD con el PVP o el triple neto a 0 o vacío (se queda lo que había): ${newAnomalies.length}`, ...newAnomalies.slice(0, 40).map((item) => `· ${name(item.codigo)}: PVP ${euros(item.pvp)} · triple neto ${euros(item.triple_neto)} · publicado ${euros(item.sent_price)}`)] : []),
      ...(activated.size ? ["", `Vuelven a activo (ya tienen margen o se aprobaron): ${activated.size}`, ...[...activated].slice(0, 20).map((codigo) => `· ${name(codigo)}`)] : []),
      "", "Para publicar alguno igualmente: utils › Precios retenidos.",
    ];
    await sendAlert(db, { key: `margen:${alertCodes.join(",").slice(0, 400)}`, quietMinutes: 24 * 60, recipientsKey: "margin_emails", subject: `Freno de margen: ${alertCodes.length} producto${alertCodes.length === 1 ? "" : "s"}`, lines, href: "/precios-retenidos" });
  }
  if (summary.errors.length) await sendAlert(db, { key: "margen:error", subject: `Freno de margen: ${summary.errors.length} errores`, lines: summary.errors.slice(0, 10), href: "/precios-retenidos" });
  return summary;
}

// Sección del resumen diario: lo que sigue retenido ahora y lo que pasó en el periodo.
export async function marginSection(db: SupabaseClient, since: string) {
  const [holdsResult, eventsResult, minPct] = await Promise.all([
    db.from("mhd_margin_holds").select("codigo,product_id,drafted,withheld_price,anomaly,shop_price,shop_cost,margin_pct,new_margin_pct,since").order("since").limit(500),
    db.from("mhd_sync_events").select("kind").eq("sync", "margen").gte("created_at", since).limit(5000),
    marginMinPct(db),
  ]);
  if (holdsResult.error) throw new Error(holdsResult.error.message);
  const holds = holdsResult.data ?? [];
  const count = (kind: string) => (eventsResult.data ?? []).filter((item) => item.kind === kind).length;
  const drafted = holds.filter((item) => item.drafted), withheld = holds.filter((item) => item.withheld_price !== null), anomalies = holds.filter((item) => item.anomaly);
  if (!holds.length && !(eventsResult.data ?? []).length) return null;
  const { data: titles } = holds.length ? await db.from("store_shopify_ids").select("codigo,title").in("codigo", holds.map((item) => item.codigo)) : { data: [] };
  const title = new Map((titles ?? []).map((row) => [row.codigo as string, String(row.title ?? "")]));
  const what = (item: (typeof holds)[number]) => [item.drafted ? "en borrador" : null, item.withheld_price !== null ? `precio de MHD ${euros(item.withheld_price)} sin publicar` : null, item.anomaly === "sin-coste" ? "sin triple neto" : item.anomaly === "sin-pvp" ? "sin PVP" : null].filter(Boolean).join(" · ");
  return {
    id: "margen", title: "Freno de margen", warn: holds.length > 0,
    kpis: [{ id: "margen", label: "Precios retenidos", value: holds.length, sub: `${drafted.length} en borrador · ${withheld.length} precios sin publicar · ${anomalies.length} sin dato`, tone: holds.length ? "warn" as const : "ok" as const }],
    lines: [
      `Margen mínimo ${pct(minPct)} sobre el precio sin IVA. En el periodo: ${count("borrador")} pasados a borrador, ${count("activado")} vueltos a activo, ${count("retenido")} precios retenidos y ${count("sin-coste") + count("sin-pvp")} con un dato a 0.`,
      ...holds.slice(0, 60).map((item) => `${item.codigo} ${title.get(item.codigo)?.slice(0, 60) ?? ""}: ${what(item)} · publicado ${euros(item.shop_price)} · coste ${euros(item.shop_cost)} · margen ${pct(item.margin_pct)}`),
      ...(holds.length > 60 ? [`…y ${holds.length - 60} más.`] : []),
    ],
    link: { text: "Precios retenidos", href: "https://utils.electronicavicente.com/precios-retenidos" },
  };
}
