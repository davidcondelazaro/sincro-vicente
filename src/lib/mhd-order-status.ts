// Seguimiento y facturas de GET /orders/:id de MHD. Ver docs/API_MHD.md.

type MhdStatusEntry = { estado?: string; fecha?: number | string | null };

type MhdTracking = { carrier_code?: string | null; carrier_name?: string | null; tracking_number?: string | null; carrier_url?: string | null; zip_code?: string | null; num_albaran?: string | null; main_tracking?: number | boolean | null };
type MhdInvoice = { url_factura?: string | null; nombre_factura?: string | null };
export type MhdOrderData = {
  estado_cliente?: string | null; id_estado_cliente?: number | null; arr_estados?: MhdStatusEntry[]; cp_envio?: string | null;
  arr_seguimiento_info?: MhdTracking | MhdTracking[] | null; arr_tracking_info_erp?: MhdTracking[] | null; arr_tracking_info_erp_full?: MhdTracking[] | null; arr_tracking_info_manual?: MhdTracking[] | null;
  arr_facturas_info_full?: MhdInvoice[] | null; arr_facturas_info?: MhdInvoice | null;
};
// 16-12-2026 (hacia las 17 h): MHD unificó el seguimiento. Solo queda arr_seguimiento_info, que pasa a ser una lista
// (con num_albaran, main_tracking, etc.) y ya no trae zip_code: el código postal se toma de cp_envio del pedido.
// Se aceptan las dos formas. Antes:
// MHD devuelve hoy el seguimiento en cuatro propiedades con el mismo contenido y avisará cuando las unifique
// (docs/API_MHD.md). Se juntan todas y se quitan los números repetidos; se prefiere el enlace de arr_seguimiento_info.
// Las dos del ERP dan el número de TDN sin el cero delante (30500000101) y las otras dos con él (030500000101):
// es el mismo envío, así que se comparan sin ceros iniciales y se guarda el que los lleva, que es el que TDN conoce.
// Si solo llega el del ERP, el número completo se saca del enlace (REFERENCIA=030500000101), que siempre lo lleva.
const sinCeros = (value: string) => value.replace(/^0+(?=.)/, "");
function numeroCompleto(number: string, url: string | null | undefined) {
  let params: URLSearchParams;
  try { params = new URL(url ?? "").searchParams; } catch { return number; }
  // Solo un valor del enlace que sea el mismo número con más ceros delante; nunca otro distinto
  const enEnlace = [...params.values()].map((value) => value.trim()).find((value) => /^\d+$/.test(value) && value.length > number.length && sinCeros(value) === sinCeros(number));
  return enEnlace ?? number;
}
export function trackingFrom(data: MhdOrderData) {
  const principal = Array.isArray(data.arr_seguimiento_info) ? data.arr_seguimiento_info : [data.arr_seguimiento_info];
  const candidates = [...principal, ...(data.arr_tracking_info_erp_full ?? []), ...(data.arr_tracking_info_erp ?? []), ...(data.arr_tracking_info_manual ?? [])];
  const byNumber = new Map<string, MhdTracking>();
  for (const item of candidates) {
    if (!item) continue;
    const raw = item.tracking_number?.trim();
    if (!raw) continue;
    const number = numeroCompleto(raw, item.carrier_url);
    const key = sinCeros(number);
    const previous = byNumber.get(key);
    if (!previous || number.length > previous.tracking_number!.length) byNumber.set(key, { carrier_code: item.carrier_code ?? null, carrier_name: item.carrier_name ?? null, tracking_number: number, carrier_url: item.carrier_url ?? null, zip_code: item.zip_code?.trim() || data.cp_envio?.trim() || null, num_albaran: item.num_albaran ?? null, main_tracking: item.main_tracking ?? null });
  }
  return [...byNumber.values()];
}
// arr_facturas_info_full (array) sustituye a arr_facturas_info (objeto). Los enlaces son permanentes.
export function invoicesFrom(data: MhdOrderData) {
  const list = data.arr_facturas_info_full ?? (data.arr_facturas_info ? [data.arr_facturas_info] : []);
  return list.filter((item) => item?.url_factura).map((item) => ({ url_factura: item.url_factura!, nombre_factura: item.nombre_factura ?? null }));
}
