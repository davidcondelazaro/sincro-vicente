import type { SupabaseClient } from "@supabase/supabase-js";
import { enviadoEnMhd } from "@/lib/mhd-order-auto-rules";
import { enviadoDesde } from "@/lib/mhd-order-tracking";
import { marcarListoParaRecoger } from "@/lib/mhd-order-delivery";
import { logOrderEvent } from "@/lib/mhd-order-events";
import { shopify } from "@/lib/mhd-order-fulfill";
import { estadoRecogida, seMuestra, type EstadoRecogida } from "@/lib/recogidas-estado";

// utils › Recogidas (David, 16-12-2026): pedidos de Shopify para recoger en tienda, para las tiendas y el equipo.
// Shopify se lee en el momento (estado, cliente, artículos, tienda); de la base salen el número, el seguimiento y las
// facturas de MHD (mhd_order_exports, que rellena la lectura de estados). La tienda puede marcar «Ha llegado a la
// tienda» y «Recogido por el cliente» (accionRecogida). Ver docs/PEDIDOS_MHD_FASE_1.md › Recogidas en utils.

export type Recogida = {
  id: string; pedido: string; fecha: string; estado: EstadoRecogida; recogidoAt: string | null;
  listoAt: string | null; // desde cuándo está «Listo para recoger» (En tienda)
  tienda: string | null;
  cliente: { nombre: string | null; telefono: string | null; email: string | null };
  articulos: { titulo: string; cantidad: number; foto: string | null; url: string | null }[]; // url: ficha en la web (solo si está publicada)
  enviadoAt: string | null; // cuándo lo envió MHD (su estado «Enviado»)
  mhd: string | null; // número W… (o el id interno si aún no hay W)
  facturas: { nombre: string; url: string }[];
  seguimiento: { transportista: string | null; numero: string; url: string | null }[];
};

type FoShopify = { id: string; status: string; updatedAt?: string; deliveryMethod: { methodType: string } | null; destination: { location: { id: string; name: string } | null } | null; assignedLocation: { location: { id: string; name: string } | null } | null };
type PedidoShopify = {
  id: string; name: string; createdAt: string; cancelledAt: string | null; email: string | null; phone: string | null;
  billingAddress: { name: string | null; phone: string | null } | null;
  customer: { displayName: string | null } | null;
  lineItems: { nodes: { title: string; quantity: number; image: { url: string } | null; product: { onlineStoreUrl: string | null } | null }[] };
  fulfillmentOrders: { nodes: FoShopify[] };
  fulfillments: { status: string; createdAt: string }[];
};
type Seguimiento = { tracking_number?: string | null; carrier_url?: string | null; carrier_name?: string | null };
type FilaMhd = {
  shopify_order_id: string;
  export: { status: string; mhd_order_id: number | null; mhd_transaction_id: string | null; mhd_status: string | null; mhd_status_updated_at: string | null; arr_estados: { estado?: string | null; fecha?: number | string | null }[] | null; seguimiento: Seguimiento[] | null; facturas: { url_factura: string; nombre_factura: string | null }[] | null; id_estado: number | null; estado: string | null } | null;
};

const esRecogida = (item: { deliveryMethod: { methodType: string } | null }) => item.deliveryMethod?.methodType === "PICK_UP";
const esWeb = (url: string | null | undefined) => Boolean(url && /^https:\/\//i.test(url.trim()));

const PEDIDOS = `query Recogidas { orders(first: 100, sortKey: CREATED_AT, reverse: true, query: "delivery_method:pick-up") { nodes {
  id name createdAt cancelledAt email phone billingAddress { name phone } customer { displayName }
  lineItems(first: 30) { nodes { title quantity image { url(transform: { maxWidth: 160, maxHeight: 160 }) } product { onlineStoreUrl } } }
  fulfillmentOrders(first: 10) { nodes { id status updatedAt deliveryMethod { methodType } destination { location { id name } } assignedLocation { location { id name } } } }
  fulfillments(first: 10) { status createdAt }
} } }`;

export async function listarRecogidas(db: SupabaseClient): Promise<Recogida[]> {
  const data = await shopify<{ orders: { nodes: PedidoShopify[] } }>(PEDIDOS, {});
  const pedidos = data.orders.nodes;
  const ids = pedidos.map((pedido) => pedido.id);
  const { data: filas, error } = ids.length
    ? await db.from("shopify_mhd_orders")
      .select("shopify_order_id,export:mhd_order_exports(status,mhd_order_id,mhd_transaction_id,mhd_status,mhd_status_updated_at,arr_estados:mhd_status_payload->arr_estados,seguimiento:mhd_status_payload->seguimiento,facturas:mhd_status_payload->facturas,id_estado:mhd_status_payload->id_estado_cliente,estado:mhd_status_payload->estado_cliente)")
      .in("shopify_order_id", ids)
    : { data: [], error: null };
  if (error) throw new Error(`No se pudieron leer los pedidos de MHD: ${error.message}`);
  const porPedido = new Map<string, NonNullable<FilaMhd["export"]>>();
  for (const fila of (filas ?? []) as unknown as FilaMhd[]) {
    const exportado = Array.isArray(fila.export) ? fila.export[0] : fila.export;
    if (exportado?.status === "exported" || (exportado && !porPedido.has(fila.shopify_order_id))) porPedido.set(fila.shopify_order_id, exportado);
  }

  return pedidos.flatMap((pedido) => {
    const recogidas = pedido.fulfillmentOrders.nodes.filter(esRecogida);
    const mhd = porPedido.get(pedido.id) ?? null;
    const seguimiento = (mhd?.seguimiento ?? []).filter((item) => item.tracking_number?.trim());
    const hechos = pedido.fulfillments.filter((item) => item.status === "SUCCESS").map((item) => item.createdAt).sort();
    const estado = estadoRecogida({
      cancelado: Boolean(pedido.cancelledAt), recogidas, envioHecho: hechos.length > 0,
      enviadoMhd: mhd?.status === "exported" && enviadoEnMhd(mhd.id_estado, mhd.estado ?? mhd.mhd_status), conSeguimiento: seguimiento.length > 0,
    });
    const recogidoAt = estado === "recogido" ? hechos.at(-1) ?? null : null;
    if (!seMuestra(estado)) return [];
    const exportado = mhd?.status === "exported" ? mhd : null;
    return [{
      // Shopify no guarda cuándo se marcó «Listo para recoger»: es la última modificación del pedido de preparación, que
      // después no cambia hasta que se recoge (coincide con los apuntes de mhd_sync_events, 17-12-2026)
      listoAt: estado === "en_tienda" ? recogidas.find((item) => item.status === "IN_PROGRESS")?.updatedAt ?? null : null,
      id: pedido.id, pedido: pedido.name, fecha: pedido.createdAt, estado, recogidoAt,
      tienda: recogidas.find((item) => item.destination?.location)?.destination?.location?.name ?? null,
      cliente: {
        nombre: pedido.billingAddress?.name?.trim() || pedido.customer?.displayName?.trim() || null,
        telefono: pedido.billingAddress?.phone?.trim() || pedido.phone?.trim() || null,
        email: pedido.email?.trim() || null,
      },
      articulos: pedido.lineItems.nodes.filter((item) => item.quantity > 0).map((item) => ({ titulo: item.title, cantidad: item.quantity, foto: item.image?.url ?? null, url: esWeb(item.product?.onlineStoreUrl) ? item.product!.onlineStoreUrl! : null })),
      enviadoAt: exportado && estado !== "preparacion" ? enviadoDesde({ mhd_status_payload: { arr_estados: exportado.arr_estados ?? [] }, mhd_status_updated_at: exportado.mhd_status_updated_at }) : null,
      mhd: exportado ? exportado.mhd_transaction_id?.trim() || (exportado.mhd_order_id ? `MHD ${exportado.mhd_order_id}` : null) : null,
      facturas: (exportado?.facturas ?? []).filter((item) => esWeb(item.url_factura)).map((item, indice) => ({ nombre: item.nombre_factura?.trim() || `Factura ${indice + 1}`, url: item.url_factura.trim() })),
      seguimiento: seguimiento.map((item) => ({ transportista: item.carrier_name?.trim() || null, numero: item.tracking_number!.trim(), url: esWeb(item.carrier_url) ? item.carrier_url!.trim() : null })),
    }];
  });
}

export type AccionRecogida = "llegado" | "recogido";
export type ResultadoAccion = { ok: true; pedido: string; yaEstaba: boolean } | { ok: false; status: number; error: string };

// Botones de la tienda (David, 16-12-2026). Pulsarlos dos veces no hace nada la segunda.
// - «Ha llegado a la tienda» (llegado): pasa el pedido a la tienda que eligió el cliente, con sus unidades, y lo marca
//   «Listo para recoger»; Shopify manda el aviso al cliente. Lo mismo que hace la tarea de entregas.
// - «Recogido por el cliente» (recogido): si aún no estaba listo, primero lo anterior (con su aviso, también: David,
//   16-12-2026); luego cierra la recogida en Shopify, sin más correos.
export async function accionRecogida(db: SupabaseClient, pedidoId: string, accion: AccionRecogida, quien: { email: string; tipo: string }): Promise<ResultadoAccion> {
  const data = await shopify<{ order: { name: string; cancelledAt: string | null; fulfillmentOrders: { nodes: FoShopify[] } } | null }>(
    `query Pedido($id: ID!) { order(id: $id) { name cancelledAt fulfillmentOrders(first: 10) { nodes { id status deliveryMethod { methodType } destination { location { id name } } assignedLocation { location { id name } } } } } }`,
    { id: pedidoId },
  );
  const pedido = data.order;
  if (!pedido) return { ok: false, status: 404, error: "El pedido ya no existe en Shopify." };
  if (pedido.cancelledAt) return { ok: false, status: 409, error: `${pedido.name} está cancelado.` };
  const recogidas = pedido.fulfillmentOrders.nodes.filter(esRecogida);
  if (!recogidas.length) return { ok: false, status: 422, error: `${pedido.name} no es de recogida en tienda.` };
  const abiertos = recogidas.filter((item) => item.status === "OPEN");
  const enTienda = recogidas.filter((item) => item.status === "IN_PROGRESS").map((item) => item.id);
  const tienda = recogidas.find((item) => item.destination?.location)?.destination?.location?.name ?? "—";

  let listos: string[] = [];
  if (abiertos.length) {
    const mover = abiertos.flatMap((item) => {
      const destino = item.destination?.location;
      const origen = item.assignedLocation?.location?.id;
      return destino && origen && origen !== destino.id ? [{ id: item.id, origen, destino: destino.id, tienda: destino.name }] : [];
    });
    listos = await marcarListoParaRecoger(abiertos.map((item) => item.id), mover);
    await logOrderEvent(db, "listo_recoger", { pedido: pedido.name, tienda, quien: quien.email, tipo: quien.tipo, fuente: "tienda" }, pedido.name);
  }
  if (accion === "llegado") return { ok: true, pedido: pedido.name, yaEstaba: !abiertos.length };

  const cerrar = [...enTienda, ...listos];
  if (!cerrar.length) return { ok: true, pedido: pedido.name, yaEstaba: true };
  const resultado = await shopify<{ fulfillmentCreate: { userErrors: { message: string }[] } }>(
    `mutation Recogido($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id status } userErrors { field message } } }`,
    { fulfillment: { lineItemsByFulfillmentOrder: cerrar.map((fulfillmentOrderId) => ({ fulfillmentOrderId })), notifyCustomer: false } },
  );
  const errores = resultado.fulfillmentCreate.userErrors;
  if (errores.length) throw new Error(errores.map((item) => item.message).join(" "));
  await db.from("shopify_mhd_orders").update({ fulfillment_status: "FULFILLED", updated_at: new Date().toISOString() }).eq("shopify_order_id", pedidoId);
  await logOrderEvent(db, "recogido", { pedido: pedido.name, tienda, quien: quien.email, tipo: quien.tipo }, pedido.name);
  return { ok: true, pedido: pedido.name, yaEstaba: false };
}
