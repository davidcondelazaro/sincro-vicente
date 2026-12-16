import { facturasUsuario, sinCache } from "@/lib/facturas";
import { workerClient } from "@/lib/mhd-importer/jobs";
import { listarRecogidas } from "@/lib/recogidas";

export const dynamic = "force-dynamic";

// utils › Recogidas (src/lib/recogidas.ts): lista de pedidos para recoger en tienda. Equipo y cuenta de tiendas.
export async function GET() {
  const usuario = await facturasUsuario();
  if (!usuario) return Response.json({ error: "Necesitas iniciar sesión." }, { status: 401, headers: sinCache });
  try {
    const recogidas = await listarRecogidas(workerClient(process.env));
    return Response.json({ recogidas }, { headers: sinCache });
  } catch (caught) {
    console.error(JSON.stringify({ evento: "recogidas.lista_error", error: caught instanceof Error ? caught.message : String(caught) }));
    return Response.json({ error: "No se pudieron leer los pedidos ahora. Prueba de nuevo en unos minutos." }, { status: 502, headers: sinCache });
  }
}
