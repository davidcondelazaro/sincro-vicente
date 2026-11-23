// Pieza del importador: el procesador. Monta la ficha de un producto de MHD con el perfil de su familia y todas las
// decisiones del 2026-10-23 (docs/IMPORTADOR_PRODUCTOS_MHD.md), sin escribir en Shopify: devuelve el producto tal como
// se crearía (textos, colecciones, variante, stock, metacampos), las fotos ya tratadas y la etiqueta en PNG.
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { productDistinction, type Classification } from "./classification";
import { PROCESSOR_MODEL } from "./ai";
import { writeContent, writeElviForPage, type ProductContent } from "./content";
import { fixBrandText, resolveBrand, type BrandChoice } from "./brands";
import { productWeightKg, sourceDisagreements } from "./facts";
import { resolveModel, type ModelChoice } from "./models";
import { energyClassReason, energyLetter } from "./review";
import type { ListingProduct } from "./family";
import { cached } from "./cache";
import { gatherProduct, type SourcesConfig } from "./gather";
import { embeddableYoutubeVideos, icecatMetafield, summarizeIcecat, type IcecatSummary } from "./icecat";
import { checkIcecatIdentity, findModelInText, labelMatches, labelText } from "./identity";
import { classifyImages, imageFilenames, KIND_ALT, normalizeEnergyLabel, orderImages, pdfFirstPageToPng, prepareImages, processImage, sameVisual, sha1, slugify, type ImageKind } from "./images";
import type { FamilyProfile } from "./profile";
import { classifyVideos, prepareVideos, type VideoKind } from "./videos";
import { noTrace, type Trace } from "./trace";
import { handleOwner, storeProductsByEan } from "./shopify-ids";
import type { ShopifyConfig } from "./store-filters";
import { applyProfile, discardReason, sourceValues, type AppliedRules, reviewReasons } from "./rules";
import { eprelDeLaEtiqueta } from "./eprel-qr";
import { eprelPorModelo } from "./eprel-busqueda";
import { fetchEprelClass, fetchIcecatByModel, fetchIcecatDocument, fetchMhdMedia } from "./sources";

// Decisiones de David (2026-10-23), provisionales donde se indica.
export const STORE_RULES = {
  stockLocation: "Almacén MHD",                 // principal; Electrónica Vicente y Yois a 0
  zeroLocations: ["Electrónica Vicente", "Yois"],
  // Identificadores de las ubicaciones en Shopify (electronica-vicente, comprobados 2026-10-23). Se usan si el nombre
  // cambia o no aparece; si una ubicación se renombra o se crea otra, hay que actualizarlos aquí.
  locationIds: { "Electrónica Vicente": "gid://shopify/Location/114068816204", "Almacén MHD": "gid://shopify/Location/127022137676", "Yois": "gid://shopify/Location/127022104908" } as Record<string, string>,
  priority: 20,                                 // pendiente del criterio que nos den
  availabilityInStock: "Recíbelo en 3/4 días laborables",     // provisional: pendiente del plazo exacto
  availabilityOutOfStock: "Recíbelo en 4/5 días laborables",  // provisional; solo se ve si se puede comprar sin stock
  // Venta sin stock: marcas de BSH y Electrolux; alcance pendiente de confirmar (propuesta: solo gran electrodoméstico).
  sellOutOfStockBrands: ["BALAY", "BOSCH", "SIEMENS", "AEG", "ELECTROLUX", "ZANUSSI"],
  sellOutOfStockLines: ["G", "H", "I"],         // Lavado y Secado, Frío y Congelación, Cocción
  documentTypes: { "EU Product Fiche": "ficha-de-producto-ue", "manual pdf": "manual-de-usuario" } as Record<string, string>,
  minIcecatLabelHeight: 1000,
  minMainImageSide: 800,                        // por debajo, se busca otra principal grande sobre blanco
};

export type MetafieldInput = { namespace: string; key: string; type: string; value: string };
export type ProcessedImage = { position: number; filename: string; alt: string; kind: ImageKind; background: string; width: number; height: number; treatment: string; description: string; sourceUrl: string; isMhdMain: boolean };
export type ProcessedProduct = {
  codigo: string; ean: string | null; model: string | null; brand: string;
  modelChoice: ModelChoice; brandChoice: BrandChoice;
  review_reasons: string[];        // cola de revisión a mano (review.ts); el producto se procesa igual
  family: { code: string | null; name: string | null; subfamilyCode: string | null; subfamilyName: string | null; profileStatus: string };
  content: ProductContent; elviReview: { ok: boolean; reason: string; text?: string } | null;
  contentBlocked: boolean;         // el revisor de datos encontró afirmaciones sin respaldo: no se guarda en Shopify
  shopify: {
    title: string; handle: string; status: "DRAFT"; vendor: string; productType: string | null; tags: string[]; category: Classification["category"];
    descriptionHtml: string; seo: { title: string; description: string };
    variant: { sku: string; barcode: string | null; price: string; compareAtPrice: null; inventoryPolicy: "CONTINUE" | "DENY"; weightKg: number | null; tracked: true };
    inventory: { location: string; quantity: number }[]; metafields: MetafieldInput[]; publications: string[];
  };
  classification: Classification;
  filters: AppliedRules["metafields"]; origins: AppliedRules["origins"]; missingFilters: string[];
  images: ProcessedImage[]; droppedImages: { url: string; width: number; height: number; kind: ImageKind; description: string; reason: string }[];
  energyLabel: { letter: string | null; source: string | null; filename: string | null; width: number | null; height: number | null; eprel: string | null };
  documents: { type: string; filename: string; url: string; sizeBytes: number | null }[];
  videos: { youtube: Record<string, string>[]; mp4: { url: string; description: string; kind: VideoKind; reason: string; filename: string; sizeBytes: number; hash: string }[] };
  price: { pvp: number | null; ignored: { pvpBefore: number | null; cost: number | null }; vat: number | null; stock: number | null };
  sources: { mhdDetail: boolean; icecat: boolean; icecatTitle: string | null; technicalSheet: string | null };
};
export type MediaFile = { role: "image" | "energy_label" | "video"; position: number; filename: string; contentType: string; width: number; height: number; bytes: Uint8Array; meta: Record<string, unknown> };
export type ProcessResult = { status: "ok"; product: ProcessedProduct; media: MediaFile[]; warnings: string[]; review_reasons: string[]; costUsd: number; usage: Record<string, unknown> } | { status: "discarded"; reason: string; warnings: string[] };

type Listing = ListingProduct & { cod_familia: string | null; nombre_familia: string | null; cod_linea: string | null; descripcion: string | null; pvp_antes: number | null; iva: number | null; triple_neto?: number | null; img_eficiencia: string | null; opciones_entrega: Record<string, unknown> | null; proveedor?: { codigo: number; nombre: string } | null };

const json = (value: unknown) => JSON.stringify(value);
const LISTS = new Set(["filtro.conectividad", "filtro.caracteristicas", "filtro.mas_especificaciones"]);

// Dirección de la ficha (decidido 2026-10-23): tipo + marca + modelo; si existe, color, y en último caso -2, -3…
// Una dirección que ya tiene este mismo producto (creado antes desde el importador) cuenta como libre.
// Se pregunta a Shopify si la dirección está ocupada (desde el 2026-10-29, sin espejo) y se miran las ya dadas por el
// importador (mhd_importer_handles), que se reservan aquí para que dos productos de una tanda no se queden la misma.
async function freeHandle(db: SupabaseClient, shopify: ShopifyConfig, base: string, color: string | null, ownId: string | null, codigo: string) {
  const take = async (handle: string) => {
    const owner = await handleOwner(shopify, handle);
    if (owner && owner !== ownId) return false;
    await db.from("mhd_importer_handles").upsert({ handle, codigo }, { onConflict: "handle", ignoreDuplicates: true });
    const { data: reserved, error: reserveError } = await db.from("mhd_importer_handles").select("codigo").eq("handle", handle).maybeSingle();
    if (reserveError) throw new Error(`No se pudo reservar la dirección: ${reserveError.message}`);
    return reserved?.codigo === codigo;
  };
  const candidates = [base, ...(color ? [`${base}-${slugify(color)}`] : [])];
  for (const handle of candidates) if (await take(handle)) return handle;
  for (let n = 2; n < 20; n += 1) if (await take(`${base}-${n}`)) return `${base}-${n}`;
  throw new Error(`No hay dirección libre para ${base}.`);
}

// Etiqueta energética (decidido 2026-10-23): SVG de MHD → PDF de Icecat → imagen de Icecat con tamaño suficiente.
// Cada candidata se lee y se descarta si lleva otro modelo (el SVG de MHD sale de Icecat por EAN y puede venir mal).
// La imagen no se puede leer: solo se usa si Icecat está comprobado como nuestro modelo.
async function energyLabelFile(config: SourcesConfig, listing: Listing, icecat: IcecatSummary | null, models: (string | null)[], warnings: string[]) {
  if (listing.img_ficha_eficiencia) {
    const media = await fetchMhdMedia(listing.img_ficha_eficiencia);
    const isSvg = media.contentType.includes("svg") || listing.img_ficha_eficiencia.endsWith(".svg");
    const matches = labelMatches(await labelText(media.bytes, isSvg ? "svg" : "image"), models);
    if (matches === false) warnings.push("La etiqueta de MHD es de otro modelo: no se usa.");
    else return { ...(await normalizeEnergyLabel(media.bytes, isSvg)), source: "MHD (SVG oficial de EPREL)" };
  }
  if (icecat?.energyLabel) {
    const media = await fetchIcecatDocument(config.icecat, icecat.energyLabel.url);
    if (icecat.energyLabel.contentType === "application/pdf" || media.contentType.includes("pdf")) {
      if (labelMatches(await labelText(media.bytes, "pdf"), models) === false) { warnings.push("La etiqueta de Icecat es de otro modelo: no se usa."); return null; }
      return { ...(await normalizeEnergyLabel(await pdfFirstPageToPng(media.bytes), false)), source: "Icecat (PDF)" };
    }
    const meta = await sharp(media.bytes).metadata();
    if ((meta.height ?? 0) < STORE_RULES.minIcecatLabelHeight) { warnings.push(`Etiqueta de baja calidad en Icecat (${meta.width}×${meta.height}): no se usa.`); return null; }
    return { ...(await normalizeEnergyLabel(media.bytes, false)), source: "Icecat (imagen)" };
  }
  return null;
}

// Icecat de nuestro modelo (identity.ts). Si el EAN lleva a otro producto, se busca por marca y modelo; si tampoco,
// el producto sigue sin Icecat (ni ficha técnica, ni etiqueta, ni ficha UE, ni EPREL) y va al informe.
async function verifiedIcecat(deps: { db: SupabaseClient; config: SourcesConfig; ai: Anthropic }, listing: Listing, icecat: IcecatSummary | null, warnings: string[]) {
  if (!icecat) return { icecat: null, costUsd: 0, check: null };
  const product = { title: listing.titulo ?? "", brand: listing.nombre_marca ?? "", ref: listing.ref_proved };
  const check = await checkIcecatIdentity(deps.ai, product, icecat);
  if (check.same) return { icecat, costUsd: check.costUsd, check };
  warnings.push(`Icecat de otro modelo: el EAN lleva a «${icecat.title ?? icecat.modelName}» (${check.reason}). No se usa nada de esa ficha.`);
  // Se busca con el modelo de MHD limpio («BCS200BK BLACK» → «BCS200BK»); si no sirve (código interno…), con el de MHD.
  const mhdModel = resolveModel(listing, null); const ref = !mhdModel.needsReview && mhdModel.model ? mhdModel.model : listing.ref_proved;
  if (ref && listing.nombre_marca) {
    const byModel = await cached(deps.db, "icecat", `modelo:${listing.nombre_marca}:${ref}`.toUpperCase(), 24 * 7, () => fetchIcecatByModel(deps.config.icecat, listing.nombre_marca!, ref)).catch(() => null);
    const found = summarizeIcecat(byModel?.payload ?? null, deps.config.icecat.language);
    if (found) {
      const recheck = await checkIcecatIdentity(deps.ai, product, found, false);
      if (recheck.same) { warnings.push(`Icecat encontrado por marca y modelo: «${found.title}».`); return { icecat: found, costUsd: check.costUsd + recheck.costUsd, check: recheck }; }
    }
  }
  warnings.push("Icecat no tiene nuestro modelo: ficha técnica solo con MHD y sin etiqueta de Icecat.");
  return { icecat: null, costUsd: check.costUsd, check };
}

export async function processProduct(deps: { db: SupabaseClient; config: SourcesConfig; ai: Anthropic; trace?: Trace; elviModel?: string; noThinking?: boolean }, listing: Listing, profileRow: { profile: FamilyProfile | null; status: string } | null, subfamilyEans: string[]): Promise<ProcessResult> {
  const warnings: string[] = []; let cost = 0; const usage: Record<string, unknown> = {};
  // Cada paso queda en el registro con su duración (trace.ts); en las pruebas sueltas no se guarda.
  const t = deps.trace ?? noTrace;
  const gathered = await t.step("Reunir datos de MHD e Icecat", () => gatherProduct(deps.db, deps.config, listing), (result) => `Ficha de MHD: ${result.detail ? "sí" : "no"} · Icecat: ${result.icecat ? "sí" : "no"}`);
  warnings.push(...gathered.errors);
  const identity = await t.step("Comprobar el modelo de Icecat", () => verifiedIcecat(deps, listing, gathered.icecat, warnings), (result) => !gathered.icecat ? "Sin Icecat" : result.icecat ? "Icecat de nuestro modelo" : "Icecat de otro modelo: no se usa");
  cost += identity.costUsd;
  const reason = discardReason(listing, gathered.detail, identity.icecat);
  if (reason) { t.event("decision", "Descartes", `Descartado: ${reason}`); return { status: "discarded", reason, warnings }; }
  if (!profileRow?.profile) throw new Error(`La familia ${listing.nombre_familia ?? listing.cod_familia} todavía no tiene perfil: analízala primero.`);
  if (profileRow.status !== "reviewed") warnings.push("El perfil de la familia aún no está revisado.");
  const profile = profileRow.profile; const icecat = identity.icecat;
  // Clase energética oficial (David, 2026-10-27): con EPREL manda la de EPREL. MHD da a veces la HDR de los televisores
  // («G» con SDR «E») y Icecat, la de solo lavado de las lavasecadoras o la escala antigua («A++»).
  // Número EPREL: el de Icecat; si no lo trae, el del QR de la etiqueta de MHD con el modelo comprobado (eprel-qr.ts).
  const delQr = !icecat?.eprelId && listing.img_ficha_eficiencia ? await t.step("EPREL del QR de la etiqueta", () => eprelDeLaEtiqueta(listing.img_ficha_eficiencia!, [listing.ref_proved, listing.titulo]).catch((error: unknown) => ({ id: null, motivo: `No se pudo leer el QR: ${error instanceof Error ? error.message : String(error)}`, clase: null })), (result) => result.motivo) : null;
  if (delQr && !delQr.id && /otro modelo/.test(delQr.motivo)) warnings.push(delQr.motivo);
  // Y si tampoco, buscado en EPREL por marca y modelo (eprel-busqueda.ts), solo para productos con etiqueta o letra.
  const conEtiqueta = !!(listing.img_ficha_eficiencia || listing.letra_eficiencia);
  const porModelo = !icecat?.eprelId && !delQr?.id && conEtiqueta ? await t.step("EPREL buscado por modelo", () => eprelPorModelo(listing).catch((error: unknown) => ({ id: null, motivo: `No se pudo buscar en EPREL: ${error instanceof Error ? error.message : String(error)}`, clase: null })), (result) => result.motivo) : null;
  const eprelId = icecat?.eprelId ?? delQr?.id ?? porModelo?.id ?? null;
  const eprel = icecat?.eprelId ? await t.step("Clase energética de EPREL", () => fetchEprelClass(icecat.eprelId!), (result) => (result ? `${result.energyClass} (${result.productGroup ?? "?"})` : "Sin respuesta: se usa la de MHD")) : delQr?.clase ?? porModelo?.clase ?? null;
  if (eprel) {
    if (energyLetter(listing.letra_eficiencia) !== eprel.energyClass) warnings.push(`Clase energética: MHD dice «${listing.letra_eficiencia ?? "—"}» y EPREL «${eprel.energyClass}»: se usa la de EPREL.`);
    listing = { ...listing, letra_eficiencia: eprel.energyClass };
  }

  // Filtros por reglas (sin IA). La letra energética del listado de MHD completa la eficiencia si el perfil no la sacó.
  const values = sourceValues(gathered.detail, icecat, listing);
  const applied = await t.step("Filtros por reglas", () => applyProfile(profile, values, listing.cod_subfamilia), (result) => `${Object.keys(result.metafields).length} filtros con valor${result.missing.length ? `, ${result.missing.length} sin dato` : ""}`);
  // Solo si la tabla de eficiencia del perfil usa la escala nueva («Nueva A»…); en hornos, campanas, cocinas o termos
  // (escala antigua, A+++…) no se pone (decidido 2026-10-26).
  const efficiencyRules = profile.filters.filter((rule) => rule.metafield === "features.eficiencia_energ_tica" && (!rule.subfamilies?.length || Boolean(listing.cod_subfamilia && rule.subfamilies.includes(listing.cod_subfamilia))));
  const newScale = efficiencyRules.some((rule) => [...rule.table, ...rule.ranges].some((item) => /^nueva\s/i.test(item.value.trim())));
  if (!applied.metafields["features.eficiencia_energ_tica"] && listing.letra_eficiencia && newScale && /^[A-G]$/i.test(listing.letra_eficiencia.trim())) {
    applied.metafields["features.eficiencia_energ_tica"] = `Nueva ${listing.letra_eficiencia.trim().toUpperCase()}`;
    applied.origins["features.eficiencia_energ_tica"] = [{ value: applied.metafields["features.eficiencia_energ_tica"] as string, source: "mhd:letra_eficiencia" }];
  }
  if (applied.missing.length) warnings.push(`Filtros sin dato en MHD ni Icecat: ${[...new Set(applied.missing)].join(", ")}.`);

  // Modelo limpio (models.ts) y marca (brands.ts): para el título, la dirección, la referencia y los nombres de archivo.
  let modelChoice = resolveModel(listing, icecat); const brandChoice = resolveBrand(listing, icecat);
  // Código interno del proveedor (2026-10-27): se busca el modelo real en la descripción de MHD; si no está, sin modelo.
  const mhdText = [listing.descripcion, listing.descripcion_ampliada].map((html) => (html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ").slice(0, 3000);
  if (modelChoice.dropped === "internal" && mhdText.length > 40) {
    const found = await t.step("Modelo en la descripción (IA)", () => findModelInText(deps.ai, { brand: listing.nombre_marca ?? "", title: listing.titulo ?? "", code: listing.ref_proved ?? "", text: mhdText }), (result) => (result.model ? `«${result.model}»` : result.proposed ? `«${result.proposed}» no está tal cual: sin modelo` : "No lo nombra"));
    cost += found.costUsd;
    modelChoice = resolveModel(listing, icecat, found.model);
  }
  const model = modelChoice.model ?? (modelChoice.dropped ? "" : listing.ref_proved ?? listing.codigo);
  const noModel = modelChoice.dropped && !modelChoice.model ? { code: modelChoice.dropped === "internal" ? listing.ref_proved : null, compatibleWith: modelChoice.dropped === "compatibility" ? listing.ref_proved : null } : undefined;
  // Lo que va a revisión sale después como «Revisión: …»; aquí, solo los cambios que no necesitan revisión.
  if ((modelChoice.source === "icecat" || modelChoice.dropped) && !modelChoice.needsReview) { warnings.push(`Modelo: ${modelChoice.reason}`); t.event("decision", "Modelo y marca", `Modelo: ${modelChoice.reason}`); }
  if (brandChoice.reason && !brandChoice.needsReview) { warnings.push(`Marca: ${brandChoice.reason}`); t.event("decision", "Modelo y marca", `Marca: ${brandChoice.reason}`); }

  // Fotos antes de redactar (2026-10-26): sin ninguna descargable no se gasta la redacción. La foto principal del listado
  // de MHD (`img/<EAN>_…`) no existe en su servidor en buena parte del catálogo (S3 contesta 403, no es un bloqueo por IP);
  // las de la ficha (`img/analyzed/mhd/…`) sí.
  // Fotos de MHD e Icecat (David, 2026-10-26): manda MHD (su principal y su orden). Si trae 3 o menos, se completan con
  // las de Icecat comprobado (por el proxy de Pladisel) que no repitan una de MHD; si una foto está en las dos, se queda
  // la de mayor tamaño.
  const photoUrls = gathered.detail?.fotos?.length ? gathered.detail.fotos : listing.imagen ? [listing.imagen] : [];
  let prepared = await t.step("Descargar fotos", () => prepareImages(photoUrls), (result) => `${result.images.length} de ${photoUrls.length} descargadas`);
  warnings.push(...prepared.errors.map((error) => error.replace(/\(HTTP 403\)/, "(HTTP 403: MHD no tiene esa foto en su servidor)")));
  let mainUrl = listing.imagen;
  // images.icecat.biz se descarga directo (el proxy lo rechaza con 400); inishop.com contesta 403 sin el proxy.
  const icecatImage = async (url: string) => {
    const direct = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (direct?.ok) return { contentType: direct.headers.get("content-type") ?? "image/jpeg", bytes: new Uint8Array(await direct.arrayBuffer()) };
    return fetchIcecatDocument(deps.config.icecat, url);
  };
  const icecatPhotos = async () => prepareImages((icecat?.gallery ?? []).map((picture) => picture.url).filter(Boolean).slice(0, 12), "icecat", icecatImage);
  const addIcecat = (fromIcecat: Awaited<ReturnType<typeof icecatPhotos>>) => {
    let added = 0, replaced = 0, repeated = 0;
    for (const image of fromIcecat.images) {
      const twin = prepared.images.find((item) => sameVisual(item.visualHash, image.visualHash));
      if (!twin) { prepared.images.push(image); added += 1; continue; }
      if (image.width * image.height > twin.width * twin.height * 1.2) {
        t.event("decision", "Descargar fotos", `Foto de MHD sustituida por la misma de Icecat, más grande (${twin.width}×${twin.height} → ${image.width}×${image.height}).`);
        if (twin.url === mainUrl) mainUrl = image.url;
        prepared.images[prepared.images.indexOf(twin)] = image; replaced += 1;
      } else repeated += 1;
    }
    return { added, replaced, repeated };
  };
  if (prepared.images.length <= 3 && icecat?.gallery?.length) {
    const fromIcecat = await t.step("Fotos de Icecat", icecatPhotos, (result) => `${result.images.length} de ${Math.min(12, icecat.gallery.length)} descargadas`);
    warnings.push(...fromIcecat.errors);
    const mhdCount = prepared.images.length;
    const result = addIcecat(fromIcecat);
    if (result.added || result.replaced) {
      const message = `Fotos de Icecat: ${result.added} añadidas${result.replaced ? `, ${result.replaced} sustituyen a la misma de MHD en más grande` : ""}${result.repeated ? `, ${result.repeated} repetidas no se usan` : ""} (MHD traía ${mhdCount}).`;
      warnings.push(message); t.event("decision", "Fotos de Icecat", message);
    }
  }
  if (!prepared.images.length) { t.event("decision", "Descartes", "Descartado: sin imagen descargable (ni en MHD ni en Icecat)"); return { status: "discarded", reason: "Sin imagen descargable (ni en MHD ni en Icecat)", warnings }; }

  // Fotos antes de redactar (2026-10-26): la IA dice qué vista es cada una con el título de MHD y el código calcula el
  // fondo y ordena. Si ninguna vale, se descarta sin gastar la redacción.
  const classified = await t.step("Clasificar fotos (IA)", () => classifyImages(deps.ai, listing.titulo ?? "", prepared.images, mainUrl), (result) => `${result.classified.length} fotos clasificadas`);
  cost += classified.costUsd ?? 0; usage.images = classified.usage;
  let ordered = orderImages(classified.classified);
  const mhdDropped = ordered.dropped;
  // Si todas las de MHD se descartan al revisarlas (fondo negro, pequeñas…), se prueban las de Icecat comprobado.
  if (!ordered.keep.length && icecat?.gallery?.length && !prepared.images.some((image) => image.source === "icecat")) {
    for (const image of ordered.dropped) t.event("aviso", "Clasificar fotos (IA)", `Foto de MHD descartada: ${image.reason} (${image.url})`);
    const fromIcecat = await icecatPhotos();
    if (fromIcecat.images.length) {
      const again = await classifyImages(deps.ai, listing.titulo ?? "", fromIcecat.images, null);
      cost += again.costUsd ?? 0;
      prepared = { images: [...prepared.images, ...fromIcecat.images], errors: prepared.errors };
      ordered = orderImages(again.classified);
      if (ordered.keep.length) { warnings.push(`Fotos de Icecat (${ordered.keep.length}): las de MHD no pasaron la revisión.`); t.event("decision", "Clasificar fotos (IA)", `Fotos de Icecat (${ordered.keep.length}): las de MHD no pasaron la revisión.`); }
    }
  }
  // Si todas son pequeñas (David, 2026-10-26): no se descarta el producto; se usa la mejor (una vista del producto si la
  // hay, y la más grande). Desde el 2026-10-27 ya no va a la cola de revisión (David, al ver las 975 del masivo: «yo las
  // daría todas por buenas»); queda como aviso «Foto pequeña» para el resumen y el informe a MHD.
  let smallPhotoReason: string | null = null;
  if (!ordered.keep.length) {
    const views = (image: { kind: string }) => (image.kind === "frontal" || image.kind === "tres_cuartos" ? 0 : 1);
    const best = [...new Set([...ordered.dropped, ...mhdDropped])].filter((image) => image.reason.startsWith("Demasiado pequeña")).sort((a, b) => views(a) - views(b) || b.width * b.height - a.width * a.height)[0];
    if (best) {
      ordered = { keep: [best], dropped: ordered.dropped.filter((image) => image !== best) };
      smallPhotoReason = `Foto pequeña: todas las fotos miden menos de 500 px; se usa la mejor (${best.width}×${best.height}).`;
      t.event("decision", "Clasificar fotos (IA)", `Se usa una foto pequeña (${best.width}×${best.height}): no hay otra válida.`);
    }
  }
  // Si solo hay logos (2026-10-27, masivo): en el software (antivirus en descarga) la única foto es la caja con el logo, y
  // descartarlo dejaba fuera 36 productos. Se usa el logo más grande y el producto va a revisión.
  let logoPhotoReason: string | null = null;
  if (!ordered.keep.length) {
    const logo = [...new Set([...ordered.dropped, ...mhdDropped])].filter((image) => image.reason === "Icono o logo").sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (logo) {
      ordered = { keep: [logo], dropped: ordered.dropped.filter((image) => image !== logo) };
      logoPhotoReason = "Solo logos: no hay otra foto que la del logo o la caja; se usa esa.";
      t.event("decision", "Clasificar fotos (IA)", `Se usa una foto de logo (${logo.width}×${logo.height}): no hay otra. Va a revisión.`);
    }
  }
  for (const image of ordered.dropped) t.event("aviso", "Clasificar fotos (IA)", `Foto descartada: ${image.reason} (${image.url})`);
  if (!ordered.keep.length) { t.event("decision", "Descartes", "Descartado: sin imagen válida (todas descartadas al revisarlas)"); return { status: "discarded", reason: "Sin imagen válida (todas descartadas al revisarlas)", warnings }; }

  // A la vez (2026-10-26): la redacción, el tratamiento de las fotos y la etiqueta energética no dependen entre sí.
  const [written, treated, label] = await Promise.all([
    t.step("Redactar textos (IA)", () => writeContent(deps.ai, { profile, listing, detail: gathered.detail, icecat, metafields: applied.metafields, values, model, noModel, internalCode: modelChoice.dropped === "internal" ? listing.ref_proved : null, elvi: false, noThinking: deps.noThinking }), (result) => `${result.attempts} intento${result.attempts > 1 ? "s" : ""}${result.blocked ? " · bloqueada por el revisor de datos" : ""} · ${(result.costUsd ?? 0).toFixed(4)} $`),
    t.step("Tratar fotos", () => Promise.all(ordered.keep.map(async (image) => ({ image, file: await processImage(prepared.images.find((item) => item.url === image.url)!.bytes, image) }))), (result) => `${result.length} fotos tratadas · ${ordered.dropped.length} descartadas`),
    t.step("Etiqueta energética", () => energyLabelFile(deps.config, listing, icecat, [listing.ref_proved, ...(model !== listing.ref_proved ? [model] : []), ...(identity.check?.same ? [icecat?.partCode ?? null, icecat?.modelName ?? null] : [])], warnings).catch((caught: Error) => { warnings.push(`Etiqueta energética: ${caught.message}`); return null; }), (result) => (result ? `PNG desde ${result.source}` : "Sin etiqueta")),
  ]);
  for (const [index, errors] of written.attemptErrors.entries()) t.event("aviso", "Redactar textos (IA)", `Intento ${index + 1} rechazado: ${errors.join(" | ")}`.slice(0, 2000));
  warnings.push(...written.errors.map((error) => `Validación del texto: ${error}`));
  if (written.blocked) warnings.push("Ficha bloqueada: el revisor de datos encontró afirmaciones sin respaldo. Hay que rehacerla o revisarla antes de guardarla en Shopify.");
  cost += written.costUsd ?? 0; usage.content = written.usage; usage.contentAttempts = written.attempts; usage.contentErrors = written.attemptErrors;
  if (brandChoice.replaces) {
    written.content.title = fixBrandText(written.content.title, brandChoice.replaces, brandChoice.brand);
    written.content.meta_title = fixBrandText(written.content.meta_title, brandChoice.replaces, brandChoice.brand);
  }
  const brand = brandChoice.brand;
  // Tipo para la dirección y los archivos: lo que va delante de la marca en el título («Freidora de aire»), porque en
  // familias amplias el nombre del perfil es genérico («pequeño electrodoméstico de preparación de alimentos»).
  const brandAt = written.content.title.toLowerCase().indexOf(brand.toLowerCase());
  const productType = (brandAt > 0 ? written.content.title.slice(0, brandAt).trim() : "") || profile.product.singular;
  // Sin modelo, la dirección sale del título (lo distingue: tipo, marca, medidas, color o el aparato del accesorio).
  const base = slugify(model ? `${productType} ${brand} ${model}` : written.content.title);
  const fileBase = model ? slugify(`${brand} ${model}`) : base;
  // Si la principal de MHD queda pequeña tras tratarla (< 800 px), pasa a principal la frontal o tres cuartos sobre
  // blanco más grande, si la hay (decidido 2026-10-23).
  const side = (entry: (typeof treated)[number]) => Math.max(entry.file.width, entry.file.height); // el lado largo: un combi es estrecho por naturaleza
  if (treated[0] && side(treated[0]) < STORE_RULES.minMainImageSide) {
    const better = treated.filter((entry) => (entry.image.kind === "frontal" || entry.image.kind === "tres_cuartos") && entry.image.background === "blanco" && side(entry) >= STORE_RULES.minMainImageSide).sort((a, b) => side(b) - side(a))[0];
    if (better) { treated.splice(treated.indexOf(better), 1); treated.unshift(better); }
    else warnings.push(`La foto principal queda pequeña (${treated[0].file.width}×${treated[0].file.height}) y no hay otra frontal o tres cuartos grande sobre blanco.`);
  }
  const filenames = imageFilenames(base, treated.map((entry) => entry.image.kind));
  const media: MediaFile[] = []; const images: ProcessedImage[] = [];
  for (const [position, { image, file }] of treated.entries()) {
    const alt = position === 0 ? written.content.title : `${written.content.title}, ${KIND_ALT[image.kind]}`;
    // Huellas de cada foto (David, 2026-10-26): para que las sincronizaciones sepan qué fotos siguen siendo las mismas
    // cuando MHD cambia las suyas (de origen, visual aunque la recompriman, y de la foto ya tratada).
    const source = prepared.images.find((item) => item.url === image.url);
    media.push({ role: "image", position, filename: filenames[position], contentType: file.contentType, width: file.width, height: file.height, bytes: file.bytes, meta: { alt, kind: image.kind, source: image.source, sourceUrl: image.url, sourceHash: image.hash, visualHash: source?.visualHash ?? null, hash: sha1(file.bytes) } });
    images.push({ position, filename: filenames[position], alt, kind: image.kind, background: image.background, width: file.width, height: file.height, treatment: file.treatment, description: image.description, sourceUrl: image.url, isMhdMain: image.isMhdMain });
  }

  // Etiqueta energética como PNG en su metacampo, fuera de la galería.
  const labelFilename = label ? `${fileBase}-etiqueta-energetica.png` : null;
  if (label && labelFilename) media.push({ role: "energy_label", position: 0, filename: labelFilename, contentType: "image/png", width: label.width, height: label.height, bytes: label.bytes, meta: { source: label.source } });

  // Documentos: ficha UE y manual (decidido 2026-10-23), con nombre normalizado. Vídeos: YouTube en español
  // comprobados; MP4 del producto o de la marca (provisional: es «de producto» si su descripción nombra el modelo).
  const docBase = fileBase;
  const documents = (icecat?.documents ?? []).filter((document) => STORE_RULES.documentTypes[document.type]).map((document) => ({ type: document.type, filename: `${docBase}-${STORE_RULES.documentTypes[document.type]}.pdf`, url: document.url, sizeBytes: document.sizeBytes }));
  // Elvi en cuanto están los textos (David, 2026-10-26), a la vez que documentos y vídeos: escribe y se revisa con lo que va
  // a Shopify (título, descripciones y especificaciones técnicas). Con Sonnet si la tanda lo pide.
  const elviModel = deps.elviModel ?? PROCESSOR_MODEL;
  const elviPage = { title: written.content.title, shortDescription: written.content.short_description, longDescriptionHtml: written.content.long_description_html, specifications: icecatMetafield(icecat, gathered.detail?.caracteristicas ?? [], [])?.specifications ?? null };
  const elviPromise = written.blocked ? Promise.resolve(null) : t.step("Frase de Elvi (IA)", () => writeElviForPage(deps.ai, elviModel, { perfil: { producto: profile.product, titulo: profile.title, descripciones: profile.descriptions }, page: elviPage }),
    (result) => (result.tip.text ? `Aceptada${result.attempts > 1 ? " en el segundo intento" : ""} (${elviModel})` : result.review ? `Rechazada por el revisor (${result.attempts} intentos)` : "Sin frase")).catch((caught: Error) => { warnings.push(`Frase de Elvi: ${caught.message}`); return null; });
  const { youtube, videoKinds, preparedVideos } = await t.step("Documentos y vídeos", async () => {
    const youtube = await embeddableYoutubeVideos(icecat?.youtubeIds ?? []);
    const videoKinds = await classifyVideos(deps.ai, { title: written.content.title, brand, model, series: icecat?.series ?? null }, icecat?.videos ?? []);
    const preparedVideos = await prepareVideos(deps.config.icecat, icecat?.videos ?? [], videoKinds.kinds, { productBase: base, brand });
    return { youtube, videoKinds, preparedVideos };
  }, (result) => `${documents.length} documentos · ${result.youtube.length} vídeos de YouTube · ${result.preparedVideos.videos.length} MP4`);
  cost += videoKinds.costUsd ?? 0; usage.videos = videoKinds.usage;
  const elvi = await elviPromise;
  cost += elvi?.costUsd ?? 0;
  if (elvi?.review && !elvi.review.ok) warnings.push(`Frase de Elvi descartada: ${elvi.review.reason}${elvi.review.text ? ` Frase: «${elvi.review.text}»` : ""}`);
  const content = { ...written.content, elvi_tip: elvi?.tip ?? { text: "", sources: [] } };
  warnings.push(...preparedVideos.errors);
  for (const [position, video] of preparedVideos.videos.entries()) media.push({ role: "video", position, filename: video.filename, contentType: video.contentType, width: 0, height: 0, bytes: video.bytes, meta: { kind: video.kind, reason: video.reason, description: video.description, hash: video.hash, sourceUrl: video.url } });
  const mp4 = preparedVideos.videos.map((video) => ({ url: video.url, description: video.description, kind: video.kind, reason: video.reason, filename: video.filename, sizeBytes: video.sizeBytes, hash: video.hash }));

  // Colocación: ya no se calcula al procesar (David, 2026-10-26): las colecciones actuales se sustituyen por el árbol nuevo
  // de Vicente, así que se decide al subir a Shopify, con ese árbol. Copiarla de las hermanas actuales costaba ~3 s por
  // producto y dejaba «sin colocación clara» en 885 de los primeros 1.300 del masivo. `classifyInStore` (classification.ts) queda
  // para la subida.
  const vendor = brandChoice.vendor;
  const distinction = productDistinction(profile, values);
  const classification: Classification = { productType: null, tags: [], category: null, siblings: 0, distinction, brandCollection: null, notes: [] };
  // Sin etiqueta «Energética» (David, 2026-10-27): el tema enseña la etiqueta energética con los metacampos
  // (`features.eficiencia_energ_tica` y `custom.etiqueta_energetica`); la etiqueta solo la necesitan los productos antiguos.
  const tags = [...classification.tags];
  const { data: previousRun } = await deps.db.from("mhd_importer_product_runs").select("shopify_product_id").eq("codigo", listing.codigo).not("shopify_product_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  // El producto ya puede estar en la tienda (creado por el importador o de antes, por EAN): su dirección le vale.
  const storeMatch = previousRun?.shopify_product_id || !listing.codigo_ean ? null : (await storeProductsByEan(deps.config.shopify, listing.codigo_ean)).sort((a, b) => Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE"))[0] ?? null;
  const handle = await t.step("Dirección de la ficha", () => freeHandle(deps.db, deps.config.shopify, base, typeof applied.metafields["filtro.color"] === "string" ? applied.metafields["filtro.color"] as string : null, previousRun?.shopify_product_id ?? storeMatch?.id ?? null, listing.codigo), (result) => result);
  const sellWithoutStock = STORE_RULES.sellOutOfStockBrands.includes(vendor) && STORE_RULES.sellOutOfStockLines.includes(listing.cod_linea ?? "");
  // Opiniones que ya tenemos de este EAN (Trusted Shops) con el resumen de Elvi, para la sección «Opiniones».
  const technical = icecatMetafield(icecat, gathered.detail?.caracteristicas ?? [], youtube);
  const metafields: MetafieldInput[] = [
    ...(model ? [{ namespace: "custom", key: "referencia", type: "single_line_text_field", value: model }] : []),
    { namespace: "custom", key: "prioridad", type: "number_integer", value: String(STORE_RULES.priority) },
    { namespace: "custom", key: "disponibilidad_con_stock", type: "single_line_text_field", value: STORE_RULES.availabilityInStock },
    { namespace: "custom", key: "disponibilidad_sin_stock", type: "single_line_text_field", value: STORE_RULES.availabilityOutOfStock },
    { namespace: "custom", key: "descripcion_corta", type: "multi_line_text_field", value: written.content.short_description },
    ...(listing.opciones_entrega ? [{ namespace: "custom", key: "opciones_entrega", type: "json", value: json(listing.opciones_entrega) }] : []),
    // Proveedor de MHD (supplier-sync.ts lo mantiene después en cada vuelta).
    ...(listing.proveedor ? [{ namespace: "custom", key: "proveedor_codigo", type: "number_integer", value: String(listing.proveedor.codigo) }, { namespace: "custom", key: "proveedor_nombre", type: "single_line_text_field", value: listing.proveedor.nombre }] : []),
    ...(eprelId ? [{ namespace: "custom", key: "eprel", type: "single_line_text_field", value: eprelId }] : []),
    ...(technical ? [{ namespace: "custom", key: "icecat", type: "json", value: json(technical) }] : []),
    ...(content.elvi_tip.text.trim() ? [{ namespace: "custom", key: "consejo_elvi", type: "multi_line_text_field", value: content.elvi_tip.text.trim() }] : []),
    ...Object.entries(applied.metafields).map(([key, value]) => { const [namespace, name] = key.split("."); return { namespace, key: name, type: LISTS.has(key) ? "list.single_line_text_field" : "single_line_text_field", value: Array.isArray(value) ? json(value) : value }; }),
  ];
  if (!eprelId && (label || listing.letra_eficiencia)) warnings.push(`Sin código EPREL en Icecat, en el QR de la etiqueta ni buscando por modelo${porModelo ? ` (${porModelo.motivo.replace(/^Sin EPREL por modelo: /, "").replace(/\.$/, "")})` : ""}.`);
  if (!label && (listing.letra_eficiencia || listing.img_ficha_eficiencia)) warnings.push("Producto con clase energética y sin etiqueta válida: se publica sin etiqueta.");

  // Cola de revisión (regla de David del 2026-10-24): el producto se monta igual, pero alguien tiene que mirarlo.
  if (smallPhotoReason) warnings.push(smallPhotoReason);
  // Cifras que no cuadran entre MHD e Icecat (David, 2026-10-27): ya no van a revisión, quedan como aviso para el resumen
  // diario y el informe a MHD. Casi siempre miden cosas distintas (caudal intensivo o normal, potencia de pico o RMS).
  for (const item of sourceDisagreements(profile, values, listing.cod_subfamilia)) warnings.push(`Cifras: ${item.name}: MHD dice «${item.mhd}» e Icecat «${item.icecat}» (${Math.round(item.difference * 100)} % de diferencia).`);
  const review_reasons = [
    logoPhotoReason,
    eprel ? null : energyClassReason(listing.letra_eficiencia, icecat),
    modelChoice.needsReview ? `Modelo: ${modelChoice.reason}` : null,
    brandChoice.needsReview ? `Marca: ${brandChoice.reason}` : null,
    ...reviewReasons(profile, values, listing.cod_subfamilia),
  ].filter((reason): reason is string => Boolean(reason));
  warnings.push(...review_reasons.map((reason) => `Revisión: ${reason}`));
  for (const reason of review_reasons) t.event("revision", "Cola de revisión", reason);

  return {
    status: "ok", warnings, review_reasons, costUsd: cost, usage, media,
    product: {
      codigo: listing.codigo, ean: listing.codigo_ean, model, brand, modelChoice, brandChoice, review_reasons,
      family: { code: listing.cod_familia, name: listing.nombre_familia, subfamilyCode: listing.cod_subfamilia, subfamilyName: listing.nombre_subfamilia, profileStatus: profileRow.status },
      content, elviReview: elvi?.review ?? null, contentBlocked: written.blocked,
      shopify: {
        title: written.content.title, handle, status: "DRAFT", vendor, productType: classification.productType, tags, category: classification.category,
        descriptionHtml: written.content.long_description_html, seo: { title: written.content.meta_title, description: written.content.meta_description },
        variant: { sku: listing.codigo, barcode: listing.codigo_ean, price: Number(listing.pvp ?? 0).toFixed(2), compareAtPrice: null, inventoryPolicy: sellWithoutStock ? "CONTINUE" : "DENY", weightKg: productWeightKg(values), tracked: true },
        inventory: [{ location: STORE_RULES.stockLocation, quantity: Math.max(0, Math.trunc(Number(listing.stock ?? 0))) }, ...STORE_RULES.zeroLocations.map((location) => ({ location, quantity: 0 }))],
        metafields, publications: ["Tienda online", "Shop"],
      },
      classification, filters: applied.metafields, origins: applied.origins, missingFilters: applied.missing,
      images, droppedImages: ordered.dropped.map((image) => ({ url: image.url, width: image.width, height: image.height, kind: image.kind, description: image.description, reason: image.reason })),
      energyLabel: { letter: listing.letra_eficiencia?.toUpperCase() ?? null, source: label?.source ?? null, filename: labelFilename, width: label?.width ?? null, height: label?.height ?? null, eprel: eprelId },
      documents, videos: { youtube, mp4 },
      price: { pvp: listing.pvp, ignored: { pvpBefore: listing.pvp_antes, cost: listing.triple_neto ?? null }, vat: listing.iva, stock: listing.stock },
      sources: { mhdDetail: Boolean(gathered.detail), icecat: Boolean(icecat), icecatTitle: icecat?.title ?? null, technicalSheet: technical?._source ?? null },
    },
  };
}
