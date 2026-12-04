// Definiciones de los metacampos de pedido de MHD (src/lib/mhd-order-ref.ts, src/lib/mhd-invoices.ts), fijadas en la
// ficha del pedido detrás de las que ya hay. Desde el 2026-12-04 (David) son de tipo enlace (texto + dirección):
// «MHD · Pedido» (mhd.pedido_enlace: W261114062671 → panel de MHD) y «MHD · Facturas» (mhd.facturas: «Factura T13/4» →
// PDF). mhd.pedido_enlace es filtrable: se busca por el número W (metafields.mhd.pedido_enlace:"W…", helpdesk y admin).
// Los antiguos (mhd.pedido, mhd.pedido_url, mhd.facturas_enlaces) se borran cuando nadie los lea.
// Sin --aplicar solo dice qué haría. Repetible: crea lo que falta y corrige el nombre si es otro; nada más.
//   node --env-file=.env.local scripts/crear-metacampos-pedido-mhd.mjs [--aplicar]

const apply = process.argv.includes("--aplicar");
const store = process.env.SHOPIFY_STORE_URL?.replace(/^https?:\/\//, "").replace(/\/$/, "");
if (!store || !process.env.SHOPIFY_ACCESS_TOKEN) throw new Error("Faltan SHOPIFY_STORE_URL o SHOPIFY_ACCESS_TOKEN.");

async function shopify(query, variables = {}) {
  const response = await fetch(`https://${store}/admin/api/2026-07/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": process.env.SHOPIFY_ACCESS_TOKEN }, body: JSON.stringify({ query, variables }) });
  const body = await response.json();
  if (!response.ok || body.errors?.length) throw new Error(body.errors?.map((item) => item.message).join(" ") || `Shopify devolvió HTTP ${response.status}.`);
  return body.data;
}

const DEFINITIONS = [
  // Sustituida por mhd.pedido_enlace, que también se puede buscar (comprobado el 2026-12-04); se borra.
  { namespace: "mhd", key: "pedido", name: "MHD · Pedido (búsqueda)", type: "single_line_text_field", description: "Número del pedido en MHD (W…), para buscar y filtrar. Lo escribe sincro-vicente al leer los estados de MHD.", capabilities: { adminFilterable: { enabled: true } } },
  // Sustituidas el 2026-12-04 por las de tipo enlace; se borran cuando nadie las lea.
  { namespace: "mhd", key: "pedido_url", name: "MHD · Ver pedido", type: "url", description: "Ficha del pedido en el panel de MHD. Lo escribe sincro-vicente al leer los estados de MHD." },
  { namespace: "mhd", key: "facturas_enlaces", name: "MHD · Facturas (antiguo)", type: "list.url", description: "Un enlace por factura de MHD del pedido. Sustituido por mhd.facturas." },
  // Tipo enlace (David, 2026-12-04): se ve el número y se abre con un clic.
  { namespace: "mhd", key: "pedido_enlace", name: "MHD · Pedido", type: "link", description: "Número del pedido en MHD (W…), enlazado a su ficha en el panel de MHD (pide usuario de MHD). Lo escribe sincro-vicente.", capabilities: { adminFilterable: { enabled: true } } },
  { namespace: "mhd", key: "facturas", name: "MHD · Facturas", type: "list.link", description: "Una entrada por factura de MHD del pedido: «Factura T13/4», enlazada al PDF. Lo escribe sincro-vicente." },
];

const existing = await shopify(`{ metafieldDefinitions(first: 50, ownerType: ORDER, namespace: "mhd") { nodes { id key name pinnedPosition capabilities { adminFilterable { enabled } } } } }`);
const byKey = new Map(existing.metafieldDefinitions.nodes.map((node) => [node.key, node]));

// Primero los nombres (un nombre nuevo puede ser el que tenía otra definición), luego lo que falta.
for (const definition of DEFINITIONS) {
  const current = byKey.get(definition.key);
  if (!current || current.name === definition.name) continue;
  if (!apply) { console.log(`Cambiaría el nombre de ${definition.namespace}.${definition.key}: «${current.name}» → «${definition.name}».`); continue; }
  const updated = await shopify(`mutation($d: MetafieldDefinitionUpdateInput!) { metafieldDefinitionUpdate(definition: $d) { updatedDefinition { name } userErrors { field message } } }`,
    { d: { namespace: definition.namespace, key: definition.key, ownerType: "ORDER", name: definition.name, description: definition.description } });
  const result = updated.metafieldDefinitionUpdate;
  if (result.userErrors.length) throw new Error(`${definition.key}: ${result.userErrors.map((item) => item.message).join("; ")}`);
  console.log(`Nombre de ${definition.namespace}.${definition.key}: «${current.name}» → «${result.updatedDefinition.name}».`);
}
for (const definition of DEFINITIONS) {
  const current = byKey.get(definition.key);
  if (current) {
    console.log(`Ya existe ${definition.namespace}.${definition.key} (fijada: ${current.pinnedPosition ?? "no"}, filtrable: ${current.capabilities.adminFilterable.enabled ? "sí" : "no"}).`);
    continue;
  }
  if (!apply) { console.log(`Crearía ${definition.namespace}.${definition.key} «${definition.name}» (${definition.type}), fijada${definition.capabilities ? " y filtrable" : ""}.`); continue; }
  const created = await shopify(`mutation($d: MetafieldDefinitionInput!) { metafieldDefinitionCreate(definition: $d) { createdDefinition { id pinnedPosition } userErrors { field message } } }`,
    { d: { ...definition, ownerType: "ORDER", pin: true } });
  const result = created.metafieldDefinitionCreate;
  if (result.userErrors.length) throw new Error(`${definition.key}: ${result.userErrors.map((item) => item.message).join("; ")}`);
  console.log(`Creada ${definition.namespace}.${definition.key} «${definition.name}» (fijada en la posición ${result.createdDefinition.pinnedPosition}).`);
}
if (!apply) console.log("\nSin --aplicar no se ha creado nada.");
