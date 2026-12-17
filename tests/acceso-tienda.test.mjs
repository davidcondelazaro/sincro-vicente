import assert from "node:assert/strict";
import test from "node:test";
import { debeRenovar } from "../src/lib/acceso-tienda.ts";

// Sesión de tiendas renovada con el uso (src/lib/acceso-tienda.ts): como mucho cada 10 minutos.
test("se renueva tras 10 minutos de uso, no antes", () => {
  const ahora = Date.parse("2026-12-17T10:00:00Z");
  const exp = (minutosDesdeEntrar) => (ahora - minutosDesdeEntrar * 60_000) / 1000 + 12 * 3600;
  assert.equal(debeRenovar(exp(5), ahora), false);
  assert.equal(debeRenovar(exp(11), ahora), true);
  assert.equal(debeRenovar(exp(11 * 60), ahora), true);
});
