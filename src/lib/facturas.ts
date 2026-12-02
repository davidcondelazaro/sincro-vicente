import { cookies } from "next/headers";
import { sessionEmail } from "@/lib/chatbot-api";
import { readTiendaSession, TIENDA_COOKIE } from "@/lib/acceso-tienda";

// utils › Facturas: búsqueda y descarga de facturas de Navision para las tiendas y el equipo (David, 2026-12-02).
// Pasa por pladisel/proxy-facturas-busqueda.php (pladisel.es, IP autorizada en SQL Server), con su token propio
// (FACTURAS_BUSQUEDA_PROXY_URL y FACTURAS_TIENDA_TOKEN). El navegador nunca ve el token ni la dirección del PDF: el PDF
// se pide al proxy en el momento y se entrega sin caché.

export const CAMPOS = ["pedido", "factura", "dni", "nombre", "telefono"] as const;
export type Campo = (typeof CAMPOS)[number];
export const PATRON_FACTURA = /^[A-Z]{2,4}[A-Z0-9-]{4,20}$/;
// Anticipos de tienda (VFP…) y sus abonos (VBP…): fuera de la pantalla (David, 2026-12-02); se compensan a cero y sus
// PDF no están en el servidor de facturas.
// Interruptor: false = se enseñan también los anticipos (quitado un momento a petición de David, 2026-12-02).
export const OCULTAR_ANTICIPOS = false;
export const esAnticipo = (numero: string) => OCULTAR_ANTICIPOS && /^V[FB]P/i.test(numero);

export type Factura = {
  num_factura: string; fecha: string | null; importe_total: number | string | null; num_pedido: string | null; ref_cliente: string | null;
  cod_cliente: string | null; dni: string | null; nombre: string | null; telefono: string | null; tipo: string;
};

// Quién pide: alguien del equipo (sesión de Supabase) o la cuenta de tiendas (cookie propia).
export async function facturasUsuario(): Promise<{ tipo: "equipo" | "tienda"; email: string } | null> {
  const email = await sessionEmail();
  if (email) return { tipo: "equipo", email };
  const tienda = readTiendaSession((await cookies()).get(TIENDA_COOKIE)?.value);
  return tienda ? { tipo: "tienda", email: tienda.email } : null;
}

export async function llamarProxy(body: Record<string, string>) {
  const url = process.env.FACTURAS_BUSQUEDA_PROXY_URL;
  const token = process.env.FACTURAS_TIENDA_TOKEN;
  if (!url || !token) throw new Error("Falta configurar la búsqueda de facturas (FACTURAS_BUSQUEDA_PROXY_URL y FACTURAS_TIENDA_TOKEN).");
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(45_000),
  });
}

// Mensaje para la pantalla: los errores de validación (422) y «no encontrada» (404) se enseñan tal cual; el resto, genérico.
export async function errorDelProxy(response: Response) {
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if ((response.status === 422 || response.status === 404) && body.error) return { status: response.status, error: body.error };
  console.error(JSON.stringify({ evento: "facturas.proxy_error", status: response.status, error: body.error ?? null }));
  return { status: 502, error: "El servidor de facturas no responde ahora. Prueba de nuevo en unos minutos." };
}

export const sinCache = { "Cache-Control": "no-store, private" };

// La vista devuelve a veces la misma factura en varias filas (p. ej. una con pedido y otra sin él): una fila por
// factura, rellenando cada dato con el primero que no esté vacío. Se mantiene el orden del proxy (más recientes antes).
export function unaPorFactura(facturas: Factura[]) {
  const vacio = (value: unknown) => value === null || value === undefined || String(value).trim() === "";
  const porNumero = new Map<string, Factura>();
  for (const factura of facturas) {
    const previa = porNumero.get(factura.num_factura);
    if (!previa) { porNumero.set(factura.num_factura, { ...factura }); continue; }
    for (const key of Object.keys(factura) as (keyof Factura)[]) if (vacio(previa[key]) && !vacio(factura[key])) (previa as Record<string, unknown>)[key] = factura[key];
  }
  return [...porNumero.values()];
}
