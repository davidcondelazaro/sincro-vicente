import { redirect } from "next/navigation";
import { RecogidasPage } from "@/components/recogidas-page";
import { facturasUsuario } from "@/lib/facturas";

export const dynamic = "force-dynamic";

// utils › Recogidas (src/lib/recogidas.ts). El equipo la ve con su menú; la cuenta de tiendas, con Facturas.
export default async function Page() {
  const usuario = await facturasUsuario();
  if (!usuario) redirect("/login?next=/recogidas");
  return <RecogidasPage modo={usuario.tipo} email={usuario.email} />;
}
