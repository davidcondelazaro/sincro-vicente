import { redirect } from "next/navigation";
import { FacturasPage } from "@/components/facturas-page";
import { facturasUsuario } from "@/lib/facturas";

export const dynamic = "force-dynamic";

// utils › Facturas (src/lib/facturas.ts). El equipo la ve con su menú; la cuenta de tiendas, sola.
export default async function Page() {
  const usuario = await facturasUsuario();
  if (!usuario) redirect("/login?next=/facturas");
  return <FacturasPage modo={usuario.tipo} email={usuario.email} />;
}
