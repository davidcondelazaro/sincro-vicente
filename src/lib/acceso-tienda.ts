import { createHash, createHmac, scrypt, timingSafeEqual } from "node:crypto";

// Acceso de las tiendas (tiendas@electronicavicente.com) a utils › Facturas, sin usuario de Supabase (David, 2026-12-02).
// Motivo: las reglas de la base de utils dejan leer y cambiar casi todo a cualquier usuario con sesión de Supabase; un
// usuario «tienda» podría llamar a Supabase desde el navegador y saltarse lo que bloquea src/proxy.ts. Con este acceso
// la cuenta de tiendas nunca tiene sesión de Supabase: solo una cookie firmada que src/proxy.ts limita a Facturas.
// Variables (en .env.local y en Vercel, nunca en el código):
// - TIENDA_PASSWORD_HASH: «scrypt:<sal hex>:<hash hex>» de la contraseña (N=16384, r=8, p=1, 64 bytes).
// - TIENDA_SESSION_SECRET: clave para firmar la cookie (64 hex).
// - TIENDA_EMAIL (opcional): por defecto tiendas@electronicavicente.com.
// Al cambiar la contraseña se cierran todas las sesiones abiertas (la cookie lleva una huella del hash).
// La sesión se renueva con el uso (17-12-2026, David): caduca tras 12 h sin usarla, no 12 h después de entrar
// (debeRenovar, en src/proxy.ts). Las pantallas comprueban la sesión al volver a la pestaña (/api/sesion), sin renovarla.

export const TIENDA_COOKIE = "ev_tienda";
const DURACION_S = 12 * 60 * 60;

// Lo único que puede abrir la cuenta de tiendas: Facturas y Recogidas (16-12-2026). El resto de utils la manda a
// /facturas (o 403 en /api).
export const TIENDA_PATHS = new Set(["/api/sesion", "/facturas", "/api/facturas/buscar", "/api/facturas/pdf", "/recogidas", "/api/recogidas", "/api/recogidas/accion", "/auth/logout"]);

export const tiendaEmail = () => (process.env.TIENDA_EMAIL || "tiendas@electronicavicente.com").trim().toLowerCase();

const secret = () => {
  const value = process.env.TIENDA_SESSION_SECRET ?? "";
  return value.length >= 32 ? value : null;
};
const passwordHash = () => process.env.TIENDA_PASSWORD_HASH ?? "";
const huella = () => createHash("sha256").update(passwordHash()).digest("hex").slice(0, 16);
const firma = (payload: string, key: string) => createHmac("sha256", key).update(payload).digest("base64url");

function scryptAsync(password: string, salt: Buffer, length: number) {
  return new Promise<Buffer>((resolve, reject) => scrypt(password, salt, length, { N: 16384, r: 8, p: 1 }, (error, key) => (error ? reject(error) : resolve(key))));
}

function iguales(a: Buffer, b: Buffer) {
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function checkTiendaPassword(email: string, password: string) {
  const [kind, saltHex, hashHex] = passwordHash().split(":");
  if (kind !== "scrypt" || !saltHex || !hashHex || !secret() || !password || password.length > 200) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scryptAsync(password, Buffer.from(saltHex, "hex"), expected.length);
  // La contraseña se comprueba siempre, aunque el email no sea el de tiendas, para no dar pistas por el tiempo.
  return iguales(actual, expected) && email.trim().toLowerCase() === tiendaEmail();
}

export function createTiendaSession() {
  const key = secret();
  if (!key) throw new Error("Falta TIENDA_SESSION_SECRET.");
  const payload = Buffer.from(JSON.stringify({ e: tiendaEmail(), exp: Math.floor(Date.now() / 1000) + DURACION_S, v: huella() })).toString("base64url");
  return `${payload}.${firma(payload, key)}`;
}

export function readTiendaSession(value: string | undefined | null): { email: string; exp: number } | null {
  const key = secret();
  if (!key || !value || value.length > 1000) return null;
  const [payload, signature] = value.split(".");
  if (!payload || !signature || !iguales(Buffer.from(signature), Buffer.from(firma(payload, key)))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { e?: string; exp?: number; v?: string };
    if (data.e !== tiendaEmail() || typeof data.exp !== "number" || data.exp < Date.now() / 1000 || data.v !== huella()) return null;
    return { email: data.e, exp: data.exp };
  } catch {
    return null;
  }
}

export const tiendaCookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: DURACION_S };

// Se renueva como mucho cada 10 minutos, para no reescribir la cookie en cada petición.
export const debeRenovar = (exp: number, ahora = Date.now()) => exp - ahora / 1000 < DURACION_S - 600;
