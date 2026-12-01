// Líneas de producto de un pedido de Shopify en el formato de POST /orders de MHD.
// Ver docs/API_MHD.md y docs/PEDIDOS_MHD_FASE_1.md.
// - Aparatos: líneas sin lineItemGroup. Van a MHD con su precio y sus portes por unidad.
// - Servicios (SUBIDA-*, RETIRADA[-*], INSTALACION-*): líneas anidadas bajo su aparato. No van como productos, sino
//   como subida/retirada/instalacion de la línea del aparato, con el precio unitario pagado.
// - Garantías de Garantía3 (proveedor GARANTIA3), anidadas a su aparato o compradas sueltas: van como un producto más,
//   con su código de MHD, su precio y sin portes. Sin vínculo con el aparato (lo acordado con MHD, David, 2026-11-15):
//   cada garantía distinta va una sola vez, con la suma de sus unidades, detrás del primer aparato que la lleva; las
//   sueltas, al final. MHD las acepta sin existencias y en pedidos sin nada más.
// - Otras líneas anidadas propias que no son servicios: no son de MHD y no se envían.
// - Cada variante es un SKU propio y va en su propia línea, sea cual sea el producto.
// - Líneas sin envío (requiresShipping false, como las tarjetas regalo): un SKU más, con su precio y sin portes.
//   Pueden venir solas o con otros artículos, y no cuentan para el estado de envío del pedido.
// - Portes: los del metacampo custom.opciones_entrega de cada aparato para la zona de envío, los mismos que usó
//   el servicio de portes del checkout. La suma (porte × cantidad) debe coincidir con el envío cobrado.

// Precio neto por unidad tal como lo deja Shopify: el original menos lo que cada descuento ha repartido a la línea
// (discountAllocations), también los cupones de todo el pedido, que Shopify reparte entre productos, servicios y
// garantías (5VICENTE en EV99344, 17-11-2026: discountedUnitPriceSet no los incluye y se mandó a MHD sin descontar).
// MHD solo admite precio por unidad: si el total de la línea no se divide exacto, se redondea al céntimo y se devuelve
// la diferencia para avisar.
export function precioNetoUnitario(linea: { quantity: number; originalUnitPrice: string | number; allocations: (string | number)[] }) {
  const totalCentimos = Math.round(Number(linea.originalUnitPrice) * 100) * linea.quantity - linea.allocations.reduce<number>((suma, importe) => suma + Math.round(Number(importe) * 100), 0);
  const unidadCentimos = linea.quantity > 0 ? Math.round(totalCentimos / linea.quantity) : 0;
  return { precio: unidadCentimos / 100, redondeoCentimos: totalCentimos - unidadCentimos * linea.quantity };
}

export type Zona = "peninsula" | "baleares" | "portugal_1" | "portugal_2";

export const CLAVE_PORTES: Record<Zona, string> = {
  peninsula: "gastos_envio_peninsula_particulares",
  baleares: "gastos_envio_baleares_particulares",
  portugal_1: "gastos_envio_portugal_baremo_1_particulares",
  portugal_2: "gastos_envio_portugal_baremo_2_particulares",
};

export function zonaDeEnvio(destino: { country?: string | null; province?: string | null; postalCode?: string | null }): Zona | null {
  const pais = destino.country;
  const provincia = destino.province ?? "";
  const cp = String(destino.postalCode ?? "").replace(/\s/g, "");

  if (pais === "ES") {
    const prefijo = cp.slice(0, 2);
    // Canarias (GC, TF / 35, 38), Ceuta (CE / 51) y Melilla (ML / 52): sin envío
    if (["GC", "TF", "CE", "ML"].includes(provincia) || ["35", "38", "51", "52"].includes(prefijo)) return null;
    if (provincia === "PM" || prefijo === "07") return "baleares";
    return "peninsula";
  }

  if (pais === "PT") {
    // Baremos de MHD por código postal (4 primeras cifras); 9000-9999 son las islas, sin envío
    const numero = Number.parseInt(cp.slice(0, 4), 10);
    if (Number.isNaN(numero) || numero >= 9000) return null;
    if ((numero >= 2200 && numero <= 2499) || (numero >= 3000 && numero <= 4999)) return "portugal_1";
    return "portugal_2";
  }

  return null;
}

export type ShopifyLinePayload = {
  requiresShipping?: boolean | null;
  lineItemGroup?: { variantSku?: string | null } | null;
  product?: { vendor?: string | null; metafield?: { value?: string | null } | null } | null;
};
export type OrderLineInput = { sku: string | null; quantity: number; unitPrice: string | number; payload: ShopifyLinePayload | null };
export type MhdProductLine = {
  codigo: string; cantidad: number; precio: number; portes: number;
  subida: boolean; precio_subida: number | null;
  instalacion: boolean; precio_instalacion: number | null;
  retirada: boolean; precio_retirada: number | null;
};
type Servicio = "subida" | "instalacion" | "retirada";

export const PROVEEDOR_GARANTIA3 = "GARANTIA3";

// SKU que llevaban las 9 ampliaciones hasta el 2026-11-15, cuando pasaron al código de MHD. Los pedidos guardan el SKU
// del momento de la compra, así que los anteriores se traducen aquí.
export const SKU_ANTIGUO_GARANTIA: Record<string, string> = {
  G3PDES250: "10040604", G3PDES500: "10040586", G3PDES1000: "10040587", G3PDES2000: "10040588", G3PDES5000: "10040589",
  G3PD3ES250: "10040613", G3PD3ES500: "10040614", G3PD3ES1000: "10040611", G3PD3ES2000: "10040612",
};

export function esGarantia(line: Pick<OrderLineInput, "sku" | "payload">) {
  return line.payload?.product?.vendor === PROVEEDOR_GARANTIA3 || Boolean(SKU_ANTIGUO_GARANTIA[line.sku ?? ""]);
}

const sinServicios = { subida: false, precio_subida: null, instalacion: false, precio_instalacion: null, retirada: false, precio_retirada: null };

function servicioDeSku(sku: string): Servicio | null {
  if (/^SUBIDA-/.test(sku)) return "subida";
  if (/^INSTALACION-/.test(sku)) return "instalacion";
  if (/^RETIRADA(-|$)/.test(sku)) return "retirada";
  return null;
}

// Un pedido en el que nada requiere envío no tiene dirección de envío: a MHD va la de facturación
export function pedidoSinEnvio(lineas: { requiresShipping?: boolean | null }[]) {
  return lineas.length > 0 && lineas.every((linea) => linea.requiresShipping === false);
}

export type DireccionShopify = {
  name?: string | null; firstName?: string | null; lastName?: string | null; company?: string | null;
  address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; phone?: string | null;
  countryCodeV2?: string | null; provinceCode?: string | null; province?: string | null;
};
type PuntoDeRecogida = { name: string; address: { address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; provinceCode?: string | null; province?: string | null; countryCode?: string | null; phone?: string | null } };
export type PedidoConEntrega = {
  shippingAddress?: DireccionShopify | null; billingAddress?: DireccionShopify | null; customer?: { displayName?: string | null } | null;
  fulfillmentOrders?: { nodes: { deliveryMethod?: { methodType?: string | null } | null; destination?: { location?: PuntoDeRecogida | null } | null }[] } | null;
};

// Recogida en tienda: la ubicación de Shopify elegida por el cliente, con su dirección tal como está en Shopify. Está en
// destination.location; assignedLocation es de donde sale el stock (en EV61500, el Almacén MHD), no la tienda.
export function puntoDeRecogida(pedido: PedidoConEntrega) {
  return pedido.fulfillmentOrders?.nodes.find((item) => item.deliveryMethod?.methodType === "PICK_UP")?.destination?.location ?? null;
}

// Dirección que va a MHD como envío. En la recogida (David, 14-11-2026) es la de la tienda: de nombre, la tienda; de
// apellidos, el cliente y su teléfono; el teléfono, el de la tienda. El NIF de envío, siempre un espacio (NIF_VACIO); el del cliente va en facturación.
export function direccionDeExportacion(pedido: PedidoConEntrega, lineas: { requiresShipping?: boolean | null }[]): DireccionShopify | null {
  const punto = puntoDeRecogida(pedido);
  if (punto) {
    const cliente = pedido.billingAddress ?? pedido.shippingAddress ?? null;
    const nombre = cliente?.name?.trim() || [cliente?.firstName, cliente?.lastName].filter(Boolean).join(" ").trim() || pedido.customer?.displayName?.trim() || "Cliente";
    return {
      name: punto.name, firstName: punto.name, lastName: [nombre, cliente?.phone?.trim()].filter(Boolean).join(" "), company: cliente?.company ?? null,
      address1: punto.address.address1, address2: punto.address.address2, city: punto.address.city, zip: punto.address.zip, phone: punto.address.phone,
      countryCodeV2: punto.address.countryCode, provinceCode: punto.address.provinceCode, province: punto.address.province,
    };
  }
  return pedido.shippingAddress ?? (pedidoSinEnvio(lineas) ? pedido.billingAddress ?? null : null);
}

// Shopify cumple sola las tarjetas regalo, así que un pedido con una tarjeta y un aparato sin enviar sale como parcial.
// Solo cuentan las líneas con envío; en el resto de estados manda el de Shopify.
export function estadoDeEnvio(estadoShopify: string, lineas: { requiresShipping?: boolean | null; quantity: number; unfulfilledQuantity: number }[]) {
  const conEnvio = lineas.filter((linea) => linea.requiresShipping !== false);
  if (estadoShopify !== "PARTIALLY_FULFILLED" || !conEnvio.length) return estadoShopify;
  if (conEnvio.every((linea) => linea.unfulfilledQuantity === 0)) return "FULFILLED";
  return conEnvio.every((linea) => linea.unfulfilledQuantity === linea.quantity) ? "UNFULFILLED" : "PARTIALLY_FULFILLED";
}

export const PORTES_MINIMOS = 0.01;

// MHD exige NIF en envío y facturación (EV61599); sin él se prueba con un espacio (David, 14-11-2026)
export const NIF_VACIO = " ";
const centimos = (importe: number | string) => Math.round(Number(importe) * 100);
const euros = (cents: number) => `${(cents / 100).toFixed(2).replace(".", ",")} €`;

// Reparte lo cobrado de portes (menos de lo que dicen las fichas) entre los productos, en proporción a su porte por unidad.
// Todo en céntimos enteros: MHD recibe el porte por unidad y la suma de porte × unidades tiene que dar exactamente lo
// cobrado. Primero se redondea hacia abajo y los céntimos que faltan se añaden de uno en uno a las líneas donde caben
// (las de menos unidades primero). Si no se llega exacto porque todas las líneas llevan varias unidades (p. ej. 100,29 €
// con todo de 2 en 2: siempre sale par), se quedan sin repartir esos céntimos, menos que las unidades de la línea más
// pequeña, y MHD recibe esos céntimos menos: a favor del cliente (decisión de David, 1-12-2026, pedido EV99369).
// Si sobra más que eso, null: el pedido se revisa a mano.
export function rebajarPortes(lineas: { unidad: number; cantidad: number }[], cobradoCentimos: number): { portes: number[]; sobra: number } | null {
  const total = lineas.reduce((suma, linea) => suma + linea.unidad * linea.cantidad, 0);
  if (cobradoCentimos < 0 || cobradoCentimos > total) return null;
  if (total === 0) return cobradoCentimos === 0 ? { portes: lineas.map(() => 0), sobra: 0 } : null;
  const nuevos = lineas.map((linea) => Math.floor((linea.unidad * cobradoCentimos) / total));
  let resto = cobradoCentimos - lineas.reduce((suma, linea, index) => suma + nuevos[index] * linea.cantidad, 0);
  const orden = lineas.map((_, index) => index).filter((index) => lineas[index].unidad > 0).sort((a, b) => lineas[a].cantidad - lineas[b].cantidad);
  let avanza = true;
  while (resto > 0 && avanza) {
    avanza = false;
    for (const index of orden) {
      if (resto >= lineas[index].cantidad && nuevos[index] < lineas[index].unidad) {
        nuevos[index] += 1;
        resto -= lineas[index].cantidad;
        avanza = true;
        if (resto === 0) break;
      }
    }
  }
  if (resto === 0) return { portes: nuevos, sobra: 0 };
  const menorCantidad = Math.min(...orden.map((index) => lineas[index].cantidad));
  return orden.length && resto < menorCantidad ? { portes: nuevos, sobra: resto } : null;
}

export function buildMhdProductLines(input: {
  lines: OrderLineInput[];
  destination: { country?: string | null; province?: string | null; postalCode?: string | null };
  shippingAmount: string | number;
  totalCobrado: string | number; // Lo cobrado en Shopify (currentTotalPriceSet): lo que se manda a MHD tiene que sumar exactamente eso
  recogida?: boolean; // Recogida en tienda: portes 0 en todas las líneas
}): { ok: true; productos: MhdProductLine[]; warning: string | null } | { ok: false; reason: string } {
  // Pedidos sincronizados antes de leer servicios y portes no traen product ni lineItemGroup
  if (input.lines.some((line) => !line.payload || !("product" in line.payload) || !("lineItemGroup" in line.payload))) {
    return { ok: false, reason: "Faltan datos de portes y servicios: vuelve a actualizar los pedidos desde Shopify" };
  }

  const garantias = input.lines.filter(esGarantia);
  const aparatos = input.lines.filter((line) => !line.payload?.lineItemGroup && !esGarantia(line));
  const anidadas = input.lines.filter((line) => line.payload?.lineItemGroup && !esGarantia(line));
  if (!aparatos.length && !garantias.length) return { ok: false, reason: "El pedido no tiene nada que enviar a MHD" };

  const zona = zonaDeEnvio(input.destination);
  if (!zona) return { ok: false, reason: "MHD no hace envíos a domicilio a este destino" };

  const productos: MhdProductLine[] = [];
  const sinDatos: string[] = [];
  for (const aparato of aparatos) {
    const valor = aparato.payload?.product?.metafield?.value;
    let portes = 0; // Sin datos de MHD: 0 €, como en el servicio de portes (decisión del 10-10-2026: se exporta igual, con aviso)
    if (aparato.payload?.requiresShipping === false || input.recogida) portes = 0; // No se envía o se recoge: sin portes
    else if (!valor) sinDatos.push(aparato.sku!);
    else {
      const porte = (JSON.parse(valor) as Record<string, unknown>)[CLAVE_PORTES[zona]];
      if (porte === null || porte === undefined || porte === "") return { ok: false, reason: `${aparato.sku} no tiene portes para la zona ${zona}` };
      portes = Number(porte);
    }
    productos.push({ codigo: aparato.sku!, cantidad: aparato.quantity, precio: Number(aparato.unitPrice), portes, ...sinServicios });
  }

  for (const linea of anidadas) {
    const servicio = servicioDeSku(linea.sku ?? "");
    if (!servicio) continue; // Otras líneas propias: no van a MHD
    const skuAparato = linea.payload?.lineItemGroup?.variantSku;
    const candidatos = productos.filter((producto) => producto.codigo === skuAparato);
    if (candidatos.length !== 1) return { ok: false, reason: `No se puede asociar ${linea.sku} a un único aparato (${skuAparato ?? "sin SKU"})` };
    const aparato = candidatos[0];
    if (linea.quantity !== aparato.cantidad) return { ok: false, reason: `${linea.sku} tiene ${linea.quantity} uds. y su aparato ${aparato.codigo} ${aparato.cantidad}` };
    if (aparato[servicio]) return { ok: false, reason: `${aparato.codigo} lleva el servicio ${servicio} repetido` };
    aparato[servicio] = true;
    aparato[`precio_${servicio}`] = Number(linea.unitPrice);
  }

  const conSubidaEInstalacion = productos.find((producto) => producto.subida && producto.instalacion);
  if (conSubidaEInstalacion) return { ok: false, reason: `${conSubidaEInstalacion.codigo} lleva subida e instalación a la vez (la instalación ya incluye la subida)` };

  // Garantías: una línea por código, con la suma de unidades, detrás del primer aparato que la lleva; las sueltas al final
  const porCodigo = new Map<string, MhdProductLine>();
  const detrasDe = new Map<string, MhdProductLine[]>();
  const sueltas: MhdProductLine[] = [];
  for (const garantia of garantias) {
    const codigo = SKU_ANTIGUO_GARANTIA[garantia.sku ?? ""] ?? garantia.sku ?? "";
    if (!/^\d+$/.test(codigo)) return { ok: false, reason: `La garantía ${garantia.sku ?? "sin SKU"} no lleva un código de MHD` };
    const precio = Number(garantia.unitPrice);
    const yaEsta = porCodigo.get(codigo);
    if (yaEsta) {
      if (centimos(yaEsta.precio) !== centimos(precio)) return { ok: false, reason: `La garantía ${codigo} va con precios distintos (${euros(centimos(yaEsta.precio))} y ${euros(centimos(precio))}): MHD solo admite uno por línea` };
      yaEsta.cantidad += garantia.quantity;
      continue;
    }
    const linea: MhdProductLine = { codigo, cantidad: garantia.quantity, precio, portes: 0, ...sinServicios };
    porCodigo.set(codigo, linea);
    const skuAparato = garantia.payload?.lineItemGroup?.variantSku;
    if (skuAparato && productos.some((producto) => producto.codigo === skuAparato)) detrasDe.set(skuAparato, [...(detrasDe.get(skuAparato) ?? []), linea]);
    else sueltas.push(linea);
  }
  const colocadas = new Set<string>();
  const ordenados = productos.flatMap((producto) => {
    if (colocadas.has(producto.codigo)) return [producto];
    colocadas.add(producto.codigo);
    return [producto, ...(detrasDe.get(producto.codigo) ?? [])];
  });
  productos.splice(0, productos.length, ...ordenados, ...sueltas);

  const portesCalculados = productos.reduce((total, producto) => total + centimos(producto.portes) * producto.cantidad, 0);
  const portesCobrados = centimos(input.shippingAmount);
  let portesRebajados: string | null = null;
  let sobraPortes = 0; // Céntimos que no se pueden repartir por unidad: MHD recibe eso menos que lo cobrado
  if (portesCalculados !== portesCobrados) {
    // Cupón de envío (gratis o rebajado): se reparte la rebaja entre los productos con portes (decisión de David, 17-11-2026)
    const rebajados = portesCobrados < portesCalculados ? rebajarPortes(productos.map((producto) => ({ unidad: centimos(producto.portes), cantidad: producto.cantidad })), portesCobrados) : null;
    if (!rebajados) return { ok: false, reason: `Los portes por producto suman ${euros(portesCalculados)} y en Shopify se cobraron ${euros(portesCobrados)}` };
    productos.forEach((producto, index) => { producto.portes = rebajados.portes[index] / 100; });
    sobraPortes = rebajados.sobra;
    portesRebajados = `Portes rebajados por descuento de envío: ${euros(portesCalculados)} → ${euros(portesCobrados)}`
      + (sobraPortes ? ` (a MHD van ${euros(portesCobrados - sobraPortes)}: ${sobraPortes === 1 ? "1 céntimo" : `${sobraPortes} céntimos`} menos por redondeo, a favor del cliente)` : "");
  }

  // El total que recibe MHD (productos, servicios, garantías y portes) tiene que ser exactamente lo cobrado en Shopify.
  // Si no cuadra (cupón repartido con redondeo, líneas que no van a MHD, pedido editado…) no se exporta: se revisa a mano.
  const totalMhd = productos.reduce((total, producto) => total + producto.cantidad * (centimos(producto.precio) + centimos(producto.precio_subida ?? 0) + centimos(producto.precio_instalacion ?? 0) + centimos(producto.precio_retirada ?? 0)), 0) + portesCobrados - sobraPortes;
  const totalShopify = centimos(input.totalCobrado);
  if (totalMhd + sobraPortes !== totalShopify) {
    return { ok: false, reason: `El pedido para MHD suma ${euros(totalMhd)} y en Shopify se cobraron ${euros(totalShopify)}: revisar antes de exportar` };
  }

  // MHD rechaza portes 0 con «Error en la propiedad `portes`» (pedido EV61500, 14-11-2026): se manda el mínimo, 0,01 €.
  // Va después de cuadrar con lo cobrado en Shopify, que sí es 0.
  for (const producto of productos) if (producto.portes === 0) producto.portes = PORTES_MINIMOS;

  const warning = [portesRebajados, sinDatos.length
    ? `${sinDatos.length === 1 ? "1 producto" : `${sinDatos.length} productos`} sin datos de portes de MHD (${sinDatos.join(", ")}): se envían a 0 €`
    : null].filter(Boolean).join(" · ") || null;
  return { ok: true, productos, warning };
}
