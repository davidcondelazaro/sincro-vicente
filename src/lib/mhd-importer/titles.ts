import type { SupabaseClient } from "@supabase/supabase-js";

// Títulos sin repetir (David, 2026-12-12; docs/IMPORTADOR_PRODUCTOS_MHD.md › Títulos sin repetir). Cada ficha se redacta
// por separado, así que la IA no sabe qué títulos hay ya: se comprueba aquí, al subir. Cada título (el del producto y el
// SEO) se reserva en mhd_importer_titles; si ya lo tiene otro producto, se le añade el color y, si no basta, el modelo.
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

// De menos a más: tal cual, con el color y con el color y el modelo. Lo que ya lleva no se repite.
export function titleCandidates(title: string, data: { color?: string | null; model?: string | null }) {
  const color = data.color && !IGNORED_COLORS.has(titleKey(data.color)) ? data.color : null;
  const withColor = color && !hasColor(title, color) ? `${title} - ${color}` : title;
  const model = data.model?.split("#")[0];
  const withModel = model && bare(model).length >= 3 && !hasModel(withColor, model) ? `${withColor} ${model}` : withColor;
  return [...new Set([title, withColor, withModel])];
}

export type TitleData = { codigo: string; title: string; metaTitle: string; model: string | null; color: string | null; cost: number | null; supplier: string | null };
type Kind = "titulo" | "seo";
type Holder = { codigo: string; model_key: string; color_key: string; cost: number | null; supplier: string | null };
export type TitleClaim = {
  title: string; metaTitle: string;
  duplicateOf: string | null; // código de MHD del que no se puede distinguir
  repeated: Kind[]; // títulos que se quedan repetidos porque no hay dato que los distinga
};

export async function claimTitles(db: SupabaseClient, data: TitleData): Promise<TitleClaim> {
  const mine = { codigo: data.codigo, model_key: bare(data.model ?? ""), color_key: titleKey(data.color ?? ""), cost: data.cost, supplier: data.supplier };
  const holderOf = async (kind: Kind, key: string) => {
    const { data: row, error } = await db.from("mhd_importer_titles").select("codigo,model_key,color_key,cost,supplier").eq("kind", kind).eq("title_key", key).maybeSingle();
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
    && mine.cost !== null && other.cost !== null && Number(other.cost) === mine.cost
    // Casi todo lo subido antes del 29-10 no tiene el proveedor apuntado: solo descarta si se saben los dos y difieren.
    && (!mine.supplier || !other.supplier || other.supplier === mine.supplier);

  let duplicateOf: string | null = null;
  const repeated: Kind[] = [];
  const claim = async (kind: Kind, base: string) => {
    const candidates = titleCandidates(base, data);
    for (const candidate of candidates) {
      const holder = await take(kind, candidate);
      if (!holder) {
        // Fuera lo que este producto tuviera reservado antes.
        const { error } = await db.from("mhd_importer_titles").delete().eq("kind", kind).eq("codigo", data.codigo).neq("title_key", titleKey(candidate));
        if (error) throw new Error(`No se pudo liberar el título anterior: ${error.message}`);
        return candidate;
      }
      if (candidate === base && sameDevice(holder)) duplicateOf ??= holder.codigo;
    }
    repeated.push(kind);
    return candidates[candidates.length - 1];
  };
  const title = await claim("titulo", data.title);
  const metaTitle = await claim("seo", metaWithModel(data.metaTitle, data.title, data.model));
  return { title, metaTitle, duplicateOf, repeated };
}
