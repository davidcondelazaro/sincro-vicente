// Sincronización de precio y stock con Shopify (David, 2026-10-28; diseño en docs/SINCRONIZACIONES_MHD.md). Es un paso
// de la vuelta de cada 30 minutos (sync-cycle.ts): precio (`pvp`) y stock salen los dos del listado de productos de MHD
// (David, 2026-10-29; /prices y /stocks ya no se leen en cada vuelta). Esta pieza manda a Shopify solo lo que cambia
// respecto a lo último enviado (mhd_shopify_price_stock), sin IA: el precio en la variante y el
// stock en «Almacén MHD». Desde el 2026-12-02 también el coste por artículo: el triple neto del listado, sin IVA
// (purchase-cost.ts), en la misma llamada que el precio; cambia aunque el PVP no cambie. Todo queda en mhd_sync_events. Los productos que no vienen en la lectura no se tocan: eso lo
// deciden las bajas, con dos lecturas seguidas.
import type { SupabaseClient } from "@supabase/supabase-js";
import { shopifyGraphql, type ShopifyConfig } from "./store-filters";
import { STORE_RULES } from "./processor";
import { sendAlert } from "./alerts";
import { decidePrice, marginPct, type Approval } from "./margin";
import { applyMarginBrake, marginMinPct, type Withheld } from "./margin-brake";

type Change = { codigo: string; product_id: string; variant_id: string; inventory_item_id: string; price: number; stock: number; cost: number | null; sent_price: number | null; sent_stock: number | null; sent_cost: number | null; iva: number | null };
// Lo que se manda de cada variante: el precio elegido (el de MHD, o el que había si el freno de margen lo retiene; null =
// no se manda precio) y el coste de MHD.
type Outgoing = Change & { sendPrice: number | null };
type UserError = { field?: string[] | null; message: string };

// Seguros: la lectura tiene que ser reciente y completa (una a medias parecería que han cambiado o faltan miles).
export const PRICE_STOCK_SYNC = { maxReadAgeMinutes: 90, minRows: 25_000, stockBatch: 250, priceConcurrency: 5, budgetMs: 240_000, bulkFrom: 1000 };

async function event(db: SupabaseClient, kind: string, detail: Record<string, unknown>, codigo: string | null = null) {
  await db.from("mhd_sync_events").insert({ sync: "precio-stock", kind, codigo, detail });
}

// Lectura del listado de MHD que se usa: la de la vuelta (`runId`) o la última terminada, si es reciente y completa.
export async function latestRead(db: SupabaseClient, runId?: string) {
  let query = db.from("mhd_catalog_import_runs").select("id,entity_progress,last_activity_at").eq("status", "completed").contains("entities", ["products"]).not("last_activity_at", "is", null);
  query = runId ? query.eq("id", runId) : query.order("last_activity_at", { ascending: false, nullsFirst: false });
  const { data: runs, error } = await query.limit(1);
  if (error) throw error;
  const run = runs?.[0] as { id: string; entity_progress: Record<string, { total?: number; done?: number }>; last_activity_at: string } | undefined;
  if (!run) return { ok: false as const, reason: "No hay ninguna lectura del listado de MHD terminada." };
  const ageMinutes = (Date.now() - new Date(run.last_activity_at).getTime()) / 60_000;
  const products = run.entity_progress.products?.done ?? 0;
  if (ageMinutes > PRICE_STOCK_SYNC.maxReadAgeMinutes) return { ok: false as const, reason: `La última lectura de MHD es de hace ${Math.round(ageMinutes)} min.`, run: run.id };
  if (products < PRICE_STOCK_SYNC.minRows) return { ok: false as const, reason: `Lectura incompleta: ${products} productos (mínimo ${PRICE_STOCK_SYNC.minRows}).`, run: run.id };
  return { ok: true as const, run: run.id, products };
}

export async function syncPriceStock(deps: { db: SupabaseClient; shopify: ShopifyConfig }, options: { dryRun?: boolean; codes?: string[]; runId?: string } = {}) {
  const started = Date.now();
  const read = await latestRead(deps.db, options.runId);
  if (!read.ok) {
    if (!options.dryRun) {
      await event(deps.db, "freno", { reason: read.reason, run: read.run ?? null });
      await sendAlert(deps.db, { key: "precio-stock:freno", subject: "Precio y stock parados", lines: ["La sincronización de precio y stock con Shopify no ha enviado nada:", read.reason], href: "/importar-datos-mhd" });
    }
    return { ok: false, reason: read.reason };
  }
  // La API de la base devuelve 1.000 filas por llamada: se piden por páginas.
  let changes: Change[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await deps.db.rpc("mhd_price_stock_changes", { p_run: read.run, p_limit: 50_000 }).range(from, from + 999);
    if (error) throw error;
    changes = changes.concat((data ?? []) as Change[]);
    if (!data || data.length < 1000) break;
  }
  await checkLastBulk(deps);
  if (options.codes?.length) changes = changes.filter((item) => options.codes!.includes(item.codigo));
  // Precio y coste van juntos en la variante: si cambia uno de los dos, se mandan los dos (el coste, solo si hay).
  const priceChanges = changes.filter((item) => item.sent_price === null || Number(item.sent_price) !== Number(item.price) || costChanged(item));
  const stockChanges = changes.filter((item) => item.sent_stock === null || item.sent_stock !== item.stock);
  // Freno de margen (David, 2026-12-10; margin.ts): un precio nuevo de MHD sin margen, o que llega sin triple neto, no
  // se publica: se queda el que había (el coste sí se manda) y se avisa. Lo demás sale tal cual.
  const minPct = await marginMinPct(deps.db);
  const { data: approvalRows } = await deps.db.from("mhd_margin_approvals").select("codigo,price,cost");
  const approvals = new Map((approvalRows ?? []).map((row) => [row.codigo as string, row as Approval]));
  const withheld: Withheld[] = [];
  const outgoing: Outgoing[] = [];
  for (const item of priceChanges) {
    const decision = decidePrice({ price: Number(item.price), cost: item.cost === null ? null : Number(item.cost), sentPrice: item.sent_price === null ? null : Number(item.sent_price), iva: item.iva === null ? null : Number(item.iva) }, minPct, approvals.get(item.codigo));
    if (decision.send === "nuevo") { outgoing.push({ ...item, sendPrice: Number(item.price) }); continue; }
    withheld.push({ codigo: item.codigo, product_id: item.product_id, variant_id: item.variant_id, price: Number(item.price), cost: item.cost === null ? null : Number(item.cost), iva: Number(item.iva ?? 21), shopPrice: item.sent_price === null ? null : Number(item.sent_price), shopCost: item.sent_cost === null ? null : Number(item.sent_cost), reason: decision.reason, newMarginPct: marginPct(item.price, item.cost, item.iva) });
    const sendPrice = item.sent_price === null ? null : Number(item.sent_price);
    if (sendPrice !== null || costChanged(item)) outgoing.push({ ...item, sendPrice });
  }
  const summary = { run: read.run, changes: changes.length, prices: priceChanges.filter((item) => item.sent_price === null || Number(item.sent_price) !== Number(item.price)).length, costs: priceChanges.filter(costChanged).length, stock: stockChanges.length, withheld: withheld.length, pricesSent: 0, stockSent: 0, errors: [] as string[], margin: null as Record<string, unknown> | null };
  if (options.dryRun) {
    const margin = await applyMarginBrake(deps, { run: read.run, withheld, complete: !options.codes?.length, dryRun: true });
    return { ok: true, dryRun: true, ...summary, margin, sample: changes.slice(0, 10) };
  }

  const byCodeEarly = new Map(changes.map((item) => [item.codigo, item]));
  const location = STORE_RULES.locationIds["Almacén MHD"];
  const sent = new Map<string, { price?: number; stock?: number; cost?: number }>();
  // Stock: de 250 en 250 en una sola llamada cada lote. Se fijan las unidades «en existencia» (on_hand), no las
  // disponibles (David, 2026-10-29): Shopify resta lo comprometido en pedidos sin enviar, así que una unidad vendida y
  // aún no registrada por MHD no se vuelve a vender. Entre que MHD la registra y se marca el envío, la web enseña una
  // unidad de menos (el error seguro).
  for (let i = 0; i < stockChanges.length && Date.now() - started < PRICE_STOCK_SYNC.budgetMs; i += PRICE_STOCK_SYNC.stockBatch) {
    const batch = stockChanges.slice(i, i + PRICE_STOCK_SYNC.stockBatch);
    try {
      const result = await shopifyGraphql<{ inventorySetQuantities: { userErrors: UserError[] } }>(deps.shopify, `mutation($input: InventorySetQuantitiesInput!, $key: String!) { inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { field message } } }`, { key: crypto.randomUUID(), input: { name: "on_hand", reason: "correction", referenceDocumentUri: `gid://sincro-vicente/SyncJob/precio-stock-${read.run}`, quantities: batch.map((item) => ({ inventoryItemId: item.inventory_item_id, locationId: location, quantity: item.stock, changeFromQuantity: null })) } });
      if (result.inventorySetQuantities.userErrors.length) throw new Error(result.inventorySetQuantities.userErrors.map((item) => item.message).join("; "));
      for (const item of batch) sent.set(item.codigo, { ...sent.get(item.codigo), stock: item.stock });
      summary.stockSent += batch.length;
    } catch (caught) { summary.errors.push(`Stock (${batch.length} productos): ${caught instanceof Error ? caught.message : String(caught)}`); }
  }
  // Precio: con muchos cambios (la primera puesta al día, o un cambio de tarifa de MHD), una operación masiva de Shopify
  // que no gasta del límite de llamadas; se da por enviado al lanzarla y la vuelta siguiente repasa su resultado
  // (checkLastBulk). Con pocos, una llamada por producto, unas pocas a la vez; lo que no quepa en el tiempo de la vuelta
  // sale en la siguiente, porque no queda como enviado.
  const sentValues = (item: Outgoing) => ({ ...(item.sendPrice !== null ? { price: item.sendPrice } : {}), ...(item.cost !== null ? { cost: item.cost } : {}) });
  if (outgoing.length >= PRICE_STOCK_SYNC.bulkFrom) {
    try {
      const bulk = await launchPriceBulk(deps.shopify, outgoing);
      for (const item of outgoing) sent.set(item.codigo, { ...sent.get(item.codigo), ...sentValues(item) });
      summary.pricesSent = outgoing.length;
      await event(deps.db, "masivo", { bulk, codes: outgoing.map((item) => item.codigo) });
    } catch (caught) { summary.errors.push(`Operación masiva de precios: ${caught instanceof Error ? caught.message : String(caught)}`); }
    outgoing.length = 0;
  }
  let next = 0;
  const worker = async () => {
    while (next < outgoing.length && Date.now() - started < PRICE_STOCK_SYNC.budgetMs) {
      const item = outgoing[next++];
      try {
        const result = await shopifyGraphql<{ productVariantsBulkUpdate: { userErrors: UserError[] } }>(deps.shopify, `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } } }`, { productId: item.product_id, variants: [variantInput(item)] });
        if (result.productVariantsBulkUpdate.userErrors.length) throw new Error(result.productVariantsBulkUpdate.userErrors.map((e) => e.message).join("; "));
        sent.set(item.codigo, { ...sent.get(item.codigo), ...sentValues(item) });
        summary.pricesSent += 1;
      } catch (caught) { summary.errors.push(`Precio ${item.codigo}: ${caught instanceof Error ? caught.message : String(caught)}`); }
    }
  };
  await Promise.all(Array.from({ length: PRICE_STOCK_SYNC.priceConcurrency }, worker));
  // Precio tachado que ya no es rebaja: el precio nuevo llega o supera al tachado (David, 2026-12-09).
  try { await checkStrikeThrough(deps, [...sent].filter(([, value]) => value.price !== undefined).map(([codigo, value]) => ({ codigo, variant_id: byCodeEarly.get(codigo)!.variant_id, price: value.price! }))); }
  catch (caught) { summary.errors.push(`Revisar precios tachados: ${caught instanceof Error ? caught.message : String(caught)}`); }

  // Lo enviado queda apuntado (y en el histórico, un evento por cambio).
  const byCode = new Map(changes.map((item) => [item.codigo, item]));
  const rows = [...sent].map(([codigo, value]) => {
    const item = byCode.get(codigo)!;
    return { codigo, product_id: item.product_id, variant_id: item.variant_id, inventory_item_id: item.inventory_item_id, price: value.price ?? item.sent_price, stock: value.stock ?? item.sent_stock, cost: value.cost ?? item.sent_cost, sent_at: new Date().toISOString() };
  });
  for (let i = 0; i < rows.length; i += 1000) {
    const { error: saveError } = await deps.db.from("mhd_shopify_price_stock").upsert(rows.slice(i, i + 1000));
    if (saveError) summary.errors.push(`Guardar lo enviado: ${saveError.message}`);
  }
  const events = [...sent].flatMap(([codigo, value]) => {
    const item = byCode.get(codigo)!;
    return [
      ...(value.price !== undefined && Number(item.sent_price) !== Number(value.price) ? [{ sync: "precio-stock", kind: "precio", codigo, detail: { antes: item.sent_price, ahora: value.price } }] : []),
      ...(value.cost !== undefined && Number(item.sent_cost) !== Number(value.cost) ? [{ sync: "precio-stock", kind: "coste", codigo, detail: { antes: item.sent_cost, ahora: value.cost } }] : []),
      ...(value.stock !== undefined ? [{ sync: "precio-stock", kind: "stock", codigo, detail: { antes: item.sent_stock, ahora: value.stock } }] : []),
    ];
  });
  for (let i = 0; i < events.length; i += 1000) await deps.db.from("mhd_sync_events").insert(events.slice(i, i + 1000));
  // Freno de margen, segunda parte (margin-brake.ts): con lo ya publicado, activos sin margen a borrador y vuelta a
  // activo de los que ya lo tienen; avisos de lo retenido y de lo que llega a 0. Si falla, precio y stock ya están.
  try { summary.margin = await applyMarginBrake(deps, { run: read.run, withheld, complete: !options.codes?.length }) as unknown as Record<string, unknown>; }
  catch (caught) { summary.errors.push(`Freno de margen: ${caught instanceof Error ? caught.message : String(caught)}`); }
  await event(deps.db, summary.errors.length ? "error" : "vuelta", { ...summary, errors: summary.errors.slice(0, 20), seconds: Math.round((Date.now() - started) / 1000) });
  if (summary.errors.length) await sendAlert(deps.db, { key: "precio-stock:error", subject: `Precio y stock: ${summary.errors.length} errores al enviar a Shopify`, lines: [`Cambios: ${summary.changes} · enviados ${summary.pricesSent} precios y ${summary.stockSent} existencias.`, ...summary.errors.slice(0, 10).map(String)] });
  return { ok: summary.errors.length === 0, ...summary };
}

// El coste ha cambiado respecto a lo último enviado (solo si MHD trae triple neto).
function costChanged(item: Change) {
  return item.cost !== null && (item.sent_cost === null || Number(item.sent_cost) !== Number(item.cost));
}

// La variante que se manda: el precio elegido y, si lo hay, el coste por artículo. El precio tachado no se envía (David,
// 2026-12-09): lo ponemos a propósito (ofertas) y la sincronización no lo pisa en ningún producto.
function variantInput(item: Outgoing) {
  return { id: item.variant_id, ...(item.sendPrice !== null ? { price: Number(item.sendPrice).toFixed(2) } : {}), ...(item.cost !== null ? { inventoryItem: { cost: Number(item.cost).toFixed(2) } } : {}) };
}

// Avisa de los productos cuyo precio nuevo iguala o supera su precio tachado: en la web se vería una rebaja falsa
// («antes 299 €, ahora 310 €»). Se lee el tachado actual en Shopify de lo que cambió de precio; el aviso va por correo
// con los códigos (uno por cada grupo distinto de productos, para que uno nuevo no quede callado por el anterior).
export async function checkStrikeThrough(deps: { db: SupabaseClient; shopify: ShopifyConfig }, items: { codigo: string; variant_id: string; price: number }[]) {
  const wrong: { codigo: string; price: number; compareAt: number }[] = [];
  for (let i = 0; i < items.length; i += 250) {
    const batch = items.slice(i, i + 250);
    const data = await shopifyGraphql<{ nodes: ({ id: string; compareAtPrice: string | null } | null)[] }>(deps.shopify, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id compareAtPrice } } }`, { ids: batch.map((item) => item.variant_id) });
    const compareAt = new Map(data.nodes.filter(Boolean).map((node) => [node!.id, Number(node!.compareAtPrice ?? 0)]));
    for (const item of batch) {
      const value = compareAt.get(item.variant_id) ?? 0;
      if (value > 0 && Number(item.price) >= value) wrong.push({ codigo: item.codigo, price: Number(item.price), compareAt: value });
    }
  }
  if (!wrong.length) return wrong;
  const codes = wrong.map((item) => item.codigo).sort();
  await event(deps.db, "tachado-sin-rebaja", { codes, items: wrong.slice(0, 200) });
  await sendAlert(deps.db, { key: `precio-stock:tachado:${codes.join(",").slice(0, 400)}`, quietMinutes: 24 * 60, subject: `Precio tachado sin rebaja en ${wrong.length} producto${wrong.length === 1 ? "" : "s"}`, lines: ["MHD ha cambiado el precio y ya no es menor que el precio tachado. En la web se ve una rebaja que no existe: quita o cambia el tachado.", ...wrong.slice(0, 30).map((item) => `${item.codigo}: precio ${item.price.toFixed(2)} € · tachado ${item.compareAt.toFixed(2)} €`), ...(wrong.length > 30 ? [`…y ${wrong.length - 30} más.`] : [])], href: "/importar-datos-mhd" });
  return wrong;
}

// Operación masiva de Shopify con los precios y costes (productVariantsBulkUpdate por producto, una línea por producto).
async function launchPriceBulk(shopify: ShopifyConfig, items: Outgoing[]) {
  const { currentBulkOperation: current } = await shopifyGraphql<{ currentBulkOperation: { id: string; status: string } | null }>(shopify, `{ currentBulkOperation(type: MUTATION) { id status } }`);
  if (current && ["CREATED", "RUNNING"].includes(current.status)) throw new Error(`Ya hay una operación masiva en marcha (${current.id}).`);
  const lines = items.map((item) => JSON.stringify({ productId: item.product_id, variants: [variantInput(item)] })).join("\n");
  const staged = await shopifyGraphql<{ stagedUploadsCreate: { stagedTargets: { url: string; parameters: { name: string; value: string }[] }[] } }>(shopify, `mutation { stagedUploadsCreate(input: [{ resource: BULK_MUTATION_VARIABLES, filename: "precios.jsonl", mimeType: "text/jsonl", httpMethod: POST }]) { stagedTargets { url parameters { name value } } } }`);
  const target = staged.stagedUploadsCreate.stagedTargets[0];
  const form = new FormData();
  for (const { name, value } of target.parameters) form.append(name, value);
  form.append("file", new Blob([lines], { type: "text/jsonl" }), "precios.jsonl");
  const upload = await fetch(target.url, { method: "POST", body: form });
  if (!upload.ok) throw new Error(`Subida del fichero de precios: HTTP ${upload.status}`);
  const key = target.parameters.find((item) => item.name === "key")!.value;
  const run = await shopifyGraphql<{ bulkOperationRunMutation: { bulkOperation: { id: string } | null; userErrors: UserError[] } }>(shopify, `mutation($path: String!) { bulkOperationRunMutation(mutation: "mutation call($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } } }", stagedUploadPath: $path) { bulkOperation { id } userErrors { message } } }`, { path: key });
  if (!run.bulkOperationRunMutation.bulkOperation) throw new Error(run.bulkOperationRunMutation.userErrors.map((item) => item.message).join("; "));
  return run.bulkOperationRunMutation.bulkOperation.id;
}

// Repasa la última operación masiva de precios: si terminó con fallos, esos productos dejan de constar como enviados
// para que la vuelta siguiente los mande otra vez. Se repasa una sola vez (evento «masivo-revisado»).
async function checkLastBulk(deps: { db: SupabaseClient; shopify: ShopifyConfig }) {
  const { data: last } = await deps.db.from("mhd_sync_events").select("id,detail").eq("sync", "precio-stock").eq("kind", "masivo").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!last) return;
  const { data: checked } = await deps.db.from("mhd_sync_events").select("id").eq("sync", "precio-stock").eq("kind", "masivo-revisado").contains("detail", { event: last.id }).limit(1).maybeSingle();
  if (checked) return;
  const { bulk, codes } = last.detail as { bulk: string; codes: string[] };
  const { node } = await shopifyGraphql<{ node: { status: string; url: string | null; errorCode: string | null } | null }>(deps.shopify, `query($id: ID!) { node(id: $id) { ... on BulkOperation { status url errorCode } } }`, { id: bulk });
  if (!node || ["CREATED", "RUNNING"].includes(node.status)) return;
  let failed: string[] = node.status === "COMPLETED" ? [] : codes;
  if (node.status === "COMPLETED" && node.url) {
    const text = await (await fetch(node.url)).text();
    failed = text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { __lineNumber?: number; data?: { productVariantsBulkUpdate?: { userErrors?: UserError[] } } })
      .filter((row) => (row.data?.productVariantsBulkUpdate?.userErrors?.length ?? 0) > 0).map((row) => codes[row.__lineNumber ?? -1]).filter(Boolean);
  }
  for (let i = 0; i < failed.length; i += 500) await deps.db.from("mhd_shopify_price_stock").update({ price: null, cost: null }).in("codigo", failed.slice(i, i + 500));
  await event(deps.db, "masivo-revisado", { event: last.id, bulk, status: node.status, errorCode: node.errorCode, failed: failed.length });
}
