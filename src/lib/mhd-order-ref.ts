// Número del pedido en MHD, en el pedido de Shopify (docs/PEDIDOS_MHD_FASE_1.md › Número de MHD en Shopify):
// - mhd.pedido_enlace («MHD · Pedido», tipo enlace, filtrable, desde el 2026-12-04): se ve el número que conoce la
//   gente, W261201064220 (id_transaccion), y abre la ficha en el panel de MHD, con el id interno (64220; pide usuario de
//   MHD). Se busca por él con metafields.mhd.pedido_enlace:"W…" (helpdesk, admin de Shopify). Sustituye a mhd.pedido
//   (texto) y mhd.pedido_url (URL), del 1 al 4-12-2026, ya borrados.
// Los escribe refreshMhdStatuses en cada lectura de estados, solo si cambian respecto a lo último escrito
// (mhd_status_payload.pedido_en_shopify), así que los pedidos ya exportados se rellenan solos en las primeras pasadas.
// Los lee el helpdesk de Aligeria (panel del pedido, búsqueda por número W).

export const MHD_PANEL_PEDIDO = "https://www.mihogardigital.es/panel/#/pedidos/";

export type OrderRefInShopify = { id: number; numero: string | null };

export function mhdOrderUrl(mhdOrderId: number) {
  return `${MHD_PANEL_PEDIDO}${mhdOrderId}`;
}

// Lo que tiene que haber en Shopify para un pedido exportado; null si no hay id de MHD
export function orderRef(mhdOrderId: number | null | undefined, transactionId: string | null | undefined): OrderRefInShopify | null {
  if (!Number.isInteger(mhdOrderId) || (mhdOrderId as number) <= 0) return null;
  return { id: mhdOrderId as number, numero: transactionId?.trim() || null };
}

export function sameOrderRef(a: unknown, b: OrderRefInShopify | null) {
  const previous = a as Partial<OrderRefInShopify> | null | undefined;
  return Boolean(previous && b && previous.id === b.id && (previous.numero ?? null) === b.numero);
}

// Entrada de metafieldsSet. Sin número W (no ha pasado nunca: MHD lo da al crear el pedido), el texto es el id interno.
export function orderRefMetafields(shopifyOrderId: string, ref: OrderRefInShopify) {
  return [{ ownerId: shopifyOrderId, namespace: "mhd", key: "pedido_enlace", type: "link", value: JSON.stringify({ text: ref.numero ?? `MHD ${ref.id}`, url: mhdOrderUrl(ref.id) }) }];
}
