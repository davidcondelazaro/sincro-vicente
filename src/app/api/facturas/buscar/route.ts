import { CAMPOS, errorDelProxy, facturasUsuario, llamarProxy, sinCache, unaPorFactura, esAnticipo, type Campo, type Factura } from "@/lib/facturas";

export const dynamic = "force-dynamic";

// Búsqueda de facturas (src/lib/facturas.ts). La validación fina la hace el proxy; aquí solo lo básico.
export async function POST(request: Request) {
  const usuario = await facturasUsuario();
  if (!usuario) return Response.json({ error: "Necesitas iniciar sesión." }, { status: 401, headers: sinCache });
  const body = (await request.json().catch(() => null)) as { campo?: unknown; valor?: unknown; anticipos?: unknown } | null;
  const anticipos = body?.anticipos === true; // casilla «Mostrar anticipos»
  const campo = typeof body?.campo === "string" && (CAMPOS as readonly string[]).includes(body.campo) ? (body.campo as Campo) : null;
  const valor = typeof body?.valor === "string" ? body.valor.trim() : "";
  if (!campo) return Response.json({ error: "Elige por qué buscar." }, { status: 422, headers: sinCache });
  if (!valor || valor.length > 80) return Response.json({ error: "Escribe qué buscar." }, { status: 422, headers: sinCache });
  try {
    const response = await llamarProxy({ action: "buscar", campo, valor });
    if (!response.ok) { const fallo = await errorDelProxy(response); return Response.json({ error: fallo.error }, { status: fallo.status, headers: sinCache }); }
    const raw = (await response.json()) as { count: number; hayMas: boolean; facturas: Factura[] };
    const facturas = unaPorFactura((raw.facturas ?? []).filter((factura) => anticipos || !esAnticipo(factura.num_factura)));
    const data = { count: facturas.length, hayMas: raw.hayMas, facturas };
    // Registro (logs de Vercel): quién, por qué campo y cuántas salieron; no el dato buscado.
    console.info(JSON.stringify({ evento: "facturas.buscar", quien: usuario.email, tipo: usuario.tipo, campo, anticipos, resultados: data.count, hayMas: data.hayMas }));
    return Response.json(data, { headers: sinCache });
  } catch (caught) {
    console.error(JSON.stringify({ evento: "facturas.buscar_error", error: caught instanceof Error ? caught.message : String(caught) }));
    return Response.json({ error: "El servidor de facturas no responde ahora. Prueba de nuevo en unos minutos." }, { status: 502, headers: sinCache });
  }
}
