// Número del pedido en MHD, en el pedido de Shopify (docs/PEDIDOS_MHD_FASE_1.md › Número de MHD en Shopify):
// - mhd.pedido_enlace («MHD · Pedido», tipo enlace, desde el 2026-12-04): se ve el número que conoce la gente,
//   W261201064220 (id_transaccion), y abre la ficha en el panel de MHD, con el id interno (64220). Pide usuario de MHD.
// - mhd.pedido («MHD · Pedido (búsqueda)», texto, filtrable): el mismo número, para buscar y filtrar por él (el tipo
//   enlace no sirve para eso); lo usa la búsqueda del helpdesk.
// - mhd.pedido_url («MHD · Ver pedido», URL): el enlace de antes del 2026-12-04; se sigue escribiendo hasta que nadie lo
//   lea y se borre.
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

// Entradas de metafieldsSet. Sin número W, el enlace lleva el id interno y no se borra un número que ya hubiera.
export function orderRefMetafields(shopifyOrderId: string, ref: OrderRefInShopify) {
  return [
    ...(ref.numero ? [{ ownerId: shopifyOrderId, namespace: "mhd", key: "pedido", type: "single_line_text_field", value: ref.numero }] : []),
    { ownerId: shopifyOrderId, namespace: "mhd", key: "pedido_enlace", type: "link", value: JSON.stringify({ text: ref.numero ?? `MHD ${ref.id}`, url: mhdOrderUrl(ref.id) }) },
    { ownerId: shopifyOrderId, namespace: "mhd", key: "pedido_url", type: "url", value: mhdOrderUrl(ref.id) },
  ];
}
