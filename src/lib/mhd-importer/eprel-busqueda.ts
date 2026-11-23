import { fetchEprelClass } from "./sources";

// EPREL buscado por marca y modelo (David, 2026-11-23). Tercera vía, después de Icecat y del QR de la etiqueta: para
// las etiquetas antiguas (hornos, campanas, termos…) que no llevan QR. Usa la API pública de búsqueda de EPREL, que
// pide clave (EPREL_API_KEY, de Hogarconectado S.L.; límite de 5 peticiones por segundo). La búsqueda de EPREL es «contiene»
// y distingue espacios, así que se prueban pocas variantes del modelo y solo se acepta un resultado si:
//   - la marca registrada en EPREL es la nuestra (hay clones: «S26 Ultra» lo registran una docena de fabricantes), y
//   - el modelo coincide entero (sin espacios ni signos) con el nuestro; si no hay ninguno así, vale uno que empiece por
//     el nuestro solo si es el único (EPREL añade a veces el color o el mercado).
// Con varios candidatos distintos (p. ej. «DFS 26650» → WH y SS) no se elige: queda sin EPREL y con el motivo.

const GRUPOS: [RegExp, string[]][] = [
  [/lavasecadora/i, ["washerdriers2019"]],
  [/lavadora/i, ["washingmachines2019"]],
  [/secadora/i, ["tumbledryers20232534", "tumbledriers"]],
  [/lavavajillas/i, ["dishwashers2019"]],
  [/frigor|congelador|vinoteca|bodega|nevera/i, ["refrigeratingappliances2019"]],
  [/horno|conjuntos de cocci/i, ["ovens"]],
  [/campana/i, ["rangehoods"]],
  [/termo|calentador/i, ["waterheaters"]],
  [/televisor|monitor/i, ["electronicdisplays"]],
  [/tel[eé]fono|m[oó]vil|smartphone|tablet/i, ["smartphonestablets20231669"]],
  [/aire acondicionado/i, ["airconditioners"]],
  [/estufa/i, ["localspaceheaters"]],
];

export const gruposEprel = (familia: string | null | undefined) => GRUPOS.find(([re]) => re.test(familia ?? ""))?.[1] ?? [];

const norm = (texto: string) => texto.toUpperCase().replace(/[^A-Z0-9]/g, "");
// Palabras que MHD añade al modelo y EPREL no lleva: colores, capacidad, códigos internos largos.
const RUIDO = /\b(INOX|BLANCO|NEGRO|NEGRA|CRISTAL|FULL BLACK|BLACK|WHITE|PLATA|SILVER|\d+L|\d{8,}|\d{3}\.\d{4}\.\d{3}|\d{3}\.\d{2,4}\.?)\s*$/i;

export function variantesDeModelo(ref: string | null | undefined): string[] {
  let base = (ref ?? "").trim().replace(/\s+/g, " ");
  const variantes = new Set<string>();
  for (let i = 0; i < 3 && base.length >= 4; i++) {
    variantes.add(base);
    const limpio = base.replace(RUIDO, "").trim();
    if (limpio === base) break;
    base = limpio;
  }
  for (const v of [...variantes]) if (v.includes(" ")) variantes.add(v.replace(/ /g, ""));
  return [...variantes].filter((v) => norm(v).length >= 4 && /\d/.test(v)).slice(0, 3);
}

const marcaCoincide = (deEprel: string | null | undefined, nuestra: string | null | undefined) => {
  const a = norm(deEprel ?? ""), b = norm(nuestra ?? "");
  return !!a && !!b && (a.includes(b) || b.includes(a));
};

type Hit = { modelIdentifier?: string; supplierOrTrademark?: string; eprelRegistrationNumber?: string; energyClass?: string; status?: string };

let ultima = 0;
async function buscar(grupo: string, modelo: string, clave: string): Promise<Hit[]> {
  const params = new URLSearchParams({ _page: "1", _limit: "25", modelIdentifier: modelo });
  for (let intento = 0; intento < 2; intento++) {
    const espera = ultima + 250 - Date.now(); // ≤ 4 por segundo desde esta instancia (el límite es 5)
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultima = Date.now();
    const response = await fetch(`https://eprel.ec.europa.eu/api/products/${grupo}?${params}`, { headers: { Accept: "application/json", "X-API-KEY": clave }, signal: AbortSignal.timeout(20_000) });
    if (response.status === 429) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    if (!response.ok) throw new Error(`EPREL respondió ${response.status} al buscar ${modelo} en ${grupo}`);
    const data = (await response.json()) as { hits?: Hit[] };
    return data.hits ?? [];
  }
  throw new Error("EPREL: demasiadas peticiones");
}

// El modelo de EPREL empieza por el nuestro y lo que sigue va separado (espacio, «/», «-», «.») y no es un color:
// «EOC6P77X 949494813», «GFH 73 Vr.06», «OMEGA 600 X /L» sí; «ACV185602ENFDX» (la X es la versión inox) o
// «NR1 63020 SOS WH» (la blanca) no.
const COLORES = new Set(["X", "IX", "INOX", "SS", "W", "WH", "WHITE", "B", "BK", "BLACK", "N", "NEGRO", "NEGRA", "BLANCO", "BLANCA", "CRISTAL", "ACERO", "S", "SILVER", "G", "GR", "GRIS"]);
export function sufijoAceptable(modeloEprel: string, nuestroNorm: string): boolean {
  let i = 0, consumidos = 0;
  const texto = modeloEprel.toUpperCase();
  while (i < texto.length && consumidos < nuestroNorm.length) {
    if (/[A-Z0-9]/.test(texto[i])) { if (texto[i] !== nuestroNorm[consumidos]) return false; consumidos++; }
    i++;
  }
  if (consumidos < nuestroNorm.length) return false;
  const resto = texto.slice(i);
  if (!resto.trim()) return true;
  if (/^[A-Z0-9]/.test(resto)) return false;
  const primera = resto.split(/[^A-Z0-9]+/).find(Boolean) ?? "";
  return !COLORES.has(primera);
}

export type EprelBuscado = { id: string | null; motivo: string; clase: Awaited<ReturnType<typeof fetchEprelClass>> };

export function elegirCandidato(hits: Hit[], marca: string | null | undefined, ref: string | null | undefined): { hit: Hit | null; motivo: string } {
  const nuestro = norm(ref ?? "");
  const variantes = variantesDeModelo(ref).map(norm);
  const deLaMarca = hits.filter((h) => h.status !== "ARCHIVED" && marcaCoincide(h.supplierOrTrademark, marca) && h.eprelRegistrationNumber);
  const unicos = (lista: Hit[]) => [...new Map(lista.map((h) => [h.eprelRegistrationNumber, h])).values()];
  const exactos = unicos(deLaMarca.filter((h) => { const m = norm(h.modelIdentifier ?? ""); return m === nuestro || variantes.includes(m); }));
  if (exactos.length === 1) return { hit: exactos[0], motivo: "modelo exacto" };
  if (exactos.length > 1) return { hit: null, motivo: `varios registros con el mismo modelo (${exactos.map((h) => h.eprelRegistrationNumber).join(", ")})` };
  const empiezan = unicos(deLaMarca.filter((h) => variantes.some((v) => v.length >= 5 && sufijoAceptable(h.modelIdentifier ?? "", v))));
  if (empiezan.length === 1) return { hit: empiezan[0], motivo: "modelo con sufijo de EPREL" };
  if (empiezan.length > 1) return { hit: null, motivo: `varios modelos posibles: ${empiezan.slice(0, 4).map((h) => h.modelIdentifier).join(", ")}` };
  return { hit: null, motivo: deLaMarca.length ? "ningún modelo de la marca coincide" : hits.length ? "solo hay modelos de otras marcas" : "no está en EPREL" };
}

// La referencia de MHD a veces es de otro producto (la Teka CNL 6815 PLUS venía como «GFG 2 INOX»): el modelo tiene que
// aparecer también en el título de MHD; sin título no se comprueba.
export function modeloEnTitulo(titulo: string | null | undefined, ref: string | null | undefined, modeloEprel: string | null | undefined): boolean {
  if (!titulo) return true;
  const t = norm(titulo);
  const piezas = [...variantesDeModelo(ref).map(norm), norm(modeloEprel ?? "")].filter((pieza) => pieza.length >= 4);
  return piezas.some((pieza) => t.includes(pieza));
}

export async function eprelPorModelo(listing: { nombre_marca: string | null; ref_proved: string | null; nombre_familia?: string | null; titulo?: string | null }): Promise<EprelBuscado> {
  const clave = process.env.EPREL_API_KEY;
  if (!clave) return { id: null, motivo: "Sin clave de la API de EPREL.", clase: null };
  const grupos = gruposEprel(listing.nombre_familia);
  if (!grupos.length) return { id: null, motivo: `Familia sin grupo de EPREL (${listing.nombre_familia ?? "—"}).`, clase: null };
  const variantes = variantesDeModelo(listing.ref_proved);
  if (!variantes.length) return { id: null, motivo: "Sin modelo para buscar en EPREL.", clase: null };
  let ultimoMotivo = "no está en EPREL";
  for (const grupo of grupos) {
    const hits = new Map<string, Hit>();
    for (const variante of variantes) {
      for (const h of await buscar(grupo, variante, clave)) hits.set(`${h.eprelRegistrationNumber}`, h);
      const { hit } = elegirCandidato([...hits.values()], listing.nombre_marca, listing.ref_proved);
      if (hit) break;
    }
    const { hit, motivo } = elegirCandidato([...hits.values()], listing.nombre_marca, listing.ref_proved);
    if (hit?.eprelRegistrationNumber) {
      if (!modeloEnTitulo(listing.titulo, listing.ref_proved, hit.modelIdentifier)) return { id: null, motivo: `Sin EPREL por modelo: la referencia de MHD (${listing.ref_proved}) no aparece en su título.`, clase: null };
      const clase = await fetchEprelClass(hit.eprelRegistrationNumber);
      if (!clase) return { id: null, motivo: `EPREL ${hit.eprelRegistrationNumber} no responde o no tiene clase.`, clase: null };
      return { id: hit.eprelRegistrationNumber, motivo: `EPREL ${hit.eprelRegistrationNumber} buscado por modelo (${hit.supplierOrTrademark} ${hit.modelIdentifier}, ${motivo}).`, clase };
    }
    ultimoMotivo = motivo;
  }
  return { id: null, motivo: `Sin EPREL por modelo: ${ultimoMotivo}.`, clase: null };
}
