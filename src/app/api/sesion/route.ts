import { facturasUsuario, sinCache } from "@/lib/facturas";

export const dynamic = "force-dynamic";

// ¿Sigue viva la sesión? La llaman Facturas y Recogidas al volver a la pestaña (src/components/use-sesion-viva.ts).
// No renueva la sesión de tiendas (src/proxy.ts): mirar no es usar.
export async function GET() {
  const usuario = await facturasUsuario();
  if (!usuario) return Response.json({ ok: false }, { status: 401, headers: sinCache });
  return Response.json({ ok: true }, { headers: sinCache });
}
