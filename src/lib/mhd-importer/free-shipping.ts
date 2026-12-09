// Portes gratis (David, 2026-12-09): la etiqueta «PortesGratis», puesta a mano en Shopify, deja a 0 los portes a
// península; el resto de portes y servicios sigue llegando de MHD. Sin porte a península en MHD (null: no se envía)
// se deja como está. La aplican la sincronización de opciones de entrega (que busca en cada vuelta los productos con la etiqueta) y el importador; el pago, el carrito y Google Merchant leen el
// metacampo, así que no saben nada de la etiqueta.
export const FREE_SHIPPING_TAG = "PortesGratis";
const FREE_SHIPPING_KEYS = ["gastos_envio_peninsula_particulares"];

// Pura. Las opciones de MHD con los portes gratis aplicados.
export function withFreeShipping(options: Record<string, unknown>): Record<string, unknown> {
  const result = { ...options };
  for (const key of FREE_SHIPPING_KEYS) if (result[key] !== null && result[key] !== undefined && result[key] !== "") result[key] = 0;
  return result;
}
