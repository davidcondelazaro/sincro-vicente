import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { productGroup, targetOrder, planMoves, applyMoves, skipReason, GROUPS } = await jiti.import("../src/lib/collection-order/order.ts");

const variant = (qty, policy = "DENY", tracked = true) => ({ inventoryPolicy: policy, inventoryQuantity: qty, tracked });
const product = (over = {}) => ({ status: "ACTIVE", tags: [], supplierCode: null, variants: [variant(3)], ...over });

test("grupo: SuperOferta, Oferta, Jofer, resto y agotado no comprable", () => {
  assert.equal(productGroup(product({ tags: ["Oferta", "SuperOferta"] })), GROUPS.superOferta);
  assert.equal(productGroup(product({ tags: ["Oferta"], supplierCode: 5 })), GROUPS.oferta);
  assert.equal(productGroup(product({ supplierCode: 5 })), GROUPS.jofer);
  assert.equal(productGroup(product({ supplierCode: 107 })), GROUPS.resto);
  assert.equal(productGroup(product({ variants: [variant(0)] })), GROUPS.agotado);
  // Agotado en oferta: abajo igualmente, porque no se puede comprar.
  assert.equal(productGroup(product({ tags: ["Oferta"], variants: [variant(0)] })), GROUPS.agotado);
  // Agotado que se puede pedir sin stock, o sin control de stock: se queda en su grupo.
  assert.equal(productGroup(product({ variants: [variant(0, "CONTINUE")] })), GROUPS.resto);
  assert.equal(productGroup(product({ variants: [variant(0, "DENY", false)] })), GROUPS.resto);
  assert.equal(productGroup(product({ status: "DRAFT" })), GROUPS.agotado);
});

test("orden deseado: por grupo y, dentro, el orden que ya tenían", () => {
  const groups = { a: 4, b: 2, c: 4, d: 5, e: 1, f: 2 };
  assert.deepEqual(targetOrder(["a", "b", "c", "d", "e", "f"], (id) => groups[id]), ["e", "b", "f", "a", "c", "d"]);
  // Sin grupo conocido: con «todo lo demás».
  assert.deepEqual(targetOrder(["x", "b", "d"], (id) => groups[id]), ["b", "x", "d"]);
});

test("movimientos: solo se mueve lo que cambia y el resultado es el orden deseado", () => {
  const current = Array.from({ length: 1000 }, (_, i) => `p${i}`);
  // Un producto pasa a oferta: un solo movimiento.
  const oneUp = targetOrder(current, (id) => id === "p700" ? 2 : 4);
  const moves = planMoves(current, oneUp);
  assert.equal(moves.length, 1);
  assert.deepEqual(applyMoves(current, moves), oneUp);
  // Uno se agota: un solo movimiento hacia abajo.
  const oneDown = targetOrder(current, (id) => id === "p3" ? 5 : 4);
  assert.equal(planMoves(current, oneDown).length, 1);
  assert.deepEqual(applyMoves(current, planMoves(current, oneDown)), oneDown);
  // Ya ordenado: nada.
  assert.equal(planMoves(oneUp, oneUp).length, 0);
});

test("movimientos: órdenes al azar quedan siempre bien", () => {
  let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 200; round++) {
    const n = 1 + Math.floor(random() * 60);
    const current = Array.from({ length: n }, (_, i) => `p${i}`).sort(() => random() - 0.5);
    const groups = Object.fromEntries(current.map((id) => [id, 1 + Math.floor(random() * 5)]));
    const target = targetOrder(current, (id) => groups[id]);
    assert.deepEqual(applyMoves(current, planMoves(current, target)), target);
  }
});

test("colecciones que no se ordenan", () => {
  assert.equal(skipReason({ title: "Novedades", sortOrder: "CREATED_DESC", productsCount: 10 }), "orden CREATED_DESC, no manual");
  assert.equal(skipReason({ title: "Bono de bienvenida: aparatos (interna)", sortOrder: "MANUAL", productsCount: 10 }), "interna");
  assert.equal(skipReason({ title: "Lavadoras", sortOrder: "MANUAL", productsCount: 0 }), "vacía");
  assert.equal(skipReason({ title: "Lavadoras", sortOrder: "MANUAL", productsCount: 10 }), null);
});

test("movimientos: con muchos cambios se reordena entera y también queda bien", () => {
  const current = Array.from({ length: 8000 }, (_, i) => `p${i}`);
  const target = targetOrder(current, (id) => (Number(id.slice(1)) % 5) + 1);
  const moves = planMoves(current, target);
  assert.equal(moves.length, 8000);
  assert.deepEqual(applyMoves(current, moves), target);
});
