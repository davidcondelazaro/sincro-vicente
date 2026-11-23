// Pruebas del EPREL buscado por marca y modelo (src/lib/mhd-importer/eprel-busqueda.ts), 2026-11-23. Casos reales.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": new URL("../src", import.meta.url).pathname } });
const { elegirCandidato, gruposEprel, variantesDeModelo } = await jiti.import("../src/lib/mhd-importer/eprel-busqueda.ts");
const hit = (marca, modelo, id) => ({ supplierOrTrademark: marca, modelIdentifier: modelo, eprelRegistrationNumber: id, status: "PUBLISHED", energyClass: "A" });

test("familias de MHD a grupos de EPREL", () => {
  assert.deepEqual(gruposEprel("Lavasecadoras"), ["washerdriers2019"]);
  assert.deepEqual(gruposEprel("Lavadoras"), ["washingmachines2019"]);
  assert.deepEqual(gruposEprel("Campanas, Grupos filtrantes y Extractores de cocina y Baño"), ["rangehoods"]);
  assert.deepEqual(gruposEprel("Termos de Agua Caliente"), ["waterheaters"]);
  assert.deepEqual(gruposEprel("Teléfonos fijos, DECT y Móviles Smartphone"), ["smartphonestablets20231669"]);
  assert.deepEqual(gruposEprel("Pequeño electrodoméstico"), []);
});

test("variantes del modelo: sin colores ni códigos internos", () => {
  assert.deepEqual(variantesDeModelo("HBB 5350 INOX"), ["HBB 5350 INOX", "HBB 5350", "HBB5350INOX"]);
  assert.deepEqual(variantesDeModelo("3HB2010B0"), ["3HB2010B0"]);
  assert.ok(variantesDeModelo("GFG 2 BLANCO 40446751").includes("GFG 2"));
});

test("acepta el modelo exacto de nuestra marca", () => {
  const r = elegirCandidato([hit("Balay", "3HB2010B0", "239937")], "Balay", "3HB2010B0");
  assert.equal(r.hit?.eprelRegistrationNumber, "239937");
});

test("acepta un único modelo con sufijo separado de EPREL", () => {
  const r = elegirCandidato([hit("ELECTROLUX", "EOC6P77X 949494813", "1")], "Electrolux", "EOC6P77X");
  assert.equal(r.hit?.eprelRegistrationNumber, "1");
});

test("con exacto y con sufijo, gana el exacto", () => {
  const r = elegirCandidato([hit("TELEFUNKEN", "TLKC86W", "1905227"), hit("TELEFUNKEN", "TLKC86WS", "2425398")], "Telefunken", "TLKC86W");
  assert.equal(r.hit?.eprelRegistrationNumber, "1905227");
});

test("varios colores posibles: no elige", () => {
  const r = elegirCandidato([hit("TEKA", "DFS 26650 WH", "462666"), hit("TEKA", "DFS 26650 SS", "462667")], "Teka", "DFS 26650");
  assert.equal(r.hit, null); // los dos llevan color detrás: ninguno vale
});

test("clones de otras marcas: no", () => {
  const r = elegirCandidato([hit("CMX", "S26ultra", "2477728"), hit("VIQEE", "S26 Ultra", "2582312")], "Samsung", "S26 ULTRA");
  assert.equal(r.hit, null);
  assert.match(r.motivo, /otras marcas/);
});

test("sufijo de EPREL: separado y sin color", async () => {
  const { sufijoAceptable } = await jiti.import("../src/lib/mhd-importer/eprel-busqueda.ts");
  assert.equal(sufijoAceptable("EOC6P77X 949494813", "EOC6P77X"), true);
  assert.equal(sufijoAceptable("GFH 73 Vr.06", "GFH73"), true);
  assert.equal(sufijoAceptable("OMEGA 600 X /L", "OMEGA600X"), true);
  assert.equal(sufijoAceptable("ACV185602ENFDX", "ACV185602ENFD"), false);
  assert.equal(sufijoAceptable("NR1 63020 SOS WH", "NR163020SOS"), false);
  assert.equal(sufijoAceptable("TLKC86WS", "TLKC86W"), false);
});

test("la referencia tiene que aparecer en el título de MHD", async () => {
  const { modeloEnTitulo } = await jiti.import("../src/lib/mhd-importer/eprel-busqueda.ts");
  assert.equal(modeloEnTitulo("Grupo filtrante Teka CNL 6815 PLUS 60 cm", "GFG 2 INOX", "GFG2 Inox Vr.02"), false);
  assert.equal(modeloEnTitulo("Horno Teka HBB 5350 inox", "HBB 5350 INOX", "HBB 5350"), true);
  assert.equal(modeloEnTitulo(null, "HBB 5350", "HBB 5350"), true);
});
