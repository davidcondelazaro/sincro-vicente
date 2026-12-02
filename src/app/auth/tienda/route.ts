import { NextResponse } from "next/server";
import { checkTiendaPassword, createTiendaSession, TIENDA_COOKIE, tiendaCookieOptions } from "@/lib/acceso-tienda";

export const dynamic = "force-dynamic";

// Entrada de la cuenta de tiendas (src/lib/acceso-tienda.ts). La llama /login cuando Supabase no reconoce el usuario.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const ok = await checkTiendaPassword(email, password).catch(() => false);
  if (!ok) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    return NextResponse.json({ error: "Email o contraseña incorrectos." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  console.info(JSON.stringify({ evento: "tienda.entrada", quien: email.trim().toLowerCase() }));
  const response = NextResponse.json({ ok: true, next: "/facturas" }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(TIENDA_COOKIE, createTiendaSession(), tiendaCookieOptions);
  return response;
}
