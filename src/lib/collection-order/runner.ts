// Trabajador de la ordenación de colecciones (David, 2026-12-09; docs/ORDENACION_COLECCIONES.md). Lo llama pg_cron cada
// minuto por /api/ordenacion/trabajar; si no hay pasada en marcha no hace nada. Una pasada tiene tres fases:
// 1. productos: lee de Shopify todos los productos (etiquetas, proveedor, stock) y guarda su grupo.
// 2. colecciones: la lista de colecciones con su tipo de orden y número de productos.
// 3. ordenar: colección a colección, lee el orden actual, calcula el deseado y mueve solo lo que hace falta.
// Cada llamada trabaja como mucho BUDGET_MS y deja apuntado por dónde va. Una colección que no termina se vuelve a
// calcular en la llamada siguiente desde lo que haya en Shopify (lo ya movido cuenta), así que cortar nunca deja nada
// a medias de forma peligrosa.
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlert } from "@/lib/mhd-importer/alerts";
import type { ShopifyConfig } from "@/lib/mhd-importer/store-filters";
import { GROUP_NAMES, planMoves, productGroup, skipReason, targetOrder, type ProductFacts } from "./order";

export const COLLECTION_ORDER = { budgetMs: 240_000, leaseMs: 290_000, pageSize: 250, moveBatch: 250, jobWaitMs: 120_000, maxAttempts: 3 };

type Run = {
  id: string; origin: string; status: string; phase: "productos" | "colecciones" | "ordenar"; only_handles: string[] | null;
  products_cursor: string | null; products_read: number; collections: CollectionInfo[]; collection_index: number;
  current: { moved: number; attempts: number } | null; collections_checked: number; collections_changed: number;
  collections_skipped: number; products_moved: number; errors: { collection: string; error: string }[];
};
type CollectionInfo = { id: string; handle: string; title: string; sortOrder: string; count: number };
type Deps = { db: SupabaseClient; shopify: ShopifyConfig };

class OutOfTime extends Error {}
class Stopped extends Error {}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Llamada a Shopify que espera y reintenta cuando se agota el cupo de consultas (THROTTLED) o hay un fallo pasajero.
export async function gql<T>(config: ShopifyConfig, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const host = config.storeUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`https://${host}/admin/api/${config.apiVersion ?? "2026-07"}/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": config.accessToken }, body: JSON.stringify({ query, variables }), cache: "no-store" });
    const body = await response.json().catch(() => null) as { data?: T; errors?: unknown; extensions?: { cost?: { throttleStatus?: { currentlyAvailable: number; restoreRate: number } } } } | null;
    const throttled = response.status === 429 || JSON.stringify(body?.errors ?? "").includes("THROTTLED");
    if ((throttled || response.status >= 500) && attempt < 6) { await sleep(1000 * 2 ** Math.min(attempt, 4)); continue; }
    if (!response.ok || !body?.data || body.errors) throw new Error(`Shopify (HTTP ${response.status}): ${JSON.stringify(body?.errors ?? "").slice(0, 300)}`);
    const status = body.extensions?.cost?.throttleStatus;
    if (status && status.currentlyAvailable < 200) await sleep(Math.ceil((200 - status.currentlyAvailable) / Math.max(status.restoreRate, 1)) * 1000);
    return body.data;
  }
}

// Solo se guarda sobre una pasada en marcha: si alguien la ha detenido desde la pantalla, se deja de trabajar.
async function save(db: SupabaseClient, id: string, patch: Partial<Run> & Record<string, unknown>) {
  const { data, error } = await db.from("collection_order_runs").update({ ...patch, last_activity_at: new Date().toISOString() }).eq("id", id).in("status", ["queued", "running"]).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Stopped();
}

// Crea una pasada si no hay otra en marcha.
export async function startRun(db: SupabaseClient, input: { origin: "programada" | "manual" | "prueba"; onlyHandles?: string[]; createdBy?: string | null }) {
  const { data: active } = await db.from("collection_order_runs").select("id").in("status", ["queued", "running"]).maybeSingle();
  if (active) return { ok: false as const, reason: "Ya hay una pasada en marcha.", id: active.id as string };
  const { data, error } = await db.from("collection_order_runs").insert({ origin: input.origin, only_handles: input.onlyHandles?.length ? input.onlyHandles : null, created_by: input.createdBy ?? null }).select("id").single();
  if (error) throw new Error(error.message);
  return { ok: true as const, id: data.id as string };
}

// Fase 1: productos y su grupo, de 250 en 250. También los archivados: siguen dentro de las colecciones automáticas
// (no se ven en la tienda) y van al final, con los que no se pueden comprar.
async function readProducts(deps: Deps, run: Run, deadline: number) {
  type Node = { id: string; status: string; tags: string[]; sup: { value: string } | null; variants: { nodes: { inventoryPolicy: string; inventoryQuantity: number | null; inventoryItem: { tracked: boolean } | null }[] } };
  let cursor = run.products_cursor;
  while (Date.now() < deadline) {
    const data = await gql<{ products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Node[] } }>(deps.shopify,
      `query($after: String) { products(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { id status tags sup: metafield(namespace: "custom", key: "proveedor_codigo") { value } variants(first: 10) { nodes { inventoryPolicy inventoryQuantity inventoryItem { tracked } } } } } }`, { after: cursor });
    const rows = data.products.nodes.map((node) => {
      const facts: ProductFacts = { status: node.status, tags: node.tags, supplierCode: node.sup ? Number(node.sup.value) : null, variants: node.variants.nodes.map((variant) => ({ inventoryPolicy: variant.inventoryPolicy, inventoryQuantity: variant.inventoryQuantity, tracked: variant.inventoryItem?.tracked ?? true })) };
      return { product_id: node.id, grupo: productGroup(facts), read_at: new Date().toISOString() };
    });
    if (rows.length) { const { error } = await deps.db.from("collection_order_groups").upsert(rows); if (error) throw new Error(error.message); }
    run.products_read += rows.length;
    cursor = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
    if (!cursor) { run.phase = "colecciones"; await save(deps.db, run.id, { phase: "colecciones", products_cursor: null, products_read: run.products_read }); return; }
    await save(deps.db, run.id, { products_cursor: cursor, products_read: run.products_read });
  }
  throw new OutOfTime();
}

// Fase 2: colecciones (las de una prueba, si se pidieron solo algunas).
async function listCollections(deps: Deps, run: Run) {
  const collections: CollectionInfo[] = [];
  let after: string | null = null;
  do {
    const data: { collections: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { id: string; handle: string; title: string; sortOrder: string; productsCount: { count: number } }[] } } = await gql(deps.shopify, `query($after: String) { collections(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { id handle title sortOrder productsCount { count } } } }`, { after });
    collections.push(...data.collections.nodes.map((node) => ({ id: node.id, handle: node.handle, title: node.title, sortOrder: node.sortOrder, count: node.productsCount.count })));
    after = data.collections.pageInfo.hasNextPage ? data.collections.pageInfo.endCursor : null;
  } while (after);
  const chosen = run.only_handles ? collections.filter((item) => run.only_handles!.includes(item.handle)) : collections;
  // De pequeñas a grandes: las grandes, al final (si algo falla, lo más visible ya está hecho).
  chosen.sort((a, b) => a.count - b.count);
  run.collections = chosen; run.phase = "ordenar";
  await save(deps.db, run.id, { collections: chosen, phase: "ordenar", collection_index: 0 });
}

async function loadGroups(db: SupabaseClient) {
  const groups = new Map<string, number>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("collection_order_groups").select("product_id,grupo").order("product_id").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) groups.set(row.product_id as string, row.grupo as number);
    if (!data || data.length < 1000) break;
  }
  return groups;
}

async function collectionOrder(deps: Deps, id: string, deadline: number) {
  const ids: string[] = [];
  let after: string | null = null;
  do {
    if (Date.now() > deadline) throw new OutOfTime();
    const data: { collection: { products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { id: string }[] } } | null } = await gql(deps.shopify, `query($id: ID!, $after: String) { collection(id: $id) { products(first: 250, after: $after, sortKey: COLLECTION_DEFAULT) { pageInfo { hasNextPage endCursor } nodes { id } } } }`, { id, after });
    if (!data.collection) return null;
    ids.push(...data.collection.products.nodes.map((node) => node.id));
    after = data.collection.products.pageInfo.hasNextPage ? data.collection.products.pageInfo.endCursor : null;
  } while (after);
  return ids;
}

async function applyMovesInShopify(deps: Deps, collectionId: string, moves: { id: string; newPosition: number }[], deadline: number) {
  let done = 0;
  for (let i = 0; i < moves.length; i += COLLECTION_ORDER.moveBatch) {
    if (Date.now() > deadline) throw new OutOfTime();
    const batch = moves.slice(i, i + COLLECTION_ORDER.moveBatch);
    const result = await gql<{ collectionReorderProducts: { job: { id: string; done: boolean } | null; userErrors: { message: string }[] } }>(deps.shopify, `mutation($id: ID!, $moves: [MoveInput!]!) { collectionReorderProducts(id: $id, moves: $moves) { job { id done } userErrors { message } } }`, { id: collectionId, moves: batch.map((move) => ({ id: move.id, newPosition: String(move.newPosition) })) });
    if (result.collectionReorderProducts.userErrors.length) throw new Error(result.collectionReorderProducts.userErrors.map((item) => item.message).join("; "));
    // Cada tanda espera a que Shopify termine: la siguiente cuenta posiciones sobre la lista ya movida.
    let job = result.collectionReorderProducts.job; const waitUntil = Date.now() + COLLECTION_ORDER.jobWaitMs;
    while (job && !job.done) {
      if (Date.now() > waitUntil) throw new Error("Shopify no terminó de mover los productos a tiempo.");
      await sleep(1000);
      job = (await gql<{ job: { id: string; done: boolean } | null }>(deps.shopify, `query($id: ID!) { job(id: $id) { id done } }`, { id: job.id })).job;
    }
    done += batch.length;
  }
  return done;
}

// Fase 3: colección a colección.
async function orderCollections(deps: Deps, run: Run, deadline: number) {
  const groups = await loadGroups(deps.db);
  while (run.collection_index < run.collections.length) {
    if (Date.now() > deadline) throw new OutOfTime();
    const collection = run.collections[run.collection_index];
    const current = run.current ?? { moved: 0, attempts: 0 };
    const next = async (patch: Partial<Run>) => { Object.assign(run, patch, { collection_index: run.collection_index + 1, current: null }); await save(deps.db, run.id, { ...patch, collection_index: run.collection_index, current: null }); };
    const skip = skipReason({ title: collection.title, sortOrder: collection.sortOrder, productsCount: collection.count });
    if (skip) { await next({ collections_skipped: run.collections_skipped + 1 }); continue; }
    try {
      const ids = await collectionOrder(deps, collection.id, deadline);
      const target = ids ? targetOrder(ids, (id) => groups.get(id)) : [];
      const moves = ids ? planMoves(ids, target) : [];
      if (!moves.length) {
        await next({ collections_checked: run.collections_checked + 1, collections_changed: run.collections_changed + (current.moved ? 1 : 0), products_moved: run.products_moved + current.moved });
        continue;
      }
      // Hay que mover: se mueve y se vuelve a leer la misma colección para confirmar (una vuelta más del bucle).
      if (current.attempts >= COLLECTION_ORDER.maxAttempts) throw new Error(`Tras ${current.attempts} intentos aún quedan ${moves.length} productos fuera de sitio.`);
      run.current = { moved: current.moved + moves.length, attempts: current.attempts + 1 };
      await save(deps.db, run.id, { current: run.current });
      await applyMovesInShopify(deps, collection.id, moves, deadline);
    } catch (caught) {
      if (caught instanceof OutOfTime || caught instanceof Stopped) throw caught;
      const error = caught instanceof Error ? caught.message : String(caught);
      run.errors = [...run.errors, { collection: collection.handle, error }].slice(-200);
      await next({ errors: run.errors, collections_checked: run.collections_checked + 1, products_moved: run.products_moved + current.moved });
    }
  }
}

async function finish(deps: Deps, run: Run, started: string | null) {
  await save(deps.db, run.id, { status: "done", finished_at: new Date().toISOString(), lease_until: null });
  const summary = { origen: run.origin, colecciones: run.collections.length, revisadas: run.collections_checked, reordenadas: run.collections_changed, saltadas: run.collections_skipped, productosMovidos: run.products_moved, productos: run.products_read, errores: run.errors.length, inicio: started };
  await deps.db.from("mhd_sync_events").insert({ sync: "ordenacion", kind: "pasada", detail: { run: run.id, ...summary, errors: run.errors.slice(0, 20) } });
  if (run.errors.length) await sendAlert(deps.db, { key: "ordenacion:error", quietMinutes: 12 * 60, subject: `Ordenación de colecciones: ${run.errors.length} con errores`, lines: [`Revisadas ${run.collections_checked} colecciones; ${run.collections_changed} reordenadas.`, ...run.errors.slice(0, 10).map((item) => `${item.collection}: ${item.error}`)], href: "/ordenacion-productos" });
}

// Una llamada del trabajador.
export async function runTurn(deps: Deps) {
  const started = Date.now(); const deadline = started + COLLECTION_ORDER.budgetMs;
  const { data: active, error } = await deps.db.from("collection_order_runs").select("*").in("status", ["queued", "running"]).maybeSingle();
  if (error) throw new Error(error.message);
  if (!active) return { idle: true };
  // Turno reservado: si otra llamada sigue trabajando, esta no hace nada.
  const now = new Date();
  const { data: claimed } = await deps.db.from("collection_order_runs").update({ lease_until: new Date(started + COLLECTION_ORDER.leaseMs).toISOString(), status: "running", ...(active.started_at ? {} : { started_at: now.toISOString() }) })
    .eq("id", active.id).or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`).select("*").maybeSingle();
  if (!claimed) return { busy: true };
  const run = claimed as Run & { started_at: string | null };
  try {
    if (run.phase === "productos") await readProducts(deps, run, deadline);
    if (run.phase === "colecciones") await listCollections(deps, run);
    if (run.phase === "ordenar") await orderCollections(deps, run, deadline);
    await finish(deps, run, run.started_at);
    return { done: true, run: run.id };
  } catch (caught) {
    if (caught instanceof Stopped) return { stopped: true, run: run.id };
    if (caught instanceof OutOfTime) { await save(deps.db, run.id, { lease_until: null }).catch(() => undefined); return { continues: true, run: run.id, phase: run.phase, index: run.collection_index }; }
    const message = caught instanceof Error ? caught.message : String(caught);
    await save(deps.db, run.id, { status: "failed", finished_at: new Date().toISOString(), lease_until: null, errors: [...run.errors, { collection: run.phase, error: message }] });
    await sendAlert(deps.db, { key: "ordenacion:fallo", subject: "Ordenación de colecciones parada", lines: [`La pasada ha fallado en la fase «${run.phase}»:`, message], href: "/ordenacion-productos" });
    throw caught;
  }
}

// Para el resumen diario: las pasadas terminadas en el periodo.
export async function dailySection(db: SupabaseClient, since: string) {
  const { data } = await db.from("collection_order_runs").select("origin,status,collections,collections_checked,collections_changed,collections_skipped,products_moved,errors,finished_at").gte("finished_at", since).order("finished_at");
  if (!data?.length) return null;
  const lines = data.map((run) => `${run.status === "done" ? "Pasada" : run.status === "failed" ? "Pasada fallida" : "Pasada detenida"} (${run.origin}): ${run.collections_changed} colecciones reordenadas de ${run.collections_checked} revisadas, ${run.products_moved} productos movidos${(run.errors as unknown[]).length ? `, ${(run.errors as unknown[]).length} con errores` : ""}.`);
  return { id: "ordenacion", title: "Ordenación de colecciones", warn: data.some((run) => run.status !== "done" || (run.errors as unknown[]).length > 0), lines };
}

export { GROUP_NAMES };
