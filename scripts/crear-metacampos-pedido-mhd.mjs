// Definiciones de los metacampos de pedido con el número de MHD (src/lib/mhd-order-ref.ts):
// «MHD · Pedido» (mhd.pedido, texto, filtrable), «MHD · Ver pedido» (mhd.pedido_url, enlace) y «MHD · Facturas (enlaces)»
// (mhd.facturas_enlaces, lista de enlaces), fijadas en la ficha
// del pedido detrás de las que ya hay. Sin --aplicar solo dice qué haría. Repetible: lo que ya existe no se toca.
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
  { namespace: "mhd", key: "pedido", name: "MHD · Pedido", type: "single_line_text_field", description: "Número del pedido en MHD (W…). Lo escribe sincro-vicente al leer los estados de MHD.", capabilities: { adminFilterable: { enabled: true } } },
  { namespace: "mhd", key: "pedido_url", name: "MHD · Ver pedido", type: "url", description: "Ficha del pedido en el panel de MHD. Lo escribe sincro-vicente al leer los estados de MHD." },
  // Enlaces de las facturas (David, 2026-12-02): la misma lista que mhd.facturas (JSON, que leen el correo de envío y
  // Elvi), pero como lista de URL para que en la ficha del pedido se puedan abrir con un clic. Hasta 128.
  { namespace: "mhd", key: "facturas_enlaces", name: "MHD · Facturas (enlaces)", type: "list.url", description: "Un enlace por factura de MHD del pedido. Lo escribe sincro-vicente junto con «MHD · Facturas»." },
];

const existing = await shopify(`{ metafieldDefinitions(first: 50, ownerType: ORDER, namespace: "mhd") { nodes { id key name pinnedPosition capabilities { adminFilterable { enabled } } } } }`);
const byKey = new Map(existing.metafieldDefinitions.nodes.map((node) => [node.key, node]));

for (const definition of DEFINITIONS) {
  const current = byKey.get(definition.key);
  if (current) {
    console.log(`Ya existe ${definition.namespace}.${definition.key} («${current.name}», fijada: ${current.pinnedPosition ?? "no"}, filtrable: ${current.capabilities.adminFilterable.enabled ? "sí" : "no"}).`);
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
