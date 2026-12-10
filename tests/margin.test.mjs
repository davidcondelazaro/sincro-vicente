import assert from "node:assert/strict";
import test from "node:test";
import { decidePrice, draftAction, hasMargin, isApproved, marginPct } from "../src/lib/mhd-importer/margin.ts";

test("margen sobre el precio sin IVA, con el coste sin IVA", () => {
  assert.equal(marginPct(136, 114.82, 21), -2.16);      // campana Teka del 10-12
  assert.equal(marginPct(69, 57.53, 21), -0.89);        // grupo filtrante Aspes
  assert.equal(marginPct(1, 0.83, 21), -0.43);          // cartuchos Dayma a 1 €: pierden medio céntimo
  assert.equal(marginPct(1, 0.82, 21), 0.78);
  assert.equal(marginPct(89, 60.18, 21), 18.18);
  assert.equal(marginPct(110, 80, 10), 20);             // IVA reducido
  assert.equal(marginPct(121, 80, null), 20);           // sin IVA conocido: 21 %
});

test("sin precio o sin coste no hay margen que calcular", () => {
  assert.equal(marginPct(0, 10, 21), null);
  assert.equal(marginPct(10, null, 21), null);
  assert.equal(marginPct(10, 0, 21), null);
  assert.equal(hasMargin(10, null, 21, 1), false);
});

test("margen mínimo: llega o no llega", () => {
  assert.equal(hasMargin(1, 0.82, 21, 1), false);       // 0,78 %
  assert.equal(hasMargin(1, 0.82, 21, 0), true);
  assert.equal(hasMargin(121, 99, 21, 1), true);        // 1 % justo
  assert.equal(hasMargin(121, 99.01, 21, 1), false);
});

test("aprobación: vale solo para ese PVP y ese coste", () => {
  assert.equal(isApproved({ price: "1.00", cost: "0.83" }, 1, 0.83), true);
  assert.equal(isApproved({ price: 1, cost: 0.83 }, 1, 0.84), false);
  assert.equal(isApproved({ price: 1, cost: 0.83 }, 2, 0.83), false);
  assert.equal(isApproved({ price: 1, cost: null }, 1, null), true);
  assert.equal(isApproved(null, 1, 0.83), false);
});

test("precio nuevo de MHD: se publica si tiene margen", () => {
  assert.deepEqual(decidePrice({ price: 157, cost: 114.82, sentPrice: 170, iva: 21 }, 1), { send: "nuevo" });
});

test("precio nuevo sin margen: se queda el que había", () => {
  assert.deepEqual(decidePrice({ price: 136, cost: 114.82, sentPrice: 157, iva: 21 }, 1), { send: "anterior", reason: "sin-margen" });
  // aprobado con «Publicar igualmente» para ese precio y coste
  assert.deepEqual(decidePrice({ price: 136, cost: 114.82, sentPrice: 157, iva: 21 }, 1, { price: 136, cost: 114.82 }), { send: "nuevo" });
  // la aprobación de otro coste no vale
  assert.deepEqual(decidePrice({ price: 136, cost: 115, sentPrice: 157, iva: 21 }, 1, { price: 136, cost: 114.82 }), { send: "anterior", reason: "sin-margen" });
});

test("precio nuevo sin triple neto: se queda el que había", () => {
  assert.deepEqual(decidePrice({ price: 90, cost: null, sentPrice: 99, iva: 21 }, 1), { send: "anterior", reason: "sin-coste" });
  // nunca enviado y sin coste: no hay precio anterior que mantener
  assert.deepEqual(decidePrice({ price: 90, cost: null, sentPrice: null, iva: 21 }, 1), { send: "nuevo" });
});

test("solo cambia el coste: el precio no se retiene (lo que haga falta lo decide el borrador)", () => {
  assert.deepEqual(decidePrice({ price: 136, cost: 120, sentPrice: 136, iva: 21 }, 1), { send: "nuevo" });
});

test("borrador y vuelta a activo con lo publicado", () => {
  assert.equal(draftAction({ status: "ACTIVE", marginPct: -2.16, approved: false, draftedByBrake: false }, 1), "borrador");
  assert.equal(draftAction({ status: "ACTIVE", marginPct: 0.78, approved: false, draftedByBrake: false }, 1), "borrador");
  assert.equal(draftAction({ status: "ACTIVE", marginPct: 0.78, approved: true, draftedByBrake: false }, 1), null);
  assert.equal(draftAction({ status: "ACTIVE", marginPct: 25, approved: false, draftedByBrake: false }, 1), null);
  assert.equal(draftAction({ status: "DRAFT", marginPct: 25, approved: false, draftedByBrake: true }, 1), "activar");
  assert.equal(draftAction({ status: "DRAFT", marginPct: 0.5, approved: true, draftedByBrake: true }, 1), "activar");
  assert.equal(draftAction({ status: "DRAFT", marginPct: -1, approved: false, draftedByBrake: true }, 1), null);
  // los borradores que no puso el freno (revisión, reacondicionados…) no se activan nunca desde aquí
  assert.equal(draftAction({ status: "DRAFT", marginPct: 25, approved: false, draftedByBrake: false }, 1), null);
});
