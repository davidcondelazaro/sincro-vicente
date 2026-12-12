// Pieza del importador: crea en Shopify, en BORRADOR, el producto que montó el procesador (una prueba guardada en
// mhd_importer_product_runs). Sube las fotos ya tratadas, la etiqueta energética en PNG y los PDF con su nombre
// normalizado y los vídeos, y lo crea todo de una vez con `productSet`: textos, SEO, colecciones (tipo, etiquetas, proveedor),
// categoría, variante, stock por ubicación y metacampos. Nunca publica. Si el producto (mismo código de MHD) ya se creó
// antes, lo ACTUALIZA solo si se pide (`overwrite`), conservando su dirección y su estado. Ver docs/IMPORTADOR_PRODUCTOS_MHD.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { STORE_RULES, type ProcessedProduct } from "./processor";
import { fetchIcecatDocument, type IcecatConfig } from "./sources";
import { mediaBytes, releaseUploadedVideos, videoBytes } from "./media-store";
import { SHOPIFY_CATEGORY_BY_FAMILY } from "./shopify-categories";
import { noTrace, type Trace } from "./trace";
import { shopifyGraphql, type ShopifyConfig } from "./store-filters";
import { FREE_SHIPPING_TAG, withFreeShipping } from "./free-shipping";
import { ID_PRODUCT_FIELDS, rememberShopifyIds, rememberShopifyStatus, storeProductsByEan } from "./shopify-ids";
import { readWarrantyBlock, refurbishedTitle, warrantyTypesFromBlock } from "./warranty-types";
import { isRefurbished, keepRefurbishedInDraft } from "./refurbished";
import { productLock } from "./locks";
import { purchaseCost } from "./purchase-cost";
import { hasMargin, isApproved, marginPct, type Approval } from "./margin";
import { marginMinPct } from "./margin-brake";
import { approvedTitles, claimTitles, manufacturerReference, type TitleData } from "./titles";

// Título y título SEO con los que se sube (titles.ts): los que no tenga ya otro producto. Sin la tabla (migración sin
// aplicar) se sube con los redactados y se avisa, para no parar las altas.
async function uniqueTitles(db: SupabaseClient, trace: Trace, product: ProcessedProduct, brand: string | null, cost: number | null, mhdReference: string | null): Promise<{ title: string; metaTitle: string; duplicateOf: string | null; repeated: string[] }> {
  const approved = await approvedTitles(db, product.codigo);
  if (approved) {
    await trace.step("Título aprobado", async () => approved, (result) => `Se conserva «${result.title}» · SEO «${result.metaTitle}»`);
    return { ...approved, duplicateOf: null, repeated: [] };
  }
  const official = (text: string) => (brand ? withOfficialBrand(text, brand) : text);
  const shop = product.shopify;
  const color = product.filters?.["filtro.color"];
  const data: TitleData = {
    codigo: product.codigo, title: official(shop.title), metaTitle: official(shop.seo.title), model: product.model || null,
    reference: manufacturerReference([product.sources?.icecatPartCode, mhdReference, product.model], { codigo: product.codigo, ean: product.ean }),
    color: typeof color === "string" ? color : null, cost, supplier: shop.metafields.find((item) => item.namespace === "custom" && item.key === "proveedor_codigo")?.value ?? null,
  };
  try {
    const claim = await trace.step("Títulos sin repetir", () => claimTitles(db, data), (result) => (result.title === data.title && result.metaTitle === data.metaTitle ? "sin cambios" : `«${result.title}» · SEO «${result.metaTitle}»`));
    if (claim.repeated.length) trace.event("aviso", "Títulos sin repetir", `El título ${claim.repeated.map((kind) => (kind === "seo" ? "SEO" : "del producto")).join(" y el ")} ya lo tiene otro producto y no hay color ni referencia del fabricante que los distinga.`);
    return claim;
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (!/mhd_importer_titles/.test(message) || !/does not exist|schema cache/i.test(message)) throw caught;
    trace.event("aviso", "Títulos sin repetir", "Falta la tabla mhd_importer_titles (migración sin aplicar): se sube sin comprobar.");
    return { title: data.title, metaTitle: data.metaTitle, duplicateOf: null, repeated: [] };
  }
}

// Regla de David (2026-10-26): los productos con revisión pendiente se suben igual, como borrador, y se revisan antes de
// publicar. Llevan esta etiqueta mientras estén pendientes en la cola; al marcarlos «Está bien» se quita.
export const REVIEW_TAG = "Revisar antes de publicar";
export async function setReviewTag(shopify: ShopifyConfig, productId: string, pending: boolean) {
  const mutation = pending ? "tagsAdd" : "tagsRemove";
  const result = await shopifyGraphql<Record<string, { userErrors: { message: string }[] }>>(shopify, `mutation($id: ID!, $tags: [String!]!) { ${mutation}(id: $id, tags: $tags) { userErrors { message } } }`, { id: productId, tags: [REVIEW_TAG] });
  const errors = result[mutation]?.userErrors ?? [];
  if (errors.length) throw new Error(errors.map((item) => item.message).join(" "));
}

type UserError = { field: string[] | null; message: string };
type Upload = { filename: string; mimeType: string; bytes: Uint8Array; resource: "IMAGE" | "FILE" | "VIDEO" };

function check(errors: UserError[], what: string) { if (errors.length) throw new Error(`${what}: ${errors.map((error) => `${error.field?.join(".") ?? ""} ${error.message}`.trim()).join("; ")}`); }

// Subida en dos pasos: Shopify da un destino temporal y allí se envía el archivo; devuelve la URL para usarla después.
async function stagedUpload(config: ShopifyConfig, files: Upload[]) {
  if (!files.length) return [];
  const data = await shopifyGraphql<{ stagedUploadsCreate: { stagedTargets: { url: string; resourceUrl: string; parameters: { name: string; value: string }[] }[]; userErrors: UserError[] } }>(config,
    `mutation($input: [StagedUploadInput!]!) { stagedUploadsCreate(input: $input) { stagedTargets { url resourceUrl parameters { name value } } userErrors { field message } } }`,
    { input: files.map((file) => ({ filename: file.filename, mimeType: file.mimeType, resource: file.resource, httpMethod: "POST", fileSize: String(file.bytes.byteLength) })) });
  check(data.stagedUploadsCreate.userErrors, "No se pudo preparar la subida");
  const targets = data.stagedUploadsCreate.stagedTargets;
  await Promise.all(files.map(async (file, index) => {
    const target = targets[index]; const form = new FormData();
    for (const parameter of target.parameters) form.append(parameter.name, parameter.value);
    form.append("file", new Blob([Buffer.from(file.bytes)], { type: file.mimeType }), file.filename);
    const response = await fetch(target.url, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`No se pudo subir ${file.filename} (HTTP ${response.status}).`);
  }));
  return targets.map((target) => target.resourceUrl);
}

// Límites de Shopify (comprobado 2026-10-26: un PDF de 35 MB devuelve «EntityTooLarge»): 20 MB para archivos que no
// son imagen ni vídeo y para imágenes; 1 GB para vídeos (los vídeos ya se limitan antes a 50 MB, el máximo del
// almacenamiento: videos.ts).
export const SHOPIFY_MAX_FILE_BYTES = 20_000_000;
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1).replace(".", ",")} MB`;

// PDF de más de 20 MB: no se sube, sin intentar comprimirlo (David, 2026-10-26: «tan grandes, fuera»). Probado: un ZIP
// le quita un 2 % y limpiarlo con MuPDF, un 8 %; no compensa.
function fitDocument(bytes: Uint8Array): { bytes: Uint8Array | null; note: string | null } {
  if (bytes.byteLength <= SHOPIFY_MAX_FILE_BYTES) return { bytes, note: null };
  return { bytes: null, note: `demasiado grande para Shopify (${mb(bytes.byteLength)}; máximo 20 MB): no se sube.` };
}

// Archivos que se enlazan desde metacampos (etiqueta, PDF): se crean en Archivos de Shopify con su nombre.
async function createFiles(config: ShopifyConfig, files: { originalSource: string; filename: string; contentType: "IMAGE" | "FILE" | "VIDEO"; alt?: string }[]) {
  if (!files.length) return [];
  const data = await shopifyGraphql<{ fileCreate: { files: { id: string }[]; userErrors: UserError[] } }>(config,
    `mutation($files: [FileCreateInput!]!) { fileCreate(files: $files) { files { id } userErrors { field message } } }`,
    { files: files.map((file) => ({ ...file, duplicateResolutionMode: "APPEND_UUID" })) });
  check(data.fileCreate.userErrors, "No se pudieron crear los archivos");
  return data.fileCreate.files.map((file) => file.id);
}

// Archivos que se enlazan desde metacampos (etiqueta, PDF, vídeos de marca): se suben una sola vez. La huella del
// contenido se guarda en mhd_importer_shopify_files; si ya está, se reutiliza el archivo de Shopify.
async function uploadOnce(deps: { db: SupabaseClient; shopify: ShopifyConfig }, file: Upload & { kind: string; alt?: string; sourceUrl?: string | null }) {
  const hash = createHash("sha1").update(file.bytes).digest("hex");
  const { data: known, error } = await deps.db.from("mhd_importer_shopify_files").select("shopify_file_id").eq("hash", hash).maybeSingle();
  if (error) throw error;
  if (known) return known.shopify_file_id as string;
  const [url] = await stagedUpload(deps.shopify, [file]);
  const [id] = await createFiles(deps.shopify, [{ originalSource: url, filename: file.filename, contentType: file.resource, ...(file.alt ? { alt: file.alt } : {}) }]);
  // Con varios productos a la vez, otro puede haber subido el mismo archivo mientras tanto: vale el primero que se guardó.
  const { error: saveError } = await deps.db.from("mhd_importer_shopify_files").upsert({ hash, shopify_file_id: id, filename: file.filename, kind: file.kind, source_url: file.sourceUrl ?? null }, { onConflict: "hash", ignoreDuplicates: true });
  if (saveError) throw saveError;
  const { data: saved, error: readError } = await deps.db.from("mhd_importer_shopify_files").select("shopify_file_id").eq("hash", hash).single();
  if (readError) throw readError;
  return saved.shopify_file_id as string;
}

// Vídeo de marca: si su huella (meta.hash, sacada al prepararlo) ya está subida y el archivo sigue en Shopify, se
// reutiliza sin leer el mp4; si no, se lee (o se vuelve a descargar si ya se liberó: videoBytes) y se sube una vez.
type VideoMedia = { id: string; filename: string; storage_path?: string | null; bytes?: string | null; meta: unknown };
async function brandVideoId(deps: { db: SupabaseClient; shopify: ShopifyConfig; icecat: IcecatConfig }, item: VideoMedia) {
  const meta = (item.meta ?? {}) as Record<string, string>;
  if (meta.hash) {
    const { data: known } = await deps.db.from("mhd_importer_shopify_files").select("shopify_file_id").eq("hash", meta.hash).maybeSingle();
    if (known) {
      const alive = (await shopifyGraphql<{ node: { id: string } | null }>(deps.shopify, `query($id: ID!) { node(id: $id) { id } }`, { id: known.shopify_file_id })).node;
      if (alive) return known.shopify_file_id as string;
      await deps.db.from("mhd_importer_shopify_files").delete().eq("hash", meta.hash);
    }
  }
  return uploadOnce(deps, { filename: item.filename, mimeType: "video/mp4", bytes: await videoBytes(deps.db, deps.icecat, item), resource: "VIDEO", kind: "video_marca", alt: meta.description || item.filename, sourceUrl: meta.sourceUrl ?? null });
}

// Tras subirlos, los mp4 de la prueba se borran del almacenamiento (releaseUploadedVideos). Si falla, la subida vale
// igual: quedan guardados y los borrará la próxima pasada.
async function releaseVideos(db: SupabaseClient, t: Trace, videos: VideoMedia[]) {
  if (!videos.some((item) => item.storage_path || item.bytes)) return;
  try {
    const freed = await releaseUploadedVideos(db, videos);
    t.event("decision", "Shopify: vídeos", `${freed} vídeo${freed === 1 ? "" : "s"} ya en Shopify: borrado${freed === 1 ? "" : "s"} del almacenamiento.`);
  } catch (caught) {
    t.event("aviso", "Shopify: vídeos", `No se pudieron borrar del almacenamiento: ${caught instanceof Error ? caught.message : String(caught)}`);
  }
}

let locationsCache: { at: number; nodes: { id: string; name: string }[] } | null = null;
async function storeLocations(shopify: ShopifyConfig) {
  if (!locationsCache || Date.now() - locationsCache.at > 3_600_000) locationsCache = { at: Date.now(), nodes: (await shopifyGraphql<{ locations: { nodes: { id: string; name: string }[] } }>(shopify, `{ locations(first: 20) { nodes { id name } } }`)).locations.nodes };
  return locationsCache.nodes;
}

// Nombre oficial de cada marca (David, 2026-10-28): el título de su colección de marca, la que le toca por proveedor
// como en el tema (theme-enterprise-vicente/snippets/marca-handle.liquid: mismas variantes juntadas). La IA a veces
// escribe la marca como Icecat o MHD («Viewsonic», «Nox»); antes de guardar se corrige su primera aparición en el
// título y el meta título (las siguientes suelen ser parte del modelo: «Dell DELL-SA224-BK»). Se lee una vez por hora.
const VENDOR_ALIASES: Record<string, string> = { "polk-audio": "polk", roomba: "irobot", "irobot-roomba": "irobot", "fonestar-sistem": "fonestar", startechcom: "startech", "western-digital-wd": "western-digital", "dahua-technology": "dahua", "wp-european-cabling-solution": "wp", be: "be-quiet", unyka: "unykach", "phoenix-technologies": "phoenix", "alfa-hogar": "alfa", "ruijie-networks": "ruijie", "qcharx-international": "qcharx", "tenda-co-ltd": "tenda", "madcow-entertainment": "madcow", "k-rcher": "karcher" };
const handleize = (text: string) => text.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
let brandsCache: { at: number; byHandle: Map<string, string> } | null = null;
async function officialBrand(shopify: ShopifyConfig, vendor: string) {
  if (!brandsCache || Date.now() - brandsCache.at > 3_600_000) {
    const byHandle = new Map<string, string>();
    type Page = { collections: { nodes: { handle: string; title: string; tipo: { value: string } | null; marca: { value: string } | null }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
    let after: string | null = null;
    do {
      const page: Page = await shopifyGraphql<Page>(shopify, `query($after: String) { collections(first: 250, after: $after) { nodes { handle title tipo: metafield(namespace: "custom", key: "tipo_coleccion") { value } marca: metafield(namespace: "custom", key: "es_marca") { value } } pageInfo { hasNextPage endCursor } } }`, { after });
      for (const node of page.collections.nodes) if (node.tipo?.value === "marca" || node.marca?.value === "true") byHandle.set(node.handle, node.title);
      after = page.collections.pageInfo.hasNextPage ? page.collections.pageInfo.endCursor : null;
    } while (after);
    brandsCache = { at: Date.now(), byHandle };
  }
  const handle = handleize(vendor);
  return brandsCache.byHandle.get(VENDOR_ALIASES[handle] ?? handle) ?? null;
}
// Sin distinguir tildes ni mayúsculas: «Corbero» y «CORBERO» pasan a «Corberó».
const LOOSE: Record<string, string> = { a: "aáàä", e: "eéèë", i: "iíìï", o: "oóòö", u: "uúùü", n: "nñ", c: "cç" };
export function withOfficialBrand(text: string, brand: string) {
  const pattern = [...brand.normalize("NFD").replace(/[\u0300-\u036f]/g, "")].map((char) => { const set = LOOSE[char.toLowerCase()]; return set ? `[${set}${set.toUpperCase()}]` : char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }).join("");
  return text.replace(new RegExp(`(^|[^\\p{L}\\p{N}])(${pattern})(?=$|[^\\p{L}\\p{N}])`, "iu"), (_match, before: string) => before + brand);
}

// Todos los canales de venta de la tienda (David, 2026-10-27: «activar el producto en todos los canales»). Hoy son
// «Online Store» y «Shop»; si se instala otro (Google, Meta, punto de venta), entra solo. Se leen una vez por hora.
let channelsCache: { at: number; ids: string[] } | null = null;
export async function publishToStoreChannels(shopify: ShopifyConfig, productId: string) {
  if (!channelsCache || Date.now() - channelsCache.at > 3_600_000) channelsCache = { at: Date.now(), ids: (await shopifyGraphql<{ publications: { nodes: { id: string }[] } }>(shopify, `{ publications(first: 50) { nodes { id } } }`)).publications.nodes.map((item) => item.id) };
  const data = await shopifyGraphql<{ publishablePublish: { userErrors: UserError[] } }>(shopify, `mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { field message } } }`, { id: productId, input: channelsCache.ids.map((publicationId) => ({ publicationId })) });
  check(data.publishablePublish.userErrors, "Shopify no añadió el producto a sus canales de venta");
}

// Colocación en el árbol nuevo (docs/IMPORTADOR_PRODUCTOS_MHD.md, «Colocación al subir»): la subfamilia de MHD (o la
// nuestra si está recolocada) da la familia; en store_collections, su padre es el grupo y su apartado, el apartado. Se
// leen una vez por hora. Sin familia del árbol el producto no se sube: quedaría fuera de todas las colecciones.
// El tipo de producto de Shopify es el nombre de la familia (David, 2026-10-27): sale como filtro «Categoría» en las
// colecciones y el «Tipo» de la ficha enlaza a su familia.
type Placement = { apartado: string; grupo: string; familia: string; familyTitle: string };
let treeCache: { at: number; byHandle: Map<string, Placement>; bySubfamily: Map<string, Placement & { perProduct: boolean }>; byCategory: Map<string, Placement> } | null = null;
// Colocación en el árbol nuevo (David, 2026-10-28):
// 0. La familia elegida a mano para el producto (store_product_family_overrides), si la tiene.
// 1. Si la categoría de Icecat del producto está en store_icecat_category_map, manda esa familia: la fila de su
//    subfamilia y, si no hay, la de toda la tienda (alfombrillas, docks, tóner en «Cartuchos»…). Vale para los nuevos.
// 2. Si no, la familia de su subfamilia de MHD (store_mhd_subfamily_map), con la recolocación del producto si la tiene
//    (mhd_importer_subfamily_overrides, la misma que usa el procesado).
// 3. En los cajones de sastre (`per_product`) una categoría que no está en la tabla, o no tener Icecat, deja el producto
//    en la familia de la subfamilia con `doubtful`: la subida lo pone en borrador y a revisión.
async function treePlacement(db: SupabaseClient, product: { codigo: string; subfamily: string | null; ean: string | null }): Promise<(Placement & { doubtful?: string }) | null> {
  if (!treeCache || Date.now() - treeCache.at > 3_600_000) {
    const [{ data: map, error: mapError }, { data: collections, error: collectionsError }, { data: categories, error: categoriesError }] = await Promise.all([
      db.from("store_mhd_subfamily_map").select("mhd_subfamily_code,collection_handle,per_product").not("collection_handle", "is", null),
      db.from("store_collections").select("handle,title,parent_handle,apartado_handle"),
      db.from("store_icecat_category_map").select("icecat_category,mhd_subfamily_code,collection_handle"),
    ]);
    if (mapError) throw mapError;
    if (collectionsError) throw collectionsError;
    if (categoriesError) throw categoriesError;
    const byHandle = new Map((collections as { handle: string; title: string; parent_handle: string | null; apartado_handle: string | null }[]).map((row) => [row.handle, row]));
    const place = (handle: string): Placement | null => { const family = byHandle.get(handle); return family?.parent_handle && family.apartado_handle ? { apartado: family.apartado_handle, grupo: family.parent_handle, familia: handle, familyTitle: family.title } : null; };
    const bySubfamily = new Map<string, Placement & { perProduct: boolean }>();
    for (const row of map as { mhd_subfamily_code: string; collection_handle: string; per_product: boolean }[]) {
      const placed = place(row.collection_handle);
      if (placed) bySubfamily.set(row.mhd_subfamily_code, { ...placed, perProduct: row.per_product });
    }
    const byCategory = new Map<string, Placement>();
    // Clave «categoría|subfamilia» (o «categoría|» si vale para toda la tienda).
    for (const row of categories as { icecat_category: string; mhd_subfamily_code: string | null; collection_handle: string }[]) {
      const placed = place(row.collection_handle);
      if (placed) byCategory.set(`${row.icecat_category}|${row.mhd_subfamily_code ?? ""}`, placed);
    }
    const placedByHandle = new Map<string, Placement>();
    for (const handle of byHandle.keys()) { const placed = place(handle); if (placed) placedByHandle.set(handle, placed); }
    treeCache = { at: Date.now(), byHandle: placedByHandle, bySubfamily, byCategory };
  }
  // 0. Familia elegida a mano para este producto (store_product_family_overrides): manda sobre todo.
  const { data: chosen, error: chosenError } = await db.from("store_product_family_overrides").select("collection_handle").eq("codigo", product.codigo).maybeSingle();
  if (chosenError) throw chosenError;
  const byHand = chosen ? treeCache.byHandle.get(chosen.collection_handle) ?? null : null;
  if (byHand) return byHand;
  const { data: cached, error: cacheError } = product.ean ? await db.from("mhd_importer_source_cache").select("payload").eq("source", "icecat").eq("source_key", product.ean).maybeSingle() : { data: null, error: null };
  if (cacheError) throw cacheError;
  const payload = cached?.payload as { data?: unknown } | null;
  const category = ((payload?.data ?? payload) as { GeneralInfo?: { Category?: { Name?: { Value?: string } } } } | null)?.GeneralInfo?.Category?.Name?.Value ?? null;
  const { data: moved, error: movedError } = await db.from("mhd_importer_subfamily_overrides").select("cod_subfamilia").eq("codigo", product.codigo).maybeSingle();
  if (movedError) throw movedError;
  const subfamily = moved?.cod_subfamilia ?? product.subfamily;
  const byCategory = category ? treeCache.byCategory.get(`${category}|${subfamily ?? ""}`) ?? treeCache.byCategory.get(`${category}|`) ?? null : null;
  if (byCategory) return byCategory;
  const bySubfamily = subfamily ? treeCache.bySubfamily.get(subfamily) ?? null : null;
  if (!bySubfamily) return null;
  const { perProduct, ...placement } = bySubfamily;
  if (!perProduct) return placement;
  return { ...placement, doubtful: category ? `Cajón de sastre de MHD: la categoría de Icecat «${category}» no tiene familia en la tabla.` : "Cajón de sastre de MHD sin categoría de Icecat: hay que elegirle familia." };
}

async function releaseProductRedirects(deps: { db: SupabaseClient; shopify: ShopifyConfig }, handle: string) {
  const path = `/products/${handle}`;
  const found = await shopifyGraphql<{ urlRedirects: { nodes: { id: string; path: string }[] } }>(deps.shopify, `query($q: String!) { urlRedirects(first: 10, query: $q) { nodes { id path } } }`, { q: `path:"${path}"` });
  const own = found.urlRedirects.nodes.filter((item) => item.path === path);
  for (const item of own) {
    const data = await shopifyGraphql<{ urlRedirectDelete: { userErrors: UserError[] } }>(deps.shopify, `mutation($id: ID!) { urlRedirectDelete(id: $id) { userErrors { field message } } }`, { id: item.id });
    check(data.urlRedirectDelete.userErrors, `Shopify no quitó la redirección de ${path}`);
  }
  const { error } = await deps.db.from("store_redirects").update({ status: "descartada", note: `El producto vuelve a estar en la tienda (${new Date().toISOString().slice(0, 10)}): su URL ya no se redirige.`, updated_at: new Date().toISOString() }).eq("origin", path);
  if (error) throw new Error(`No se pudo actualizar la base de redirecciones: ${error.message}`);
  // Para el resumen diario (2026-11-17): cada redirección quitada porque el producto vuelve.
  if (own.length) await deps.db.from("mhd_sync_events").insert({ sync: "redirecciones", kind: "quitada", detail: { origen: path, motivo: "el producto vuelve a la tienda", cuantas: own.length } }).then(() => undefined, () => undefined);
  return own.length;
}

// Etiquetas que se conservan al pisar un producto (David, 2026-10-27): de ellas cuelgan las colecciones Ofertas y
// Novedades, y «PortesGratis» (David, 2026-12-09: portes gratis a península, ver delivery-options-sync.ts). Las demás (las de categoría del árbol viejo, SuperOferta, Descatalogado…) se quitan. «Promociones» se quitó
// el 2026-10-28: las promociones son colecciones de Shopify dadas de alta a mano (docs/promociones.md del tema).
const KEEP_TAGS = new Set(["Oferta", "Novedad", FREE_SHIPPING_TAG]);
// Subida de vídeos mp4 a Shopify (ver la parte de vídeos de createShopifyDraft). Vuelta a true el 2026-11-16 con el
// plan Advanced; los productos subidos sin vídeos los recibe la tanda «solo vídeos» (uploadShopifyVideos).
const UPLOAD_VIDEOS = true;

// Lo ya subido no se reescribe sin pedirlo (David, 2026-10-30): la subida pisa casi toda la ficha, también lo arreglado a
// mano en Shopify. `overwrite` solo llega de una tanda «Reescribir» o del aviso del botón de una prueba. Los archivados sí
// pasan: si MHD los vuelve a traer se reactivan (ver «Vuelta de un archivado» en docs/SINCRONIZACIONES_MHD.md).
export const ALREADY_UPLOADED = "Ya está en Shopify: no se reescribe para no pisar lo arreglado a mano.";

export async function createShopifyDraft(deps: { db: SupabaseClient; shopify: ShopifyConfig; icecat: IcecatConfig; trace?: Trace; overwrite?: boolean }, runId: string) {
  const t = deps.trace ?? noTrace;
  const { data: run, error } = await deps.db.from("mhd_importer_product_runs").select("id,codigo,status,result,shopify_product_id").eq("id", runId).single();
  if (error) throw error;
  if (run.status !== "ok" || !run.result) throw new Error("Esta prueba no tiene un producto montado.");
  const locked = await productLock(deps.db, run.codigo); if (locked) throw new Error(locked);
  const product = run.result as ProcessedProduct; const shop = product.shopify;
  if (product.contentBlocked) throw new Error("La ficha tiene afirmaciones sin respaldo en los datos (ver avisos): rehazla antes de guardarla en Shopify.");
  // Cola de revisión (2026-10-26): lo marcado «No importar» no se sube a Shopify.
  const { data: decision, error: decisionError } = await deps.db.from("mhd_importer_review_items").select("status,note").eq("codigo", product.codigo).maybeSingle();
  if (decisionError) throw decisionError;
  if (decision?.status === "no_importar") throw new Error(`Marcado «No importar» en la cola de revisión${decision.note ? `: ${decision.note}` : ""}.`);
  const { data: queued, error: queueError } = await deps.db.from("mhd_importer_review_queue").select("pending").eq("codigo", product.codigo).maybeSingle();
  if (queueError) throw queueError;
  let reviewPending = Boolean(queued?.pending);
  const placement = await t.step("Colocación en el árbol", () => treePlacement(deps.db, { codigo: product.codigo, subfamily: product.family.subfamilyCode, ean: shop.variant.barcode ?? null }), (result) => (result ? `${result.apartado} › ${result.grupo} › ${result.familia}${result.doubtful ? " (dudosa)" : ""}` : "Sin familia del árbol"));
  if (!placement) throw new Error(`La subfamilia ${product.family.subfamilyName ?? product.family.subfamilyCode} no tiene familia en el árbol nuevo: no se sube.`);
  if (placement.doubtful) { t.event("aviso", "Colocación en el árbol", placement.doubtful); reviewPending = true; }
  // ¿Ya existe en Shopify? Primero la propia prueba; si no, cualquier prueba anterior del mismo código de MHD.
  let existingId = run.shopify_product_id as string | null;
  if (!existingId) {
    const { data: previous, error: previousError } = await deps.db.from("mhd_importer_product_runs").select("shopify_product_id").eq("codigo", product.codigo).not("shopify_product_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (previousError) throw previousError;
    existingId = previous?.shopify_product_id ?? null;
  }
  // Si no lo creó el importador, se busca por EAN: es un producto que ya tenía la tienda y se REFRESCA (decidido
  // 2026-10-23): se pisa el contenido (título, SEO, textos, fotos, filtros y metacampos) y se conserva la dirección, la
  // disponibilidad y la prioridad. Desde el 2026-10-27 también reciben de MHD el precio, el stock, el SKU (código de
  // MHD), el EAN y la venta sin stock (ver la variante, abajo).
  let refresh = false;
  if (!existingId && shop.variant.barcode) {
    // Preguntado a Shopify en el momento (desde el 2026-10-29, sin espejo).
    const found = await t.step("Shopify: buscar por EAN", () => storeProductsByEan(deps.shopify, shop.variant.barcode!), (rows) => `${rows.length} con este EAN`);
    if (found.some((row) => row.status !== "ARCHIVED") && !deps.overwrite) throw new Error(ALREADY_UPLOADED);
    let products = found.map((row) => row.id);
    // Varios con el mismo EAN (duplicados de la tienda antigua; en MHD no se repite ninguno): se refresca uno y los demás
    // se archivan (David, 2026-10-27). Se queda el activo; si no, el borrador; y entre iguales, el más antiguo.
    if (products.length > 1) {
      const rank = (status: string) => ({ ACTIVE: 0, DRAFT: 1 } as Record<string, number>)[status] ?? 2;
      const ordered = [...found].sort((a, b) => rank(a.status) - rank(b.status) || a.createdAt.localeCompare(b.createdAt));
      const keep = ordered[0]?.id ?? products[0];
      const others = found.filter((row) => row.id !== keep && row.status !== "ARCHIVED").map((row) => row.id);
      await t.step("Duplicados por EAN", async () => {
        for (const id of others) {
          const archived = await shopifyGraphql<{ productUpdate: { userErrors: UserError[] } }>(deps.shopify, `mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { field message } } }`, { p: { id, status: "ARCHIVED" } });
          check(archived.productUpdate.userErrors, "Shopify no archivó el duplicado");
          await rememberShopifyStatus(deps.db, id, "ARCHIVED");
        }
        return others.length;
      }, (count) => `EAN ${shop.variant.barcode} en ${products.length} productos: se refresca ${keep.split("/").pop()}${count ? ` y se ${count === 1 ? "archiva 1" : `archivan ${count}`}` : ""}${products.length - 1 - count ? ` (${products.length - 1 - count} ya archivado${products.length - 2 - count ? "s" : ""})` : ""}`);
      products = [keep];
    }
    if (products[0]) { existingId = products[0]; refresh = true; }
  }
  type ExistingVariant = { id: string; price: string; compareAtPrice: string | null; sku: string | null; barcode: string | null; inventoryPolicy: string };
  const existing = existingId ? (await shopifyGraphql<{ product: { id: string; handle: string; status: string; tags: string[]; variants: { nodes: ExistingVariant[] } } | null }>(deps.shopify, `query($id: ID!) { product(id: $id) { id handle status tags variants(first: 2) { nodes { id price compareAtPrice sku barcode inventoryPolicy } } } }`, { id: existingId })).product : null;
  if (existing && existing.status !== "ARCHIVED" && !deps.overwrite) throw new Error(ALREADY_UPLOADED);
  // Un producto activo (publicado) nunca recibe lo de negocio del importador, lo haya creado él o no.
  if (existing?.status === "ACTIVE") refresh = true;
  if (refresh && existing && existing.variants.nodes.length !== 1) throw new Error("El producto que ya tiene la tienda tiene varias variantes: el refresco solo cubre productos de una variante.");
  const { data: media, error: mediaError } = await deps.db.from("mhd_importer_media").select("id,role,position,filename,content_type,bytes,storage_path,meta").eq("run_id", runId).order("position");
  if (mediaError) throw mediaError;

  // Ubicaciones por nombre (se leen una vez cada hora).
  const locations = await storeLocations(deps.shopify);
  // Por nombre; si no aparece, el identificador fijo de STORE_RULES.locationIds (que también debe existir).
  const locationId = (name: string) => { const found = locations.find((location) => location.name === name) ?? locations.find((location) => location.id === STORE_RULES.locationIds[name]); if (!found) throw new Error(`No existe la ubicación «${name}» en Shopify.`); return found.id; };

  // 1) a 3) a la vez (2026-10-26), cada parte con su tiempo en el registro de los procesos: fotos de la galería, en su
  // orden; etiqueta energética y PDF, como archivos para sus metacampos; vídeos (decidido 2026-10-23): el del
  // producto, en la galería después de las fotos del producto; los de marca, en `custom.videos`. Cada vídeo se sube una
  // sola vez: si su huella ya está en mhd_importer_shopify_files, se reutiliza.
  const photos = (media ?? []).filter((item) => item.role === "image").sort((a, b) => a.position - b.position);
  const label = (media ?? []).find((item) => item.role === "energy_label");
  // Vídeos mp4 parados del 2026-10-27 al 2026-11-16 (tope de 250 del plan de desarrollo); con el plan Advanced (5.000)
  // vuelven. Los de YouTube no cuentan: van enlazados en `custom.icecat`.
  const videos = UPLOAD_VIDEOS ? (media ?? []).filter((item) => item.role === "video").sort((a, b) => a.position - b.position) : [];
  const meta = (item: { meta: unknown }) => item.meta as Record<string, string>;
  const productVideos = videos.filter((item) => meta(item).kind === "producto").slice(0, 1);
  const brandVideos = videos.filter((item) => !productVideos.includes(item));
  let videosDeferred = 0; // vídeos que no entraron por el tope de Shopify (los pone luego una tanda «solo vídeos»)
  const [photoUrls, { labelId, documentIds }, { productVideoUrls, videoIds }] = await Promise.all([
    t.step("Shopify: subir fotos", async () => stagedUpload(deps.shopify, await Promise.all(photos.map(async (item) => {
      const bytes = await mediaBytes(deps.db, item);
      // Tratadas quedan en ~0,5 MB como mucho; por si acaso, una foto de más de 20 MB no se puede subir.
      if (bytes.byteLength > SHOPIFY_MAX_FILE_BYTES) throw new Error(`La foto ${item.filename} pesa ${mb(bytes.byteLength)} y Shopify admite 20 MB como máximo.`);
      return { filename: item.filename, mimeType: item.content_type, bytes, resource: "IMAGE" as const };
    }))), (result) => `${result.length} fotos`),
    t.step("Shopify: etiqueta y documentos", async () => {
      const labelId = label ? await uploadOnce(deps, { filename: label.filename, mimeType: "image/png", bytes: await mediaBytes(deps.db, label), resource: "IMAGE", kind: "etiqueta_energetica", alt: `Etiqueta energética ${shop.title}` }) : null;
      // Un documento que no se puede subir (p. ej. de más de 20 MB) no impide subir el producto (David, 2026-10-26).
      const uploaded = await Promise.all(product.documents.map(async (document) => {
        try {
          // Icecat dice lo que pesa: si ya se sabe que no cabe, ni se descarga (un PDF de 35 MB tardaba 20-40 s).
          if (document.sizeBytes && document.sizeBytes > SHOPIFY_MAX_FILE_BYTES) {
            t.event("aviso", "Shopify: etiqueta y documentos", `${document.filename}: demasiado grande para Shopify (${mb(document.sizeBytes)} según Icecat; máximo 20 MB): no se sube.`);
            return null;
          }
          const fitted = fitDocument((await fetchIcecatDocument(deps.icecat, document.url)).bytes);
          if (fitted.note) t.event(fitted.bytes ? "decision" : "aviso", "Shopify: etiqueta y documentos", `${document.filename}: ${fitted.note}`);
          if (!fitted.bytes) return null;
          return await uploadOnce(deps, { filename: document.filename, mimeType: "application/pdf", bytes: fitted.bytes, resource: "FILE", kind: "documento", sourceUrl: document.url });
        } catch (caught) {
          t.event("aviso", "Shopify: etiqueta y documentos", `${document.filename}: no se sube (${caught instanceof Error ? caught.message : String(caught)}).`);
          return null;
        }
      }));
      const documentIds = uploaded.filter((id): id is string => Boolean(id));
      return { labelId, documentIds, skipped: uploaded.length - documentIds.length };
    }, (result) => `${result.labelId ? "etiqueta y " : ""}${result.documentIds.length} documentos${result.skipped ? ` (${result.skipped} sin subir)` : ""}`),
    t.step("Shopify: vídeos", async () => {
      // Tope de Shopify de 200 vídeos subidos por hora (2026-11-16): el producto se sube sin vídeos en vez de quedarse
      // fuera; se los pone después una tanda «solo vídeos» (uploadShopifyVideos). Igual con el tope de 1.000 por semana.
      try {
        const productVideoUrls = await stagedUpload(deps.shopify, await Promise.all(productVideos.map(async (item) => ({ filename: item.filename, mimeType: "video/mp4", bytes: await videoBytes(deps.db, deps.icecat, item), resource: "VIDEO" as const }))));
        const videoIds: string[] = [];
        for (const item of brandVideos) videoIds.push(await brandVideoId(deps, item));
        return { productVideoUrls, videoIds };
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        if (!/more than [\d.,]+ videos in an? (hour|week)/i.test(message)) throw caught;
        videosDeferred = productVideos.length + brandVideos.length;
        t.event("aviso", "Shopify: vídeos", `Tope de Shopify de ${/week/i.test(message) ? "1.000 vídeos por semana" : "200 vídeos por hora"}: se sube sin vídeos; los pondrá una tanda «solo vídeos».`);
        return { productVideoUrls: [] as string[], videoIds: [] as string[] };
      }
    }, (result) => `${result.productVideoUrls.length} del producto · ${result.videoIds.length} de marca`),
  ]);
  const PRODUCT_VIEWS = new Set(["frontal", "tres_cuartos", "abierto", "lateral", "trasera"]);
  const photoFiles = photos.map((item, index) => ({ originalSource: photoUrls[index], alt: String(meta(item).alt ?? shop.title), filename: item.filename, contentType: "IMAGE" }));
  const productViews = photos.findIndex((item) => !PRODUCT_VIEWS.has(meta(item).kind));
  const videoFiles = productVideos.flatMap((item, index) => (productVideoUrls[index] ? [{ originalSource: productVideoUrls[index], alt: `${shop.title}, vídeo`, filename: item.filename, contentType: "VIDEO" }] : []));
  const galleryFiles = [...photoFiles.slice(0, productViews < 0 ? photoFiles.length : productViews), ...videoFiles, ...photoFiles.slice(productViews < 0 ? photoFiles.length : productViews)];

  // 4) Producto entero de una vez: en borrador si es nuevo; si ya existía, se actualiza (las fotos se sustituyen).
  // Garantías de Garantía3 que MHD asigna al aparato (warranty-types.ts): sus tipos van a custom.garantias_tipos. Sin
  // garantías, no se envía y se borra el que hubiera. Si la ficha no trae el bloque (fichas viejas), se deja lo que haya.
  const warranty = await t.step("Garantías (MHD)", async () => {
    const refurbished = isRefurbished(placement.familia, placement.familyTitle, product.family.subfamilyName, shop.title) || refurbishedTitle(shop.title);
    const decision = warrantyTypesFromBlock(refurbished ? null : await readWarrantyBlock(deps.db, product.codigo), { refurbished });
    // Sin bloque y ya en la tienda: se vuelve a enviar su valor actual para no perderlo al reescribir el producto.
    const current = decision.types === null && existing ? (await shopifyGraphql<{ product: { metafield: { value: string } | null } | null }>(deps.shopify, `query($id: ID!) { product(id: $id) { metafield(namespace: "custom", key: "garantias_tipos") { value } } }`, { id: existing.id })).product?.metafield?.value ?? null : null;
    return { ...decision, current };
  }, (result) => `${result.reason}${result.current ? ` (se conserva ${result.current})` : ""}`);
  if (warranty.unknown.length) t.event("aviso", "Garantías (MHD)", `Garantías de MHD que no se reconocen (no se ofrecen): ${warranty.unknown.join("; ")}.`);
  // Portes gratis: con la etiqueta «PortesGratis» el metacampo de portes va con la península a 0, igual que en la
  // sincronización de opciones de entrega.
  const freeShipping = Boolean(existing?.tags.includes(FREE_SHIPPING_TAG));
  const metafields = [
    ...shop.metafields.filter((item) => item.value !== "").map((item) => freeShipping && item.namespace === "custom" && item.key === "opciones_entrega" ? { ...item, value: JSON.stringify(withFreeShipping(JSON.parse(item.value))) } : item),
    ...(labelId ? [{ namespace: "custom", key: "etiqueta_energetica", type: "file_reference", value: labelId }] : []),
    ...(documentIds.length ? [{ namespace: "custom", key: "documentos", type: "list.file_reference", value: JSON.stringify(documentIds) }] : []),
    ...(videoIds.length ? [{ namespace: "custom", key: "videos", type: "list.file_reference", value: JSON.stringify(videoIds) }] : []),
    // Árbol nuevo: siempre los cuatro (productSet borra los que no se envían).
    { namespace: "custom", key: "apartado", type: "single_line_text_field", value: placement.apartado },
    { namespace: "custom", key: "grupo", type: "single_line_text_field", value: placement.grupo },
    { namespace: "custom", key: "familia", type: "single_line_text_field", value: placement.familia },
    ...(product.family.subfamilyCode ? [{ namespace: "custom", key: "mhd_subfamilia", type: "single_line_text_field", value: product.family.subfamilyCode }] : []),
    ...(warranty.types?.length ? [{ namespace: "custom", key: "garantias_tipos", type: "list.single_line_text_field", value: JSON.stringify(warranty.types) }]
      : warranty.current ? [{ namespace: "custom", key: "garantias_tipos", type: "list.single_line_text_field", value: warranty.current }] : []),
  ];
  const KEEP_ON_REFRESH = new Set(["custom.disponibilidad_con_stock", "custom.disponibilidad_sin_stock"]);
  // El proveedor se conserva solo si esta vez no llega de MHD (no se borra lo que ya había).
  const KEEP_IF_NOT_SENT = new Set(["custom.proveedor_codigo", "custom.proveedor_nombre"]);
  const sentKeys = new Set(metafields.map((item) => `${item.namespace}.${item.key}`));
  const keepOnRefresh = (key: string) => KEEP_ON_REFRESH.has(key) || (KEEP_IF_NOT_SENT.has(key) && !sentKeys.has(key));
  // productSet deja el producto solo con los metacampos que se le pasan: en el refresco, los que se conservan se
  // vuelven a enviar con su valor actual (comprobado 2026-10-23: omitirlos los borraba).
  const keptValues = refresh && existing ? (await shopifyGraphql<{ product: { metafields: { nodes: { namespace: string; key: string; type: string; value: string }[] } } }>(deps.shopify, `query($id: ID!) { product(id: $id) { metafields(first: 100) { nodes { namespace key type value } } } }`, { id: existing.id })).product.metafields.nodes.filter((item) => keepOnRefresh(`${item.namespace}.${item.key}`)) : [];
  const finalMetafields = refresh ? [...metafields.filter((item) => !KEEP_ON_REFRESH.has(`${item.namespace}.${item.key}`)), ...keptValues] : metafields;
  const current = existing?.variants.nodes[0];
  // Precio, stock, SKU y EAN de MHD en todo lo que se sube (David, 2026-10-27), también al pisar un producto que ya
  // estaba: el SKU tiene que ser el código de MHD porque los pedidos se le mandan con él (mhd-order-lines.ts), y los
  // productos de antes llevaban la referencia del fabricante. Precio: el `pvp` del listado de productos de MHD, que es la
  // tarifa de nuestra web (David, 2026-10-29: el de /prices es otra tarifa, la de la web de MHD). Stock: el de la última
  // lectura de /stocks; si no está, el del listado. Precio tachado (David, 2026-12-09): se conserva el que tenga un producto
  // activo o en borrador (lo ponemos a propósito en las ofertas); el alta va sin él y un archivado que vuelve lo pierde
  // (los tachados de los archivados eran restos de PrestaShop).
  const [{ data: stockRow, error: stockError }, { data: listed, error: listedError }] = await Promise.all([
    deps.db.from("mhd_catalog_stock").select("stock").eq("codigo", product.codigo).maybeSingle(),
    deps.db.from("mhd_catalog_products").select("pvp,triple_neto,stock,titulo,iva,ref_proved").eq("codigo", product.codigo).maybeSingle(),
  ]);
  if (stockError) throw stockError;
  if (listedError) throw listedError;
  const freshPrice = Number(listed?.pvp ?? 0) > 0 ? Number(listed!.pvp) : null;
  const freshStock = stockRow ? stockRow.stock : listed ? listed.stock : null;
  const price = freshPrice ? freshPrice.toFixed(2) : shop.variant.price;
  // Coste por artículo (David, 2026-12-02): el triple neto del listado, sin IVA, el mismo origen que el PVP. Sin triple
  // neto (nulo o 0) no se envía: Shopify deja el coste que tuviera, nunca un 0.
  const cost = purchaseCost(listed?.triple_neto);
  const stock = freshStock !== null ? Math.max(0, Math.trunc(Number(freshStock ?? 0))) : null;
  const inventory = shop.inventory.map((item, index) => ({ ...item, quantity: index === 0 && stock !== null ? stock : item.quantity }));
  const variant = { ...(current ? { id: current.id } : {}),
    optionValues: [{ optionName: "Title", name: "Default Title" }], price, compareAtPrice: existing && existing.status !== "ARCHIVED" ? current?.compareAtPrice ?? null : null, sku: shop.variant.sku, barcode: shop.variant.barcode ?? current?.barcode ?? null, inventoryPolicy: shop.variant.inventoryPolicy,
    inventoryItem: { tracked: true, ...(cost !== null ? { cost: cost.toFixed(2) } : {}), ...(shop.variant.weightKg ? { measurement: { weight: { value: shop.variant.weightKg, unit: "KILOGRAMS" } } } : {}) },
    // Unidades «en existencia», no disponibles: Shopify resta lo comprometido en pedidos sin enviar (David, 2026-10-29).
    inventoryQuantities: inventory.map((item) => ({ locationId: locationId(item.location), name: "on_hand", quantity: item.quantity })) };
  // Estado (David, 2026-10-27): los productos nuevos de la subida van activos, y también los archivados que MHD vuelve a
  // traer (se reactivan y se les quita la redirección, abajo). En borrador solo lo que tiene algo pendiente: la cola de
  // revisión o «Avisar a MHD» (hasta que se decida qué hacer con ellos). Un producto que ya estaba activo sigue activo.
  // Excepción: los reacondicionados, siempre en borrador, también si ya estaban activos (refurbished.ts).
  // También por el título de MHD o el de la tienda: MHD mete algunos en subfamilias normales (2026-11-26).
  const refurbished = keepRefurbishedInDraft(placement.familia, placement.familyTitle, product.family.subfamilyName, listed?.titulo, shop.title);
  if (refurbished) t.event("aviso", "Estado", "Reacondicionado: se queda en borrador hasta que se decida su grado y su garantía.");
  const brand = shop.vendor ? await officialBrand(deps.shopify, shop.vendor) : null;
  const titles = await uniqueTitles(deps.db, t, product, brand, cost, listed?.ref_proved ?? null);
  // Posible repetido (mismo modelo, color, coste y proveedor que otro) o título que no hay con qué distinguir: a la cola
  // de revisión y en borrador, salvo que ya estuviera activo o que en la cola se haya marcado «Está bien». Así no se
  // publica ningún título repetido.
  const titleProblem = titles.duplicateOf ? `Posible repetido: mismo modelo, color, coste y proveedor que el producto ${titles.duplicateOf} de MHD.`
    : titles.repeated.length ? "Título repetido: no hay color ni referencia del fabricante que lo distinga." : null;
  const duplicateReason = existing?.status !== "ACTIVE" && decision?.status !== "resuelto" ? titleProblem : null;
  if (duplicateReason) { t.event("revision", "Cola de revisión", duplicateReason); reviewPending = true; }
  const baseStatus = refurbished ? "DRAFT" : existing?.status === "ACTIVE" ? "ACTIVE" : reviewPending || decision?.status === "avisar_mhd" ? "DRAFT" : "ACTIVE";
  // Freno de margen (David, 2026-12-10: sin margen = borrador hasta que MHD lo mande bien). Sin triple neto no se puede
  // saber el margen: también en borrador. Si el margen es lo único que lo deja en borrador, la vuelta de cada 30 minutos
  // lo activa sola cuando MHD mande precio o coste con margen (margin-brake.ts).
  const [minPct, { data: approvalRow }] = await Promise.all([marginMinPct(deps.db), deps.db.from("mhd_margin_approvals").select("price,cost").eq("codigo", product.codigo).maybeSingle()]);
  const iva = listed?.iva === null || listed?.iva === undefined ? 21 : Number(listed.iva);
  const marginOk = isApproved(approvalRow as Approval | null, Number(price), cost) || hasMargin(price, cost, iva, minPct);
  if (!marginOk) t.event("aviso", "Estado", cost === null ? "Sin coste: MHD no manda triple neto. Se queda en borrador hasta que lo mande con margen." : `Sin margen: ${marginPct(price, cost, iva)} % con el precio ${price} € y el coste ${cost.toFixed(2)} € (mínimo ${minPct} %). Se queda en borrador hasta que MHD lo mande con margen.`);
  const status = marginOk ? baseStatus : "DRAFT";
  // También se filtran las de la prueba guardada: las procesadas antes del 27-10 traen las de categoría del árbol viejo
  // («Televisores», «TV OLED») y «Energética».
  const tags = [...new Set([...shop.tags, ...(existing?.tags ?? [])].filter((tag) => KEEP_TAGS.has(tag)).concat(reviewPending ? [REVIEW_TAG] : []))];
  const category = SHOPIFY_CATEGORY_BY_FAMILY[placement.familia] ?? shop.category?.id ?? null;
  // Dirección (decidido por David el 2026-10-26): todos estrenan la del importador, también los que ya tenía la tienda
  // (activos, refrescados o archivados que vuelven). La dirección intermedia de Shopify no se redirige (la tienda nunca
  // ha estado abierta): solo la URL original de PrestaShop, directa a la nueva, con el resto (docs/REDIRECCIONES.md).
  const handle = shop.handle;
  const input = {
    title: titles.title, handle, status, vendor: shop.vendor, productType: placement.familyTitle, tags,
    ...(category ? { category } : {}), descriptionHtml: shop.descriptionHtml, seo: { ...shop.seo, title: titles.metaTitle }, metafields: finalMetafields,
    files: galleryFiles,
    productOptions: [{ name: "Title", values: [{ name: "Default Title" }] }],
    variants: [variant],
  };
  const data = await t.step("Shopify: crear el producto", () => shopifyGraphql<{ productSet: { product: (Parameters<typeof rememberShopifyIds>[2]) | null; userErrors: UserError[] } }>(deps.shopify,
    `mutation($input: ProductSetInput!, $identifier: ProductSetIdentifiers) { productSet(input: $input, identifier: $identifier, synchronous: true) { product { ${ID_PRODUCT_FIELDS} } userErrors { field message } } }`, { input, identifier: existing ? { id: existing.id } : null }), (result) => (result.productSet.product ? `${existing ? "actualizado" : "creado"} ${status === "ACTIVE" ? "activo" : "en borrador"}` : null));
  check(data.productSet.userErrors, existing ? "Shopify no actualizó el producto" : "Shopify no creó el producto");
  const created = data.productSet.product!;
  // Canales de venta: todos, también al pisar un producto que ya estaba (publicar en un canal en el que ya está no hace
  // nada). Sin canal no se puede previsualizar el borrador (da 404); estar en el canal no lo enseña al cliente mientras
  // siga en borrador.
  await t.step("Shopify: canales de venta", () => publishToStoreChannels(deps.shopify, created.id), () => `${channelsCache?.ids.length ?? 0} canales`);
  // Archivado que vuelve (David, 2026-10-27): al archivarlo, su URL se redirigió a su colección; esa redirección se
  // borra en Shopify y se descarta en la base de redirecciones (docs/REDIRECCIONES.md), para que la URL vuelva a ser
  // la del producto.
  if (existing?.status === "ARCHIVED") await t.step("Redirecciones del producto reactivado", () => releaseProductRedirects(deps, created.handle), (removed) => `${removed} redirecciones quitadas`);
  // Identificadores de cada extremo (los usan precio y stock, agotados y altas).
  await rememberShopifyIds(deps.db, product.codigo, created);
  // Lo enviado de precio y stock, para que la sincronización de cada 30 min no lo vuelva a mandar (price-stock-sync.ts).
  const sentVariant = created.variants.nodes[0] as { id: string; inventoryItem?: { id: string } | null } | undefined;
  if (sentVariant?.inventoryItem?.id) await deps.db.from("mhd_shopify_price_stock").upsert({ codigo: product.codigo, product_id: created.id, variant_id: sentVariant.id, inventory_item_id: sentVariant.inventoryItem.id, price: Number(price), stock, ...(cost !== null ? { cost } : {}), sent_at: new Date().toISOString() });
  // Borrador solo por el margen: queda en el freno para que la vuelta lo active cuando tenga margen. Si además tiene
  // otra cosa pendiente (revisión, «Avisar a MHD», reacondicionado), lo activa quien lo revise; si lo activa sin margen,
  // la vuelta siguiente lo vuelve a pasar a borrador.
  if (!marginOk && baseStatus === "ACTIVE" && created.status === "DRAFT") {
    const now = new Date().toISOString();
    await deps.db.from("mhd_margin_holds").upsert({ codigo: product.codigo, product_id: created.id, variant_id: sentVariant?.id ?? null, drafted: true, drafted_at: now, shop_price: Number(price), shop_cost: cost, iva, margin_pct: marginPct(price, cost, iva), updated_at: now });
    await deps.db.from("mhd_sync_events").insert({ sync: "margen", kind: "borrador", codigo: product.codigo, detail: { origen: "importador", precio: Number(price), coste: cost, margen: marginPct(price, cost, iva) } });
  }
  // Al actualizar, productSet no borra los metacampos que ya no van (p. ej. la etiqueta, el EPREL o la ficha de Icecat
  // de otro modelo): se borran aquí los que gestiona el importador y esta vez no llevan valor.
  if (existing) {
    const managed = [...shop.metafields.map((item) => `${item.namespace}.${item.key}`), "custom.etiqueta_energetica", "custom.eprel", "custom.icecat", "custom.documentos", "custom.videos", ...(warranty.types ? ["custom.garantias_tipos"] : [])];
    const kept = new Set(finalMetafields.map((item) => `${item.namespace}.${item.key}`));
    const stale = [...new Set(managed)].filter((name) => !kept.has(name)).map((name) => { const [namespace, key] = name.split("."); return { ownerId: created.id, namespace, key }; });
    if (stale.length) {
      const removed = await shopifyGraphql<{ metafieldsDelete: { userErrors: UserError[] } }>(deps.shopify, `mutation($metafields: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $metafields) { userErrors { field message } } }`, { metafields: stale });
      check(removed.metafieldsDelete.userErrors, "Shopify no borró los metacampos que ya no van");
    }
  }
  // El motivo se guarda en la prueba: la cola de revisión (mhd_importer_review_queue) lee de ahí.
  const { error: saveError } = await deps.db.from("mhd_importer_product_runs").update({ shopify_product_id: created.id, ...(duplicateReason ? { result: { ...product, review_reasons: [...new Set([...(product.review_reasons ?? []), duplicateReason])] } } : {}) }).eq("id", runId);
  if (saveError) throw saveError;
  await recordUpload(deps.db, product.codigo, existing ? "actualizado" : "creado", { status: created.status, product_id: created.id, title: titles.title, fotos: photos.length, videos: videoFiles.length + videoIds.length, videosAplazados: videosDeferred, revision: reviewPending });
  // Vídeos ya en Shopify (los de producto, en la galería; los de marca, en custom.videos): fuera del almacenamiento.
  // Los aplazados por el tope se quedan hasta que los suba la tanda «solo vídeos».
  if (videos.length && !videosDeferred) await releaseVideos(deps.db, t, videos);
  const host = deps.shopify.storeUrl.replace(/^https?:\/\//, "").replace(/\.myshopify\.com\/?$/, "");
  return { id: created.id, handle: created.handle, status: created.status, updated: Boolean(existing), refreshed: refresh, adminUrl: `https://admin.shopify.com/store/${host}/products/${created.id.split("/").pop()}`, files: { photos: photos.length, label: Boolean(labelId), documents: documentIds.length, productVideos: videoFiles.length, brandVideos: videoIds.length } };
}

// Registro de lo que el importador deja en Shopify (informe diario, 2026-11-17): alta o actualización, activo o borrador,
// vídeos y textos. Si falla el registro, la subida sigue.
async function recordUpload(db: SupabaseClient, codigo: string, kind: "creado" | "actualizado" | "videos" | "textos", detail: Record<string, unknown>) {
  await db.from("mhd_sync_events").insert({ sync: "importador", kind, codigo, detail }).then(() => undefined, () => undefined);
}

// Solo vídeos (David, 2026-11-16): la pasada aparte de los mp4 que se pararon el 2026-10-27 por el tope de 250 del plan
// de desarrollo. Con el plan Advanced (5.000) se suben los vídeos de la última prueba correcta a los productos que ya
// están en la tienda, sin tocar nada más (actualizaciones por partes): el del producto entra en la galería detrás de
// las fotos del producto, y los de marca se añaden a `custom.videos` sin quitar los que ya tenga. Lo que ya está no se
// vuelve a subir: si la galería ya tiene un vídeo, no se añade otro; los de marca se reutilizan por su huella.
export async function uploadShopifyVideos(deps: { db: SupabaseClient; shopify: ShopifyConfig; icecat: IcecatConfig; trace?: Trace }, codigo: string) {
  const t = deps.trace ?? noTrace;
  const locked = await productLock(deps.db, codigo); if (locked) return { skipped: locked };
  const { data: inStore, error: storeError } = await deps.db.from("store_shopify_ids").select("product_id").eq("codigo", codigo).neq("status", "ARCHIVED").maybeSingle();
  if (storeError) throw storeError;
  if (!inStore?.product_id) return { skipped: "No está en la tienda (o está archivado)." };
  const { data: run, error: runError } = await deps.db.from("mhd_importer_product_runs").select("id").eq("codigo", codigo).eq("status", "ok").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (runError) throw runError;
  if (!run) return { skipped: "No tiene ninguna prueba correcta." };
  const { data: media, error: mediaError } = await deps.db.from("mhd_importer_media").select("id,role,position,filename,content_type,bytes,storage_path,meta").eq("run_id", run.id).in("role", ["video", "image"]).order("position");
  if (mediaError) throw mediaError;
  const meta = (item: { meta: unknown }) => (item.meta ?? {}) as Record<string, string>;
  const videos = (media ?? []).filter((item) => item.role === "video").sort((a, b) => a.position - b.position);
  if (!videos.length) return { skipped: "La prueba no tiene vídeos." };
  const productVideos = videos.filter((item) => meta(item).kind === "producto").slice(0, 1);
  const brandVideos = videos.filter((item) => !productVideos.includes(item));
  const productId = inStore.product_id as string;
  type Current = { product: { title: string; media: { nodes: { id: string; mediaContentType: string }[] }; videos: { value: string } | null } | null };
  const current = (await shopifyGraphql<Current>(deps.shopify, `query($id: ID!) { product(id: $id) { title media(first: 100) { nodes { id mediaContentType } } videos: metafield(namespace: "custom", key: "videos") { value } } }`, { id: productId })).product;
  if (!current) return { skipped: `Shopify ya no tiene el producto ${productId}.` };

  // Vídeo del producto, en la galería: detrás de las vistas del producto, como en la subida completa.
  let productVideo: "subido" | "ya estaba" | "no hay" = "no hay";
  if (productVideos.length && current.media.nodes.some((node) => node.mediaContentType === "VIDEO" || node.mediaContentType === "EXTERNAL_VIDEO")) productVideo = "ya estaba";
  else if (productVideos.length) {
    const item = productVideos[0];
    await t.step("Shopify: vídeo del producto", async () => {
      const [url] = await stagedUpload(deps.shopify, [{ filename: item.filename, mimeType: "video/mp4", bytes: await videoBytes(deps.db, deps.icecat, item), resource: "VIDEO" }]);
      const added = await shopifyGraphql<{ productUpdate: { product: { media: { nodes: { id: string; mediaContentType: string }[] } } | null; userErrors: UserError[] } }>(deps.shopify,
        `mutation($p: ProductUpdateInput!, $m: [CreateMediaInput!]) { productUpdate(product: $p, media: $m) { product { media(first: 250) { nodes { id mediaContentType } } } userErrors { field message } } }`,
        { p: { id: productId }, m: [{ originalSource: url, mediaContentType: "VIDEO", alt: `${current.title}, vídeo` }] });
      check(added.productUpdate.userErrors, "Shopify no añadió el vídeo a la galería");
      const mediaId = added.productUpdate.product?.media.nodes.find((node) => node.mediaContentType === "VIDEO")?.id;
      const PRODUCT_VIEWS = new Set(["frontal", "tres_cuartos", "abierto", "lateral", "trasera"]);
      const photos = (media ?? []).filter((row) => row.role === "image").sort((a, b) => a.position - b.position);
      const views = photos.findIndex((row) => !PRODUCT_VIEWS.has(meta(row).kind));
      const position = Math.min(views < 0 ? photos.length : views, current.media.nodes.length);
      if (mediaId && position < current.media.nodes.length) {
        const moved = await shopifyGraphql<{ productReorderMedia: { mediaUserErrors: UserError[] } }>(deps.shopify, `mutation($id: ID!, $moves: [MoveInput!]!) { productReorderMedia(id: $id, moves: $moves) { mediaUserErrors { field message } } }`, { id: productId, moves: [{ id: mediaId, newPosition: String(position) }] });
        check(moved.productReorderMedia.mediaUserErrors, "Shopify no colocó el vídeo en la galería");
      }
      return position;
    }, (position) => `en la posición ${position + 1} de la galería`);
    productVideo = "subido";
  }

  // Vídeos de marca, en `custom.videos`: se suman a los que ya tenga. Un archivo apuntado en la base que ya no existe en
  // Shopify (borrado a mano) se vuelve a subir.
  let brandAdded = 0;
  if (brandVideos.length) {
    const existing: string[] = current.videos?.value ? JSON.parse(current.videos.value) : [];
    const ids = await t.step("Shopify: vídeos de marca", async () => {
      const result: string[] = [];
      for (const item of brandVideos) result.push(await brandVideoId(deps, item));
      return result;
    }, (result) => `${result.length} de marca`);
    const merged = [...new Set([...existing, ...ids])];
    brandAdded = merged.length - existing.length;
    if (brandAdded) {
      const set = await shopifyGraphql<{ metafieldsSet: { userErrors: UserError[] } }>(deps.shopify, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`, { m: [{ ownerId: productId, namespace: "custom", key: "videos", type: "list.file_reference", value: JSON.stringify(merged) }] });
      check(set.metafieldsSet.userErrors, "Shopify no guardó los vídeos de marca");
    }
  }
  if (productVideo === "subido" || brandAdded) await recordUpload(deps.db, codigo, "videos", { product_id: productId, title: current.title, producto: productVideo === "subido" ? 1 : 0, marca: brandAdded });
  // Aquí ya están todos en Shopify (subidos ahora o de antes): fuera del almacenamiento.
  await releaseVideos(deps.db, t, videos);
  return { productId, productVideo, brandAdded, runId: run.id as string };
}

// Solo textos (decidido 2026-10-23): rehacer la redacción de un producto que ya está en Shopify sin tocar fotos,
// etiqueta, documentos, vídeos, filtros ni nada de negocio. Escribe título, SEO, descripción larga, descripción corta
// y la frase de Elvi (o la borra si esta vez no hay).
export async function updateShopifyTexts(deps: { db: SupabaseClient; shopify: ShopifyConfig; overwrite?: boolean }, runId: string) {
  if (!deps.overwrite) throw new Error(ALREADY_UPLOADED);
  const { data: run, error } = await deps.db.from("mhd_importer_product_runs").select("status,result,codigo").eq("id", runId).single();
  if (error) throw error;
  if (run.status !== "ok" || !run.result) throw new Error("Esta prueba no tiene un producto montado.");
  const locked = await productLock(deps.db, run.codigo); if (locked) throw new Error(locked);
  const product = run.result as ProcessedProduct; const shop = product.shopify;
  if (product.contentBlocked) throw new Error("La ficha tiene afirmaciones sin respaldo en los datos (ver avisos): rehazla antes de guardarla en Shopify.");
  const { data: previous } = await deps.db.from("mhd_importer_product_runs").select("shopify_product_id").eq("codigo", run.codigo).not("shopify_product_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const productId = previous?.shopify_product_id as string | undefined;
  if (!productId) throw new Error("Este producto todavía no está en Shopify: guárdalo entero primero.");
  const brand = shop.vendor ? await officialBrand(deps.shopify, shop.vendor) : null;
  const { data: listed, error: listedError } = await deps.db.from("mhd_catalog_products").select("ref_proved").eq("codigo", product.codigo).maybeSingle();
  if (listedError) throw listedError;
  const titles = await uniqueTitles(deps.db, noTrace, product, brand, purchaseCost(product.price?.ignored?.cost), listed?.ref_proved ?? null);
  const updated = await shopifyGraphql<{ productUpdate: { product: { id: string; handle: string; status: string } | null; userErrors: UserError[] } }>(deps.shopify,
    `mutation($p: ProductUpdateInput!) { productUpdate(product: $p) { product { id handle status } userErrors { field message } } }`, { p: { id: productId, title: titles.title, descriptionHtml: shop.descriptionHtml, seo: { ...shop.seo, title: titles.metaTitle } } });
  check(updated.productUpdate.userErrors, "Shopify no actualizó los textos");
  const textFields = ["descripcion_corta", "consejo_elvi"];
  const set = shop.metafields.filter((item) => item.namespace === "custom" && textFields.includes(item.key) && item.value !== "").map((item) => ({ ownerId: productId, ...item }));
  if (set.length) check((await shopifyGraphql<{ metafieldsSet: { userErrors: UserError[] } }>(deps.shopify, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`, { m: set })).metafieldsSet.userErrors, "Shopify no guardó la descripción corta o la frase de Elvi");
  const missing = textFields.filter((key) => !set.some((item) => item.key === key)).map((key) => ({ ownerId: productId, namespace: "custom", key }));
  if (missing.length) check((await shopifyGraphql<{ metafieldsDelete: { userErrors: UserError[] } }>(deps.shopify, `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }`, { m: missing })).metafieldsDelete.userErrors, "Shopify no borró la frase de Elvi anterior");
  await recordUpload(deps.db, run.codigo, "textos", { product_id: productId, title: titles.title, status: updated.productUpdate.product!.status });
  return { id: productId, handle: updated.productUpdate.product!.handle, status: updated.productUpdate.product!.status, textsOnly: true };
}
