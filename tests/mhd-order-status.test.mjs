import assert from "node:assert/strict";
import test from "node:test";
import { trackingFrom } from "../src/lib/mhd-order-status.ts";

// Seguimiento de GET /orders/:id (docs/API_MHD.md). Forma real de #62881 (EV99348) el 23-11-2026.
const conCero = { carrier_code: "TDN", carrier_name: "TDN", tracking_number: "030500000101", carrier_url: "http://tracking.tdnonline.com/consulta_expediciones/tracking?REFERENCIA=030500000101&Aceptar=Aceptar", zip_code: "25700" };
const sinCero = { ...conCero, tracking_number: "30500000101", carrier_url: "http://tracking.tdnonline.com/consulta_expediciones/tracking?REFERENCIA=030500000101" };

test("el número de TDN con y sin el cero delante es un solo envío, y se queda el que lleva el cero", () => {
  const seguimiento = trackingFrom({ arr_seguimiento_info: conCero, arr_tracking_info_erp: [sinCero], arr_tracking_info_erp_full: [sinCero], arr_tracking_info_manual: [conCero] });
  assert.equal(seguimiento.length, 1);
  assert.equal(seguimiento[0].tracking_number, "030500000101");
  assert.equal(seguimiento[0].carrier_url, conCero.carrier_url);
});

test("aunque solo el ERP lo traiga primero, se acaba quedando el número con el cero", () => {
  const seguimiento = trackingFrom({ arr_tracking_info_erp_full: [sinCero], arr_tracking_info_manual: [conCero] });
  assert.deepEqual(seguimiento.map((item) => item.tracking_number), ["030500000101"]);
});

test("si solo llega el del ERP (sin el cero), el número completo se saca del enlace", () => {
  const seguimiento = trackingFrom({ arr_tracking_info_erp: [sinCero], arr_tracking_info_erp_full: [sinCero] });
  assert.deepEqual(seguimiento.map((item) => item.tracking_number), ["030500000101"]);
  assert.equal(seguimiento[0].carrier_url, sinCero.carrier_url);
});

test("del enlace solo se toma el mismo número con ceros delante, nunca otro", () => {
  const otroEnEnlace = { ...sinCero, carrier_url: "http://tracking.tdnonline.com/consulta_expediciones/tracking?REFERENCIA=030500000999&cp=25700" };
  assert.equal(trackingFrom({ arr_tracking_info_erp: [otroEnEnlace] })[0].tracking_number, "30500000101");
  assert.equal(trackingFrom({ arr_tracking_info_erp: [{ ...sinCero, carrier_url: "no es un enlace" }] })[0].tracking_number, "30500000101");
  assert.equal(trackingFrom({ arr_tracking_info_erp: [{ ...sinCero, carrier_url: null }] })[0].tracking_number, "30500000101");
});

test("dos números distintos siguen siendo dos (posible envío en partes)", () => {
  const otro = { ...conCero, tracking_number: "030500000102" };
  assert.equal(trackingFrom({ arr_seguimiento_info: conCero, arr_tracking_info_manual: [conCero, otro] }).length, 2);
});

test("un número que es todo ceros no se queda vacío", () => {
  assert.deepEqual(trackingFrom({ arr_seguimiento_info: { ...conCero, tracking_number: "000" } }).map((item) => item.tracking_number), ["000"]);
});
