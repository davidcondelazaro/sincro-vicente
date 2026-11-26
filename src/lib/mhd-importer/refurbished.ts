// Reacondicionados siempre en borrador (David, 2026-11-15): no se sabe qué grado tiene cada uno ni qué significa, y la
// garantía de 1 año no tiene un pacto válido. Hasta que MHD conteste y lo decida quien lleve lo legal, no se venden.
// La regla sale de la familia, no de una lista: cualquier familia, título de familia o subfamilia de MHD que contenga
// «reacondicionad» (hoy smartphones-reacondicionados y portatiles-reacondicionados). La subida los crea en DRAFT y no
// vuelve a poner en ACTIVE los que ya estaban; no toca nada más de la ficha.
// Ampliada 2026-11-26 (David): MHD mete reacondicionados en subfamilias normales (23 el 26-11, 19 activos: iPhone,
// iPad, MacBook, gráficas, memorias…) y solo lo dice el título («REACONDICIONADO», «REAC.»). Ahora cuenta cualquier
// nombre que se le pase: familia, subfamilia, título de MHD y título de la tienda. No se mira la descripción: la de
// Megasur trae «REACONDICIONADO: NO» y otras dicen «producto nuevo, no reacondicionado».
// Para quitarla cuando se puedan vender: REFURBISHED_ALWAYS_DRAFT = false (o borrar este módulo y su uso en
// shopify-draft.ts) y pasar a ACTIVE a mano los que estén en borrador.
export const REFURBISHED_ALWAYS_DRAFT = true;

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export function isRefurbished(...names: (string | null | undefined)[]) {
  return names.some((name) => !!name && /reacondicionad|refurbish|\breac\./.test(plain(name)));
}

export function keepRefurbishedInDraft(...names: (string | null | undefined)[]) {
  return REFURBISHED_ALWAYS_DRAFT && isRefurbished(...names);
}
