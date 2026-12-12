// Pieza del importador: el procesador redacta título, meta título, descripciones, meta descripción y la frase de
// Elvi (la vendedora) de un producto con un modelo pequeño, siguiendo el perfil de su familia. El código valida el
// formato (y que no copie a MHD ni a Icecat), un revisor de datos comprueba cada afirmación contra las fuentes y, si
// algo falla, se pide otra vez con los errores (hasta 3 intentos). La frase de Elvi pasa además por su propia revisión
// y, desde el 2026-10-26, solo se escribe si se pide (fuera del masivo). Fuentes: solo MHD e Icecat. Decisiones del
// 2026-10-23 y del 2026-10-26 en docs/IMPORTADOR_PRODUCTOS_MHD.md.
import type Anthropic from "@anthropic-ai/sdk";
import { costUsd, createStreamed, PROCESSOR_MODEL, type Usage } from "./ai";
import type { IcecatSummary } from "./icecat";
import type { ListingProduct } from "./family";
import type { FamilyProfile } from "./profile";
import { resolveBrand } from "./brands";
import { buildFactSheet, numbersIn, unsupportedNumbers } from "./facts";
import type { SourceValues } from "./rules";
import type { MhdProductDetail } from "./sources";

export type ElviTip = { text: string; sources: { source: string; value: string }[] };
export type ProductContent = { title: string; meta_title: string; short_description: string; meta_description: string; long_description_html: string; elvi_tip: ElviTip };
export const TITLE_MAX = 75;          // objetivo ~70
export const META_TITLE_MAX = 65;     // objetivo ~60
export const SHORT_MAX = 300;
export const META_DESCRIPTION = { min: 120, max: 160 }; // objetivo 140-155, lo esencial en los primeros 120
const COPY_WORDS = 8;                 // secuencia de palabras seguidas que no puede coincidir con MHD ni con Icecat
const FORBIDDEN = [/mihogardigital/i, /\bmhd\b/i, /mi hogar digital/i];

const str = { type: "string" };
const elviSchema = { type: "object", additionalProperties: false, required: ["text", "sources"], properties: { text: str, sources: { type: "array", items: { type: "object", additionalProperties: false, required: ["source", "value"], properties: { source: str, value: str } } } } };
const TEXT_FIELDS = ["title", "meta_title", "short_description", "meta_description", "long_description_html"];
const schemaFor = (withElvi: boolean) => ({ type: "object", additionalProperties: false, required: withElvi ? [...TEXT_FIELDS, "elvi_tip"] : TEXT_FIELDS, properties: {
  ...Object.fromEntries(TEXT_FIELDS.map((field) => [field, str])), ...(withElvi ? { elvi_tip: elviSchema } : {}),
} });

const SYSTEM = `Redactas fichas de producto para Electrónica Vicente, tienda de electrodomésticos de Burgos con tienda online. Escribes en español de España, de tú, con tono cercano y experto, como un buen dependiente que conoce el producto: frases cortas y claras, datos concretos («368 L», «39 dB») en vez de adjetivos («increíble», «revolucionaria»), sin exageraciones ni preguntas retóricas.
Reglas:
- «datos_con_clave» es la hoja de datos del producto, ya depurada (un solo valor por dato). Toda cifra que escribas tiene que estar ahí, con la misma unidad o su equivalente (59 cm = 590 mm): el código lo comprueba y rechaza la ficha si no. Los textos de referencia sirven solo para entender el producto, no como fuente de cifras. Medidas: las grandes (alto, ancho, fondo de más de unos 10 cm) en centímetros aunque la hoja las dé en milímetros (845 mm → 84,5 cm); las pequeñas (grosores, diámetros, cables cortos) en milímetros (5,9 mm). Nunca la misma medida en dos unidades («2030 mm (203 cm)»).
- Usa SOLO los datos que te doy (MHD e Icecat). No inventes cifras, funciones, garantías ni compatibilidades. Si un dato no está, no lo menciones. No menciones lo que el producto NO tiene («no tiene tapa desmontable»).
- Nombra las tecnologías y funciones tal como vienen en los datos y con su alcance exacto (si hay «No Frost» en el frigorífico y en el congelador, es No Frost en los dos; si solo en uno, solo en ese). NO expliques qué hacen ni qué consigues con ellas («para no descongelar a mano», «ahorra agua», «lava más rápido») salvo que esa explicación esté en los textos de referencia. No saques consecuencias ni comparaciones propias de los datos. Cada afirmación de la ficha tiene que poder señalarse en los datos: después la revisa otra IA y, si algo no está en los datos, la ficha se rechaza.
- No atribuyas usos, públicos, estancias ni facilidad de uso («para salones grandes», «ideal para familias», «para una segunda sala», «fácil de manejar», «para el día a día en casa», «para cada tipo de prenda») salvo que lo digan los textos de referencia: el revisor lo rechaza. Tampoco digas para qué sirve una función («se saca para limpiarlo», «para llenarlo sin derramar»): nómbrala y basta.
- Las listas de nombres técnicos (sintonizadores, programas, conexiones) y las medidas se pueden enumerar tal cual; lo que no se copia es la redacción de las frases.
- Saca los hechos de los textos y de las características y ESCRIBE DESDE CERO, en tu propio orden y con tus frases. No sigas el orden ni la redacción de los textos de MHD o Icecat: una secuencia de ${COPY_WORDS} palabras seguidas igual que la suya hace que se rechace la ficha.
- No menciones nunca al proveedor ni otras tiendas (mihogardigital.es, MHD), ni el «Consejo del Experto» del proveedor.
- Título: sigue la plantilla y los datos clave del perfil, unos 70 caracteres como máximo (nunca más de ${TITLE_MAX}). Marca escrita como la escribe la marca, el resto en minúscula normal salvo nombres propios, modelo exacto. Sin « | », sin repeticiones, sin compatibilidades ni códigos internos.
- Meta título: para Google, unos 60 caracteres (nunca más de ${META_TITLE_MAX}), con lo que la gente busca delante. Si hay modelo, el meta título lo lleva.
- Descripción corta: 2 frases en texto plano (unos 200-250 caracteres, nunca más de ${SHORT_MAX}). La primera engancha con lo que más distingue al producto, con un dato real (no un adjetivo). La segunda da los datos clave.
- Meta descripción: distinta de la descripción corta, entre 140 y 155 caracteres (nunca menos de ${META_DESCRIPTION.min} ni más de ${META_DESCRIPTION.max}), con lo esencial en los primeros 120. NO repitas el título ni el modelo: Google ya enseña el título encima, así que aprovecha el espacio para 2-3 datos clave, lo que diferencia al producto y para quién es. Sin precio.
- Descripción larga: HTML sencillo. NO repitas el nombre del producto como titular (la ficha ya lo tiene). Empieza con un párrafo de entrada (<p>, 2-3 frases) que vende con datos: lo que distingue al producto y sus puntos fuertes. Después, 3-4 apartados con <h2> y un <p> cada uno (puedes usar una lista <ul><li> si ayuda). Sin <h1>, <h3> ni <h4>, sin frase de cierre de relleno ni apartado final de resumen o lista que repita lo ya dicho, sin estilos, enlaces, imágenes ni tablas de especificaciones (la ficha técnica se muestra aparte). Incluye los datos que el perfil manda destacar. Negritas (<strong>): entre 2 y 4 en toda la descripción, solo en los datos clave que el perfil manda destacar, cortos (el dato con su unidad o el nombre de la tecnología: «<strong>9 kg</strong>», «<strong>No Frost total</strong>», «<strong>clase A</strong>»), nunca frases enteras, etiquetas («Peso:») ni el mismo dato dos veces.`;

// Solo cuando se pide la frase de Elvi (fuera del masivo desde el 2026-10-26).
const SYSTEM_ELVI = `- Elvi (elvi_tip): Elvi es la vendedora con inteligencia artificial de la tienda. No da consejos de uso ni recita la ficha: habla como una buena vendedora delante del cliente, de tú en singular (nunca «vosotros», «os», «hacéis»), en 2 o 3 frases (unos 220-320 caracteres).
  1) Para quién es, por la situación del cliente («Si en casa ponéis lavadoras casi a diario…» no: «Si pones lavadoras casi a diario…»).
  2) Las 2 o 3 cosas que ella destacaría (las que el perfil manda destacar en esta categoría), cada una con su dato exacto y lo que supone para el cliente, solo si se deduce directamente del dato (9 kg → coladas grandes; 39 dB → silencioso).
  Termina ahí, sin frase de cierre. Única excepción: en accesorios, recambios, consumibles y productos que solo sirven con ciertos aparatos, y en placas y cocinas de gas por el tipo de gas, puede terminar con una frase de ayuda para acertar, solo si la compatibilidad o el gas están en los datos («Comprueba que tu impresora sea una de esas dos, porque el tóner está pensado para esos modelos.»).
  Habla del hueco y de sus medidas solo si el aparato va empotrado o integrado; si los datos dicen que no es integrable o es de libre instalación, nunca hables de hueco; en televisores, monitores y aparatos pequeños, tampoco.
  Solo lo que suma: nunca hables de lo que el aparato no tiene (un dato con valor «No» no se usa), no presentes un dato como pega (ruido, consumo, peso, tamaño, cable) y no uses el color o el acabado como argumento. No nombres «la ficha» ni «los datos». Prohibido: «Lo que yo miraría», «Lo que miraría», «Lo primero que miraría», «Antes de decidirte», «Antes de decidirme».
  Precisión: cada dato como lo dan los datos. Si un dato es estimado, aproximado, «hasta» o un rango, dilo así («hasta 20 W», «unos 20 W»); no lo conviertas en exacto. No añadas detalles que los datos no dicen (dónde está un mando o una pantalla, materiales, colores, accesorios). No afirmes qué cabe o qué se puede hacer con el aparato («cabe un edredón», «un pollo entero», «para cuatro personas») si no lo dicen los datos. Sin explicar qué hacen las tecnologías ni inventar beneficios.
  Estructura (no copies estas palabras; escribe cada frase con el producto y sus datos): «Si [situación del cliente], este [producto] te [lo que le aporta]: [dato exacto y lo que supone]. [Otro dato que destacarías].»
  En «sources» pon los datos en que se apoya, con la clave exacta de «datos_con_clave» y su valor. Prohibido: instalación eléctrica, de gas o de agua, seguridad, salud, cifras de ahorro, garantías, compatibilidades (salvo la excepción de arriba), comparaciones con otros productos (nada de «de los más…», «de los silenciosos», «más que la media») y cualquier cifra que no esté en los datos. Si no hay nada que destacar con datos, deja text vacío y sources vacío.`;

const strip = (html: string | null | undefined, max = 2500) => (html ?? "").replace(/<span[^>]*display:\s*none[^>]*>.*?<\/span>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const words = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/<[^>]+>/g, " ").split(/[^a-z0-9ñ]+/).filter(Boolean);

// Grafía de la marca (decidido 2026-10-23): como la escribe la marca, con Icecat de referencia; la tabla de marcas, las
// licencias y los distribuidores, en brands.ts (2026-10-26).
export function brandAsWritten(listing: ListingProduct, icecat: IcecatSummary | null) {
  return resolveBrand(listing, icecat).brand;
}

// Secuencias de N palabras seguidas que el texto comparte con los de MHD o Icecat.
// `data`: palabras de la hoja de datos. Una secuencia que es casi toda datos (cifras, unidades, nombres de programas o
// sintonizadores: «dvb c dvb s dvb s2 dvb», «mide 96 9 cm de ancho 63») no es copiar la redacción (2026-10-26).
// Negritas de la descripción larga (David, 2026-10-26): de 2 a 4, solo datos clave cortos. El código las ajusta sin pedir
// otro intento: quita la negrita a lo que no es un dato corto (más de 4 palabras, etiquetas que acaban en «:») y a las
// repetidas, y deja como mucho las 4 primeras. Nunca añade negritas.
export const BOLD = { max: 4, maxWords: 4 };
export function normalizeBold(html: string) {
  const seen = new Set<string>(); let kept = 0;
  return html.replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, (_match, _tag: string, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(); const key = text.toLowerCase();
    const keep = text && !text.endsWith(":") && text.split(" ").length <= BOLD.maxWords && !seen.has(key) && kept < BOLD.max;
    if (!keep) return inner;
    seen.add(key); kept += 1;
    return `<strong>${inner}</strong>`;
  });
}

export function copiedSequences(text: string, sources: string[], size = COPY_WORDS, data: Set<string> = new Set()) {
  const shingles = new Set<string>();
  for (const source of sources) { const list = words(source); for (let i = 0; i + size <= list.length; i += 1) shingles.add(list.slice(i, i + size).join(" ")); }
  const list = words(text); const found: string[] = [];
  const isData = (word: string) => /\d/.test(word) || word.length <= 2 || data.has(word);
  for (let i = 0; i + size <= list.length; i += 1) {
    const chunk = list.slice(i, i + size); const shingle = chunk.join(" ");
    if (shingles.has(shingle) && chunk.filter(isData).length < Math.ceil(size * 0.6)) found.push(shingle);
  }
  return [...new Set(found)];
}

// El consejo de Elvi solo vale si cada dato en que se apoya existe en el producto y dice lo que la IA afirma.
// Frases vetadas en el consejo de Elvi (David, 2026-10-30): la plantilla antigua dejó 23.420 consejos con el mismo cierre.
const ELVI_BANNED = /\b(?:lo (?:que (?:yo )?|primero que )mirar[ií]a|antes de decidir(?:te|me)|la ficha|los datos)\b/i;
export function checkElviWording(tip: ElviTip) {
  const found = ELVI_BANNED.exec(tip.text)?.[0];
  return found ? [`El consejo de Elvi no puede decir «${found}».`] : [];
}

export function checkElviSources(tip: ElviTip, values: SourceValues) {
  if (!tip.text.trim()) return [];
  if (!tip.sources.length) return ["El consejo de Elvi no dice en qué dato se apoya."];
  const norm = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  return tip.sources.flatMap((item) => {
    const actual = values.get(item.source.toLowerCase());
    if (actual === undefined) return [`El consejo de Elvi cita un dato que no existe: «${item.source}».`];
    return norm(actual).includes(norm(item.value)) || norm(item.value).includes(norm(actual)) ? [] : [`El consejo de Elvi dice que «${item.source}» es «${item.value}», pero es «${actual}».`];
  });
}

// Sin modelo (2026-10-27): el código interno del proveedor no puede salir en el título.
function noCodeInTitle(title: string, code: string | null | undefined) {
  const bare = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  return code && bare(code).length >= 5 && bare(title).includes(bare(code)) ? [`El título lleva la referencia del proveedor «${code}»: este producto va sin modelo.`] : [];
}

export function validateContent(content: ProductContent, brand: string, model: string, originals: string[], values: SourceValues, altModels: (string | null | undefined)[] = []): string[] {
  const errors: string[] = [];
  if (content.title.length > TITLE_MAX) errors.push(`El título tiene ${content.title.length} caracteres (máximo ${TITLE_MAX}).`);
  if (content.meta_title.length > META_TITLE_MAX) errors.push(`El meta título tiene ${content.meta_title.length} caracteres (máximo ${META_TITLE_MAX}).`);
  if (content.short_description.length > SHORT_MAX) errors.push(`La descripción corta tiene ${content.short_description.length} caracteres (máximo ${SHORT_MAX}).`);
  // Margen de 5 caracteres (2026-10-26): 161-165 no merece otro intento; Google corta hacia 155-160 de todos modos.
  if (content.meta_description.length < META_DESCRIPTION.min || content.meta_description.length > META_DESCRIPTION.max + 5) errors.push(`La meta descripción tiene ${content.meta_description.length} caracteres (entre ${META_DESCRIPTION.min} y ${META_DESCRIPTION.max}).`);
  if (content.meta_description.trim() === content.short_description.trim()) errors.push("La meta descripción repite la descripción corta.");
  // David, 2026-10-26: la meta descripción no repite el título ni el modelo (Google ya enseña el título encima).
  const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
  if (plain(content.meta_description).includes(plain(content.title))) errors.push("La meta descripción repite el título: Google ya lo enseña encima; usa el espacio para datos clave y lo que diferencia al producto.");
  else if (model && plain(content.meta_description).includes(plain(model))) errors.push(`La meta descripción repite el modelo «${model}», que ya va en el título.`);
  // Sin distinguir mayúsculas (2026-10-26, masivo): «ASUS» frente a «Asus» de la tabla de marcas rechazaba fichas buenas.
  if (brand && !content.title.toLowerCase().includes(brand.toLowerCase())) errors.push(`El título no lleva la marca «${brand}».`);
  // Vale la referencia de MHD o el modelo comercial de Icecat (2026-10-26, David): MHD da a veces la referencia interna del
  // fabricante («MR.JQG11.001» para el Acer X1827) o la mezcla con el color («MOTO BUDS+ BEACH SAND»), y forzarla en el
  // título rechazaba la mitad de los textos del masivo. Se compara sin espacios, guiones ni puntos.
  const bare = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9+]/g, "");
  // También sin el sufijo de país de HP («DG0N0ET#ABE» → «DG0N0ET») y con el nombre comercial corto de Icecat (sus tres
  // primeras palabras si llevan alguna cifra: «EliteBook 8 G2i 16 inch Notebook…» → «EliteBook 8 G2i»). Masivo,
  // 2026-10-26: en portátiles solo el 15 % de los textos salía a la primera por esto.
  const shortName = (name: string) => { const words = name.trim().split(/\s+/); return words.length > 3 && words.slice(0, 3).some((word) => /\d/.test(word)) ? words.slice(0, 3).join(" ") : null; };
  const candidates = [model, ...altModels].flatMap((item) => (item ? [item, item.split("#")[0], shortName(item)] : []));
  const models = [...new Set(candidates.filter((item): item is string => Boolean(item && bare(item).length >= 3)))];
  if (model && !models.some((item) => bare(content.title).includes(bare(item)))) errors.push(`El título no lleva el modelo «${model}»${models.length > 1 ? ` ni «${models.slice(1).join("», «")}»` : ""}.`);
  if (/\|/.test(content.title)) errors.push("El título lleva « | ».");
  const titleWords = content.title.toLowerCase().split(/\s+/).filter((word) => word.length > 3);
  const repeated = titleWords.filter((word, index) => titleWords.indexOf(word) !== index);
  if (repeated.length) errors.push(`El título repite «${[...new Set(repeated)].join("», «")}».`);
  for (const [field, value] of Object.entries(content)) if (typeof value === "string" && FORBIDDEN.some((pattern) => pattern.test(value))) errors.push(`«${field}» menciona al proveedor.`);
  // Estructura (decidida 2026-10-23): párrafo de entrada, apartados con <h2>, sin repetir el título.
  const longHtml = content.long_description_html.trim();
  if (!longHtml.startsWith("<p>")) errors.push("La descripción larga debe empezar con un párrafo de entrada (<p>), sin titular.");
  if (!/<h2>/.test(longHtml)) errors.push("La descripción larga debe tener apartados con <h2>.");
  if (/<h[1345][\s>]/.test(longHtml)) errors.push("La descripción larga solo puede usar <h2> como titulares.");
  if (/<h2>\s*(en\s+)?(resumen|datos clave|caracter[ií]sticas principales|lo m[aá]s destacado)/i.test(longHtml)) errors.push("La descripción larga no lleva apartado de resumen: la ficha técnica ya está aparte. Quítalo.");
  const data = new Set([...values].filter(([key]) => !key.startsWith("texto:")).flatMap(([, value]) => words(value)));
  for (const field of ["short_description", "meta_description", "long_description_html"] as const) {
    const copied = copiedSequences(content[field], originals, COPY_WORDS, data);
    if (copied.length) errors.push(`«${field}» copia frases de MHD o Icecat: «${copied.slice(0, 2).join("», «")}». Redáctalo con tus palabras.`);
  }
  if (content.elvi_tip) errors.push(...checkElviWording(content.elvi_tip), ...checkElviSources(content.elvi_tip, values));
  return errors;
}

// Segunda opinión sobre el consejo de Elvi, de una llamada que no lo escribió: si duda, el consejo no se publica.
const reviewSchema = { type: "object", additionalProperties: false, required: ["ok", "reason"], properties: { ok: { type: "boolean" }, reason: str } };
// Revisor de la frase de Elvi. Desde el 2026-10-26 (David) acepta que hable de la situación del cliente como hipótesis
// («si pones lavadoras a diario…») y que opine como vendedora; sigue rechazando cualquier cosa del producto que no esté
// en los datos.
export async function reviewElviTip(client: Anthropic, tip: ElviTip, productName: string, facts: unknown) {
  const message = await createStreamed(client, { model: PROCESSOR_MODEL, max_tokens: 3000, output_config: { effort: "low", format: { type: "json_schema", schema: reviewSchema } }, messages: [{ role: "user", content: `Revisa esta frase que se va a publicar en la ficha del producto «${productName}» de una tienda de electrodomésticos, firmado por su asistente de IA:\n«${tip.text}»\n\nFicha que se publica (lo que dice de ella tiene que estar aquí):\n${typeof facts === "string" ? facts : JSON.stringify(facts)}\n\nEs la frase de venta de la vendedora de la tienda. Si dos fuentes dan valores distintos para un dato (p. ej. 1400 rpm en MHD y 1351 rpm en Icecat), cualquiera de los dos vale. Puede leer un dato en términos prácticos si se deduce directamente de él (9 kg → coladas grandes; 39 dB → silencioso; medidas de un aparato empotrado → comprobar el hueco), pero no afirmar qué cabe o qué se puede hacer («cabe un edredón», «para cuatro personas») si no lo dicen los datos. Distingue entre hablar del cliente y afirmar algo del producto: plantear la situación del cliente como hipótesis («si pones lavadoras casi a diario», «si vives solo», «si haces la compra para toda la semana», «si cocinas a menudo») está permitido y es lo que hace una vendedora, siempre que no convierta esa situación en una afirmación sobre el producto que los datos no respalden («caben todas tus sartenes», «suficiente para cuatro»). También vale su opinión de vendedora sobre qué destacar («lo que más destacaría»). Responde ok=true solo si: cada dato que menciona está en los datos y con el mismo alcance, no explica tecnologías con afirmaciones que no estén en los datos, no exagera, vende con honestidad, no habla de lo que el aparato no tiene, no presenta un dato como pega (ruido, consumo, peso, tamaño, cable), no usa el color o el acabado como argumento, no nombra «la ficha» ni «los datos», no dice «lo que yo miraría», «lo que miraría», «lo primero que miraría» ni «antes de decidirte» o «antes de decidirme», y no puede causar un problema (nada de instalación eléctrica, de gas o de agua, seguridad, salud, cifras de ahorro, garantías ni comparaciones; compatibilidades o tipo de gas solo como frase final para acertar en accesorios, recambios, consumibles o aparatos de gas, si están en los datos). En reason, una frase en español.` }] });
  const parsed = JSON.parse(message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")) as { ok: boolean; reason: string };
  return { ...parsed, usage: message.usage };
}

// Datos clave del título (los del perfil sin condición, p. ej. «Centrifugado»; no «Alto (solo combis)»): si la primera
// fuente con dato trae una cifra, el título tiene que llevarla. Evita que la IA los quite al corregir otra cosa.
export function missingKeyData(title: string, profile: FamilyProfile, values: SourceValues, subfamilyName?: string | null, subfamilyCode?: string | null) {
  // «(solo …)»: se exige en la subfamilia que nombra. Mejor con su código de MHD («(solo C1010)»); si no, por palabras:
  // todas las palabras largas tienen que estar enteras (sin plural) en el nombre de la subfamilia, para que «plancha» no
  // case con «Tabla de planchar» ni «aspirador» con «Robot aspirador» cuando la subfamilia es otra.
  const applies = (name: string) => {
    if (!name.includes("(")) return true;
    const only = /\(solo ([^)]*)\)/i.exec(name)?.[1];
    if (!only || !subfamilyName) return false;
    const codes = only.match(/\b[A-Z0-9]{5}\b/g);
    if (codes?.length) return Boolean(subfamilyCode && codes.includes(subfamilyCode));
    const singular = (word: string) => word.replace(/(es|s)$/, "");
    const words = subfamilyName.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).map(singular);
    return only.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((word) => word.length > 4).every((word) => words.some((item) => item === singular(word) || item.startsWith(singular(word)) && item.length - singular(word).length <= 3 && !/ar$|ado$/.test(item.slice(singular(word).length))));
  };
  const inTitle = numbersIn(title);
  return profile.title.key_data.filter((item) => applies(item.name)).flatMap((item) => {
    const source = item.sources.find((key) => values.has(key.toLowerCase()));
    const value = source ? values.get(source.toLowerCase())! : "";
    // Solo datos que son una cifra (2026-10-26, masivo): «9 kg», «39,6 cm (15.6")», «1400 rpm». Un texto con alguna cifra
    // dentro («Cableada (USB Tipo C), cable de 2,1 m», «Inalámbrica (Bluetooth Class 1)») obligaba a meter esa cifra en
    // el título de los auriculares y rechazaba la ficha.
    const leading = numbersIn(value)[0];
    if (!leading || !value.trim().startsWith(leading.raw.split(/\s/)[0]) || (!leading.unit && leading.n < 10)) return [];
    const facts = numbersIn(value);
    // Vale cualquiera de las cifras del dato («39,6 cm (15.6")» → 39,6 cm o 15,6"), con unidad equivalente si la hay.
    const ok = facts.some((fact) => inTitle.some((item_) => (fact.unit && item_.unit === fact.unit ? Math.abs(item_.base - fact.base) <= 0.011 * fact.base : Math.abs(item_.n - fact.n) <= 0.011 * fact.n)));
    return ok ? [] : [`El título no lleva el dato clave «${item.name}» (${values.get(source!.toLowerCase())}, de ${source}).`];
  });
}

// Revisor de datos (decidido 2026-10-23, tras «No Frost para no descongelar a mano»): otra llamada compara cada
// afirmación de los textos con los datos de origen y señala lo que no está en ellos o lo contradice.
const factSchema = { type: "object", additionalProperties: false, required: ["problems"], properties: { problems: { type: "array", items: { type: "object", additionalProperties: false, required: ["field", "claim", "reason"], properties: { field: str, claim: str, reason: str } } } } };
export async function factCheck(client: Anthropic, content: ProductContent, facts: unknown) {
  const texts = { title: content.title, meta_title: content.meta_title, short_description: content.short_description, meta_description: content.meta_description, long_description: strip(content.long_description_html, 10_000), ...(content.elvi_tip.text ? { elvi: content.elvi_tip.text } : {}) };
  const message = await createStreamed(client, { model: PROCESSOR_MODEL, max_tokens: 3000, output_config: { effort: "medium", format: { type: "json_schema", schema: factSchema } }, messages: [{ role: "user", content: `Eres el revisor de datos de una tienda de electrodomésticos. Comprueba cada afirmación de estos textos de una ficha de producto contra los datos de origen.\n\nTextos (JSON):\n${JSON.stringify(texts)}\n\nDatos de origen (JSON: características y textos de referencia del fabricante y del proveedor):\n${JSON.stringify(facts)}\n\nSeñala en «problems» cada afirmación que: no esté en los datos; los contradiga; cambie su alcance (p. ej. «No Frost en el congelador» si los datos dicen que también en la nevera); o explique qué hace una tecnología o qué se consigue con ella cuando esa explicación no está en los textos de referencia («para no descongelar a mano», «ahorra agua»). Si dos fuentes dan valores distintos para el mismo dato (p. ej. 1400 rpm en MHD y 1351 rpm en Icecat), cualquiera de los dos tiene respaldo: no lo señales. En el campo «elvi» se permite leer un dato en términos prácticos cuando se deduce directamente de él (9 kg → coladas grandes; 60 cm de ancho → hueco estándar; 39 dB → silencioso; medidas → comprobar el hueco), pero no explicar qué hace una tecnología ni afirmar qué cabe o qué se puede hacer con el aparato («cabe un edredón», «para cuatro personas») si no lo dicen los datos. No señales el estilo, el tono ni frases genéricas sin datos («una buena elección para el día a día»). Si todo está bien, problems vacío. field: el campo; claim: la frase; reason: por qué, en una frase en español.` }] });
  const parsed = JSON.parse(message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")) as { problems: { field: string; claim: string; reason: string }[] };
  return { problems: parsed.problems, usage: message.usage };
}

// La frase de Elvi en una llamada aparte, con el modelo que se elija (prueba del 2026-10-26: ¿escribe mejor un modelo de
// más razonamiento?). Con Sonnet se pide respaldo en el servidor por si rechaza la petición.
async function writeElviTip(client: Anthropic, model: string, input: { perfil: unknown; data: unknown; content: ProductContent }) {
  const system = `Escribes la frase de Elvi para la ficha de un producto de Electrónica Vicente, tienda de electrodomésticos, en español de España. Devuelve solo elvi_tip.\n${SYSTEM_ELVI}\n\nPerfil de la familia (JSON):\n${JSON.stringify(input.perfil)}`;
  const user = `Datos (JSON):\n${JSON.stringify(input.data)}\n\nFicha ya redactada (no la repitas): «${input.content.title}». ${input.content.short_description}\n\nEscribe la frase de Elvi.`;
  const params = { model, max_tokens: 16000, system, output_config: { effort: "medium" as const, format: { type: "json_schema" as const, schema: { type: "object", additionalProperties: false, required: ["elvi_tip"], properties: { elvi_tip: elviSchema } } } }, messages: [{ role: "user" as const, content: user }] };
  const message = model === PROCESSOR_MODEL ? await createStreamed(client, params) : await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  const empty: ElviTip = { text: "", sources: [] };
  if (message.stop_reason === "refusal") return { tip: empty, costUsd: costUsd(message.model, message.usage) };
  if (message.stop_reason !== "end_turn") throw new Error(`La frase de Elvi terminó con ${message.stop_reason}.`);
  const parsed = JSON.parse(message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")) as { elvi_tip: ElviTip };
  return { tip: parsed.elvi_tip ?? empty, costUsd: costUsd(message.model, message.usage) };
}

// Elvi con lo que va a Shopify (David, 2026-10-26: «ambos tienen que ver lo que va para Shopify»): se escribe después
// de la ficha, con el título, la descripción corta, la larga y las especificaciones técnicas, y su revisor la comprueba
// contra eso mismo. Si está en la ficha, Elvi puede decirlo; si no, no.
export type ShopPage = { title: string; shortDescription: string; longDescriptionHtml: string; specifications: Record<string, Record<string, string>> | null };
function pageText(page: ShopPage) {
  const specs = Object.entries(page.specifications ?? {}).flatMap(([group, items]) => Object.entries(items).map(([name, value]) => `- ${group} › ${name}: ${value}`));
  return `Título: ${page.title}\nDescripción corta: ${page.shortDescription}\nDescripción larga: ${strip(page.longDescriptionHtml, 8000)}\nEspecificaciones técnicas:\n${specs.length ? specs.join("\n") : "(ninguna)"}`;
}
const ELVI_ON_PAGE = SYSTEM_ELVI.replace(/En «sources» pon los datos[^.]*\./, "En «sources» pon los datos de la ficha en que se apoya: en key, la sección («Especificaciones técnicas › Capacidad», «Descripción larga»…) y en value, el dato tal como aparece.");

export async function writeElviForPage(client: Anthropic, model: string, input: { perfil: unknown; page: ShopPage }) {
  const system = `Escribes la frase de Elvi para la ficha de un producto de Electrónica Vicente, tienda de electrodomésticos, en español de España. Todo lo que digas del producto tiene que estar en la ficha que se publica (título, descripciones y especificaciones técnicas); no uses nada más. Devuelve solo elvi_tip.\n${ELVI_ON_PAGE}\n\nPerfil de la familia (JSON):\n${JSON.stringify(input.perfil)}`;
  const empty: ElviTip = { text: "", sources: [] };
  let cost = 0;
  const ask = async (request: string) => {
    const params = { model, max_tokens: 16000, system, output_config: { effort: "medium" as const, format: { type: "json_schema" as const, schema: { type: "object", additionalProperties: false, required: ["elvi_tip"], properties: { elvi_tip: elviSchema } } } }, messages: [{ role: "user" as const, content: `Ficha que se publica:\n${pageText(input.page)}\n\n${request}` }] };
    const message = model === PROCESSOR_MODEL ? await createStreamed(client, params) : await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    cost += costUsd(message.model, message.usage) ?? 0;
    if (message.stop_reason === "refusal") return empty;
    if (message.stop_reason !== "end_turn") throw new Error(`La frase de Elvi terminó con ${message.stop_reason}.`);
    return (JSON.parse(message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")) as { elvi_tip: ElviTip }).elvi_tip ?? empty;
  };
  // Las frases vetadas se rechazan antes de gastar el revisor y cuentan como un rechazo más.
  const review = async (tip: ElviTip) => {
    const banned = checkElviWording(tip);
    if (banned.length) return { ok: false, reason: banned.join(" ") };
    const result = await reviewElviTip(client, tip, input.page.title, pageText(input.page));
    cost += costUsd(PROCESSOR_MODEL, result.usage) ?? 0;
    return result;
  };
  let tip = await ask("Escribe la frase de Elvi.");
  if (!tip.text.trim()) return { tip: empty, review: null, attempts: 1, costUsd: cost };
  let verdict = await review(tip);
  // Si el revisor la rechaza, un segundo intento con su motivo (David, 2026-10-26); si vuelve a fallar, la ficha va sin Elvi.
  let attempts = 1; const rejected: string[] = [];
  if (!verdict.ok) {
    rejected.push(`«${tip.text}» → ${verdict.reason}`);
    attempts = 2;
    tip = await ask(`Tu frase anterior fue: «${tip.text}». El revisor la rechazó por esto: ${verdict.reason}\nReescríbela corrigiendo exactamente eso, sin afirmar nada del producto que no esté en la ficha. Si no puedes, deja text vacío.`);
    if (!tip.text.trim()) return { tip: empty, review: { ok: false, reason: verdict.reason, text: rejected[0] }, attempts, costUsd: cost };
    verdict = await review(tip);
  }
  return { tip: verdict.ok ? tip : empty, review: { ok: verdict.ok, reason: verdict.ok && attempts === 2 ? `Aceptada en el segundo intento (el primero: ${rejected[0]})` : verdict.reason, ...(verdict.ok ? {} : { text: tip.text }) }, attempts, costUsd: cost };
}

// `model`: el modelo limpio (models.ts); sin él, el de MHD. `noModel`: el producto va sin modelo (código interno o
// compatibilidad de un accesorio, 2026-10-27): el título no lleva el código; si es un accesorio, sí para qué aparato es.
// `internalCode`: la referencia interna del proveedor, que nunca va en el título aunque haya modelo («Braun iO 4S CP04332106»). `elvi`: escribir la frase de Elvi (por defecto sí:
// David la reactivó el 2026-10-26, «tiene mucho valor»; si el revisor la rechaza, la ficha sigue sin ella).
export async function writeContent(client: Anthropic, input: { profile: FamilyProfile; listing: ListingProduct & { descripcion?: string | null }; detail: MhdProductDetail | null; icecat: IcecatSummary | null; metafields: Record<string, string | string[]>; values: SourceValues; model?: string | null; noModel?: { code: string | null; compatibleWith: string | null }; internalCode?: string | null; elvi?: boolean; elviModel?: string; noThinking?: boolean }) {
  const { profile, listing, icecat, metafields } = input;
  // Hoja de datos única (facts.ts): la redacción y las revisiones solo ven un valor por dato.
  const values = buildFactSheet(profile, input.values, listing.cod_subfamilia);
  // Los valores de los filtros ya calculados también son datos de la ficha (p. ej. «2000 W» sacado de un «2W» de MHD, o
  // «Mueble de 50 cm» sacado del texto): sin ellos, esas cifras no se podrían escribir.
  for (const [key, value] of Object.entries(metafields)) values.set(`filtro:${key}`, Array.isArray(value) ? value.join(", ") : value);
  const brand = brandAsWritten(listing, icecat); const model = input.noModel ? "" : input.model || listing.ref_proved || ""; const withElvi = (input.elvi ?? true) && !input.elviModel;
  const originals = [strip(listing.descripcion, 100_000), listing.descripcion_ampliada ?? "", icecat?.longSummary ?? "", icecat?.shortSummary ?? "", ...(icecat?.bulletPoints ?? [])].filter(Boolean);
  // El perfil de la familia va en el sistema, detrás de las instrucciones y con su marca de caché (2026-10-26): es igual
  // para todos los productos de la familia, y el trabajador los procesa seguidos, así que solo se paga entero una vez
  // cada 5 minutos. En el mensaje van solo los datos del producto.
  const perfil = { producto: profile.product, titulo: profile.title, meta_titulo: profile.meta_title, descripciones: profile.descriptions };
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: withElvi ? `${SYSTEM}\n${SYSTEM_ELVI}` : SYSTEM },
    { type: "text", text: `Perfil de la familia (JSON):\n${JSON.stringify(perfil)}`, cache_control: { type: "ephemeral" } },
  ];
  const data = {
    producto: { marca: brand, modelo: model, titulo_proveedor: listing.titulo, filtros_calculados: metafields,
      ...(input.noModel ? { sin_modelo: input.noModel.compatibleWith
        ? `Este producto no tiene modelo propio: es un accesorio para «${input.noModel.compatibleWith}». Pon en el título para qué aparato es, bien escrito (p. ej. «para iPhone 17 Air»), y ningún código del proveedor.`
        : `Este producto no tiene modelo del fabricante: no pongas en el título ni en los textos la referencia del proveedor${input.noModel.code ? ` «${input.noModel.code}»` : ""} ni ningún otro código.` } : {}) },
    datos_con_clave: Object.fromEntries(values),
    textos_de_referencia: { mhd: strip(listing.descripcion), mhd_ampliada: listing.descripcion_ampliada, ...(input.noModel?.compatibleWith ? { mhd_compatible_con: input.noModel.compatibleWith } : {}), icecat_resumen: icecat?.longSummary, icecat_destacados: icecat?.bulletPoints },
  };
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `Datos (JSON):\n${JSON.stringify(data)}\n\nRedacta la ficha.` }];
  const usage: Usage[] = []; let content: ProductContent | null = null; let errors: string[] = []; let attempts = 0;
  const facts = { datos: data.datos_con_clave, textos_de_referencia: data.textos_de_referencia };
  let unsupported: { field: string; claim: string; reason: string }[] = [];
  // Errores de cada intento fallido (2026-10-26): para ver qué provoca los reintentos.
  const attemptErrors: string[][] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    attempts += 1;
    // El sistema y el perfil se cachean entre productos de la familia (marca en el sistema); los datos del producto, entre
    // reintentos (caché automática al final). Razonamiento bajo (2026-10-26): con
    // «medium» cada ficha gastaba 13.000-15.000 tokens de salida para ~1.300 caracteres de texto.
    // `noThinking` (prueba del 2026-10-26): redactar sin razonamiento previo; Haiku 5.5 lo admite con esfuerzo bajo.
    const message = await createStreamed(client, { model: PROCESSOR_MODEL, max_tokens: 16000, system, cache_control: { type: "ephemeral" }, ...(input.noThinking ? { thinking: { type: "disabled" as const } } : {}), output_config: { effort: "low", format: { type: "json_schema", schema: schemaFor(withElvi) } }, messages });
    usage.push(message.usage);
    if (message.stop_reason !== "end_turn") throw new Error(`La redacción terminó con ${message.stop_reason}.`);
    const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    const parsed = JSON.parse(text) as Omit<ProductContent, "elvi_tip"> & { elvi_tip?: ElviTip };
    content = { ...parsed, long_description_html: normalizeBold(parsed.long_description_html ?? ""), elvi_tip: parsed.elvi_tip ?? { text: "", sources: [] } };
    const texts = { title: content.title, meta_title: content.meta_title, short_description: content.short_description, meta_description: content.meta_description, long_description_html: content.long_description_html, ...(content.elvi_tip.text ? { elvi: content.elvi_tip.text } : {}) };
    errors = [...validateContent(content, brand, model, originals, values, [icecat?.modelName, icecat?.partCode]), ...noCodeInTitle(content.title, input.noModel?.code ?? input.internalCode), ...missingKeyData(content.title, profile, values, listing.nombre_subfamilia, listing.cod_subfamilia), ...unsupportedNumbers(texts, values, [brand, model, listing.nombre_marca, icecat?.partCode, icecat?.modelName], [listing.titulo, strip(listing.descripcion), listing.descripcion_ampliada, icecat?.title, icecat?.shortSummary, icecat?.longSummary, ...(icecat?.bulletPoints ?? [])]).map((problem) => `Cifra sin respaldo: ${problem} Usa solo cifras de los datos o de los textos de referencia.`)];
    // Solo se revisan los datos de una ficha que ya cumple el formato (ahorra llamadas).
    if (!errors.length) {
      const checked = await factCheck(client, content, facts); usage.push(checked.usage);
      unsupported = checked.problems;
      errors = unsupported.map((item) => `Dato sin respaldo en «${item.field}»: «${item.claim}» (${item.reason}). Quítalo o dilo exactamente como en los datos.`);
    }
    if (!errors.length) break;
    attemptErrors.push(errors);
    messages.push({ role: "assistant", content: text }, { role: "user", content: `Corrige estos problemas y devuelve la ficha completa:\n- ${errors.join("\n- ")}` });
  }
  // Barreras del consejo de Elvi: si sigue citando datos que no cuadran o la revisión no lo aprueba, no se publica.
  // Elvi aparte (prueba del 2026-10-26): con otro modelo, una vez redactada la ficha y con los mismos datos.
  let elviCost = 0;
  if (input.elviModel && (input.elvi ?? true)) {
    const separate = await writeElviTip(client, input.elviModel, { perfil, data, content: content! });
    elviCost = separate.costUsd ?? 0;
    content = { ...content!, elvi_tip: separate.tip };
  }
  let elviReview: { ok: boolean; reason: string; text?: string } | null = null;
  if (content!.elvi_tip.text.trim()) {
    if (checkElviSources(content!.elvi_tip, values).length) { elviReview = { ok: false, reason: "Cita datos que no cuadran con el producto." }; }
    else { const review = await reviewElviTip(client, content!.elvi_tip, content!.title, data.datos_con_clave); usage.push(review.usage); elviReview = { ok: review.ok, reason: review.reason }; }
    // La frase rechazada se guarda en el aviso, para poder revisar al revisor.
    if (!elviReview.ok) { elviReview = { ...elviReview, text: content!.elvi_tip.text }; content = { ...content!, elvi_tip: { text: "", sources: [] } }; }
  }
  errors = errors.filter((error) => !error.startsWith("El consejo de Elvi"));
  const total = usage.reduce((sum, item) => ({ input_tokens: sum.input_tokens + item.input_tokens, output_tokens: sum.output_tokens + item.output_tokens, cache_read_input_tokens: (sum.cache_read_input_tokens ?? 0) + (item.cache_read_input_tokens ?? 0), cache_creation_input_tokens: (sum.cache_creation_input_tokens ?? 0) + (item.cache_creation_input_tokens ?? 0) }), { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  // Si tras los intentos quedan datos sin respaldo, la ficha no se puede guardar en Shopify hasta revisarla.
  // Si lo único que falla es la frase de Elvi, se quita la frase y la ficha sigue.
  const unsupported_ = (error: string) => error.startsWith("Dato sin respaldo") || error.startsWith("Cifra sin respaldo");
  const isElvi = (error: string) => /«elvi»|«elvi_tip»/.test(error);
  if (errors.some((error) => unsupported_(error) && isElvi(error))) { content = { ...content!, elvi_tip: { text: "", sources: [] } }; elviReview = { ok: false, reason: "La frase tenía datos o cifras sin respaldo." }; errors = errors.filter((error) => !(unsupported_(error) && isElvi(error))); }
  const blocked = errors.some(unsupported_);
  return { content: content!, errors, blocked, elviReview, attempts, attemptErrors, usage: total, costUsd: (costUsd(PROCESSOR_MODEL, total) ?? 0) + elviCost };
}
