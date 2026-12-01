import assert from "node:assert/strict";
import test from "node:test";
import { mhdOrderUrl, orderRef, orderRefMetafields, sameOrderRef } from "../src/lib/mhd-order-ref.ts";

test("número de MHD: enlace al panel con el id interno", () => {
  assert.equal(mhdOrderUrl(64220), "https://www.mihogardigital.es/panel/#/pedidos/64220");
});

test("número de MHD: sin id no hay nada que escribir", () => {
  assert.equal(orderRef(null, "W261201064220"), null);
  assert.equal(orderRef(0, "W261201064220"), null);
  assert.deepEqual(orderRef(64220, " W261201064220 "), { id: 64220, numero: "W261201064220" });
  assert.deepEqual(orderRef(64220, ""), { id: 64220, numero: null });
});

test("número de MHD: solo se reescribe si cambia", () => {
  const ref = { id: 64220, numero: "W261201064220" };
  assert.equal(sameOrderRef(null, ref), false);
  assert.equal(sameOrderRef({ id: 64220, numero: "W261201064220" }, ref), true);
  assert.equal(sameOrderRef({ id: 63004, numero: "W261121063004" }, ref), false);
  assert.equal(sameOrderRef({ id: 64220, numero: null }, ref), false);
});

test("número de MHD: metacampos del pedido", () => {
  const order = "gid://shopify/Order/1";
  assert.deepEqual(orderRefMetafields(order, { id: 64220, numero: "W261201064220" }), [
    { ownerId: order, namespace: "mhd", key: "pedido", type: "single_line_text_field", value: "W261201064220" },
    { ownerId: order, namespace: "mhd", key: "pedido_url", type: "url", value: "https://www.mihogardigital.es/panel/#/pedidos/64220" },
  ]);
  // Sin número W, solo el enlace: no se borra el que hubiera
  assert.deepEqual(orderRefMetafields(order, { id: 64220, numero: null }).map((item) => item.key), ["pedido_url"]);
});
