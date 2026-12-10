// Freno de margen (David, 2026-12-10: «no podemos vender por debajo de coste»; docs/SINCRONIZACIONES_MHD.md › Freno de
// margen). Margen = (PVP sin IVA − coste) / PVP sin IVA. El PVP de MHD lleva IVA; el coste es el triple neto, sin IVA
// (comprobado el 10-12: el PVP es ×1,69 el triple neto en lo que va al 21 % y ×1,52 en lo que va al 10 %, el mismo
// margen una vez quitado cada IVA). Funciones puras: las usan la sincronización de precio y stock y el importador.
export const MARGIN_DEFAULTS = { minPct: 1, draftMax: 200 };

export function marginPct(price: number | string | null | undefined, cost: number | string | null | undefined, iva: number | string | null | undefined = 21): number | null {
  const p = Number(price), c = Number(cost), v = iva === null || iva === undefined || iva === "" ? 21 : Number(iva);
  if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(c) || c <= 0 || !Number.isFinite(v)) return null;
  const net = p / (1 + v / 100);
  return Math.round(10_000 * (net - c) / net) / 100;
}

// Hay margen si llega al mínimo. Sin precio o sin coste no se puede saber: no hay margen.
export function hasMargin(price: number | string | null | undefined, cost: number | string | null | undefined, iva: number | string | null | undefined, minPct: number) {
  const margin = marginPct(price, cost, iva);
  return margin !== null && margin >= minPct;
}

export type Approval = { price: number | string; cost: number | string | null };
// «Publicar igualmente» vale para ese PVP y ese coste exactos.
export function isApproved(approval: Approval | null | undefined, price: number | string | null | undefined, cost: number | string | null | undefined) {
  if (!approval) return false;
  const sameCost = approval.cost === null || approval.cost === undefined ? cost === null || cost === undefined : Number(approval.cost) === Number(cost);
  return Number(approval.price) === Number(price) && sameCost;
}

export type PriceDecision =
  | { send: "nuevo" }                                     // se publica el precio de MHD
  | { send: "anterior"; reason: "sin-margen" | "sin-coste" }; // se queda el que había (si lo hay) y se avisa

// Qué precio se publica cuando MHD cambia el PVP o el coste. `price`/`cost`: lo que trae MHD (cost null = sin triple
// neto); `sentPrice`: lo publicado. Un precio que no cambia no se retiene nunca (si con el coste nuevo no hay margen, el
// producto pasa a borrador, que lo decide el paso siguiente con lo publicado).
export function decidePrice(item: { price: number; cost: number | null; sentPrice: number | null; iva: number | null }, minPct: number, approval?: Approval | null): PriceDecision {
  if (item.sentPrice !== null && Number(item.sentPrice) === Number(item.price)) return { send: "nuevo" };
  if (item.cost === null) return item.sentPrice === null ? { send: "nuevo" } : { send: "anterior", reason: "sin-coste" };
  if (hasMargin(item.price, item.cost, item.iva, minPct) || isApproved(approval, item.price, item.cost)) return { send: "nuevo" };
  return { send: "anterior", reason: "sin-margen" };
}

// Con lo publicado (precio y coste): un activo sin margen pasa a borrador; un borrador puesto por el freno que ya tiene
// margen (o está aprobado) vuelve a activo. Lo demás no se toca.
export function draftAction(row: { status: string; marginPct: number | null; approved: boolean; draftedByBrake: boolean }, minPct: number): "borrador" | "activar" | null {
  const ok = row.approved || (row.marginPct !== null && row.marginPct >= minPct);
  if (row.status === "ACTIVE" && !ok) return "borrador";
  if (row.status === "DRAFT" && row.draftedByBrake && ok) return "activar";
  return null;
}
