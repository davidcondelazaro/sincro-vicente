import { facturasUsuario, sinCache } from "@/lib/facturas";
import { workerClient } from "@/lib/mhd-importer/jobs";
import { accionRecogida, type AccionRecogida } from "@/lib/recogidas";

export const dynamic = "force-dynamic";

const ACCIONES: AccionRecogida[] = ["llegado", "recogido"];

// Botones de utils › Recogidas (src/lib/recogidas.ts): «Ha llegado a la tienda» y «Recogido por el cliente».
export async function POST(request: Request) {
  const usuario = await facturasUsuario();
  if (!usuario) return Response.json({ error: "Necesitas iniciar sesión." }, { status: 401, headers: sinCache });
  const body = (await request.json().catch(() => null)) as { id?: unknown; accion?: unknown } | null;
  const id = typeof body?.id === "string" && /^gid:\/\/shopify\/Order\/\d+$/.test(body.id) ? body.id : null;
  const accion = ACCIONES.find((item) => item === body?.accion) ?? null;
  if (!id || !accion) return Response.json({ error: "Petición no válida." }, { status: 422, headers: sinCache });
  try {
    const resultado = await accionRecogida(workerClient(process.env), id, accion, usuario);
    console.info(JSON.stringify({ evento: `recogidas.${accion}`, quien: usuario.email, tipo: usuario.tipo, id, ...resultado }));
    if (!resultado.ok) return Response.json({ error: resultado.error }, { status: resultado.status, headers: sinCache });
    return Response.json(resultado, { headers: sinCache });
  } catch (caught) {
    const mensaje = caught instanceof Error ? caught.message : String(caught);
    console.error(JSON.stringify({ evento: `recogidas.${accion}_error`, quien: usuario.email, id, error: mensaje }));
    return Response.json({ error: `Shopify no lo ha aceptado: ${mensaje}` }, { status: 502, headers: sinCache });
  }
}
