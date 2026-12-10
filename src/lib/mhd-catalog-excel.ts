import type { SupabaseClient } from "@supabase/supabase-js";
import { escapeHtml, sendEmail } from "@/lib/email";
import { sendAlert } from "@/lib/mhd-importer/alerts";
import { latestRead } from "@/lib/mhd-importer/price-stock-sync";
import { buildXlsx, type Cell } from "@/lib/xlsx";

// Excel diario del catálogo de MHD por correo (David, 2026-12-09). Cada día a las 8:00 de Madrid
// (src/app/api/catalogo-mhd-excel, llamado por pg_cron), los artículos de la última lectura completa del listado de MHD,
// sin garantías: SKU, EAN, familias, marca, proveedor, PVP, triple neto, stock y portes por zona. Destinatarios en
// store_settings «catalogo_mhd_excel_emails». Si la lectura no es reciente o está incompleta no se manda nada a los
// destinatarios: se avisa a David. Cada envío queda en mhd_sync_events (sync «catalogo-excel»).
const SYNC = "catalogo-excel";

export type CatalogRow = {
  codigo: string; ean: string | null; titulo: string | null; linea: string | null; familia: string | null; subfamilia: string | null; marca: string | null;
  proveedor_codigo: number | null; proveedor: string | null; pvp: number | string | null; triple_neto: number | string | null; stock: number | string | null;
  portes_peninsula: number | string | null; portes_baleares: number | string | null; portes_portugal_1: number | string | null; portes_portugal_2: number | string | null;
};

const HEAD = ["SKU", "EAN", "Título", "Línea", "Familia", "Subfamilia", "Marca", "Proveedor (código)", "Proveedor", "Precio venta (PVP con IVA)", "Precio compra (triple neto, sin IVA)", "Stock", "Portes Península", "Portes Baleares", "Portes Portugal baremo 1", "Portes Portugal baremo 2"];
const WIDTHS = [11, 15, 70, 34, 30, 30, 16, 11, 30, 14, 16, 9, 12, 12, 13, 13];

const num = (value: number | string | null) => (value === null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));
const euros = (value: number | string | null, exact = false): Cell => { const n = num(value); return n === null ? null : { euros: n, exact }; };
const text = (value: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
const madridDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(date); // AAAA-MM-DD
const madridTime = (date: Date) => new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" }).format(date);
const spanishDay = (day: string) => day.split("-").reverse().join("/");
const integer = (n: number) => new Intl.NumberFormat("es-ES").format(n);

// Pura: el correo con el Excel adjunto.
export function buildCatalogEmail(rows: CatalogRow[], readAt: Date) {
  const day = madridDay(readAt);
  const sheet: Cell[][] = [
    HEAD.map((label) => ({ bold: label })),
    ...rows.map((row): Cell[] => {
      const stock = num(row.stock);
      return [row.codigo, text(row.ean), text(row.titulo), text(row.linea), text(row.familia), text(row.subfamilia), text(row.marca), row.proveedor_codigo, text(row.proveedor),
        euros(row.pvp), euros(row.triple_neto, true), stock === null ? null : Math.trunc(stock), euros(row.portes_peninsula), euros(row.portes_baleares), euros(row.portes_portugal_1), euros(row.portes_portugal_2)];
    }),
  ];
  const xlsx = buildXlsx([{ name: "Artículos MHD", rows: sheet, widths: WIDTHS, freeze: { rows: 1, cols: 2 }, filter: true }]);
  const subject = `Catálogo MHD del ${spanishDay(day)}: ${integer(rows.length)} artículos`;
  const intro = `Adjunto el Excel con los ${integer(rows.length)} artículos que envía MHD (lectura del ${spanishDay(day)} a las ${madridTime(readAt)}), sin garantías.`;
  return { subject, text: intro, html: `<p>${escapeHtml(intro)}</p>`, xlsx, filename: `catalogo-mhd-${day}.xlsx`, day };
}

type Recipients = { para: string[]; copia: string[] };
async function recipients(db: SupabaseClient): Promise<Recipients | null> {
  const { data } = await db.from("store_settings").select("value").eq("key", "catalogo_mhd_excel_emails").maybeSingle();
  const value = (data?.value ?? {}) as Partial<Recipients>;
  const clean = (list: unknown) => (Array.isArray(list) ? list.map(String).map((item) => item.trim()).filter(Boolean) : []);
  const para = clean(value.para);
  return para.length ? { para, copia: clean(value.copia) } : null;
}

// La API de la base devuelve 1.000 filas por llamada: se piden por páginas, cada una desde el último código de la
// anterior. Entran los productos vistos desde el inicio de la lectura (`desde`): los de esa lectura y los que ya ha
// vuelto a ver la siguiente, si está en marcha. Así no se pierden filas mientras se pide (migración 20261210090000).
async function catalogRows(db: SupabaseClient, desde: string) {
  let rows: CatalogRow[] = [];
  for (let after = ""; ;) {
    const { data, error } = await db.rpc("mhd_catalogo_excel", { p_desde: desde, p_after: after, p_limit: 1000 });
    if (error) throw error;
    const page = (data ?? []) as CatalogRow[];
    rows = rows.concat(page);
    if (page.length < 1000) return rows;
    after = page[page.length - 1].codigo;
  }
}

// Envío del día (`test`: solo a quien se diga, con «[Prueba]» en el asunto, y no cuenta como el envío del día).
export async function sendCatalogExcel(db: SupabaseClient, options: { test?: string[] } = {}) {
  const read = await latestRead(db);
  if (!read.ok) {
    if (!options.test) {
      await db.from("mhd_sync_events").insert({ sync: SYNC, kind: "freno", detail: { reason: read.reason, run: read.run ?? null } });
      await sendAlert(db, { key: "catalogo-excel:freno", subject: "Excel del catálogo de MHD sin enviar", lines: ["No se ha mandado el Excel diario del catálogo de MHD:", read.reason], href: "/importar-datos-mhd" });
    }
    return { ok: false, error: read.reason };
  }
  const to = options.test ? { para: options.test, copia: [] } : await recipients(db);
  if (!to) return { ok: false, error: "Faltan los destinatarios (store_settings «catalogo_mhd_excel_emails»)" };
  // Uno al día: reserva atómica antes de preparar nada (el 10-12 la ruta se ejecutó dos veces). Si el envío falla,
  // se quita la reserva para poder repetirlo.
  const claim = options.test ? null : await db.rpc("mhd_alert_claim", { p_key: `catalogo-excel:envio:${madridDay(new Date())}`, p_since: new Date(Date.now() - 20 * 3_600_000).toISOString() });
  if (claim?.error) throw claim.error;
  if (claim && claim.data === null) return { ok: true, skipped: "Ya se ha mandado hoy" };
  const release = async () => { if (claim?.data) await db.from("mhd_sync_events").delete().eq("id", claim.data); };
  let rows: CatalogRow[]; let email: ReturnType<typeof buildCatalogEmail>;
  try {
    const { data: run, error: runError } = await db.from("mhd_catalog_import_runs").select("started_at,last_activity_at").eq("id", read.run).single();
    if (runError) throw runError;
    rows = await catalogRows(db, run.started_at);
    email = buildCatalogEmail(rows, new Date(run.last_activity_at));
  } catch (caught) { await release(); throw caught; }
  const result = await sendEmail({
    to: to.para, cc: to.copia.length ? to.copia : undefined, subject: options.test ? `[Prueba] ${email.subject}` : email.subject, html: email.html, text: email.text,
    idempotencyKey: options.test ? `catalogo-mhd-prueba-${Date.now()}` : `catalogo-mhd-${madridDay(new Date())}`,
    attachments: [{ filename: email.filename, content: email.xlsx.toString("base64") }],
  });
  const detail = { run: read.run, rows: rows.length, bytes: email.xlsx.length, to: to.para, cc: to.copia, test: Boolean(options.test), sent: result.ok, error: result.ok ? null : result.error };
  await db.from("mhd_sync_events").insert({ sync: SYNC, kind: result.ok ? "envio" : "error", detail });
  if (!result.ok) await release();
  if (!result.ok && !options.test) await sendAlert(db, { key: "catalogo-excel:error", subject: "Excel del catálogo de MHD sin enviar", lines: ["No se ha podido mandar el Excel diario del catálogo de MHD:", result.error] });
  return { ok: result.ok, rows: rows.length, subject: email.subject, ...(result.ok ? {} : { error: result.error }) };
}
