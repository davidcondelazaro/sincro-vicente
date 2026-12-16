// Estado de un pedido de recogida en tienda para utils › Recogidas (src/lib/recogidas.ts). Sin dependencias, para las
// pruebas (tests/recogidas.test.mjs).
// - preparacion: enviado a MHD (o aún no) y sin salir del almacén.
// - enviado: MHD lo da por enviado o ya hay seguimiento.
// - en_tienda: «Listo para recoger» en Shopify (lo marca la tarea de entregas al llegar, o alguien a mano).
// - recogido («Entregado» en pantalla): el cliente se lo ha llevado (pedido de preparación cerrado con un envío hecho).
// - cancelado: no sale en la pantalla.

export type EstadoRecogida = "preparacion" | "enviado" | "en_tienda" | "recogido" | "cancelado";

export const ETIQUETA_ESTADO: Record<EstadoRecogida, string> = {
  preparacion: "En preparación",
  enviado: "Enviado",
  en_tienda: "En tienda",
  recogido: "Entregado", // al cliente; mismo nombre que el botón (David, 16-12-2026)
  cancelado: "Cancelado",
};

export function estadoRecogida(input: {
  cancelado: boolean;
  recogidas: { status: string }[]; // pedidos de preparación PICK_UP de Shopify
  envioHecho: boolean; // hay algún envío (fulfillment) SUCCESS en Shopify
  enviadoMhd: boolean;
  conSeguimiento: boolean;
}): EstadoRecogida {
  if (input.cancelado || !input.recogidas.length) return "cancelado";
  const pendientes = input.recogidas.filter((item) => item.status === "OPEN" || item.status === "IN_PROGRESS");
  if (!pendientes.length) return input.envioHecho ? "recogido" : "cancelado";
  if (pendientes.some((item) => item.status === "IN_PROGRESS")) return "en_tienda";
  return input.enviadoMhd || input.conSeguimiento ? "enviado" : "preparacion";
}

// Los cancelados no salen; los recogidos solo si se eligen en el filtro de estado (David, 16-12-2026).
export function seMuestra(estado: EstadoRecogida) {
  return estado !== "cancelado";
}

// Filtro de estado de la pantalla: por defecto, lo pendiente.
export type FiltroEstado = "pendientes" | "todos" | Exclude<EstadoRecogida, "cancelado">;
export function pasaFiltro(estado: EstadoRecogida, filtro: FiltroEstado) {
  if (filtro === "todos") return true;
  if (filtro === "pendientes") return estado !== "recogido";
  return estado === filtro;
}
