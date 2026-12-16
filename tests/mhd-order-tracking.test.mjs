import assert from "node:assert/strict";
import test from "node:test";
import { seguimientoDeShopify, accionEnShopify, avisoCaducado, debeMirarEntrega, elegirLectura, enviadoDesde, estadoDeTexto, htmlALineas, LECTORES, lecturaCtt, lecturaSeur, lecturaOnTimeApi, madridAIso, numeroCtt, pedidoAVigilar } from "../src/lib/mhd-order-tracking.ts";

// Entregas y recogidas (docs/PEDIDOS_MHD_FASE_1.md › Entregas y recogidas). Páginas inventadas con la forma de las reales.

test("nunca se mira antes de 24 h del «Enviado» y a los 30 días se deja", () => {
  const regla = (horas) => debeMirarEntrega({ enviadoAt: "2026-11-18T10:00:00Z", ahora: new Date(Date.parse("2026-11-18T10:00:00Z") + horas * 3_600_000), horasEspera: 24, diasMaximo: 30 });
  assert.equal(regla(23.9), "esperar");
  assert.equal(regla(24), "mirar");
  assert.equal(regla(264), "mirar"); // EV99348: entregado el día 11
  assert.equal(regla(720), "mirar");
  assert.equal(regla(720.1), "caducado");
  assert.equal(debeMirarEntrega({ enviadoAt: null, ahora: new Date(), horasEspera: 24, diasMaximo: 10 }), "esperar");
});

test("la hora de Madrid pasa a UTC con el horario de invierno y de verano", () => {
  assert.equal(madridAIso(2026, 11, 19, 10, 41), "2026-11-19T09:41:00.000Z");
  assert.equal(madridAIso(2026, 7, 1, 10, 0), "2026-07-01T08:00:00.000Z");
});

test("el texto del transportista da el estado; «no entregado» y ausente son incidencia", () => {
  assert.equal(estadoDeTexto("Entregado"), "entregado");
  assert.equal(estadoDeTexto("Entregada"), "entregado");
  assert.equal(estadoDeTexto("No entregado - ausente"), "incidencia");
  assert.equal(estadoDeTexto("Devuelto al remitente"), "incidencia");
  assert.equal(estadoDeTexto("En reparto"), "en_reparto");
  assert.equal(estadoDeTexto("En tránsito"), "en_transito");
  assert.equal(estadoDeTexto("Envío creado"), "en_preparacion");
  assert.equal(estadoDeTexto("Otra cosa"), "desconocido");
});

test("el HTML queda en líneas, sin scripts y con las entidades decodificadas", () => {
  const lineas = htmlALineas("<html><script>var x=1;</script><style>p{}</style><p>Entregado&nbsp;en&nbsp;delegaci&oacute;n</p><div>Le&#243;n</div><br>  <span> </span></html>");
  assert.deepEqual(lineas, ["Entregado en delegación", "León"]);
});

test("TDN: la línea «estado - lugar - fecha hora»", () => {
  const lectura = LECTORES.TDN(["Seguimiento", "Entregado - 099 CIUDAD - 19/11/2026 10:41", "En reparto - 099 CIUDAD - 19/11/2026 08:02"]);
  assert.deepEqual(lectura, { estado: "entregado", texto: "Entregado", fecha: "2026-11-19T09:41:00.000Z", lugar: "099 CIUDAD" });
  assert.equal(LECTORES.TDN(["Página cambiada"]), null);
});

test("ON TIME: tras «Tracking», fecha, hora, estado y delegación", () => {
  const lectura = LECTORES.ONTIME(["Cabecera", "Tracking", "20 noviembre 2026", "11:43", "Entregada", "DELEGACIÓN X", "19 noviembre 2026"]);
  assert.deepEqual(lectura, { estado: "entregado", texto: "Entregada", fecha: "2026-11-20T10:43:00.000Z", lugar: "DELEGACIÓN X" });
  assert.equal(LECTORES.ONTIME(["Tracking", "sin fecha"]), null);
});

test("el «Enviado» sale del historial de MHD; si no está, del último cambio", () => {
  assert.equal(enviadoDesde({ mhd_status_payload: { arr_estados: [{ estado: "Procesado", fecha: 1763460000000 }, { estado: "Enviado", fecha: 1763546400000 }] }, mhd_status_updated_at: "2026-11-20T00:00:00Z" }), new Date(1763546400000).toISOString());
  assert.equal(enviadoDesde({ mhd_status_payload: { arr_estados: [] }, mhd_status_updated_at: "2026-11-20T00:00:00Z" }), "2026-11-20T00:00:00Z");
});

const orden = (extra) => ({ id: "fo1", status: "OPEN", deliveryMethod: { methodType: "PICK_UP" }, assignedLocation: { location: { id: "almacen" } }, destination: { location: { id: "tienda", name: "Tienda" } }, ...extra });
test("recogida asignada al almacén: se transfiere a la tienda elegida y se marca «Listo para recoger»", () => {
  const accion = accionEnShopify({ displayFulfillmentStatus: "UNFULFILLED", fulfillmentOrders: { nodes: [orden()] }, fulfillments: [] });
  assert.deepEqual(accion, { tipo: "listo_recoger", ids: ["fo1"], mover: [{ id: "fo1", origen: "almacen", destino: "tienda", tienda: "Tienda" }] });
});
test("recogida ya en la tienda: no se transfiere", () => {
  const accion = accionEnShopify({ displayFulfillmentStatus: "UNFULFILLED", fulfillmentOrders: { nodes: [orden({ assignedLocation: { location: { id: "tienda" } } })] }, fulfillments: [] });
  assert.deepEqual(accion.mover, []);
});
test("recogida ya preparada o recogida: no se toca", () => {
  const accion = accionEnShopify({ displayFulfillmentStatus: "FULFILLED", fulfillmentOrders: { nodes: [orden({ status: "CLOSED" })] }, fulfillments: [] });
  assert.equal(accion.tipo, "ya_hecho");
});

test("recogida ya marcada «Listo para recoger» (a mano o por el proceso): no se vuelve a marcar (EV99375)", () => {
  const accion = accionEnShopify({ displayFulfillmentStatus: "UNFULFILLED", fulfillmentOrders: { nodes: [orden({ status: "IN_PROGRESS", assignedLocation: { location: { id: "tienda" } } })] }, fulfillments: [] });
  assert.deepEqual(accion, { tipo: "ya_hecho", motivo: "ya está listo para recoger en Shopify" });
});

const envio = (eventos) => ({ id: "f1", status: "SUCCESS", events: { nodes: eventos.map((status) => ({ status })) } });
const domicilio = { id: "fo2", status: "CLOSED", deliveryMethod: { methodType: "SHIPPING" }, assignedLocation: null, destination: null };
test("a domicilio: evento «Entregado» en el envío; sin envío marcado se espera; si ya lo tiene, nada", () => {
  assert.deepEqual(accionEnShopify({ displayFulfillmentStatus: "FULFILLED", fulfillmentOrders: { nodes: [domicilio] }, fulfillments: [envio(["IN_TRANSIT"])] }), { tipo: "entregado", ids: ["f1"] });
  assert.equal(accionEnShopify({ displayFulfillmentStatus: "UNFULFILLED", fulfillmentOrders: { nodes: [{ ...domicilio, status: "OPEN" }] }, fulfillments: [] }).tipo, "esperar");
  assert.equal(accionEnShopify({ displayFulfillmentStatus: "FULFILLED", fulfillmentOrders: { nodes: [domicilio] }, fulfillments: [envio(["DELIVERED"])] }).tipo, "ya_hecho");
});

// Respuestas reales de la API de ON TIME del 26-11-2026 (EV99345, EV99352, EV99349)
test("API de ON TIME: el último evento, con la hora de Madrid", () => {
  const ev99345 = { events: [
    { date: "2026-11-18T11:08:45", statusCode: 0, statusName: "Documentado", tmsStatusCode: "ALTA" },
    { date: "2026-11-18T22:59:38", statusCode: 21, statusName: "Caducado punto proximity", tmsStatusCode: "CPCE" },
    { date: "2026-11-20T12:03:46", statusCode: 4, statusName: "Entregado", tmsStatusCode: "EAGE" },
    { date: "2026-11-20T08:08:26", statusCode: 2, statusName: "En Reparto", tmsStatusCode: "REPA" },
  ] };
  assert.deepEqual(lecturaOnTimeApi(ev99345), { estado: "entregado", texto: "Entregado", fecha: "2026-11-20T11:03:46.000Z", lugar: null });
  const ev99352 = { events: [
    { date: "2026-11-25T12:50:33", statusCode: 3, statusName: "Incidencia", tmsStatusCode: "INCI" },
    { date: "2026-11-26T11:42:25", statusCode: 2, statusName: "En Reparto", tmsStatusCode: "REPA" },
  ] };
  assert.equal(lecturaOnTimeApi(ev99352).estado, "en_reparto");
  assert.equal(lecturaOnTimeApi({ events: [{ date: "2026-11-26T20:59:35", statusCode: 21, statusName: "Caducado punto proximity", tmsStatusCode: "CPCE" }] }).estado, "en_transito");
  assert.equal(lecturaOnTimeApi({ events: [] }), null);
  assert.equal(lecturaOnTimeApi(null), null);
});

test("página y API: entregado si lo dice cualquiera; si no, manda la página", () => {
  const entregada = { estado: "entregado", texto: "Entregada movil", fecha: "2026-11-26T16:22:00.000Z", lugar: "Cim valles" };
  const reparto = { estado: "en_reparto", texto: "En Reparto", fecha: "2026-11-26T10:42:25.000Z", lugar: null };
  const incidencia = { estado: "incidencia", texto: "Incidencia", fecha: "2026-11-26T10:00:00.000Z", lugar: null };
  const transito = { estado: "en_transito", texto: "En transito", fecha: "2026-11-25T20:00:00.000Z", lugar: "Sevilla" };
  assert.deepEqual(elegirLectura(entregada, reparto), { lectura: entregada, fuente: "lectura" }); // EV99352
  assert.deepEqual(elegirLectura(reparto, { ...entregada, lugar: null }), { lectura: { ...entregada, lugar: null }, fuente: "api" });
  assert.deepEqual(elegirLectura(transito, incidencia), { lectura: transito, fuente: "lectura" });
  assert.deepEqual(elegirLectura(null, reparto), { lectura: reparto, fuente: "api" });
  assert.equal(elegirLectura(null, null), null);
});

// Respuesta real de CTT Express (wct.cttexpress.com/p_track_redis_v2.php) para EV99353, 27-11-2026
test("CTT Express: el último estado de su consulta directa, con el número largo del enlace", () => {
  const ev99353 = { data: { shipping_history: { events: [
    { code: "0000", description: "Pendiente de recepción en CTT Express", type: "STATUS", event_date: "2026-11-24T18:34:05.354+00:00" },
    { code: "2100", description: "Entregado", type: "STATUS", event_date: "2026-11-25T15:38:10.777+00:00" },
    { code: "1000", description: "Enviado", type: "STATUS", event_date: "2026-11-24T18:55:53.000+00:00" },
    { code: "1500", description: "En reparto", type: "STATUS", event_date: "2026-11-25T08:15:14.235+00:00" },
  ] }, destin_name: "BILBAO" }, error: null };
  assert.deepEqual(lecturaCtt(ev99353), { estado: "entregado", texto: "Entregado", fecha: "2026-11-25T15:38:10.777Z", lugar: "BILBAO" });
  assert.equal(lecturaCtt({ data: { shipping_history: { events: ev99353.data.shipping_history.events.slice(0, 1).concat(ev99353.data.shipping_history.events.slice(2)) } } }).estado, "en_reparto");
  assert.equal(lecturaCtt({ data: null, error: "x" }), null);
  assert.equal(numeroCtt("https://www.cttexpress.com/localizador-de-envios/?sc=0018340018348638172981"), "0018340018348638172981");
  assert.equal(numeroCtt("https://www.cttexpress.com/localizador-de-envios/"), null);
  assert.equal(numeroCtt("no es un enlace"), null);
});

// EV99375 (3-12-2026): recogida en Burgos entregada por ON TIME con MHD aún en «Procesado»
test("qué pedidos se miran: también con seguimiento aunque MHD no diga «Enviado»; en recogidas, sin espera", () => {
  assert.deepEqual(pedidoAVigilar({ enviadoEnMhd: false, estadoMhd: "Procesado", conSeguimiento: true, recogida: true }), { mirar: true, horasEspera: 0 });
  assert.deepEqual(pedidoAVigilar({ enviadoEnMhd: false, estadoMhd: "Procesado", conSeguimiento: true, recogida: false }), { mirar: true, horasEspera: 24 });
  assert.equal(pedidoAVigilar({ enviadoEnMhd: false, estadoMhd: "Procesado", conSeguimiento: false, recogida: true }).mirar, false);
  assert.equal(pedidoAVigilar({ enviadoEnMhd: true, estadoMhd: "Enviado", conSeguimiento: false, recogida: false }).mirar, true);
  assert.equal(pedidoAVigilar({ enviadoEnMhd: false, estadoMhd: "Cancelado", conSeguimiento: true, recogida: true }).mirar, false);
  const enviado = "2026-12-01T21:54:51Z"; // último cambio de MHD de EV99375
  assert.equal(debeMirarEntrega({ enviadoAt: enviado, ahora: new Date("2026-12-01T22:00:00Z"), horasEspera: 0, diasMaximo: 10 }), "mirar");
});

test("aviso al dejar de mirar: dice si MHD sigue en «Procesado», si falta preparar en Shopify y qué dice el transportista (EV99360, EV99361)", () => {
  const base = { dias: 10, estadoMhd: "Procesado", enviadoEnMhd: false, preparadoEnShopify: false };
  const entregado = avisoCaducado({ ...base, pedido: "EV99360", refMhd: "W261125063438", desde: "2026-11-26T07:11:51Z", transportista: "ON TIME Logistics", numero: "999958899784", enlace: "https://ontime/x", lectura: { estado: "entregado", texto: "Entregada", fecha: "2026-12-02T09:00:00Z" } });
  assert.deepEqual(entregado.lineas, [
    "El pedido EV99360 (MHD W261125063438) está entregado según ON TIME Logistics (2-12), pero no se ha podido marcar en Shopify porque no está preparado.",
    "MHD lo tiene en «Procesado» desde el 26-11 (no lo ha pasado a «Enviado»).",
    "Márcalo como preparado y entregado en Shopify.",
  ]);
  const sinLeer = avisoCaducado({ ...base, pedido: "EV99361", refMhd: "W261126063458", desde: "2026-11-27T10:29:49Z", transportista: "SEUR", numero: "EXPMY0100234278", enlace: "https://www.seur.com/x", lectura: { estado: "desconocido", texto: "vacía", fecha: null } });
  assert.deepEqual(sinLeer.lineas, [
    "El pedido EV99361 (MHD W261126063458) lleva 10 días sin poder comprobarse la entrega y se deja de mirar.",
    "MHD lo tiene en «Procesado» desde el 27-11 (no lo ha pasado a «Enviado»), y en Shopify no está preparado.",
    "No sabemos leer la página de SEUR: míralo en su web con el número EXPMY0100234278.",
    "Enlace: https://www.seur.com/x",
  ]);
  const enCamino = avisoCaducado({ ...base, enviadoEnMhd: true, estadoMhd: "Enviado", preparadoEnShopify: true, pedido: "EV1", refMhd: "W1", desde: "2026-11-20T10:00:00Z", transportista: "TDN", numero: "0305", enlace: null, lectura: { estado: "en_transito", texto: "En tránsito - 037 CIUDAD", fecha: "2026-11-21T10:00:00Z" } });
  assert.deepEqual(enCamino.lineas.slice(1), ["MHD lo dio por «Enviado» el 20-11.", "Último estado según TDN: «En tránsito - 037 CIUDAD» (21-11). Míralo en su página con el número 0305."]);
});

test("con varios seguimientos se mira el que ya lleva el envío en Shopify (EV99406)", () => {
  const seur = { carrier_code: "SEUR", tracking_number: "65080102643539" };
  const ontime = { carrier_code: "ONTIME", tracking_number: "999959141021" };
  const envio = (numeros) => ({ fulfillments: [{ id: "f1", status: "SUCCESS", trackingInfo: numeros.map((number) => ({ number })), events: { nodes: [] } }] });
  assert.equal(seguimientoDeShopify([seur, ontime], envio(["65080102643539"])), seur);
  assert.equal(seguimientoDeShopify([{ tracking_number: "030500000144" }, ontime], envio(["30500000144"]))?.tracking_number, "030500000144");
  assert.equal(seguimientoDeShopify([seur, ontime], envio([])), null);
  assert.equal(seguimientoDeShopify([seur, ontime], envio(["65080102643539", "999959141021"])), null);
});

test("SEUR: la última situación de su consulta, con la hora de Madrid (EV99429)", () => {
  const ev99429 = { codigo_error: null, situaciones: [
    { fecha: "2026-12-16T11:30:23Z", grupo_situacion: "ENTREGADO", descripcion_situacion: "EL ENVÍO ESTÁ ENTREGADO.", comentario_bbdd: "Se ha entregado el 16/12/2026 a las 11:30." },
    { fecha: "2026-12-16T08:45:41Z", grupo_situacion: "EN REPARTO", descripcion_situacion: "EL ENVÍO ESTÁ EN REPARTO.", comentario_bbdd: null },
    { fecha: "2026-12-15T18:18:24Z", grupo_situacion: "EN TRÁNSITO", descripcion_situacion: "EL ENVÍO ESTÁ EN TRÁNSITO.", comentario_bbdd: null },
  ] };
  assert.deepEqual(lecturaSeur(ev99429), { estado: "entregado", texto: "Se ha entregado el 16/12/2026 a las 11:30.", fecha: "2026-12-16T10:30:23.000Z", lugar: null });
  assert.equal(lecturaSeur({ situaciones: ev99429.situaciones.slice(1) }).estado, "en_reparto");
  assert.equal(lecturaSeur({ situaciones: [{ fecha: "2026-12-14T11:15:25Z", grupo_situacion: "EN INCIDENCIA", descripcion_situacion: "EL ENVÍO TIENE UNA INCIDENCIA." }] }).estado, "incidencia");
  assert.equal(lecturaSeur({ codigo_error: "ERR_CNSPLI_002", situaciones: null }), null);
});
