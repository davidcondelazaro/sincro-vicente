import { invoiceAttachments, invoiceEmail, sendInvoiceEmail, toShopifyInvoices } from "@/lib/mhd-invoices";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Prueba del correo de factura (David, 2026-12-02): manda a la dirección indicada el correo que recibiría el cliente de
// un pedido, con sus facturas de MHD adjuntas y «[Prueba]» delante del asunto. Sale desde el servidor (con la clave de
// Resend de Vercel), funciona aunque el correo de factura esté apagado y no apunta nada en facturas_cliente.
// POST { pedido: "EV99344", to: "alguien@ejemplo.com" }, con sesión iniciada.
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims.sub) return Response.json({ error: "Necesitas iniciar sesión." }, { status: 401 });

  let pedido = ""; let to = "";
  try { ({ pedido, to } = await request.json() as { pedido: string; to: string }); } catch { return Response.json({ error: "Solicitud no válida." }, { status: 400 }); }
  pedido = String(pedido ?? "").trim().replace(/^#/, "").toUpperCase(); to = String(to ?? "").trim();
  if (!pedido || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return Response.json({ error: "Falta el pedido o la dirección no es válida." }, { status: 400 });

  const { data: order, error } = await supabase.from("shopify_mhd_orders").select("id,shopify_order_name").eq("shopify_order_name", pedido).maybeSingle();
  if (error || !order) return Response.json({ error: `No encuentro el pedido ${pedido}.` }, { status: 404 });
  const { data: exported } = await supabase.from("mhd_order_exports").select("mhd_status_payload").eq("order_id", order.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const invoices = toShopifyInvoices(((exported?.mhd_status_payload ?? {}) as { facturas?: { url_factura: string; nombre_factura: string | null }[] }).facturas ?? []);
  if (!invoices.length) return Response.json({ error: `El pedido ${pedido} no tiene facturas de MHD.` }, { status: 422 });

  const attachments = await invoiceAttachments(invoices);
  const email = invoiceEmail({ orderName: pedido, firstName: null, invoices, statusUrl: "https://www.electronicavicente.com", attached: Boolean(attachments) });
  const result = await sendInvoiceEmail(to, { ...email, subject: `[Prueba] ${email.subject}`, ...(attachments && { attachments }) });
  console.info(JSON.stringify({ evento: "factura.prueba", quien: claims.claims.email ?? claims.claims.sub, pedido, to, facturas: invoices.length, adjuntos: attachments?.length ?? 0, ok: result.ok }));
  return result.ok ? Response.json({ ok: true, pedido, facturas: invoices.length, adjuntos: attachments?.length ?? 0, id: result.id }) : Response.json({ error: result.error }, { status: 502 });
}
