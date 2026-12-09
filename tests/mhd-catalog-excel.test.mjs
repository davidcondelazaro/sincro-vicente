// Excel diario del catálogo de MHD (2026-12-09): asunto, columnas, importes sin redondear, filtros y paneles fijos.
import assert from "node:assert/strict";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": new URL("../src", import.meta.url).pathname } });
const { buildCatalogEmail } = await jiti.import("../src/lib/mhd-catalog-excel.ts");

// Lee un archivo del ZIP (el .xlsx) por su nombre.
function unzip(buffer, name) {
  for (let offset = 0; buffer.readUInt32LE(offset) === 0x04034b50;) {
    const size = buffer.readUInt32LE(offset + 18); const nameLength = buffer.readUInt16LE(offset + 26); const extra = buffer.readUInt16LE(offset + 28);
    const fileName = buffer.toString("utf8", offset + 30, offset + 30 + nameLength); const start = offset + 30 + nameLength + extra;
    if (fileName === name) return inflateRawSync(buffer.subarray(start, start + size)).toString("utf8");
    offset = start + size;
  }
  return null;
}

const row = {
  codigo: "10000244", ean: "8806091636966", titulo: "TV LG 32LQ630B6LA.AEU  webOS 32\"", linea: "Televisores, Monitores y Proyectores (Imagen)", familia: "Televisores (TV)", subfamilia: "Televisor (TV)", marca: "LG",
  proveedor_codigo: 5, proveedor: "JOFER", pvp: "233", triple_neto: "151.476", stock: "16", portes_peninsula: "12.99", portes_baleares: "56.99", portes_portugal_1: "10.03", portes_portugal_2: "12.41",
};

test("catálogo: asunto y nombre del fichero con la fecha de Madrid", () => {
  const email = buildCatalogEmail([row, { ...row, codigo: "10000245" }], new Date("2026-12-09T23:30:00Z"));
  assert.equal(email.subject, "Catálogo MHD del 10/12/2026: 2 artículos");
  assert.equal(email.filename, "catalogo-mhd-2026-12-10.xlsx");
  assert.match(email.text, /lectura del 10\/12\/2026 a las 00:30/);
  assert.doesNotMatch(email.text, /Columnas/, "sin la lista de columnas (David, 2026-12-09)");
});

test("catálogo: cabecera, textos limpios y el triple neto sin redondear", () => {
  const { xlsx } = buildCatalogEmail([row], new Date("2026-12-09T07:00:00Z"));
  const sheet = unzip(xlsx, "xl/worksheets/sheet1.xml");
  assert.ok(sheet.includes("Precio compra (triple neto, sin IVA)"));
  assert.ok(sheet.includes("TV LG 32LQ630B6LA.AEU webOS 32&quot;"));
  assert.ok(sheet.includes('<c r="K2" s="5"><v>151.476</v></c>'), "triple neto con todos sus decimales");
  assert.ok(sheet.includes('<c r="J2" s="2"><v>233</v></c>'), "PVP en euros");
  assert.ok(sheet.includes('<c r="L2"><v>16</v></c>'), "stock como número");
  assert.ok(sheet.includes('<c r="A2" t="inlineStr"><is><t xml:space="preserve">10000244</t>'), "SKU como texto");
  assert.ok(sheet.includes('<pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/>'));
  assert.ok(sheet.includes('<autoFilter ref="A1:P2"/>'));
  assert.ok(unzip(xlsx, "xl/workbook.xml").includes(`<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'Artículos MHD'!$A$1:$P$2</definedName>`));
});
