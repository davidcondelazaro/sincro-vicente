import { errorDelProxy, esAnticipo, facturasUsuario, llamarProxy, PATRON_FACTURA, sinCache } from "@/lib/facturas";

export const dynamic = "force-dynamic";

// PDF de una factura (src/lib/facturas.ts): se pide al proxy en este momento y se entrega como descarga, sin caché.
export async function GET(request: Request) {
  const usuario = await facturasUsuario();
  if (!usuario) return Response.json({ error: "Necesitas iniciar sesión." }, { status: 401, headers: sinCache });
  const factura = (new URL(request.url).searchParams.get("factura") ?? "").trim().toUpperCase();
  if (esAnticipo(factura)) return Response.json({ error: "Factura no encontrada." }, { status: 404, headers: sinCache });
  if (!PATRON_FACTURA.test(factura)) return Response.json({ error: "Número de factura no válido." }, { status: 422, headers: sinCache });
  try {
    const response = await llamarProxy({ action: "pdf", factura });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/pdf")) {
      const fallo = await errorDelProxy(response);
      return Response.json({ error: fallo.error }, { status: fallo.status, headers: sinCache });
    }
    const pdf = await response.arrayBuffer();
    console.info(JSON.stringify({ evento: "facturas.pdf", quien: usuario.email, tipo: usuario.tipo, factura, bytes: pdf.byteLength }));
    return new Response(pdf, { headers: { ...sinCache, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${factura}.pdf"`, "Content-Length": String(pdf.byteLength) } });
  } catch (caught) {
    console.error(JSON.stringify({ evento: "facturas.pdf_error", factura, error: caught instanceof Error ? caught.message : String(caught) }));
    return Response.json({ error: "El servidor de facturas no responde ahora. Prueba de nuevo en unos minutos." }, { status: 502, headers: sinCache });
  }
}
