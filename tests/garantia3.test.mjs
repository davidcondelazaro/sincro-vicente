// Pruebas de las reglas de Garantía3 (docs/GARANTIA3.md). El .ts se carga con jiti, como en mhd-importer-datos.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { canceladoEnMhd, csvContratos, datoQueFalta, fechaEnviado, fechaEntregaShopify, fechaPago, fechaPrevista, fechaRecogida, momentoDelAlta, textoOrigen, filasDePedido, interpretarRespuesta, mesAnterior, motivoAlCrear, motivoParaNoPedir, normalizarTelefono, pedidoDePrueba, PREFIJO_PRUEBA, respuestaSimulada } = await jiti.import("../src/lib/garantia3.ts");

test("teléfono: prefijo único y 9 cifras, con los formatos que había en PrestaShop", () => {
  for (const entrada of ["600111222", "34600111222", "+34600111222", "34+34600111222", "34 600 11 12 22", "0034600111222", "(34) 600111222"]) assert.equal(normalizarTelefono(entrada, "ES"), "34600111222", entrada);
  assert.equal(normalizarTelefono("351912345678", "PT"), "351912345678");
  assert.equal(normalizarTelefono("340111222", "ES"), "34340111222"); // Empieza por 34 pero son las 9 cifras
  assert.equal(normalizarTelefono("6001", "ES"), null);
  assert.equal(normalizarTelefono("600111222", "FR"), null);
  assert.equal(normalizarTelefono(null, "ES"), null);
});

const pedido = { email: "a@b.es", billingAddress: { firstName: "Ana", lastName: "Núñez", phone: "600111222", countryCodeV2: "ES" }, shippingAddress: null };
const linea = (sku, quantity = 1, variantSku = "APARATO") => ({ shopify_line_id: `gid/${sku}`, sku, quantity, line_payload: { lineItemGroup: variantSku ? { variantSku } : null } });

test("una fila por unidad y solo de las 9 garantías", () => {
  const filas = filasDePedido(pedido, [linea("APARATO", 2, null), linea("G3PDES500", 2), linea("SUBIDA-1")]);
  assert.deepEqual(filas.map((fila) => [fila.sku, fila.unidad, fila.ean13]), [["G3PDES500", 1, "8033509880394"], ["G3PDES500", 2, "8033509880394"]]);
  assert.equal(filas[0].telefono, "34600111222");
  assert.equal(datoQueFalta(filas[0]), null);
});

// Líneas guardadas desde el 2026-11-14: proveedor y código de barras de Shopify, SKU = código de MHD.
const lineaMhd = (sku, barcode, vendor = "GARANTIA3") => ({ shopify_line_id: `gid/${sku}`, sku, quantity: 1, line_payload: { lineItemGroup: { variantSku: "APARATO" }, product: { vendor }, variant: { barcode } } });

test("garantías por proveedor y EAN del código de barras, con el SKU de MHD", () => {
  const filas = filasDePedido(pedido, [lineaMhd("10040585", "8033509880394"), lineaMhd("10040590", "8033509885191"), lineaMhd("10000449", "1234567890123", "ACER"), lineaMhd("10040599", null)]);
  assert.deepEqual(filas.map((fila) => [fila.sku, fila.ean13]), [["10040585", "8033509880394"], ["10040590", "8033509885191"], ["10040599", ""]]);
  assert.equal(motivoAlCrear(filas[0]), null); // +2 de 500: alta automática como siempre
  assert.match(motivoAlCrear(filas[1]), /Cover, Combi o Display/); // Cover: bloqueada y aviso
  assert.match(motivoAlCrear(filas[2]), /código de barras/);
});

test("las líneas antiguas sin proveedor ni código de barras siguen saliendo por la tabla", () => {
  const [fila] = filasDePedido(pedido, [linea("G3PD3ES1000")]);
  assert.equal(fila.ean13, "8033509887676");
  assert.equal(motivoAlCrear(fila), null);
});

test("comprada suelta se pide igual; sin teléfono queda indicado", () => {
  const [suelta] = filasDePedido(pedido, [linea("G3PDES250", 1, null)]);
  assert.equal(suelta.sku_aparato, null);
  assert.equal(datoQueFalta(suelta), null);
  const [sinTelefono] = filasDePedido({ ...pedido, billingAddress: { ...pedido.billingAddress, phone: null } }, [linea("G3PDES250")]);
  assert.match(datoQueFalta(sinTelefono), /teléfono/);
});

test("la fecha es el primer estado de envío de MHD", () => {
  const enviado = Date.UTC(2026, 10, 2); const finalizado = Date.UTC(2026, 10, 5);
  assert.equal(fechaEnviado({ arr_estados: [{ estado: "Pagado", fecha: 1 }, { estado: "Finalizado", fecha: finalizado }, { estado: "Enviado", fecha: enviado }] }), new Date(enviado).toISOString());
  assert.equal(fechaEnviado({ arr_estados: [{ estado: "Procesado", fecha: enviado }] }), null);
  assert.equal(fechaEnviado(null), null);
  assert.equal(fechaPrevista("2026-11-02T00:00:00.000Z", 14), "2026-11-16T00:00:00.000Z");
  assert.equal(canceladoEnMhd({ id_estado_cliente: 13 }), true);
  assert.equal(canceladoEnMhd({ id_estado_cliente: 10, estado_cliente: "Enviado" }), false);
});

const vivo = (cambios = {}) => ({ cancelledAt: null, displayFinancialStatus: "PAID", fulfillmentOrders: { nodes: [] }, fulfillments: [], lineItems: { nodes: [
  { id: "gar", sku: "G3PDES500", currentQuantity: 2, lineItemGroup: { variantSku: "APARATO" } }, { id: "apa", sku: "APARATO", currentQuantity: 2, lineItemGroup: null },
] }, ...cambios });
const fila = { shopify_line_id: "gar", unidad: 2, sku_aparato: "APARATO" };

test("antes de pedir el contrato se mira el pedido real", () => {
  assert.equal(motivoParaNoPedir(vivo(), fila), null);
  assert.equal(motivoParaNoPedir(vivo({ displayFinancialStatus: "PARTIALLY_REFUNDED" }), fila), null); // Un reembolso de otro artículo no la bloquea
  assert.match(motivoParaNoPedir(null, fila), /no existe/);
  assert.match(motivoParaNoPedir(vivo({ cancelledAt: "2026-11-01" }), fila), /cancelado/);
  assert.match(motivoParaNoPedir(vivo({ displayFinancialStatus: "REFUNDED" }), fila), /no pagado/);
  const reembolsada = vivo(); reembolsada.lineItems.nodes[0].currentQuantity = 1;
  assert.match(motivoParaNoPedir(reembolsada, fila), /Garantía/);
  assert.equal(motivoParaNoPedir(reembolsada, { ...fila, unidad: 1 }), null);
  const sinAparato = vivo(); sinAparato.lineItems.nodes[1].currentQuantity = 0;
  assert.match(motivoParaNoPedir(sinAparato, fila), /Aparato/);
});

test("garantía suelta: no se mira ningún aparato y la cuenta empieza con el pago", () => {
  const suelta = vivo({ lineItems: { nodes: [{ id: "gar", sku: "10040604", currentQuantity: 1, lineItemGroup: null }] } });
  const filaSuelta = { shopify_line_id: "gar", unidad: 1, sku_aparato: null };
  assert.equal(motivoParaNoPedir(suelta, filaSuelta), null);
  assert.match(motivoParaNoPedir({ ...suelta, displayFinancialStatus: "PENDING" }, filaSuelta), /no pagado/);
  const quitada = vivo({ lineItems: { nodes: [{ id: "gar", sku: "10040604", currentQuantity: 0, lineItemGroup: null }] } });
  assert.match(motivoParaNoPedir(quitada, filaSuelta), /Garantía/);
  assert.equal(fechaPago(suelta), null);
  assert.equal(fechaPago(vivo({ transactions: [
    { kind: "AUTHORIZATION", status: "SUCCESS", processedAt: "2026-11-01T10:00:00Z" }, { kind: "SALE", status: "FAILURE", processedAt: "2026-11-02T10:00:00Z" },
    { kind: "CAPTURE", status: "SUCCESS", processedAt: "2026-11-04T10:00:00Z" }, { kind: "SALE", status: "SUCCESS", processedAt: "2026-11-03T10:00:00Z" },
  ] })), "2026-11-03T10:00:00.000Z");
});

test("recogida en tienda: cuenta desde que se da por entregado", () => {
  assert.equal(fechaRecogida(vivo()), null);
  const recogida = { fulfillmentOrders: { nodes: [{ deliveryMethod: { methodType: "PICK_UP" } }] } };
  assert.equal(fechaRecogida(vivo(recogida)), null);
  assert.equal(fechaRecogida(vivo({ ...recogida, fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-01", deliveredAt: null }] })), "2026-11-01");
  assert.equal(fechaRecogida(vivo({ ...recogida, fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-01", deliveredAt: "2026-11-02" }] })), "2026-11-02");
});

test("el contrato se pide al entregar y, sin entrega, a los días del Enviado: lo que llegue antes", () => {
  const enviado = "2026-11-24T10:00:00.000Z";
  // Sin entrega: Enviado + 2 días
  assert.deepEqual(momentoDelAlta({ entrega: null, enviado }, 2), { inicio: enviado, origen: "Enviado en MHD", prevista: "2026-11-26T10:00:00.000Z" });
  // Entregado antes de esos 2 días: se adelanta a la entrega
  assert.deepEqual(momentoDelAlta({ entrega: "2026-11-25T09:41:00Z", enviado }, 2), { inicio: "2026-11-25T09:41:00.000Z", origen: "Entregado", prevista: "2026-11-25T09:41:00.000Z" });
  // Entregado después: manda el plazo del envío (ya se habrá pedido)
  assert.equal(momentoDelAlta({ entrega: "2026-11-28T09:00:00Z", enviado }, 2).origen, "Enviado en MHD");
  // Recogida en tienda sin Enviado de MHD
  assert.deepEqual(momentoDelAlta({ entrega: "2026-11-25T12:00:00Z", recogida: true, enviado: null }, 2), { inicio: "2026-11-25T12:00:00.000Z", origen: "Recogida en tienda", prevista: "2026-11-25T12:00:00.000Z" });
  // Ni entrega ni envío: sigue esperando
  assert.equal(momentoDelAlta({ entrega: null, enviado: null }, 2), null);
  assert.equal(momentoDelAlta({ entrega: null, enviado }, 0).prevista, enviado);
  assert.equal(textoOrigen("Enviado en MHD", 2), "Enviado (+2 días sin entrega)");
  assert.equal(textoOrigen("Entregado"), "Entregado");
});

test("entrega según Shopify: el primer envío con fecha de entregado; en recogida, la recogida", () => {
  assert.equal(fechaEntregaShopify(vivo()), null);
  assert.equal(fechaEntregaShopify(vivo({ fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-24", deliveredAt: null }] })), null);
  assert.equal(fechaEntregaShopify(vivo({ fulfillments: [
    { status: "SUCCESS", createdAt: "2026-11-24", deliveredAt: "2026-11-27T10:00:00Z" }, { status: "SUCCESS", createdAt: "2026-11-24", deliveredAt: "2026-11-26T10:00:00Z" },
    { status: "CANCELLED", createdAt: "2026-11-24", deliveredAt: "2026-11-25T10:00:00Z" },
  ] })), "2026-11-26T10:00:00.000Z");
  const recogida = { fulfillmentOrders: { nodes: [{ deliveryMethod: { methodType: "PICK_UP" } }] }, fulfillments: [{ status: "SUCCESS", createdAt: "2026-11-01", deliveredAt: null }] };
  assert.equal(fechaEntregaShopify(vivo(recogida)), "2026-11-01");
});

test("respuestas: solo hay contrato si está claro y lo dudoso no se repite", () => {
  const real = { data: [{ transaction: "1520860821_G3PDES500_972-457c7982", pin: "394014120" }], code: 200, message: "OK" };
  assert.deepEqual(interpretarRespuesta(200, real), { estado: "creado", contrato: real.data[0].transaction, pin: "394014120" });
  assert.equal(interpretarRespuesta(200, { message: "OK", data: [] }).estado, "dudoso");
  assert.equal(interpretarRespuesta(200, null).estado, "dudoso");
  assert.deepEqual(interpretarRespuesta(401, {}).parar, true);
  assert.equal(interpretarRespuesta(401, {}).estado, "error");
  assert.equal(interpretarRespuesta(404, {}).estado, "error");
  assert.equal(interpretarRespuesta(503, { proxy: "no_enviado" }).estado, "error");
  assert.equal(interpretarRespuesta(503, {}).estado, "dudoso");
  assert.equal(interpretarRespuesta(504, { proxy: "resultado_desconocido" }).estado, "dudoso");
  assert.equal(interpretarRespuesta(400, {}).estado, "dudoso");
  assert.equal(interpretarRespuesta(0, null).estado, "dudoso");
});

test("el CSV no lleva PIN y escapa comillas; el mes es el anterior", () => {
  const csv = csvContratos([{ fecha_alta: "2026-11-02T10:00:00Z", shopify_order_name: '#1"7', sku: "G3PDES500", ean13: "1", sku_aparato: null, contrato: "C", estado: "creado", pin: "SECRETO" }]);
  assert.ok(!csv.includes("SECRETO"));
  assert.ok(csv.includes('"2026-11-02";"#1""7"'));
  assert.equal(mesAnterior(new Date("2026-01-01T08:00:00Z")).etiqueta, "2025-12");
});

test("el pedido de prueba es inventado y se distingue de los reales", () => {
  const fila = pedidoDePrueba(1700000000000);
  assert.ok(fila.shopify_order_id.startsWith(PREFIJO_PRUEBA));
  assert.ok(fila.email.endsWith("@example.com"));
  assert.equal(fila.modo, "test");
  assert.equal(datoQueFalta(fila), null);
  assert.equal(interpretarRespuesta(200, respuestaSimulada(fila)).estado, "creado");
});
