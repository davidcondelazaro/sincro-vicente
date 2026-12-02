#!/usr/bin/env node
// Pone o cambia la contraseña de la cuenta de tiendas (tiendas@electronicavicente.com) de utils › Facturas.
// Uso, desde la carpeta del proyecto:   node scripts/contrasena-tiendas.mjs
//
// - Pide la contraseña dos veces sin mostrarla y guarda solo su hash (scrypt) en TIENDA_PASSWORD_HASH:
//   en .env.local y en Vercel (producción, como secreto). La contraseña no se guarda en ningún sitio.
// - Al cambiarla se cierran todas las sesiones abiertas de las tiendas.
// - Vercel solo lee las variables al desplegar: al final ofrece redesplegar producción (mismo código) para que valga ya.
// Detalles del acceso en src/lib/acceso-tienda.ts.
import { randomBytes, scrypt } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env.local");
const SCOPE = "aligeria";
const PROD = "utils.electronicavicente.com";

function preguntar(texto, oculto) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(texto);
    if (!oculto || !stdin.isTTY) {
      stdin.resume(); stdin.setEncoding("utf8");
      stdin.once("data", (data) => { stdin.pause(); resolve(String(data).replace(/\r?\n$/, "")); });
      return;
    }
    let valor = "";
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") { stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData); stdout.write("\n"); resolve(valor); return; }
        if (char === "\u0003") { stdout.write("\nCancelado.\n"); process.exit(1); }
        if (char === "\u007f" || char === "\b") valor = valor.slice(0, -1);
        else valor += char;
      }
    };
    stdin.on("data", onData);
  });
}

const hashear = (password) => new Promise((resolve, reject) => {
  const salt = randomBytes(16);
  scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => (error ? reject(error) : resolve(`scrypt:${salt.toString("hex")}:${key.toString("hex")}`)));
});

function vercel(args, input) {
  const result = spawnSync("vercel", [...args, "--scope", SCOPE], { cwd: ROOT, input, encoding: "utf8" });
  return { ok: result.status === 0, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const password = await preguntar("Nueva contraseña para tiendas@electronicavicente.com: ", true);
if (password.length < 10) { console.error("Tiene que tener al menos 10 caracteres. No se ha cambiado nada."); process.exit(1); }
if (password.length > 200) { console.error("Demasiado larga (máximo 200). No se ha cambiado nada."); process.exit(1); }
if ((await preguntar("Repítela: ", true)) !== password) { console.error("No coinciden. No se ha cambiado nada."); process.exit(1); }

const hash = await hashear(password);

// 1. .env.local (para probar en local)
let env = "";
try { env = readFileSync(ENV_FILE, "utf8"); } catch { /* se crea */ }
const linea = `TIENDA_PASSWORD_HASH=${hash}`;
env = /^TIENDA_PASSWORD_HASH=.*$/m.test(env) ? env.replace(/^TIENDA_PASSWORD_HASH=.*$/m, linea) : `${env.replace(/\n?$/, "\n")}${linea}\n`;
writeFileSync(ENV_FILE, env, { mode: 0o600 });
console.log("✓ Guardada en .env.local");

// 2. Vercel, producción (el valor va por la entrada estándar, no en la línea de órdenes)
const added = vercel(["env", "add", "TIENDA_PASSWORD_HASH", "production", "--force", "--sensitive"], hash);
if (!added.ok) { console.error(`✗ Vercel no la guardó:\n${added.out}`); process.exit(1); }
console.log("✓ Guardada en Vercel (producción)");

// 3. Redespliegue para que producción la lea
const respuesta = (await preguntar(`¿Redesplegar ya producción (${PROD}, mismo código) para que valga? [s/N] `, false)).trim().toLowerCase();
if (respuesta !== "s" && respuesta !== "si" && respuesta !== "sí") {
  console.log("Sin redesplegar: la contraseña nueva valdrá en producción a partir del próximo despliegue.");
  process.exit(0);
}
const inspect = vercel(["inspect", PROD]);
const id = inspect.out.match(/\bid\s+(dpl_[A-Za-z0-9]+)/)?.[1];
if (!id) { console.error(`✗ No encontré el despliegue de producción:\n${inspect.out}`); process.exit(1); }
console.log(`Redesplegando ${id}… (tarda un par de minutos)`);
const redeploy = vercel(["redeploy", id, "--target", "production"]);
if (!redeploy.ok) { console.error(`✗ El redespliegue falló:\n${redeploy.out}`); process.exit(1); }
console.log("✓ Producción redesplegada: la contraseña nueva ya vale y las sesiones anteriores de las tiendas se han cerrado.");
