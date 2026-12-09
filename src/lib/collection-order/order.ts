// Ordenación de productos en las colecciones (David, 2026-12-09; docs/ORDENACION_COLECCIONES.md). Todo puro: se prueba
// en tests/collection-order.test.mjs.
//
// Criterio, de arriba abajo: SuperOferta, Oferta, proveedor Jofer (código 5 de MHD), todo lo demás y, al final, los
// agotados que no se pueden comprar. Dentro de cada grupo se mantiene el orden que ya tienen entre sí: la novedad no
// cuenta. El grupo se calcula en cada pasada a partir de las etiquetas, el proveedor y el stock (el metacampo
// custom.prioridad dejó de usarse el 2026-12-09).

export const GROUPS = { superOferta: 1, oferta: 2, jofer: 3, resto: 4, agotado: 5 } as const;
export const GROUP_NAMES: Record<number, string> = { 1: "SuperOferta", 2: "Oferta", 3: "Jofer", 4: "Resto", 5: "Agotado" };
export const JOFER_SUPPLIER_CODE = 5;

export type ProductFacts = {
  status: string;                                   // ACTIVE, DRAFT, ARCHIVED
  tags: string[];
  supplierCode: number | null;                      // custom.proveedor_codigo
  variants: { inventoryPolicy: string; inventoryQuantity: number | null; tracked: boolean }[];
};

// Se puede comprar si alguna variante tiene stock, no controla stock o admite venta sin existencias.
export function purchasable(product: ProductFacts) {
  if (product.status !== "ACTIVE") return false;
  return product.variants.some((variant) => !variant.tracked || variant.inventoryPolicy === "CONTINUE" || (variant.inventoryQuantity ?? 0) > 0);
}

export function productGroup(product: ProductFacts): number {
  if (!purchasable(product)) return GROUPS.agotado;
  if (product.tags.includes("SuperOferta")) return GROUPS.superOferta;
  if (product.tags.includes("Oferta")) return GROUPS.oferta;
  if (product.supplierCode === JOFER_SUPPLIER_CODE) return GROUPS.jofer;
  return GROUPS.resto;
}

// Orden deseado: por grupo, conservando el orden actual dentro de cada grupo. Lo que no tenga grupo conocido (un
// producto que entró después de leer los productos) va con «todo lo demás».
export function targetOrder(current: string[], groupOf: (id: string) => number | undefined) {
  return current.map((id, index) => ({ id, index, group: groupOf(id) ?? GROUPS.resto }))
    .sort((a, b) => a.group - b.group || a.index - b.index).map((item) => item.id);
}

// Índices de la subsecuencia creciente más larga (los productos que ya están bien colocados entre sí y no se mueven).
function longestIncreasing(values: number[]) {
  const tails: number[] = []; const tailIndex: number[] = []; const previous = new Array<number>(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    let low = 0; let high = tails.length;
    while (low < high) { const mid = (low + high) >> 1; if (tails[mid] < values[i]) low = mid + 1; else high = mid; }
    tails[low] = values[i]; tailIndex[low] = i; previous[i] = low > 0 ? tailIndex[low - 1] : -1;
  }
  const keep = new Set<number>();
  for (let i = tailIndex[tails.length - 1] ?? -1; i >= 0; i = previous[i]) keep.add(i);
  return keep;
}

// Por encima de tantos movimientos se reordena la colección entera (cada producto a su posición, de arriba abajo), que
// es igual de válido y no obliga a simular miles de movimientos sobre una lista de miles.
export const FULL_REORDER_FROM = 3000;

// Movimientos mínimos para pasar de `current` a `target` (mismos ids). Shopify los aplica en orden: saca el producto y
// lo mete en `newPosition` (base 0). Solo se mueve lo que no está en la subsecuencia ya bien ordenada entre sí; cada
// uno se coloca justo detrás del que le precede en el orden deseado, calculando la posición sobre la lista tal como va
// quedando (una posición absoluta del orden final no vale: los que aún no se han movido la desplazan).
export function planMoves(current: string[], target: string[]) {
  const targetIndex = new Map(target.map((id, index) => [id, index]));
  const keep = longestIncreasing(current.map((id) => targetIndex.get(id)!));
  const kept = new Set(current.filter((_, index) => keep.has(index)));
  const count = target.length - kept.size;
  if (count === 0) return [];
  if (count > FULL_REORDER_FROM) return target.map((id, index) => ({ id, newPosition: index }));
  const list = [...current];
  const moves: { id: string; newPosition: number }[] = [];
  target.forEach((id, index) => {
    if (kept.has(id)) return;
    list.splice(list.indexOf(id), 1);
    const newPosition = index === 0 ? 0 : list.indexOf(target[index - 1]) + 1;
    list.splice(newPosition, 0, id);
    moves.push({ id, newPosition });
  });
  return moves;
}

// Lo que hace Shopify con los movimientos (para las pruebas y para comprobar el plan antes de mandarlo).
export function applyMoves(current: string[], moves: { id: string; newPosition: number }[]) {
  const list = [...current];
  for (const move of moves) {
    const from = list.indexOf(move.id);
    if (from < 0) continue;
    list.splice(from, 1);
    list.splice(Math.min(move.newPosition, list.length), 0, move.id);
  }
  return list;
}

// Colecciones que no se ordenan: las que no están en orden manual (Novedades, por fecha) y las internas.
export function skipReason(collection: { title: string; sortOrder: string; productsCount: number }) {
  if (collection.productsCount === 0) return "vacía";
  if (collection.sortOrder !== "MANUAL") return `orden ${collection.sortOrder}, no manual`;
  if (/\(interna\)/i.test(collection.title)) return "interna";
  return null;
}
