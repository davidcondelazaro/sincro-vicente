import type { SupabaseClient } from "@supabase/supabase-js";

// Títulos sin repetir (David, 2026-12-12; docs/IMPORTADOR_PRODUCTOS_MHD.md › Títulos sin repetir). Cada ficha se redacta
// por separado, así que la IA no sabe qué títulos hay ya: se comprueba aquí, al subir. Cada título (el del producto y el
// SEO) se reserva en mhd_importer_titles; si ya lo tiene otro producto, se le añade el color y, si no basta, la referencia del fabricante.
// Si el que lo tiene es del mismo modelo, color, coste y proveedor, no hay con qué distinguirlos: es un posible repetido
// (MHD tiene a veces dos códigos para el mismo aparato) y el nuevo se queda en borrador para revisarlo.

const plain = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// La misma huella que calcula en SQL la migración que rellena la tabla con lo ya publicado.
export const titleKey = (text: string) => plain(text).replace(/[^a-z0-9+]+/g, " ").trim();
const bare = (text: string) => plain(text).replace(/[^a-z0-9+]/g, "");

const IGNORED_COLORS = new Set(["multicolor", "varios", "otro", "otros", "no"]);

function hasModel(title: string, model: string) {
  return bare(title).includes(bare(model.split("#")[0]));
}

// «negro» ya está en «… negra»: se compara cada palabra sin la última vocal.
function hasColor(title: string, color: string) {
  const words = titleKey(title).split(" ");
  return titleKey(color).split(" ").every((part) => {
    const stem = part.length > 3 ? part.replace(/[ao]$/, "") : part;
    return words.some((word) => word === part || (stem !== part && (word === `${stem}a` || word === `${stem}o`)));
  });
}

// El título SEO lleva el modelo cuando es una referencia (una sola palabra con cifras, p. ej. «MJAD4QL/A») y lo lleva el
// título del producto. Los nombres comerciales largos no se pegan detrás (el SEO ya los dice a medias), y si el título
// del producto usa otro nombre (el de Icecat) tampoco: el de MHD puede ser un código interno.
export function metaWithModel(metaTitle: string, title: string, model: string | null | undefined) {
  const code = model?.split("#")[0].trim();
  if (!code || /\s/.test(code) || !/\d/.test(code) || bare(code).length < 3 || !hasModel(title, code) || hasModel(metaTitle, code)) return metaTitle;
  return `${metaTitle} ${code}`;
}

// Referencia del fabricante para distinguir dos títulos iguales (David, 2026-12-12): nunca el EAN ni el código de MHD (el
// SKU). Se prueba en orden y vale la primera que sea un código de verdad: una sola palabra con cifras, que no sea un
// EAN (Icecat pone a veces el EAN como referencia) ni un código interno del proveedor.
export function manufacturerReference(candidates: (string | null | undefined)[], product: { codigo: string; ean: string | null }) {
  const digits = (text: string) => bare(text).replace(/^0+/, "");
  for (const candidate of candidates) {
    const code = candidate?.split("#")[0].trim();
    if (!code || /\s/.test(code) || !/\d/.test(code)) continue;
    const plainCode = bare(code);
    if (plainCode.length < 3 || plainCode === bare(product.codigo) || (product.ean && digits(code) === digits(product.ean))) continue;
    if (/^(\d{8}|\d{12,14})$/.test(plainCode) || /^([a-z]{2}|dsp)\d{6,}$/.test(plainCode)) continue;
    return code;
  }
  return null;
}

// De menos a más: tal cual, con el color y con el color y la referencia. Lo que ya lleva no se repite.
export function titleCandidates(title: string, data: { color?: string | null; reference?: string | null }) {
  const color = data.color && !IGNORED_COLORS.has(titleKey(data.color)) ? data.color : null;
  const withColor = color && !hasColor(title, color) ? `${title} - ${color}` : title;
  const withReference = data.reference && !hasModel(withColor, data.reference) ? `${withColor} ${data.reference}` : withColor;
  return [...new Set([title, withColor, withReference])];
}

// Título aprobado de una ficha (tabla mhd_importer_fixed_titles): al reescribirla o volver a subirla se conserva.
// Para que el importador vuelva a redactarlo, borrar su fila. Sin la tabla no hay ninguno.
export async function approvedTitles(db: SupabaseClient, codigo: string): Promise<{ title: string; metaTitle: string } | null> {
  const { data, error } = await db.from("mhd_importer_fixed_titles").select("title,meta_title").eq("codigo", codigo).maybeSingle();
  if (error) {
    if (/does not exist|schema cache/i.test(error.message)) return null;
    throw new Error(`No se pudo leer el título aprobado: ${error.message}`);
  }
  return data ? { title: data.title, metaTitle: data.meta_title } : null;
}

export type TitleData = { codigo: string; title: string; metaTitle: string; model: string | null; reference: string | null; color: string | null; cost: number | null; supplier: string | null };
type Kind = "titulo" | "seo";
type Holder = { codigo: string; model_key: string; reference_key: string; color_key: string; cost: number | null; supplier: string | null };
export type TitleClaim = {
  title: string; metaTitle: string;
  duplicateOf: string | null; // código de MHD del que no se puede distinguir
  repeated: Kind[]; // títulos que se quedan repetidos porque no hay dato que los distinga
};

export async function claimTitles(db: SupabaseClient, data: TitleData): Promise<TitleClaim> {
  const mine = { codigo: data.codigo, model_key: bare(data.model ?? ""), reference_key: bare(data.reference ?? ""), color_key: titleKey(data.color ?? ""), cost: data.cost, supplier: data.supplier };
  const holderOf = async (kind: Kind, key: string) => {
    const { data: row, error } = await db.from("mhd_importer_titles").select("codigo,model_key,reference_key,color_key,cost,supplier").eq("kind", kind).eq("title_key", key).maybeSingle();
    if (error) throw new Error(`No se pudo comprobar el título: ${error.message}`);
    return row as Holder | null;
  };
  // Reserva el título. Devuelve null si queda para este producto, o quién lo tiene.
  const take = async (kind: Kind, title: string): Promise<Holder | null> => {
    const key = titleKey(title);
    const row = { kind, title_key: key, title, ...mine };
    const { error } = await db.from("mhd_importer_titles").upsert(row, { onConflict: "kind,title_key", ignoreDuplicates: true });
    if (error) throw new Error(`No se pudo reservar el título: ${error.message}`);
    const holder = await holderOf(kind, key);
    if (!holder) throw new Error("No se pudo reservar el título.");
    if (holder.codigo !== data.codigo) {
      // Lo de un producto archivado queda libre: suele ser el sustituto del mismo aparato.
      const { data: owner, error: ownerError } = await db.from("store_shopify_ids").select("status").eq("codigo", holder.codigo).maybeSingle();
      if (ownerError) throw new Error(`No se pudo comprobar el título: ${ownerError.message}`);
      if (owner?.status !== "ARCHIVED") return holder;
    }
    const { error: updateError } = await db.from("mhd_importer_titles").update(row).eq("kind", kind).eq("title_key", key).eq("codigo", holder.codigo);
    if (updateError) throw new Error(`No se pudo reservar el título: ${updateError.message}`);
    return null;
  };
  const sameDevice = (other: Holder) => other.model_key === mine.model_key && other.color_key === mine.color_key
    && (!mine.reference_key || !other.reference_key || other.reference_key === mine.reference_key)
    && mine.cost !== null && other.cost !== null && Number(other.cost) === mine.cost
    // Casi todo lo subido antes del 29-10 no tiene el proveedor apuntado: solo descarta si se saben los dos y difieren.
    && (!mine.supplier || !other.supplier || other.supplier === mine.supplier);

  let duplicateOf: string | null = null;
  const repeated: Kind[] = [];
  const claim = async (kind: Kind, base: string, lastResort?: string) => {
    let candidates = titleCandidates(base, data);
    if (lastResort && !candidates.includes(lastResort)) candidates.push(lastResort);
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      const holder = await take(kind, candidate);
      if (!holder) {
        // Fuera lo que este producto tuviera reservado antes.
        const { error } = await db.from("mhd_importer_titles").delete().eq("kind", kind).eq("codigo", data.codigo).neq("title_key", titleKey(candidate));
        if (error) throw new Error(`No se pudo liberar el título anterior: ${error.message}`);
        return candidate;
      }
      if (index > 0) continue;
      if (sameDevice(holder)) duplicateOf ??= holder.codigo;
      // Si el que lo tiene es del mismo color, añadirlo no distingue nada: se va directo a la referencia.
      if (mine.color_key && holder.color_key === mine.color_key) {
        candidates = titleCandidates(base, { reference: data.reference });
        if (lastResort && !candidates.includes(lastResort)) candidates.push(lastResort);
      }
    }
    repeated.push(kind);
    return base;
  };
  const title = await claim("titulo", data.title);
  // Si ni así queda libre el título SEO, vale el del producto, que ya es único.
  const metaTitle = await claim("seo", metaWithModel(data.metaTitle, data.title, data.model), repeated.length ? undefined : title);
  return { title, metaTitle, duplicateOf, repeated };
}
