// Precio de compra en Shopify (David, 2026-12-02): el `triple_neto` del listado de productos de MHD, sin IVA, va como
// coste por artículo de la variante (inventoryItem.cost). Lo usan las altas (shopify-draft.ts) y la sincronización de
// precio y stock (price-stock-sync.ts). Sin triple neto (nulo, 0 o negativo) no hay coste: no se envía nada, nunca un 0.
export function purchaseCost(tripleNeto: number | string | null | undefined): number | null {
  const value = Number(tripleNeto);
  if (tripleNeto === null || tripleNeto === undefined || tripleNeto === "" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100) / 100;
}
