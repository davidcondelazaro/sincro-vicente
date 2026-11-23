import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { anthropicKey, PROCESSOR_MODEL } from "./ai";
import { sendAlert } from "./alerts";
import type { SourcesConfig } from "./gather";
import { syncAbsences } from "./absences";
import { syncDeliveryOptions } from "./delivery-options-sync";
import { syncSuppliers } from "./supplier-sync";
import { syncEmptyCollections } from "./empty-collections";
import { notifyFinishedJobs } from "./job-notices";
import { queueNewProducts } from "./new-products";
import { syncPriceStock } from "./price-stock-sync";
import { checkServiceTariffs } from "./service-tariffs";
import { mhdApiUrl, mhdFetch } from "./sources";
import { merchant, mensaje, merchantConfig } from "@/lib/merchant/api";
import { trabajarCola } from "@/lib/merchant/trabajador";
import { shopifyGraphql } from "./store-filters";

// Vuelta de sincronización con MHD (David, 2026-10-29; diseño en docs/SINCRONIZACIONES_MHD.md). La abre pg_cron cada 30
// minutos (mhd_sync_cycle_start) y la base llama a la ruta /api/sincronizaciones/vuelta en dos momentos:
//   «inicio»: se comprueban las conexiones (si alguna falla, aviso y la vuelta se para) y se lanza la lectura del listado;
//   «continuar»: al acabar la lectura, los pasos en orden: precio y stock, agotados en MHD (absences.ts), altas
//   (new-products.ts), opciones de entrega (delivery-options-sync.ts), proveedor (supplier-sync.ts), tarifas de servicios (service-tariffs.ts), avisos de tandas terminadas (job-notices.ts) y colecciones vacías (empty-collections.ts);
//   pendiente: cambios de ficha.
// Cada paso queda en mhd_sync_cycles.steps con su inicio, fin, cifras y error; de ahí salen el resumen diario y utils.
type StepStatus = "ok" | "error" | "saltado";
export type CycleStep = { name: string; started_at: string; finished_at?: string; status?: StepStatus; counts?: Record<string, unknown>; error?: string };
type Cycle = { id: string; status: string; read_run_id: string | null; steps: CycleStep[] };
type Deps = { db: SupabaseClient; sources: SourcesConfig; env: Record<string, string | undefined> };

async function loadCycle(db: SupabaseClient, id: string) {
  const { data, error } = await db.from("mhd_sync_cycles").select("id,status,read_run_id,steps").eq("id", id).single();
  if (error) throw error;
  return data as Cycle;
}

// Si la base rechaza el guardado, se reintenta: el 19-11 a las 14:33 rechazó durante ~27 s todo lo que le llegó (HTTP 555)
// y la vuelta, ya terminada, se quedó en «procesando» hasta darse por atascada. Esperas de 1, 3, 8 y 15 s (27 s en total);
// si aun así falla, se apunta en el registro y la vuelta sigue como antes (sin lanzar el error).
const SAVE_RETRY_WAITS_MS = [1_000, 3_000, 8_000, 15_000];

async function saveCycle(db: SupabaseClient, cycle: Cycle, patch: Record<string, unknown> = {}) {
  let lastError = "";
  for (let attempt = 0; attempt <= SAVE_RETRY_WAITS_MS.length; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, SAVE_RETRY_WAITS_MS[attempt - 1]));
    try {
      const { error } = await db.from("mhd_sync_cycles").update({ steps: cycle.steps, ...patch }).eq("id", cycle.id);
      if (!error) return;
      lastError = error.message || String(error.code ?? "error");
    } catch (caught) { lastError = caught instanceof Error ? caught.message : String(caught); }
  }
  console.error(JSON.stringify({ syncCycle: cycle.id, saveFailed: lastError, status: patch.status ?? null }));
}

// Un paso: se apunta al empezar, se cierra con su resultado y, si falla, se guarda el error y se relanza.
async function step<T extends Record<string, unknown>>(db: SupabaseClient, cycle: Cycle, name: string, run: () => Promise<T>) {
  const entry: CycleStep = { name, started_at: new Date().toISOString() };
  cycle.steps.push(entry); await saveCycle(db, cycle);
  try {
    const counts = await run();
    Object.assign(entry, { finished_at: new Date().toISOString(), status: counts.skipped ? "saltado" : "ok", counts });
    return counts;
  } catch (caught) {
    Object.assign(entry, { finished_at: new Date().toISOString(), status: "error", error: caught instanceof Error ? caught.message : String(caught) });
    throw caught;
  } finally { await saveCycle(db, cycle); }
}

async function finish(db: SupabaseClient, cycle: Cycle, status: "terminada" | "fallida" | "parada", error?: string) {
  await saveCycle(db, cycle, { status, finished_at: new Date().toISOString(), error: error ?? null });
}

// Conexiones: una consulta mínima a cada servicio. La de Anthropic es una respuesta de 1 token con el modelo barato
// (~0,00001 $), que es la forma de saber que la clave vale y que queda crédito. Solo Shopify y MHD son imprescindibles
// para la vuelta (`critical`); Anthropic e Icecat hacen falta para procesar fichas y Resend para los correos: si fallan
// se avisa (Resend no puede avisarse a sí mismo: queda en rojo en Inicio) pero la vuelta sigue (David, 2026-10-29).
export async function checkConnections(sources: SourcesConfig, env: Record<string, string | undefined>) {
  const timed = async (name: string, critical: boolean, check: () => Promise<unknown>) => {
    const started = Date.now();
    try { await check(); return { name, critical, ok: true, ms: Date.now() - started }; }
    catch (caught) { return { name, critical, ok: false, ms: Date.now() - started, error: caught instanceof Error ? caught.message : String(caught) }; }
  };
  const mhd = sources.mhd; const icecat = sources.icecat;
  return Promise.all([
    timed("Shopify", true, () => shopifyGraphql(sources.shopify, "{ shop { id } }")),
    timed("MHD", true, async () => {
      const response = await mhdFetch(mhd, mhdApiUrl(mhd, "/categories?page=1&pageSize=1"), { timeoutMs: 15_000 });
      if (!response.ok) throw new Error(`MHD respondió HTTP ${response.status}`);
    }),
    timed("Anthropic", false, async () => {
      const client = new Anthropic({ apiKey: anthropicKey(env), maxRetries: 1 });
      await client.messages.create({ model: PROCESSOR_MODEL, max_tokens: 1, messages: [{ role: "user", content: "ok" }] });
    }),
    // Icecat como la comprobación de utils (/api/health): un producto de Full Icecat que solo contesta a la IP autorizada.
    timed("Icecat", false, async () => {
      const query = new URLSearchParams({ UserName: icecat.username, Language: icecat.language, GTIN: "3700460207656", app_key: icecat.appKey });
      const response = await fetch(`${icecat.proxyUrl || "https://live-origin.icecat.biz/api"}?${query}`, { headers: icecat.proxyUrl && icecat.proxyToken ? { "X-Proxy-Token": icecat.proxyToken } : undefined, signal: AbortSignal.timeout(15_000) });
      if (response.status === 403) throw new Error("IP de salida no autorizada para Full Icecat.");
      if (!response.ok) throw new Error(`Icecat respondió HTTP ${response.status}`);
    }),
    // Resend: la clave de solo envío no puede listar dominios y contesta «restricted_api_key», que también vale (es válida).
    timed("Resend", false, async () => {
      if (!env.RESEND_API_KEY) throw new Error("Falta RESEND_API_KEY.");
      const response = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(10_000) });
      if (response.ok) return;
      const body = await response.json().catch(() => ({})) as { name?: string; message?: string };
      if (body.name === "restricted_api_key") return;
      throw new Error(body.message ?? `Resend respondió HTTP ${response.status}`);
    }),
    // Garantía3, siempre el token de producción: el proxy prueba un EAN inexistente, sin crear nada. 404 = token e IP correctos.
    timed("Garantía3", false, async () => {
      if (!env.GARANTIA3_PROXY_URL || !env.GARANTIA3_PROXY_TOKEN || !env.GARANTIA3_TOKEN) throw new Error("Faltan GARANTIA3_PROXY_URL, GARANTIA3_PROXY_TOKEN o GARANTIA3_TOKEN.");
      const response = await fetch(`${env.GARANTIA3_PROXY_URL}?comprobar=1`, { method: "POST", headers: { "Content-Type": "application/json", "X-Proxy-Token": env.GARANTIA3_PROXY_TOKEN }, body: JSON.stringify({ entorno: "produccion", token: env.GARANTIA3_TOKEN }), signal: AbortSignal.timeout(20_000) });
      const body = await response.json().catch(() => ({})) as { garantia3?: number; correcto?: boolean };
      if (body.garantia3 === 401) throw new Error("Garantía3 rechaza el token o la IP (401).");
      if (!response.ok || !body.correcto) throw new Error(`Garantía3 respondió ${body.garantia3 ?? `HTTP ${response.status} en el proxy`}.`);
    }),
    // Google Merchant (2026-11-23): leer la ficha de la cuenta con la cuenta de servicio. Si falla, los portes quedan en cola.
    timed("Google Merchant", false, async () => {
      const respuesta = await merchant(merchantConfig(env), "GET", "accounts/v1/accounts/{cuenta}");
      if (!respuesta.ok) throw new Error(`Google Merchant: ${mensaje(respuesta)}`);
    }),
    // EPREL (2026-11-23): una búsqueda de un resultado con la clave de la API pública (EPREL_API_KEY).
    timed("EPREL", false, async () => {
      if (!env.EPREL_API_KEY) throw new Error("Falta EPREL_API_KEY.");
      const response = await fetch("https://eprel.ec.europa.eu/api/products/ovens?_page=1&_limit=1", { headers: { Accept: "application/json", "X-API-KEY": env.EPREL_API_KEY }, signal: AbortSignal.timeout(15_000) });
      if (response.status === 401 || response.status === 403) throw new Error(`EPREL rechaza la clave (${response.status}).`);
      if (!response.ok) throw new Error(`EPREL respondió HTTP ${response.status}`);
    }),
  ]);
}

export async function startCycle(deps: Deps, cycleId: string) {
  const cycle = await loadCycle(deps.db, cycleId);
  if (cycle.status !== "iniciando") return { skipped: `La vuelta ya está en «${cycle.status}».` };
  // La vuelta anterior se dio por atascada al abrir esta: se avisa.
  const { data: stuck } = await deps.db.from("mhd_sync_cycles").select("id,started_at,steps").eq("status", "atascada").gte("finished_at", new Date(Date.now() - 10 * 60_000).toISOString());
  for (const item of stuck ?? []) {
    const last = (item.steps as CycleStep[]).at(-1);
    await sendAlert(deps.db, { key: "vuelta:atascada", subject: "Vuelta de sincronización atascada", lines: [`La vuelta del ${new Date(item.started_at).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })} no terminó en 25 minutos.`, `Último paso: ${last ? `${last.name}${last.finished_at ? " (terminado)" : " (sin terminar)"}` : "ninguno"}.`], href: "/importar-datos-mhd" });
  }
  try {
    const checks = await step(deps.db, cycle, "conexiones", async () => {
      const results = await checkConnections(deps.sources, deps.env);
      return { services: results, failed: results.filter((item) => !item.ok).map((item) => item.name) };
    });
    const failed = checks.services.filter((item) => !item.ok);
    for (const item of failed.filter((service) => service.name !== "Resend")) await sendAlert(deps.db, { key: `conexion:${item.name}`, subject: `Sin conexión con ${item.name}`, lines: [item.critical ? `La vuelta de sincronización se ha parado: ${item.name} no responde.` : item.name === "Garantía3" ? "Garantía3 no responde: precio y stock siguen, pero no se pueden pedir contratos hasta que vuelva." : item.name === "Google Merchant" ? "Google Merchant no responde: precio y stock siguen; los portes y existencias para Google quedan en cola hasta que vuelva." : item.name === "EPREL" ? "EPREL no responde: precio y stock siguen; el importador no podrá buscar el EPREL por modelo hasta que vuelva." : `${item.name} no responde: precio y stock siguen, pero no se pueden procesar fichas hasta que vuelva.`, item.error ?? ""] });
    const blocking = failed.filter((item) => item.critical);
    if (blocking.length) return finish(deps.db, cycle, "fallida", `Sin conexión con ${blocking.map((item) => item.name).join(", ")}.`);
    const read = await step(deps.db, cycle, "lectura", async () => {
      const { data, error } = await deps.db.rpc("mhd_import_start_scheduled", { p_kind: "products", p_entities: ["products"] });
      if (error) throw error;
      return data ? { run: data as string } : { skipped: true, reason: "Ya había una lectura de MHD en marcha." };
    });
    if (!read.run) return finish(deps.db, cycle, "parada", String(read.reason));
    // El paso «lectura» se cierra de verdad al terminar la lectura (continueCycle).
    Object.assign(cycle.steps.at(-1)!, { finished_at: undefined, status: undefined });
    await saveCycle(deps.db, cycle, { status: "leyendo", read_run_id: read.run });
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : String(caught);
    await sendAlert(deps.db, { key: "vuelta:error", subject: "La vuelta de sincronización ha fallado", lines: ["Al empezar la vuelta:", error] });
    await finish(deps.db, cycle, "fallida", error);
  }
}

export async function continueCycle(deps: Deps, cycleId: string) {
  const cycle = await loadCycle(deps.db, cycleId);
  if (cycle.status !== "leyendo" || !cycle.read_run_id) return { skipped: `La vuelta está en «${cycle.status}».` };
  const { data: run } = await deps.db.from("mhd_catalog_import_runs").select("status,error_message,started_at,last_activity_at,entity_progress").eq("id", cycle.read_run_id).single();
  const reading = cycle.steps.find((item) => item.name === "lectura");
  if (reading) Object.assign(reading, { finished_at: run?.last_activity_at ?? new Date().toISOString(), status: run?.status === "completed" ? "ok" : "error", counts: { run: cycle.read_run_id, products: run?.entity_progress?.products?.done ?? 0 }, ...(run?.status === "completed" ? {} : { error: run?.error_message ?? `Lectura ${run?.status}` }) });
  if (run?.status !== "completed") {
    await sendAlert(deps.db, { key: "lectura:fallida", subject: "La lectura de MHD ha fallado", lines: ["La vuelta de sincronización se ha parado: la lectura del listado de MHD no terminó bien.", run?.error_message ?? `Estado: ${run?.status}`], href: "/importar-datos-mhd" });
    return finish(deps.db, cycle, "fallida", run?.error_message ?? "La lectura de MHD no terminó bien.");
  }
  await saveCycle(deps.db, cycle, { status: "procesando" });
  const processingFrom = Date.now();
  try {
    await step(deps.db, cycle, "precio-stock", async () => {
      const result = await syncPriceStock({ db: deps.db, shopify: deps.sources.shopify }, { runId: cycle.read_run_id! });
      if (!result.ok && "reason" in result) throw new Error(String(result.reason));
      return result as Record<string, unknown>;
    });
    // Agotados en MHD: lo que deja de venir se confirma con su ficha y pasa a stock 0; lo que vuelve, se repone.
    await step(deps.db, cycle, "agotados", async () => {
      const result = await syncAbsences({ db: deps.db, sources: deps.sources }, { runId: cycle.read_run_id!, cycleId: cycle.id });
      return result as unknown as Record<string, unknown>;
    });
    // Altas: lo nuevo de MHD a la tanda «Altas automáticas» (new-products.ts).
    await step(deps.db, cycle, "altas", async () => queueNewProducts({ db: deps.db }, { runId: cycle.read_run_id!, cycleId: cycle.id }) as unknown as Promise<Record<string, unknown>>);
    // Portes y servicios al metacampo de cada ficha. La ruta tiene 300 s: no se come el tiempo de lo que queda detrás.
    await step(deps.db, cycle, "opciones-entrega", async () => syncDeliveryOptions({ db: deps.db, shopify: deps.sources.shopify }, { runId: cycle.read_run_id!, budgetMs: Math.min(60_000, 250_000 - (Date.now() - processingFrom)) }));
    // Google Merchant (src/lib/merchant), justo detrás de los portes: lo que acaba de cambiar en el metacampo (lo que
    // cobra el pago) sale ya hacia Google, sin esperar al cron de la cola. Los portes van los primeros de la cola; lo que
    // no quepa en 30 s sigue en el cron de cada 10 minutos. Si falla, la vuelta sigue.
    await step(deps.db, cycle, "google-merchant", async () => {
      try { return await trabajarCola({ db: deps.db, shopify: deps.sources.shopify, merchant: merchantConfig() }, { presupuestoMs: Math.max(5_000, Math.min(30_000, 250_000 - (Date.now() - processingFrom))) }) as Record<string, unknown>; }
      catch (caught) { return { error: caught instanceof Error ? caught.message : String(caught) }; }
    });
    // Proveedor de MHD a sus dos metacampos (supplier-sync.ts). Normalmente no hay nada que hacer: 30 s como mucho.
    await step(deps.db, cycle, "proveedor", async () => syncSuppliers({ db: deps.db, shopify: deps.sources.shopify }, { runId: cycle.read_run_id!, budgetMs: Math.max(5_000, Math.min(30_000, 250_000 - (Date.now() - processingFrom))) }));
    // Importes de servicios de MHD sin variante en Shopify: la web dejaría de ofrecerlos sin avisar.
    await step(deps.db, cycle, "tarifas-servicios", async () => checkServiceTariffs({ db: deps.db, shopify: deps.sources.shopify }));
    // Tandas del importador terminadas desde la última vuelta: un correo con su resultado.
    await step(deps.db, cycle, "avisos-tandas", async () => notifyFinishedJobs(deps.db));
    // Colecciones sin productos activos, tras cada subida y una vez al día. Si falla, avisa y no tumba la vuelta.
    await step(deps.db, cycle, "colecciones-vacias", async () => syncEmptyCollections({ db: deps.db, shopify: deps.sources.shopify }, { budgetMs: 280_000 - (Date.now() - processingFrom) }));
    await finish(deps.db, cycle, "terminada");
  } catch (caught) {
    await finish(deps.db, cycle, "fallida", caught instanceof Error ? caught.message : String(caught));
  }
}
