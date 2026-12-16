import assert from "node:assert/strict";
import test from "node:test";
import { estadoRecogida, pasaFiltro, seMuestra } from "../src/lib/recogidas-estado.ts";

// utils › Recogidas (src/lib/recogidas.ts). Estados como los de los pedidos reales de diciembre de 2026.
const base = { cancelado: false, envioHecho: false, enviadoMhd: false, conSeguimiento: false };

test("sin salir de MHD: en preparación; con «Enviado» o con seguimiento: enviado", () => {
  assert.equal(estadoRecogida({ ...base, recogidas: [{ status: "OPEN" }] }), "preparacion");
  assert.equal(estadoRecogida({ ...base, recogidas: [{ status: "OPEN" }], enviadoMhd: true }), "enviado");
  assert.equal(estadoRecogida({ ...base, recogidas: [{ status: "OPEN" }], conSeguimiento: true }), "enviado");
});

test("«Listo para recoger» (IN_PROGRESS): en tienda; cerrado con envío: recogido", () => {
  assert.equal(estadoRecogida({ ...base, recogidas: [{ status: "IN_PROGRESS" }], conSeguimiento: true }), "en_tienda");
  assert.equal(estadoRecogida({ ...base, recogidas: [{ status: "CLOSED" }], envioHecho: true }), "recogido");
});

test("cancelados o cerrados sin envío no salen", () => {
  assert.equal(estadoRecogida({ ...base, cancelado: true, recogidas: [{ status: "CLOSED" }] }), "cancelado");
  assert.equal(estadoRecogida({ ...base, recogidas: [{ status: "CLOSED" }] }), "cancelado");
  assert.equal(estadoRecogida({ ...base, recogidas: [] }), "cancelado");
  assert.equal(seMuestra("cancelado", null), false);
});

test("filtro de estado: por defecto lo pendiente, sin recogidos", () => {
  assert.equal(seMuestra("recogido"), true);
  assert.equal(pasaFiltro("recogido", "pendientes"), false);
  assert.equal(pasaFiltro("en_tienda", "pendientes"), true);
  assert.equal(pasaFiltro("preparacion", "pendientes"), true);
  assert.equal(pasaFiltro("recogido", "recogido"), true);
  assert.equal(pasaFiltro("enviado", "recogido"), false);
  assert.equal(pasaFiltro("recogido", "todos"), true);
});
