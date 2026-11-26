import assert from "node:assert/strict";
import test from "node:test";
import { isRefurbished, keepRefurbishedInDraft } from "../src/lib/mhd-importer/refurbished.ts";

test("reacondicionados por familia, título o subfamilia de MHD", () => {
  assert.equal(isRefurbished("smartphones-reacondicionados"), true);
  assert.equal(isRefurbished("portatiles-reacondicionados"), true);
  assert.equal(isRefurbished("moviles", "Móviles", "Smartphones Reacondicionados"), true);
  assert.equal(isRefurbished("Tablets REACONDICIONADAS"), true);
  assert.equal(isRefurbished("smartphones", "Smartphones", null), false);
  assert.equal(keepRefurbishedInDraft("smartphones-reacondicionados"), true);
  assert.equal(keepRefurbishedInDraft(undefined, null), false);
});

test("reacondicionados que MHD mete en subfamilias normales: cuenta el título", () => {
  assert.equal(keepRefurbishedInDraft("smartphones", "Smartphones", "Teléfono Móvil Smartphone", "Smartphone REACONDICIONADO Apple MLUQ3J/A 256GB"), true);
  assert.equal(keepRefurbishedInDraft("smartphones", null, null, null, "Smartphone reacondicionado Apple iPhone 15 128 GB"), true);
  assert.equal(isRefurbished("REAC. MV IPHONE 13 4+128G"), true);
  assert.equal(isRefurbished("Portátil HP EliteBook 840 G5 Refurbished"), true);
  assert.equal(isRefurbished("Smartphone Apple MLJL3J/A 256GB 6 GB RAM 5,4\" 5G Rosa"), false);
  assert.equal(isRefurbished("Reactor de cocina"), false);
});
