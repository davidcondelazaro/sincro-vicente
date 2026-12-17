import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";
import { createTiendaSession, debeRenovar, readTiendaSession, TIENDA_COOKIE, TIENDA_PATHS, tiendaCookieOptions } from "@/lib/acceso-tienda";

// /api/shopify/portes: la llama Shopify en el pago (servicio de portes), sin sesión. El trabajador del importador lo
// llaman el vigilante de pg_cron y él mismo, sin sesión (solo procesa lo que ya está en la cola). La sincronización de
// precio y stock, la vuelta encadenada, las relaciones, los estados de la tienda y el resumen diario los llaman pg_cron y la base sin sesión, pero las rutas exigen
// la clave de las lecturas de MHD (x-mhd-import-token), igual que las tareas de pedidos (/api/mhd-orders/tarea) y Google Merchant (/api/merchant) , los avisos de pagos de Shopify (/api/pagos-shopify) , el Excel diario del catálogo (/api/catalogo-mhd-excel) y la ordenación de colecciones (/api/ordenacion/trabajar). /api/admin/v1/* es el contrato del helpdesk: sin sesión, pero
// cada ruta exige su secreto (Authorization: Bearer $HELPDESK_ADMIN_SECRET, src/lib/helpdesk-admin.ts).
// /auth/tienda: entrada de la cuenta de tiendas (src/lib/acceso-tienda.ts), que solo puede abrir lo de TIENDA_PATHS.
const publicPaths = new Set(["/login", "/set-password", "/auth/logout", "/auth/confirm", "/auth/tienda", "/api/shopify/portes", "/api/garantia3/tarea", "/api/importador-productos/trabajos/trabajador", "/api/sincronizaciones/precio-stock", "/api/sincronizaciones/vuelta", "/api/sincronizaciones/agotados", "/api/sincronizaciones/relaciones", "/api/sincronizaciones/estados-tienda", "/api/informes/diario", "/api/mhd-orders/tarea", "/api/merchant", "/api/pagos-shopify", "/api/catalogo-mhd-excel", "/api/ordenacion/trabajar"]);

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const { response, signedIn } = await updateSession(request);
  // Cuenta de tiendas (sin sesión de Supabase): solo Facturas; cualquier otra página la devuelve allí y otra API, 403.
  const tienda = signedIn ? null : readTiendaSession(request.cookies.get(TIENDA_COOKIE)?.value);
  if (tienda) {
    if (TIENDA_PATHS.has(pathname)) {
      // Renovación con el uso; la comprobación de sesión (/api/sesion) no cuenta como uso
      if (pathname !== "/api/sesion" && debeRenovar(tienda.exp)) response.cookies.set(TIENDA_COOKIE, createTiendaSession(), tiendaCookieOptions);
      return response;
    }
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Sin acceso." }, { status: 403, headers: { "Cache-Control": "no-store" } });
    return NextResponse.redirect(new URL("/facturas", request.url));
  }
  if (pathname.startsWith("/api/admin/v1/")) return NextResponse.next();
  if (publicPaths.has(pathname)) {
    if (signedIn && pathname === "/login") return NextResponse.redirect(new URL("/", request.url));
    return response;
  }
  if (signedIn) return response;
  // Sin sesión (o caducada), una API contesta 401 en JSON: con la redirección a /login, la pantalla recibía la página
  // de entrada y daba «error json» (David, 17-12-2026, Recogidas con la sesión de tiendas caducada a las 12 h).
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "La sesión ha caducado. Vuelve a entrar." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const url = new URL("/login", request.url);
  url.searchParams.set("next", pathname);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
