import assert from "node:assert/strict";
import test from "node:test";
import { purchaseCost } from "../src/lib/mhd-importer/purchase-cost.ts";

test("coste por artículo desde el triple neto de MHD", () => {
  assert.equal(purchaseCost(194.005), 194.01);
  assert.equal(purchaseCost("2739.78159"), 2739.78);
  assert.equal(purchaseCost(0.23), 0.23);
});

test("sin triple neto no hay coste (nunca un 0)", () => {
  assert.equal(purchaseCost(null), null);
  assert.equal(purchaseCost(undefined), null);
  assert.equal(purchaseCost(""), null);
  assert.equal(purchaseCost(0), null);
  assert.equal(purchaseCost(-3), null);
  assert.equal(purchaseCost("abc"), null);
});
