// Lectura de las páginas de seguimiento de los transportistas de MHD (docs/PEDIDOS_MHD_FASE_1.md › Entregas y
// recogidas, 20-11-2026). Sin dependencias de la app, para poder probarlo suelto.
// - leerPaginaSeguimiento: descarga la página como un navegador sencillo (sigue redirecciones y guarda la cookie: ON TIME
//   la pide) y la deja en líneas de texto.
// - LECTORES: lectura fija de los transportistas conocidos (TDN, ON TIME), sin IA. Un transportista nuevo lo lee la IA
//   (mhd-order-delivery.ts).
// - leerOnTimeApi / lecturaOnTimeApi: la API de ON TIME (developer.ontime.es), segunda opinión de su página (26-11-2026).
// - leerCtt / lecturaCtt: CTT Express, cuya página no trae el seguimiento (lo carga con JavaScript) (27-11-2026).
// - debeMirarEntrega: nunca antes de 24 h desde el «Enviado» de MHD (0 h en recogidas); a los 30 días se deja de mirar.
// - pedidoAVigilar: qué pedidos se miran y con cuánta espera (3-12-2026).

export type EstadoEntrega = "entregado" | "en_reparto" | "en_transito" | "en_preparacion" | "incidencia" | "desconocido";
export type LecturaEntrega = { estado: EstadoEntrega; texto: string; fecha: string | null; lugar: string | null };

const HORA = 3_600_000;

export function debeMirarEntrega(input: { enviadoAt: string | null; ahora: Date; horasEspera: number; diasMaximo: number }): "esperar" | "mirar" | "caducado" {
  if (!input.enviadoAt) return "esperar";
  const pasado = input.ahora.getTime() - new Date(input.enviadoAt).getTime();
  if (pasado < input.horasEspera * HORA) return "esperar";
  return pasado > input.diasMaximo * 24 * HORA ? "caducado" : "mirar";
}

// Qué pedidos se miran (3-12-2026, EV99375): los que MHD da por enviados y también los que ya traen seguimiento aunque
// MHD siga en «Procesado» (EV99375 llegó a la tienda de Burgos el 3-12 a las 13:11 con MHD aún en «Procesado» desde el
// 1-12). Nunca los cancelados. Espera: 24 h en envíos a domicilio; ninguna en recogidas en tienda, que llegan en horas.
export function pedidoAVigilar(input: { enviadoEnMhd: boolean; estadoMhd: string | null | undefined; conSeguimiento: boolean; recogida: boolean }) {
  const mirar = !/cancel/i.test(input.estadoMhd ?? "") && (input.enviadoEnMhd || input.conSeguimiento);
  return { mirar, horasEspera: input.recogida ? 0 : 24 };
}

// Hora de Madrid de la página (fecha y hora sueltas) → instante ISO
export function madridAIso(anio: number, mes: number, dia: number, hora: number, minuto: number, segundo = 0) {
  const comoUtc = Date.UTC(anio, mes - 1, dia, hora, minuto, segundo);
  const partes = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(comoUtc)).map((parte) => [parte.type, parte.value]));
  const enMadrid = Date.UTC(Number(partes.year), Number(partes.month) - 1, Number(partes.day), Number(partes.hour), Number(partes.minute), Number(partes.second));
  return new Date(comoUtc - (enMadrid - comoUtc)).toISOString();
}

// Estado a partir del texto del transportista. Lo que no se reconoce queda «desconocido» (no se marca nada).
export function estadoDeTexto(texto: string): EstadoEntrega {
  const t = texto.toLowerCase();
  if (/incidencia|ausente|devuel|rechaz|no entregad|direcci[oó]n incorrecta|siniestr/.test(t)) return "incidencia";
  if (/^entregad[oa]\b/.test(t) || /\bentregad[oa]\b/.test(t) && !/no entregad/.test(t)) return "entregado";
  if (/reparto/.test(t)) return "en_reparto";
  if (/tr[aá]nsito|delegaci[oó]n|recibid|llegad|salid|ruta/.test(t)) return "en_transito";
  if (/creado|grabad|preparaci|admitid|completad|recogid/.test(t)) return "en_preparacion";
  return "desconocido";
}

const ENTIDADES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", ordm: "º", ordf: "ª", iexcl: "¡", iquest: "¿", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", ntilde: "ñ", Ntilde: "Ñ", uuml: "ü", Uuml: "Ü", ccedil: "ç", middot: "·" };

export function htmlALineas(html: string): string[] {
  const sinCodigo = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const conSaltos = sinCodigo.replace(/<(br|\/p|\/div|\/li|\/tr|\/td|\/th|\/h\d|\/span|\/a|\/label)\b[^>]*>/gi, "\n");
  const texto = conSaltos.replace(/<[^>]+>/g, " ").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entera, nombre: string) => {
    if (nombre[0] === "#") return String.fromCodePoint(nombre[1].toLowerCase() === "x" ? parseInt(nombre.slice(2), 16) : Number(nombre.slice(1)));
    return ENTIDADES[nombre] ?? entera;
  });
  return texto.split(/\r?\n/).map((linea) => linea.replace(/\s+/g, " ").trim()).filter(Boolean);
}

// Codificación: la de la cabecera o la de <meta>; TDN sirve ISO-8859-1
function decodificar(bytes: ArrayBuffer, contentType: string | null) {
  const crudo = new TextDecoder("latin1").decode(bytes.slice(0, 4000));
  const charset = (contentType?.match(/charset=([\w-]+)/i)?.[1] ?? crudo.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? "utf-8").toLowerCase();
  try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}

export async function leerPaginaSeguimiento(url: string, { timeoutMs = 20_000, maxRedirecciones = 6 } = {}) {
  const cookies = new Map<string, string>();
  let actual = url;
  for (let salto = 0; salto <= maxRedirecciones; salto++) {
    const respuesta = await fetch(actual, {
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", "Accept": "text/html,application/xhtml+xml", "Accept-Language": "es-ES,es;q=0.9", ...(cookies.size ? { Cookie: [...cookies].map(([nombre, valor]) => `${nombre}=${valor}`).join("; ") } : {}) },
    });
    for (const linea of respuesta.headers.getSetCookie()) {
      const [par] = linea.split(";");
      const igual = par.indexOf("=");
      if (igual > 0) cookies.set(par.slice(0, igual).trim(), par.slice(igual + 1).trim());
    }
    const destino = respuesta.headers.get("location");
    if (respuesta.status >= 300 && respuesta.status < 400 && destino) { actual = new URL(destino, actual).toString(); continue; }
    if (!respuesta.ok) throw new Error(`La página de seguimiento respondió HTTP ${respuesta.status}.`);
    return { url: actual, lineas: htmlALineas(decodificar(await respuesta.arrayBuffer(), respuesta.headers.get("content-type"))) };
  }
  throw new Error("La página de seguimiento redirige demasiadas veces.");
}

// TDN: una línea «Entregado - 037 SALAMANCA - 19/11/2026 10:41» con el último estado
function leerTdn(lineas: string[]): LecturaEntrega | null {
  for (const linea of lineas) {
    const partes = linea.match(/^(.+?) - (.+?) - (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
    if (!partes) continue;
    const [, texto, lugar, dia, mes, anio, hora, minuto] = partes;
    return { estado: estadoDeTexto(texto), texto, fecha: madridAIso(Number(anio), Number(mes), Number(dia), Number(hora), Number(minuto)), lugar };
  }
  return null;
}

// ON TIME (Alertran): tras «Tracking», el último evento: fecha («20 noviembre 2026»), hora, estado y delegación
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
function leerOnTime(lineas: string[]): LecturaEntrega | null {
  const inicio = lineas.findIndex((linea) => linea.toLowerCase() === "tracking");
  if (inicio < 0) return null;
  const fecha = lineas[inicio + 1]?.toLowerCase().match(/^(\d{1,2}) ([a-zñ]+) (\d{4})$/);
  const hora = lineas[inicio + 2]?.match(/^(\d{2}):(\d{2})$/);
  const texto = lineas[inicio + 3];
  const mes = fecha ? MESES.indexOf(fecha[2]) + 1 : 0;
  if (!fecha || !hora || !texto || !mes) return null;
  return { estado: estadoDeTexto(texto), texto, fecha: madridAIso(Number(fecha[3]), mes, Number(fecha[1]), Number(hora[1]), Number(hora[2])), lugar: lineas[inicio + 4] ?? null };
}

// API de ON TIME (26-11-2026). Pide el número de envío y el código postal de destino (el zip_code que da MHD con el
// seguimiento; en la recogida, el de la tienda). Comparada con la página en 6 pedidos: las entregas coinciden al minuto y a
// veces va por delante, pero en EV99352 no tenía la «Entregada movil» de la página 6 h después. Por eso es segunda
// opinión: manda la página, salvo que la API diga entregado o que la página no se entienda.
// Sus fechas son hora de Madrid aunque lleven «Z» (11:42 en la página = «2026-11-26T11:42:25» en la API).
// Estados vistos: «Caducado punto proximity» (CPCE) sale a la misma hora que el «En transito» de la página; «Incidencia»
// (INCI) sale en envíos sin incidencia en la página.
const ONTIME_TMS: Record<string, EstadoEntrega> = { ALTA: "en_preparacion", COMP: "en_transito", COLE: "en_transito", LLEG: "en_transito", CPCE: "en_transito", REPA: "en_reparto", EAGE: "entregado", INCI: "incidencia" };
export type EventoOnTime = { date?: string | null; statusCode?: number | null; statusName?: string | null; tmsStatusCode?: string | null; tmsStatusName?: string | null };
export function lecturaOnTimeApi(respuesta: { events?: EventoOnTime[] | null } | null): LecturaEntrega | null {
  const conFecha = (respuesta?.events ?? []).flatMap((evento) => {
    const partes = evento.date?.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    return partes ? [{ evento, fecha: madridAIso(...(partes.slice(1, 6).map(Number) as [number, number, number, number, number]), Number(partes[6] ?? 0)) }] : [];
  });
  const ultimo = conFecha.sort((a, b) => a.fecha.localeCompare(b.fecha)).at(-1);
  if (!ultimo) return null;
  const { evento, fecha } = ultimo;
  const texto = evento.statusName ?? evento.tmsStatusName ?? evento.tmsStatusCode ?? "";
  const estado = evento.statusCode === 4 ? "entregado" : ONTIME_TMS[(evento.tmsStatusCode ?? "").toUpperCase()] ?? estadoDeTexto(texto);
  return { estado, texto, fecha, lugar: null };
}
export async function leerOnTimeApi(input: { numero: string; cp: string; clave: string; usuario?: string; contrasena?: string; base?: string; timeoutMs?: number }) {
  const base = input.base ?? "https://clientes.ontime.es/ords/core";
  const respuesta = await fetch(`${base}/v1/shipments/${encodeURIComponent(input.numero)}/${encodeURIComponent(input.cp)}/tracking`, {
    cache: "no-store", signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    headers: { "X-Api-Key": input.clave, Accept: "application/json", ...(input.usuario ? { Authorization: `Basic ${Buffer.from(`${input.usuario}:${input.contrasena ?? ""}`).toString("base64")}` } : {}) },
  });
  const cuerpo = await respuesta.json().catch(() => null) as { errorCode?: string; message?: string; events?: EventoOnTime[] } | null;
  if (!respuesta.ok) throw new Error(`La API de ON TIME respondió HTTP ${respuesta.status}${cuerpo?.errorCode ? ` (${cuerpo.errorCode})` : ""}.`);
  return lecturaOnTimeApi(cuerpo);
}

// CTT Express (27-11-2026). La página del enlace de MHD (cttexpress.com/localizador-de-envios/?sc=…) llega sin el
// seguimiento: lo pinta con JavaScript desde otra página (shipping-tracking…cttexpress.com), que a su vez lo pide a
// wct.cttexpress.com/p_track_redis_v2.php?sc=… (JSON, sin clave). Pide el número largo del enlace (sc); el corto que da
// MHD como tracking_number no sirve. Fechas en UTC de verdad (16:38 en la página = 15:38Z). EV99353: «Entregado»
// (código 2100, delivery_location RECIPIENT) el 25-11 a las 16:38, que la IA no podía ver.
const CTT_CODIGOS: Record<string, EstadoEntrega> = { "0000": "en_preparacion", "1000": "en_transito", "1500": "en_reparto", "2100": "entregado" };
export type EventoCtt = { code?: string | null; description?: string | null; type?: string | null; event_date?: string | null };
export function lecturaCtt(respuesta: { data?: { shipping_history?: { events?: EventoCtt[] | null } | null; destin_name?: string | null } | null } | null): LecturaEntrega | null {
  const eventos = (respuesta?.data?.shipping_history?.events ?? []).flatMap((evento) => {
    const fecha = evento.event_date ? new Date(evento.event_date) : null;
    return fecha && !Number.isNaN(fecha.getTime()) && (evento.type ?? "STATUS") === "STATUS" ? [{ evento, fecha: fecha.toISOString() }] : [];
  });
  const ultimo = eventos.sort((a, b) => a.fecha.localeCompare(b.fecha)).at(-1);
  if (!ultimo) return null;
  const texto = ultimo.evento.description ?? ultimo.evento.code ?? "";
  return { estado: CTT_CODIGOS[ultimo.evento.code ?? ""] ?? estadoDeTexto(texto), texto, fecha: ultimo.fecha, lugar: respuesta?.data?.destin_name ?? null };
}
export function numeroCtt(enlace: string | null | undefined) {
  try { return enlace ? new URL(enlace).searchParams.get("sc")?.trim() || null : null; } catch { return null; }
}
export async function leerCtt(numero: string, { timeoutMs = 20_000 } = {}) {
  const respuesta = await fetch(`https://wct.cttexpress.com/p_track_redis_v2.php?sc=${encodeURIComponent(numero)}`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" } });
  if (!respuesta.ok) throw new Error(`La consulta de CTT Express respondió HTTP ${respuesta.status}.`);
  return lecturaCtt(await respuesta.json().catch(() => null));
}

// SEUR (16-12-2026). SIN USO: funciona desde una conexión normal, pero SEUR (Incapsula) bloquea las IP de servidor,
// Vercel, el VPS y también Pladisel (proxy pladisel/proxy-seur.php, 403). Se guarda por si algún día sale desde otro
// sitio. Sus páginas (seur.com/miseur/… y seguimiento-online.do) llegan vacías o bloqueadas fuera del
// navegador: el seguimiento lo pide la propia página a miseur/backend/consultarEnvioLTSimple (JSON, sin clave), con
// el número tal como lo da MHD (EXPMY… o solo cifras). Las fechas llevan «Z» pero son hora de Madrid (página: «a las
// 11:30» = 11:30:23Z). Envíos de hace semanas responden con codigo_error (ERR_CNSPLI_002): null, sin aviso.
const SEUR_GRUPOS: Record<string, EstadoEntrega> = { "ENTREGADO": "entregado", "EN REPARTO": "en_reparto", "EN TRÁNSITO": "en_transito", "EN TRANSITO": "en_transito", "EN INCIDENCIA": "incidencia" };
export type SituacionSeur = { fecha?: string | null; grupo_situacion?: string | null; descripcion_situacion?: string | null; comentario_bbdd?: string | null };
export function lecturaSeur(respuesta: { codigo_error?: string | null; situaciones?: SituacionSeur[] | null } | null): LecturaEntrega | null {
  if (!respuesta || respuesta.codigo_error) return null;
  const situaciones = (respuesta.situaciones ?? []).flatMap((item) => {
    const partes = item.fecha?.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
    return partes ? [{ item, fecha: madridAIso(Number(partes[1]), Number(partes[2]), Number(partes[3]), Number(partes[4]), Number(partes[5]), Number(partes[6])) }] : [];
  });
  const ultima = situaciones.sort((a, b) => a.fecha.localeCompare(b.fecha)).at(-1);
  if (!ultima) return null;
  const texto = (ultima.item.comentario_bbdd || ultima.item.descripcion_situacion || ultima.item.grupo_situacion || "").trim();
  const grupo = (ultima.item.grupo_situacion ?? "").trim().toUpperCase();
  return { estado: SEUR_GRUPOS[grupo] ?? estadoDeTexto(texto), texto, fecha: ultima.fecha, lugar: null };
}
// Desde servidores (Vercel) SEUR bloquea: con SEUR_PROXY_URL y SEUR_PROXY_TOKEN se pide por el proxy de Pladisel
// (pladisel/proxy-seur.php, IP fija), que hace la misma consulta. Sin ellas, directo.
export async function leerSeur(numero: string, { timeoutMs = 20_000, proxyUrl = process.env.SEUR_PROXY_URL?.trim(), proxyToken = process.env.SEUR_PROXY_TOKEN?.trim() } = {}) {
  const respuesta = proxyUrl && proxyToken
    ? await fetch(`${proxyUrl}${proxyUrl.includes("?") ? "&" : "?"}numero=${encodeURIComponent(numero)}`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers: { "X-Proxy-Token": proxyToken, Accept: "application/json" } })
    : await fetch("https://www.seur.com/miseur/backend/consultarEnvioLTSimple", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(timeoutMs),
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", Origin: "https://www.seur.com", Referer: "https://www.seur.com/miseur/mis-envios" },
    body: JSON.stringify({ telefono: null, email: null, identificador_busqueda: numero, idioma: "es", cod_postal: "", tipo_actor: "DST", cipher: false, origen_mkt: false }),
  });
  if (!respuesta.ok) throw new Error(`La consulta de SEUR respondió HTTP ${respuesta.status}.`);
  // Fuera del navegador SEUR puede contestar 200 con su página de bloqueo (Incapsula) en vez del JSON: eso es un error,
  // no «sin datos», para que salte el aviso
  const texto = await respuesta.text();
  let cuerpo: Parameters<typeof lecturaSeur>[0];
  try { cuerpo = JSON.parse(texto); } catch { throw new Error(`SEUR no ha devuelto datos (¿bloqueo?): «${texto.replace(/\s+/g, " ").slice(0, 120)}».`); }
  return lecturaSeur(cuerpo);
}

// Página y API juntas: entregado si lo dice cualquiera (primero la página); si no, la página; sin página entendida, la API.
// null: ninguna sirve (pasa a la IA).
export function elegirLectura(pagina: LecturaEntrega | null, api: LecturaEntrega | null): { lectura: LecturaEntrega; fuente: "lectura" | "api" } | null {
  if (pagina?.estado === "entregado") return { lectura: pagina, fuente: "lectura" };
  if (api?.estado === "entregado") return { lectura: api, fuente: "api" };
  if (pagina) return { lectura: pagina, fuente: "lectura" };
  return api ? { lectura: api, fuente: "api" } : null;
}

// Por carrier_code de MHD. Si un conocido no se puede leer (ha cambiado su página), lo lee la IA y se avisa.
export const LECTORES: Record<string, (lineas: string[]) => LecturaEntrega | null> = { TDN: leerTdn, ONTIME: leerOnTime };

// Decisiones de mhd-order-delivery.ts, aquí para poder probarlas sin Shopify
// Cuándo lo dio MHD por enviado: la fecha del estado «Enviado» de su historial; si no está, la del último cambio
export function enviadoDesde(fila: { mhd_status_payload: { arr_estados?: { estado?: string | null; fecha?: number | string | null }[] } | null; mhd_status_updated_at: string | null }) {
  const entrada = (fila.mhd_status_payload?.arr_estados ?? []).find((item) => /^enviado$/i.test(item.estado?.trim() ?? ""));
  const fecha = entrada?.fecha != null ? new Date(typeof entrada.fecha === "number" ? entrada.fecha : String(entrada.fecha)) : null;
  return fecha && !Number.isNaN(fecha.getTime()) ? fecha.toISOString() : fila.mhd_status_updated_at;
}

export type OrdenPreparacion = { id: string; status: string; deliveryMethod: { methodType: string } | null; assignedLocation: { location: { id: string } | null } | null; destination: { location: { id: string; name: string } | null } | null };
export type PedidoEnShopify = { displayFulfillmentStatus: string; fulfillmentOrders: { nodes: OrdenPreparacion[] }; fulfillments: { id: string; status: string; trackingInfo?: { number: string | null }[]; events: { nodes: { status: string }[] } }[] };
// Varios seguimientos en MHD (16-12-2026, EV99406: SEUR principal y un ON TIME no principal): se mira el que ya lleva
// el envío en Shopify. Se compara sin ceros delante (TDN). Si ninguno coincide, null: sigue siendo un caso a revisar.
export function seguimientoDeShopify<T extends { tracking_number?: string | null }>(seguimientos: T[], pedido: Pick<PedidoEnShopify, "fulfillments">): T | null {
  const limpio = (valor: string | null | undefined) => (valor ?? "").trim().replace(/^0+(?=.)/, "");
  const enShopify = new Set(pedido.fulfillments.flatMap((item) => (item.trackingInfo ?? []).map((info) => limpio(info.number))).filter(Boolean));
  const coinciden = seguimientos.filter((item) => enShopify.has(limpio(item.tracking_number)));
  return coinciden.length === 1 ? coinciden[0] : null;
}
// En la recogida, el pedido de preparación sale asignado al Almacén MHD (de donde sale el stock); para marcarlo «Listo para
// recoger» hay que transferirlo antes a la tienda que eligió el cliente, como el botón «Transferir al lugar de retiro»
// (EV99344, 20-11-2026). mover: los que hay que transferir, de dónde y adónde. El botón mueve también las unidades
// (en existencia) a la tienda; por API el traslado solo mueve lo comprometido y la tienda quedaba en −1 (EV99345), así que
// mhd-order-delivery.ts mueve además las unidades.
export type Traslado = { id: string; origen: string; destino: string; tienda: string };
export type Accion = { tipo: "listo_recoger"; ids: string[]; mover: Traslado[] } | { tipo: "entregado"; ids: string[] } | { tipo: "ya_hecho"; motivo: string } | { tipo: "esperar"; motivo: string };
export function accionEnShopify(pedido: PedidoEnShopify): Accion {
  const recogida = pedido.fulfillmentOrders.nodes.filter((item) => item.deliveryMethod?.methodType === "PICK_UP");
  if (recogida.length) {
    // Solo OPEN está pendiente: tras «Listo para recoger» (por el proceso o a mano) queda IN_PROGRESS en la tienda,
    // y volver a marcarlo repetiría el aviso al cliente (EV99375, 3-12-2026).
    const abiertos = recogida.filter((item) => item.status === "OPEN");
    const mover = abiertos.flatMap((item) => {
      const destino = item.destination?.location;
      const origen = item.assignedLocation?.location?.id;
      return destino && origen && origen !== destino.id ? [{ id: item.id, origen, destino: destino.id, tienda: destino.name }] : [];
    });
    return abiertos.length ? { tipo: "listo_recoger", ids: abiertos.map((item) => item.id), mover } : { tipo: "ya_hecho", motivo: recogida.some((item) => item.status === "IN_PROGRESS") ? "ya está listo para recoger en Shopify" : `recogida ya cerrada en Shopify (${pedido.displayFulfillmentStatus})` };
  }
  const envios = pedido.fulfillments.filter((item) => item.status === "SUCCESS");
  if (!envios.length) return { tipo: "esperar", motivo: "el envío aún no está marcado en Shopify" };
  const sinEntregar = envios.filter((item) => !item.events.nodes.some((evento) => evento.status === "DELIVERED"));
  return sinEntregar.length ? { tipo: "entregado", ids: sinEntregar.map((item) => item.id) } : { tipo: "ya_hecho", motivo: "ya figura como entregado en Shopify" };
}


// Aviso al dejar de mirar un pedido (a los 10 días). Dice lo que pasa de verdad (7-12-2026, EV99360 y EV99361): MHD puede
// seguir en «Procesado» aunque dé el seguimiento, el pedido puede no estar preparado en Shopify y el transportista puede
// decir «entregado» o no poderse leer. preparadoEnShopify: null si no se sabe o no aplica (recogidas).
const fechaCorta = (iso: string | null) => {
  if (!iso) return null;
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return null;
  return new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "numeric", month: "numeric" }).format(fecha).replace("/", "-");
};

export function avisoCaducado(input: {
  pedido: string; refMhd: string; dias: number;
  estadoMhd: string | null; enviadoEnMhd: boolean; desde: string | null;
  preparadoEnShopify: boolean | null;
  transportista: string | null; numero: string | null; enlace: string | null;
  lectura: { estado: string | null; texto: string | null; fecha: string | null } | null;
}): { motivo: string; lineas: string[] } {
  const desde = fechaCorta(input.desde);
  const estadoMhd = input.estadoMhd?.trim() || "sin estado";
  const mhd = input.enviadoEnMhd
    ? `MHD lo dio por «${estadoMhd}»${desde ? ` el ${desde}` : ""}`
    : `MHD lo tiene en «${estadoMhd}»${desde ? ` desde el ${desde}` : ""} (no lo ha pasado a «Enviado»)`;
  const transportista = input.transportista?.trim() || "el transportista";
  const cabecera = `El pedido ${input.pedido} (MHD ${input.refMhd})`;

  if (input.lectura?.estado === "entregado") {
    const cuando = fechaCorta(input.lectura.fecha);
    const sinPreparar = input.preparadoEnShopify === false;
    const motivo = `${cabecera} está entregado según ${transportista}${cuando ? ` (${cuando})` : ""}, pero no se ha podido marcar en Shopify${sinPreparar ? " porque no está preparado" : ""}.`;
    return { motivo, lineas: [motivo, `${mhd}.`, sinPreparar ? "Márcalo como preparado y entregado en Shopify." : "Márcalo como entregado en Shopify."] };
  }

  const motivo = `${cabecera} lleva ${input.dias} días sin poder comprobarse la entrega y se deja de mirar.`;
  const lineas = [motivo, `${mhd}${input.preparadoEnShopify === false ? ", y en Shopify no está preparado" : ""}.`];
  if (!input.numero) lineas.push("MHD no da número de seguimiento.");
  else if (!input.lectura?.estado || input.lectura.estado === "desconocido") lineas.push(`No sabemos leer la página de ${transportista}: míralo en su web con el número ${input.numero}.`);
  else {
    const cuando = fechaCorta(input.lectura.fecha);
    lineas.push(`Último estado según ${transportista}: «${input.lectura.texto?.trim() || input.lectura.estado}»${cuando ? ` (${cuando})` : ""}. Míralo en su página con el número ${input.numero}.`);
  }
  if (input.numero && input.enlace) lineas.push(`Enlace: ${input.enlace}`);
  return { motivo, lineas };
}
