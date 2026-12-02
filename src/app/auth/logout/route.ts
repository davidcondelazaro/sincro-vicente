import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { TIENDA_COOKIE } from "@/lib/acceso-tienda";

export async function POST(request: Request) {
  const supabase = await createClient();
  await supabase.auth.signOut();
  const response = NextResponse.redirect(new URL("/login", request.url), { status: 303 });
  response.cookies.delete(TIENDA_COOKIE); // la de la cuenta de tiendas (src/lib/acceso-tienda.ts)
  return response;
}
