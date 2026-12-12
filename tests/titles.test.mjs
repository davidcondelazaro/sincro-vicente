import assert from "node:assert/strict";
import test from "node:test";
import { approvedTitles, claimTitles, manufacturerReference, metaWithModel, titleCandidates, titleKey } from "../src/lib/mhd-importer/titles.ts";

// Lo justo de Supabase para probar la reserva: dos tablas en memoria.
function fakeDb(archived = []) {
  const rows = [];
  const from = (table) => {
    const filters = [];
    let action = "select", payload = null;
    const matches = (row) => filters.every(([op, key, value]) => (op === "eq" ? row[key] === value : row[key] !== value));
    const run = () => {
      if (table === "store_shopify_ids") return { data: archived.includes(filters[0][2]) ? { status: "ARCHIVED" } : { status: "ACTIVE" }, error: null };
      if (action === "upsert") { if (!rows.some((row) => row.kind === payload.kind && row.title_key === payload.title_key)) rows.push({ ...payload }); }
      else if (action === "update") rows.filter(matches).forEach((row) => Object.assign(row, payload));
      else if (action === "delete") for (let i = rows.length - 1; i >= 0; i -= 1) { if (matches(rows[i])) rows.splice(i, 1); }
      else return { data: rows.find(matches) ?? null, error: null };
      return { error: null };
    };
    const query = {
      select: () => query, maybeSingle: async () => run(),
      upsert: (value) => { action = "upsert"; payload = value; return query; },
      update: (value) => { action = "update"; payload = value; return query; },
      delete: () => { action = "delete"; return query; },
      eq: (key, value) => { filters.push(["eq", key, value]); return query; },
      neq: (key, value) => { filters.push(["neq", key, value]); return query; },
      then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  };
  return { db: { from }, rows };
}

const cable = (codigo, color, extra = {}) => ({ codigo, title: "Cable de red Cat6 Gembird PP6U-0.5M 0,5 m", metaTitle: "Cable de red Cat6 0,5 m Gembird PP6U-0.5M", model: "PP6U-0.5M", reference: "PP6U-0.5M", color, cost: 0.5, supplier: "7", ...extra });
const watch = (codigo, ref, color) => ({ codigo, title: `Smartwatch Apple Watch Ultra 4 ${ref} 49 mm GPS 5G`, metaTitle: "Smartwatch Apple Watch Ultra 4 49 mm GPS 5G", model: ref, reference: ref, color, cost: 900, supplier: "1" });

test("huella del título: sin mayúsculas, tildes ni signos", () => {
  assert.equal(titleKey("Ratón  inalámbrico, «M185» (1.000 DPI)"), "raton inalambrico m185 1 000 dpi");
});

test("el color y el modelo que ya van no se repiten", () => {
  assert.deepEqual(titleCandidates("Silla Phoenix X negra", { color: "Negro", reference: null }), ["Silla Phoenix X negra"]);
  assert.deepEqual(titleCandidates("Cafetera Jata CA285", { color: "Acero inoxidable", reference: "CA285" }), ["Cafetera Jata CA285", "Cafetera Jata CA285 - Acero inoxidable"]);
  assert.deepEqual(titleCandidates("Funda Fuji", { color: "Multicolor", reference: null }), ["Funda Fuji"]);
});

test("el título SEO lleva el modelo si el del producto lo lleva", () => {
  assert.equal(metaWithModel("Apple Watch Ultra 4 49 mm", "Apple Watch Ultra 4 MJAD4QL/A", "MJAD4QL/A"), "Apple Watch Ultra 4 49 mm MJAD4QL/A");
  assert.equal(metaWithModel("Proyector Acer X1827", "Proyector Acer X1827", "MR.JQG11.001"), "Proyector Acer X1827");
  assert.equal(metaWithModel("Fregadero Teka Universe 50", "Fregadero Teka Universe 50 T-XP 1C", "UNIVERSE 50 T-XP 1C"), "Fregadero Teka Universe 50");
});

test("variantes de color: la segunda lleva el color y volver a subir no cambia nada", async () => {
  const { db, rows } = fakeDb();
  const first = await claimTitles(db, cable("1", "Azul"));
  assert.equal(first.title, "Cable de red Cat6 Gembird PP6U-0.5M 0,5 m");
  const second = await claimTitles(db, cable("2", "Amarillo"));
  assert.equal(second.title, "Cable de red Cat6 Gembird PP6U-0.5M 0,5 m - Amarillo");
  assert.equal(second.metaTitle, "Cable de red Cat6 0,5 m Gembird PP6U-0.5M - Amarillo");
  assert.equal(second.duplicateOf, null);
  assert.deepEqual(await claimTitles(db, cable("2", "Amarillo")), second);
  assert.deepEqual(await claimTitles(db, cable("1", "Azul")), first);
  assert.equal(rows.length, 4);
});

test("modelos distintos: el título SEO deja de ser genérico", async () => {
  const { db } = fakeDb();
  const first = await claimTitles(db, watch("1", "MJAD4QL/A", "Gris"));
  const second = await claimTitles(db, watch("2", "MJAE4QL/A", "Beige"));
  assert.notEqual(titleKey(first.metaTitle), titleKey(second.metaTitle));
  assert.deepEqual(second.repeated, []);
});

test("mismo modelo, color, coste y proveedor: posible repetido", async () => {
  const { db } = fakeDb();
  await claimTitles(db, cable("1", "Azul"));
  assert.equal((await claimTitles(db, cable("2", "Azul"))).duplicateOf, "1");
  // Lo antiguo no tiene proveedor apuntado.
  assert.equal((await claimTitles(db, cable("4", "Azul", { supplier: null }))).duplicateOf, "1");
  // Con otro coste puede ser una variante de verdad: no se retiene.
  assert.equal((await claimTitles(db, cable("3", "Azul", { cost: 0.9 }))).duplicateOf, null);
});

test("sin nada que los distinga se avisa", async () => {
  const { db } = fakeDb();
  const data = (codigo, cost) => ({ codigo, title: "Funda Fuji", metaTitle: "Funda Fuji", model: null, reference: null, color: null, cost, supplier: "1" });
  await claimTitles(db, data("1", 10));
  const second = await claimTitles(db, data("2", 11));
  assert.deepEqual(second.repeated, ["titulo", "seo"]);
  assert.equal(second.duplicateOf, null);
});

test("el título de un producto archivado queda libre", async () => {
  const { db } = fakeDb(["1"]);
  await claimTitles(db, cable("1", "Azul"));
  const second = await claimTitles(db, cable("2", "Azul"));
  assert.equal(second.title, "Cable de red Cat6 Gembird PP6U-0.5M 0,5 m");
  assert.equal(second.duplicateOf, null);
});

test("referencia del fabricante: nunca el EAN, el código de MHD ni un código del proveedor", () => {
  const product = { codigo: "10138431", ean: "8437026689414" };
  assert.equal(manufacturerReference(["8437026689414", "ICONIC PLUS 2", "10138431", "CA2032431", "DSP0000012206"], product), null);
  assert.equal(manufacturerReference([null, "CATEGORIA 6A", "603112"], product), "603112");
  assert.equal(manufacturerReference(["920-004513", "MK270"], product), "920-004513");
});

test("mismo nombre y color con referencias distintas: se distinguen por la referencia", async () => {
  const { db } = fakeDb();
  await claimTitles(db, cable("1", "Azul", { reference: "603112" }));
  const second = await claimTitles(db, cable("2", "Azul", { reference: "603132" }));
  assert.equal(second.title, "Cable de red Cat6 Gembird PP6U-0.5M 0,5 m 603132");
  assert.equal(second.duplicateOf, null);
  assert.deepEqual(second.repeated, []);
});

test("un título aprobado se conserva; sin fila o sin tabla no hay ninguno", async () => {
  const answer = (result) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => result }) }) }) });
  assert.deepEqual(await approvedTitles(answer({ data: { title: "A - azul", meta_title: "A azul" }, error: null }), "1"), { title: "A - azul", metaTitle: "A azul" });
  assert.equal(await approvedTitles(answer({ data: null, error: null }), "1"), null);
  assert.equal(await approvedTitles(answer({ data: null, error: { message: "Could not find the table in the schema cache" } }), "1"), null);
  await assert.rejects(approvedTitles(answer({ data: null, error: { message: "timeout" } }), "1"), /timeout/);
});
