"use client";
import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { AppSidebar } from "@/components/app-sidebar";
import { createClient } from "@/lib/supabase/client";
import { nifDelPedido, type CampoLocalizado } from "@/lib/mhd-order-fiscal";

type Line = { id: string; sku: string | null; title: string; quantity: number; unit_price: string };
type ExportAttempt = { created_at: string; http_status: number | null; outcome: string; error_message: string | null; response_payload: { errors?: string[] } | null };
type MhdTracking = { carrier_name?: string | null; tracking_number?: string | null; carrier_url?: string | null };
type MhdInvoice = { url_factura: string; nombre_factura?: string | null };
type MhdStatusPayload = { id_estado_cliente?: number | null; estado_cliente?: string | null; arr_estados?: { estado?: string; fecha?: number | string | null }[]; seguimiento?: MhdTracking[]; facturas?: MhdInvoice[] };
type ShopifyAddress = { name?: string | null; firstName?: string | null; lastName?: string | null; company?: string | null; address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; province?: string | null; countryCodeV2?: string | null; phone?: string | null };
type SourcePayload = {
  createdAt?: string; email?: string | null; customer?: { displayName?: string | null } | null;
  shippingAddress?: ShopifyAddress | null; billingAddress?: ShopifyAddress | null;
  localizedFields?: { nodes?: CampoLocalizado[] | null } | null; paymentGatewayNames?: string[] | null; shippingLine?: { title?: string | null } | null;
  fulfillmentOrders?: { nodes?: { deliveryMethod?: { methodType?: string | null } | null; destination?: { location?: { name?: string | null } | null } | null }[] | null } | null;
};
type Order = { id: string; shopify_order_id: string; shopify_order_name: string; financial_status: string; fulfillment_status: string; email: string | null; order_note: string | null; discount_summary: string | null; shipping_country_code: string | null; shipping_province_name: string | null; subtotal_amount: string | null; discount_amount: string | null; shipping_amount: string | null; total_amount: string | null; currency_code: string | null; eligibility_status: string; eligibility_reason: string | null; source_updated_at: string; source_payload: SourcePayload; exports: { mhd_order_id: number | null; mhd_transaction_id: string | null; mhd_status: string | null; mhd_status_payload: MhdStatusPayload | null; status: string; attempts: ExportAttempt[] | null }[] | null; lines: Line[] | null };

export function MhdOrdersPage() {
  const [orders, setOrders] = useState<Order[]>([]); const [email, setEmail] = useState<string | null>(null); const [loading, setLoading] = useState(true); const [syncing, setSyncing] = useState(false); const [syncingMhd, setSyncingMhd] = useState(false); const [error, setError] = useState<string | null>(null); const [trace, setTrace] = useState<string | null>(null); const [filter, setFilter] = useState("all"); const [dateFrom, setDateFrom] = useState(""); const [dateTo, setDateTo] = useState(""); const [page, setPage] = useState(1);
  const load = useCallback(async () => {
    setLoading(true);
    const supabase = createClient();
    const { data: orderData, error: orderError } = await supabase
      .from("shopify_mhd_orders")
      .select("*, lines:shopify_mhd_order_lines(id,sku,title,quantity,unit_price)")
      .order("source_updated_at", { ascending: false });
    if (orderError) { setError("No se pudieron cargar los pedidos guardados."); setLoading(false); return; }
    const orderIds = (orderData ?? []).map((order) => order.id);
    if (!orderIds.length) { setOrders([]); setLoading(false); return; }
    const { data: exportData, error: exportError } = await supabase
      .from("mhd_order_exports")
      .select("id,order_id,mhd_order_id,mhd_transaction_id,mhd_status,mhd_status_payload,status")
      .in("order_id", orderIds);
    if (exportError) { setError("No se pudo cargar el estado de exportación MHD."); setLoading(false); return; }
    const exportIds = (exportData ?? []).map((item) => item.id);
    const { data: attemptData, error: attemptError } = exportIds.length
      ? await supabase.from("mhd_order_export_attempts").select("export_id,created_at,http_status,outcome,error_message,response_payload").in("export_id", exportIds)
      : { data: [], error: null };
    if (attemptError) { setError("No se pudo cargar el detalle de MHD."); setLoading(false); return; }
    const attemptsByExport = new Map<string, ExportAttempt[]>();
    for (const attempt of attemptData ?? []) {
      const list = attemptsByExport.get(attempt.export_id) ?? [];
      list.push(attempt as ExportAttempt); attemptsByExport.set(attempt.export_id, list);
    }
    const exportsByOrder = new Map<string, Order["exports"]>();
    for (const item of exportData ?? []) exportsByOrder.set(item.order_id, [{ ...item, attempts: attemptsByExport.get(item.id) ?? [] }]);
    setOrders((orderData ?? []).map((order) => ({ ...order, exports: exportsByOrder.get(order.id) ?? [] })) as Order[]);
    setLoading(false);
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => { void load(); createClient().auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null)); }, 0); return () => window.clearTimeout(timer); }, [load]);
  async function sync() { setSyncing(true); setError(null); setTrace(null); try { const response = await fetch("/api/mhd-orders/sync", { method: "POST" }); const body = await response.json() as { createdCount?: number; updatedCount?: number; error?: string; trace?: string }; if (!response.ok) throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { trace: body.trace }); const created = body.createdCount ?? 0; const updated = body.updatedCount ?? 0; setTrace(created ? `${created} ${created === 1 ? "pedido nuevo importado" : "pedidos nuevos importados"} desde Shopify.` : updated ? `${updated} ${updated === 1 ? "pedido actualizado" : "pedidos actualizados"} desde Shopify.` : "No se han actualizado pedidos."); await load(); } catch (caught) { const detail = caught instanceof Error ? caught : new Error("No se pudieron actualizar los pedidos."); setError(detail.message); setTrace("trace" in detail && typeof detail.trace === "string" ? detail.trace : null); } finally { setSyncing(false); } }
  async function syncMhdStatuses() { setSyncingMhd(true); setError(null); setTrace(null); try { const response = await fetch("/api/mhd-orders/statuses", { method: "POST" }); const body = await response.json() as { checkedCount?: number; changedCount?: number; errors?: string[]; error?: string }; if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`); const checked = body.checkedCount ?? 0; const changed = body.changedCount ?? 0; const suffix = body.errors?.length ? ` ${body.errors.join(" ")}` : ""; if (body.errors?.length) setError(`Se consultaron ${checked} pedido(s) en MHD, con ${body.errors.length} incidencia(s).`); setTrace(changed ? `${changed} ${changed === 1 ? "pedido actualizado" : "pedidos actualizados"} desde MHD.` : `Se consultó ${checked} ${checked === 1 ? "pedido" : "pedidos"} en MHD. No hay cambios.${suffix}`); await load(); } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudieron actualizar los estados de MHD."); } finally { setSyncingMhd(false); } }
  const filteredOrders = orders.filter((order) => { const exported = Boolean(order.exports?.[0]?.mhd_order_id); const created = order.source_payload.createdAt?.slice(0, 10) ?? ""; return (filter === "all" || filter === "pending" && order.fulfillment_status !== "FULFILLED" || filter === "unexported" && !exported || filter === "exported" && exported) && (!dateFrom || created >= dateFrom) && (!dateTo || created <= dateTo); }); const pageSize = 20; const pageCount = Math.max(1, Math.ceil(filteredOrders.length / pageSize)); const visibleOrders = filteredOrders.slice((Math.min(page, pageCount) - 1) * pageSize, Math.min(page, pageCount) * pageSize);
  return <div className="min-h-screen bg-zinc-50 lg:grid lg:grid-cols-[17.5rem_minmax(0,1fr)]"><AppSidebar active="orders" userEmail={email} /><main className="mx-auto w-full max-w-6xl px-6 pb-24 pt-28 sm:px-10 lg:mx-0 lg:py-16"><header><h1 className="text-4xl font-semibold tracking-tight text-zinc-950">Pedidos MHD</h1><p className="mt-3 max-w-3xl text-zinc-600">Actualiza pedidos desde Shopify, revisa su elegibilidad y conserva la trazabilidad de su futura exportación a MHD.</p></header><section className="mt-7 rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-4"><div><h2 className="text-lg font-semibold">Pedidos de Shopify</h2><p className="mt-1 text-sm text-zinc-600">Se muestran los pedidos sincronizados y se consultan en Shopify los pagados pendientes de envío.</p></div><div className="flex flex-wrap gap-2"><button type="button" disabled={syncing} onClick={() => void sync()} className="h-11 cursor-pointer rounded-lg bg-emerald-700 px-5 font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60">{syncing ? "Actualizando…" : "Actualizar desde Shopify"}</button><button type="button" disabled={syncingMhd} onClick={() => void syncMhdStatuses()} className="h-11 cursor-pointer rounded-lg border border-emerald-700 px-5 font-medium text-emerald-800 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-60">{syncingMhd ? "Consultando MHD…" : "Actualizar desde MHD"}</button></div></div>{error && <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><p>{error}</p>{trace && <p className="mt-1 text-red-700/80">{trace}</p>}</div>}{!error && trace && <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{trace}</p>}<div className="mt-5 flex flex-wrap items-end gap-3 rounded-xl bg-zinc-50 p-3"><label className="grid gap-1 text-sm font-medium text-zinc-700">Estado<select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }} className="h-10 rounded-lg border border-zinc-300 bg-white px-3 font-normal"><option value="all">Todos</option><option value="pending">Pendientes de envío</option><option value="unexported">Sin exportar</option><option value="exported">Exportados a MHD</option></select></label><label className="grid gap-1 text-sm font-medium text-zinc-700">Desde<input type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} className="h-10 rounded-lg border border-zinc-300 bg-white px-3 font-normal" /></label><label className="grid gap-1 text-sm font-medium text-zinc-700">Hasta<input type="date" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setPage(1); }} className="h-10 rounded-lg border border-zinc-300 bg-white px-3 font-normal" /></label><span className="pb-2 text-sm text-zinc-500">{filteredOrders.length} pedidos</span></div><div className="mt-5 grid gap-4">{loading ? <p className="rounded-xl border border-zinc-200 p-4 text-zinc-500">Cargando pedidos…</p> : visibleOrders.length ? visibleOrders.map((order) => <OrderCard key={order.id} order={order} onChanged={load} />) : <p className="rounded-xl border border-zinc-200 p-4 text-zinc-500">No hay pedidos con esos filtros.</p>}</div>{filteredOrders.length > pageSize && <div className="mt-5 flex items-center justify-between gap-3"><button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1} className="cursor-pointer rounded-lg border border-zinc-300 px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50">Anterior</button><span className="text-sm text-zinc-600">Página {Math.min(page, pageCount)} de {pageCount}</span><button type="button" onClick={() => setPage((value) => Math.min(pageCount, value + 1))} disabled={page >= pageCount} className="cursor-pointer rounded-lg border border-zinc-300 px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50">Siguiente</button></div>}</section></main></div>;
}
function OrderCard({ order, onChanged }: { order: Order; onChanged: () => Promise<void> }) {
  const [showOrderDetail, setShowOrderDetail] = useState(false);
  const [showMhdDetail, setShowMhdDetail] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const exported = order.exports?.[0];
  const latestAttempt = exported?.attempts?.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
  const lines = order.lines ?? [];
  const tracking = exported?.mhd_status_payload?.seguimiento ?? [];
  const invoices = exported?.mhd_status_payload?.facturas ?? [];
  const customer = order.source_payload.shippingAddress?.name ?? order.source_payload.customer?.displayName ?? order.email ?? "Cliente sin nombre";
  const destination = [order.shipping_country_code, order.shipping_province_name].filter(Boolean).join(" · ");
  const ready = order.eligibility_status === "eligible";
  const exportedLabel = exported?.mhd_order_id ? `Exportado a MHD · Pedido #${exported.mhd_order_id}` : null;
  const statusLabel = exportedLabel ?? (exported?.status === "failed" ? "Error al exportar a MHD" : exported?.status === "unknown" ? "Resultado de exportación pendiente de revisión" : ready ? `Listo para exportar a MHD${order.eligibility_reason ? ` · ${order.eligibility_reason}` : ""}` : order.eligibility_reason ?? "Pendiente");
  const statusColor = exported?.status === "failed" ? "text-red-700" : exported?.status === "unknown" ? "text-amber-700" : exportedLabel || ready ? "text-emerald-700" : "text-amber-700";
  const mhdBadgeClasses = mhdStatusClasses(exported);
  const lineSubtotal = lines.reduce((total, line) => total + Number(line.unit_price) * line.quantity, 0).toFixed(2);
  const subtotal = order.subtotal_amount ?? lineSubtotal;

  return <article className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h3 className="flex items-center gap-1 font-semibold text-zinc-950"><a href={`https://admin.shopify.com/store/electronica-vicente/orders/${order.shopify_order_id.split("/").pop()}`} target="_blank" rel="noreferrer" aria-label="Abrir pedido en Shopify" title="Abrir pedido en Shopify" className="inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-zinc-100"><Image src="/shopify-logo-transparent.png" alt="" width={20} height={20} className="size-5 object-contain" /></a><a href={`https://admin.shopify.com/store/electronica-vicente/orders/${order.shopify_order_id.split("/").pop()}`} target="_blank" rel="noreferrer" className="hover:text-emerald-700 hover:underline">{order.shopify_order_name}</a><span className="font-normal text-zinc-500">· {customer}{destination ? ` (${destination})` : ""}</span></h3>
        <p className="mt-1 text-xs text-zinc-500">Creado {order.source_payload.createdAt ? date(order.source_payload.createdAt) : "—"} · Sincronizado desde Shopify {date(order.source_updated_at)} · <span className={`font-medium ${statusColor}`}>{statusLabel}</span></p>
      </div>
      <strong>{money(order.total_amount, order.currency_code)}</strong>
    </div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-2 text-sm">
        <span className="rounded-full bg-emerald-50 px-3 py-1 font-medium text-emerald-800">{financialLabel(order.financial_status)}</span>
        <span className="rounded-full bg-amber-50 px-3 py-1 font-medium text-amber-800">{fulfillmentLabel(order.fulfillment_status)}</span>
        <span className={`rounded-full px-3 py-1 font-medium ${mhdBadgeClasses}`}>{exported?.mhd_order_id ? `MHD #${exported.mhd_order_id}${exported.mhd_status ? ` · ${exported.mhd_status}` : ""}` : exported?.status === "failed" ? "Error MHD" : exported?.status === "unknown" ? "Revisión MHD" : "Sin exportar"}</span>
      </div>
    </div>
    <div className="mt-4 border-t border-zinc-100 pt-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <button type="button" onClick={() => setShowOrderDetail((open) => !open)} className="cursor-pointer font-medium text-emerald-700">
          {showOrderDetail ? "▼" : "▶"} Ver detalle pedido
          {order.order_note && <span className="ml-1 inline-flex align-text-bottom" title="Este pedido tiene una nota de Shopify"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-4"><path strokeLinecap="round" strokeLinejoin="round" d="M7 3h8l4 4v14H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" /><path strokeLinecap="round" d="M9 12h6M9 16h6M15 3v5h5" /></svg><span className="sr-only">Este pedido tiene una nota de Shopify</span></span>}
          {Number(order.discount_amount ?? 0) > 0 && <span className="ml-1 inline-flex align-text-bottom" title="Este pedido tiene descuentos aplicados"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-4"><circle cx="12" cy="12" r="8" /><path strokeLinecap="round" d="m9 15 6-6" /><circle cx="9" cy="9" r=".8" fill="currentColor" stroke="none" /><circle cx="15" cy="15" r=".8" fill="currentColor" stroke="none" /></svg><span className="sr-only">Este pedido tiene descuentos aplicados</span></span>}
        </button>
        {exported?.mhd_order_id && <button type="button" onClick={() => setShowMhdDetail((open) => !open)} className="cursor-pointer font-medium text-emerald-700">{showMhdDetail ? "▼" : "▶"} Ver estados de MHD</button>}
        <button type="button" onClick={() => setShowHistory((open) => !open)} className="cursor-pointer font-medium text-emerald-700">{showHistory ? "▼" : "▶"} Ver historial</button>
        {tracking.map((item) => <TrackingLink key={item.tracking_number} item={item} />)}
        {invoices.map((item) => <a key={item.url_factura} href={item.url_factura} target="_blank" rel="noreferrer" className="font-medium text-emerald-700 underline underline-offset-2">Factura {item.nombre_factura ?? ""}</a>)}
        {latestAttempt && latestAttempt.outcome !== "success" && <details className="text-sm"><summary className="cursor-pointer font-medium text-red-700">Ver errores</summary><div className="mt-3 max-w-2xl rounded-lg border border-red-200 bg-red-50 p-3 text-red-950"><p className="font-medium">Último intento · {date(latestAttempt.created_at)}{latestAttempt.http_status ? ` · HTTP ${latestAttempt.http_status}` : ""}</p>{latestAttempt.error_message && <p className="mt-1">{latestAttempt.error_message}</p>}{latestAttempt.response_payload?.errors?.length ? <ul className="mt-2 list-disc space-y-1 pl-5">{latestAttempt.response_payload.errors.map((error, index) => <li key={`${error}-${index}`}>{error}</li>)}</ul> : null}</div></details>}
      </div>
      <ExportPanel order={order} onChanged={onChanged} />
      {order.fulfillment_status !== "FULFILLED" && <FulfillPanel order={order} tracking={tracking} mhdShipped={[10, 11, 12].includes(exported?.mhd_status_payload?.id_estado_cliente ?? 0)} onChanged={onChanged} />}
      {showOrderDetail && <div className="mt-3">
        <OrderCustomer order={order} />
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg bg-zinc-50 p-3 text-zinc-700 min-[520px]:grid-cols-4">
          <div><dt className="text-xs text-zinc-500">Productos</dt><dd>{money(subtotal, order.currency_code)}</dd></div>
          <div><dt className="text-xs text-zinc-500">Descuentos aplicados</dt><dd>{order.discount_amount && Number(order.discount_amount) > 0 ? `−${money(order.discount_amount, order.currency_code)}` : money(order.discount_amount, order.currency_code)}</dd></div>
          <div><dt className="text-xs text-zinc-500">Gastos de envío</dt><dd>{money(order.shipping_amount, order.currency_code)}</dd></div>
          <div><dt className="text-xs text-zinc-500">Total cobrado</dt><dd className="font-medium">{money(order.total_amount, order.currency_code)}</dd></div>
        </dl>
        <ul className="mt-3 space-y-2 text-zinc-700">
          {lines.map((line) => <li key={line.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 rounded-lg bg-zinc-50 p-2 text-sm text-zinc-700"><span className="min-w-0"><span className="font-medium">{line.quantity} × {line.title}</span><span className="text-zinc-500"> · SKU: {line.sku ?? "sin SKU"}</span></span><span className="shrink-0 font-medium">{money(line.unit_price, order.currency_code)}</span></li>)}
        </ul>
        {order.discount_summary && <p className="mt-3 rounded-lg bg-violet-50 p-3 text-sm text-violet-950"><span className="font-medium">Promociones aplicadas: </span>{order.discount_summary}</p>}
        {order.order_note && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><span className="font-medium">Comentario del pedido: </span>{order.order_note}</p>}
      </div>}
        {showMhdDetail && exported?.mhd_order_id && <div className="mt-3 max-w-2xl space-y-3"><p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950"><span className="font-medium">Pedido asignado por MHD: </span>#{exported.mhd_order_id}{exported.mhd_transaction_id ? ` · Transacción ${exported.mhd_transaction_id}` : ""}{exported.mhd_status ? ` · Estado ${exported.mhd_status}` : ""}</p>{exported.mhd_status_payload?.arr_estados?.length ? <section className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-800"><h4 className="font-semibold">Estados comunicados por MHD</h4><ol className="mt-2 space-y-1">{exported.mhd_status_payload.arr_estados.map((item, index) => <li key={`${item.estado ?? "estado"}-${item.fecha ?? index}`} className={`flex flex-wrap justify-between gap-x-3 rounded-md px-2 py-1 ${index % 2 === 0 ? "bg-white" : "bg-zinc-100/70"}`}><span>{item.estado ?? "Estado sin literal"}</span><span className="text-zinc-500">{item.fecha != null ? date(mhdDate(item.fecha)) : "Fecha no disponible"}</span></li>)}</ol></section> : <p className="rounded-lg bg-zinc-50 p-3 text-zinc-600">Aún no se ha consultado el estado en MHD.</p>}</div>}
      {showHistory && <OrderHistory name={order.shopify_order_name} />}
    </div>
  </article>;
}

// Historial del pedido en utils: lo que han hecho los procesos y los botones (mhd_sync_events, sync «pedidos», desde el
// 17-11-2026) y el estado de la entrega según el transportista (mhd_order_deliveries). Se carga al abrirlo.
type OrderEvent = { id: string; kind: string; detail: Record<string, unknown>; created_at: string };
type Delivery = { carrier_name: string | null; carrier_code: string | null; tracking_number: string | null; carrier_url: string | null; estado: string | null; estado_texto: string | null; estado_fecha: string | null; fuente: string | null; checks: number; ai_calls: number; last_checked_at: string | null; resultado: string | null; resultado_at: string | null; error: string | null; enviado_at: string | null };
function OrderHistory({ name }: { name: string }) {
  const [events, setEvents] = useState<OrderEvent[] | null>(null); const [delivery, setDelivery] = useState<Delivery | null>(null); const [failed, setFailed] = useState(false);
  useEffect(() => {
    const supabase = createClient();
    void Promise.all([
      supabase.from("mhd_sync_events").select("id,kind,detail,created_at").eq("sync", "pedidos").or(`codigo.eq.${name},and(kind.eq.error,detail->>texto.ilike.*${name}*)`).order("created_at", { ascending: true }).limit(200),
      supabase.from("mhd_order_deliveries").select("*").eq("order_name", name).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    ]).then(([eventos, entrega]) => { if (eventos.error) { setFailed(true); return; } setEvents((eventos.data ?? []) as OrderEvent[]); setDelivery((entrega.data ?? null) as Delivery | null); });
  }, [name]);
  if (failed) return <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-900">No se pudo cargar el historial.</p>;
  if (!events) return <p className="mt-3 text-sm text-zinc-500">Cargando historial…</p>;
  return <div className="mt-3 max-w-2xl space-y-3 text-sm">
    {delivery && <section className="rounded-lg bg-sky-50 p-3 text-sky-950">
      <h4 className="font-semibold">Entrega según el transportista</h4>
      <p className="mt-1">{delivery.carrier_name ?? delivery.carrier_code ?? "Transportista"}{delivery.tracking_number ? ` · ${delivery.tracking_number}` : ""}{delivery.carrier_url && <> · <a href={delivery.carrier_url} target="_blank" rel="noreferrer" className="underline underline-offset-2">ver seguimiento</a></>}</p>
      <p className="mt-1"><span className="font-medium">{ESTADO_ENTREGA[delivery.estado ?? ""] ?? "Sin leer todavía"}</span>{delivery.estado_texto ? ` («${delivery.estado_texto}»)` : ""}{delivery.estado_fecha ? ` · ${date(delivery.estado_fecha)}` : ""}{delivery.fuente ? ` · leído ${delivery.fuente === "ia" ? "con IA" : delivery.fuente === "api" ? "en la API del transportista" : "sin IA"}` : ""}</p>
      {delivery.resultado && <p className="mt-1">{RESULTADO_ENTREGA[delivery.resultado] ?? delivery.resultado}{delivery.resultado_at ? ` · ${date(delivery.resultado_at)}` : ""}</p>}
      {delivery.error && <p className="mt-1 text-amber-800">{delivery.error}</p>}
      <p className="mt-1 text-xs text-sky-800">Enviado por MHD {delivery.enviado_at ? date(delivery.enviado_at) : "—"} · mirado {delivery.checks} {delivery.checks === 1 ? "vez" : "veces"}{delivery.last_checked_at ? `, la última ${date(delivery.last_checked_at)}` : ""}{delivery.ai_calls ? ` · ${delivery.ai_calls} con IA` : ""}</p>
    </section>}
    <section className="rounded-lg bg-zinc-50 p-3 text-zinc-800">
      <h4 className="font-semibold">Historial en utils</h4>
      {events.length ? <ol className="mt-2 space-y-1">{events.map((item, index) => <li key={item.id} className={`grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 rounded-md px-2 py-1 ${index % 2 === 0 ? "bg-white" : "bg-zinc-100/70"}`}><span className="text-zinc-500">{date(item.created_at)}</span><span className={item.kind.includes("fallid") || item.kind === "error" || item.kind.endsWith("revisar") ? "text-amber-800" : ""}>{eventoTexto(item)}</span></li>)}</ol> : <p className="mt-1 text-zinc-600">Sin apuntes (se registran desde el 17-11-2026).</p>}
    </section>
  </div>;
}
const ESTADO_ENTREGA: Record<string, string> = { entregado: "Entregado", en_reparto: "En reparto", en_transito: "En tránsito", en_preparacion: "En preparación", incidencia: "Incidencia", desconocido: "Estado no reconocido" };
const RESULTADO_ENTREGA: Record<string, string> = { entregado: "Marcado como entregado en Shopify", listo_recoger: "Marcado «Listo para recoger» en Shopify (aviso al cliente)", ya_hecho: "Ya estaba hecho en Shopify", revisar: "Se dejó de mirar: revisar a mano" };
function eventoTexto({ kind, detail }: OrderEvent) {
  const d = detail as Record<string, string | number | boolean | null | undefined>;
  const quien = d.auto === false ? " (a mano)" : d.auto ? " (automático)" : "";
  const seg = d.seguimiento ? `${d.transportista ? `${d.transportista} ` : ""}${d.seguimiento}` : "";
  switch (kind) {
    case "exportado": return `Exportado a MHD #${d.mhd ?? "—"}${quien}${d.recuperado ? " · recuperado (ya estaba en MHD)" : ""}`;
    case "exportacion_fallida": return `No se pudo exportar${quien}: ${d.error ?? ""}`;
    case "estado": return `MHD: ${d.de ?? "—"} → ${d.a ?? "—"}`;
    case "enviado": return d.yaEnShopify ? "Ya estaba marcado como enviado en Shopify" : `Marcado como enviado en Shopify${quien}${seg ? ` · ${seg}` : ""}`;
    case "envio_fallido": return `No se pudo marcar el envío en Shopify: ${d.error ?? ""}`;
    case "envio_revisar": return `Envío sin marcar, revisar: ${d.motivo ?? ""}`;
    case "factura_shopify": return "Factura de MHD guardada en Shopify";
    case "cancelado_shopify": return `Cancelado en Shopify por cancelación en MHD #${d.mhd ?? "—"}`;
    case "entregado": return `Entregado según ${d.transportista ?? "el transportista"}${d.fecha ? ` el ${date(String(d.fecha))}` : ""} · evento «Entregado» en Shopify${d.fuente === "ia" ? " (leído con IA)" : d.fuente === "api" ? " (según la API del transportista)" : ""}`;
    case "listo_recoger": if (d.fuente === "tienda") return `Llegado a ${d.tienda ?? "la tienda"} (marcado por ${d.quien ?? "la tienda"} en utils › Recogidas) · «Listo para recoger» en Shopify, aviso al cliente`;
      return `Llegado a la tienda${d.fecha ? ` el ${date(String(d.fecha))}` : ""} · «Listo para recoger» en Shopify, aviso al cliente${d.fuente === "ia" ? " (leído con IA)" : d.fuente === "api" ? " (según la API del transportista)" : ""}`;
    case "recogido": return `Recogido por el cliente en ${d.tienda ?? "la tienda"} (marcado por ${d.quien ?? "—"} en utils › Recogidas)`;
    case "entrega_revisar": return `Entrega a revisar: ${d.motivo ?? ""}`;
    case "error": return `Error (${d.proceso ?? "proceso"}): ${d.texto ?? ""}`;
    default: return kind;
  }
}
type Product = { codigo: string; cantidad: number; precio: number; portes: number; subida: boolean; precio_subida: number | null; instalacion: boolean; precio_instalacion: number | null; retirada: boolean; precio_retirada: number | null };
type MhdAddress = { nombre: string; apellidos: string; nif: string; telefono: string; direccion: string; cp: string; localidad: string; provincia: string };
type Preview = { email: string; observaciones: string; envio: MhdAddress; facturacion?: MhdAddress; productos: Product[]; titulos: Record<string, string>; warning: string | null; yaEnMhd: number | null; canceladosEnMhd: number };
type ActionFailure = { error?: string; trace?: string; mhdErrors?: string[] };
// Exporta el pedido a MHD a mano. Primero enseña lo que se va a enviar y solo envía al confirmarlo.
function ExportPanel({ order, onChanged }: { order: Order; onChanged: () => Promise<void> }) {
  const [preview, setPreview] = useState<Preview | null>(null); const [busy, setBusy] = useState(false); const [message, setMessage] = useState<{ ok: boolean; text: string; details?: string[] } | null>(null);
  const status = order.exports?.[0]?.status;
  const unresolved = status === "unknown" || status === "exporting";
  const exportable = order.eligibility_status === "eligible" && (!status || status === "ready" || status === "failed");
  if (!unresolved && !exportable && !message) return null;
  async function call<T>(path: string) {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/mhd-orders/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: order.id }) });
      const body = await response.json() as T & ActionFailure;
      if (response.ok) return body;
      setMessage({ ok: false, text: [body.error ?? `HTTP ${response.status}`, body.trace].filter(Boolean).join(" "), details: body.mhdErrors });
    } catch (caught) { setMessage({ ok: false, text: caught instanceof Error ? caught.message : "No se pudo completar la acción." }); } finally { setBusy(false); }
    return null;
  }
  async function finish(path: string) {
    const body = await call<{ mhdOrderId: number | null; status: string | null; recovered: boolean }>(path);
    setPreview(null);
    if (body) setMessage({ ok: true, text: `${body.recovered ? "Ya estaba en MHD" : "Exportado a MHD"} como #${body.mhdOrderId ?? "—"}${body.status ? ` · ${body.status}` : ""}.` });
    await onChanged();
  }
  const button = "h-9 cursor-pointer rounded-lg bg-emerald-700 px-4 font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50";
  return <div className="mt-3 text-sm">
    {unresolved && <button type="button" disabled={busy} onClick={() => void finish("export/check")} className={button}>{busy ? "Comprobando…" : "Comprobar en MHD"}</button>}
    {exportable && !preview && <button type="button" disabled={busy} onClick={() => void call<Preview>("export/preview").then(setPreview)} className={button}>{busy ? "Preparando…" : status === "failed" ? "Reintentar exportación a MHD" : "Exportar a MHD"}</button>}
    {exportable && preview && <div className="grid max-w-3xl gap-3 rounded-lg bg-zinc-50 p-3">
      <p className="font-medium text-zinc-950">Esto es lo que se enviará a MHD como {order.shopify_order_name}</p>
      {preview.yaEnMhd && <p className="rounded bg-sky-50 p-2 text-sky-900">MHD ya tiene este pedido como #{preview.yaEnMhd}: no se reenviará, solo se recuperan sus datos.</p>}
      {preview.canceladosEnMhd > 0 && <p className="rounded bg-amber-50 p-2 text-amber-900">MHD tiene {preview.canceladosEnMhd === 1 ? "un pedido cancelado" : `${preview.canceladosEnMhd} pedidos cancelados`} con esta referencia. Se creará uno nuevo.</p>}
      {preview.warning && <p className="rounded bg-amber-50 p-2 text-amber-900">{preview.warning}</p>}
      <div className="overflow-x-auto"><table className="w-full text-left text-xs">
        <thead className="text-zinc-500"><tr><th className="pr-3 font-medium">Artículo</th><th className="pr-3 font-medium">Uds.</th><th className="pr-3 font-medium">Precio</th><th className="pr-3 font-medium">Portes</th><th className="font-medium">Servicios</th></tr></thead>
        <tbody className="text-zinc-800">{preview.productos.map((line) => <tr key={line.codigo} className="border-t border-zinc-200 align-top">
          <td className="py-1 pr-3"><span className="font-medium">{line.codigo}</span> {preview.titulos[line.codigo]}</td><td className="py-1 pr-3">{line.cantidad}</td><td className="py-1 pr-3">{money(String(line.precio), order.currency_code)}</td><td className="py-1 pr-3">{money(String(line.portes), order.currency_code)}</td>
          <td className="py-1">{[line.subida && `Subida ${money(String(line.precio_subida), order.currency_code)}`, line.instalacion && `Instalación ${money(String(line.precio_instalacion), order.currency_code)}`, line.retirada && `Retirada ${money(String(line.precio_retirada), order.currency_code)}`].filter(Boolean).join(" · ") || "—"}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="text-xs text-zinc-500">Precios y portes por unidad.</p>
      <AddressLine label="Envío" address={preview.envio} />
      {preview.facturacion && <AddressLine label="Facturación" address={preview.facturacion} />}
      <p className="text-zinc-700"><span className="font-medium">Email: </span>{preview.email}</p>
      {preview.observaciones && <p className="text-zinc-700"><span className="font-medium">Observaciones: </span>{preview.observaciones}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy} onClick={() => void finish("export")} className={button}>{busy ? "Enviando…" : preview.yaEnMhd ? "Recuperar datos de MHD" : "Confirmar y enviar a MHD"}</button>
        <button type="button" disabled={busy} onClick={() => setPreview(null)} className="cursor-pointer text-zinc-600">Cancelar</button>
      </div>
    </div>}
    {message && <div className={`mt-2 ${message.ok ? "text-emerald-700" : "text-red-700"}`}><p>{message.text}</p>{message.details?.map((item) => <p key={item}>· {item}</p>)}</div>}
  </div>;
}
function AddressLine({ label, address }: { label: string; address: MhdAddress }) {
  return <p className="text-zinc-700"><span className="font-medium">{label}: </span>{address.nombre} {address.apellidos} · {address.nif} · {address.direccion}, {address.cp} {address.localidad} ({address.provincia}){address.telefono ? ` · ${address.telefono}` : ""}</p>;
}
// Marca el pedido como enviado en Shopify. Se rellena con el seguimiento de MHD si lo hay y se puede corregir:
// cualquier nombre de transportista y, por número, un enlace opcional (sin enlace, Shopify solo enlaza transportistas que conoce).
function FulfillPanel({ order, tracking, mhdShipped, onChanged }: { order: Order; tracking: MhdTracking[]; mhdShipped: boolean; onChanged: () => Promise<void> }) {
  const fromMhd = mhdShipped && tracking.length > 0;
  const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false); const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [notify, setNotify] = useState(false);
  const [company, setCompany] = useState(fromMhd ? tracking[0].carrier_name ?? "" : "");
  const [entries, setEntries] = useState<{ number: string; url: string }[]>(fromMhd ? tracking.map((item) => ({ number: item.tracking_number ?? "", url: item.carrier_url ?? "" })) : [{ number: "", url: "" }]);
  const setEntry = (index: number, field: "number" | "url", value: string) => setEntries((list) => list.map((entry, position) => position === index ? { ...entry, [field]: value } : entry));
  const filled = entries.filter((entry) => entry.number.trim());
  async function fulfill() {
    if (!window.confirm(`¿Marcar ${order.shopify_order_name} como enviado en Shopify${company.trim() ? ` con ${company.trim()}` : ""} (${filled.map((entry) => entry.number.trim()).join(", ")})?${notify ? " Shopify avisará al cliente por correo." : " No se avisará al cliente."}`)) return;
    setBusy(true); setMessage(null);
    try {
      const response = await fetch("/api/mhd-orders/fulfill", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: order.id, notifyCustomer: notify, tracking: { company, entries: filled } }) });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      setMessage({ ok: true, text: "Marcado como enviado en Shopify." }); await onChanged();
    } catch (caught) { setMessage({ ok: false, text: caught instanceof Error ? caught.message : "No se pudo marcar como enviado." }); } finally { setBusy(false); }
  }
  const input = "h-9 rounded border border-zinc-300 bg-white px-2 text-sm";
  return <div className="mt-3 text-sm">
    <button type="button" onClick={() => setOpen((value) => !value)} className={`cursor-pointer font-medium ${fromMhd ? "text-emerald-700" : "text-zinc-600"}`}>{open ? "▼" : "▶"} Marcar enviado en Shopify{fromMhd ? " (MHD ya lo ha enviado)" : ""}</button>
    {open && <div className="mt-2 grid max-w-3xl gap-3 rounded-lg bg-zinc-50 p-3">
      <label className="grid gap-1 text-xs text-zinc-600">Transportista<input value={company} onChange={(event) => setCompany(event.target.value)} placeholder="Nombre de la agencia" className={`${input} max-w-xs`} /></label>
      {entries.map((entry, index) => <div key={index} className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs text-zinc-600">Número de seguimiento<input value={entry.number} onChange={(event) => setEntry(index, "number", event.target.value)} className={input} /></label>
        <label className="grid min-w-64 flex-1 gap-1 text-xs text-zinc-600">Enlace de seguimiento (opcional)<input value={entry.url} onChange={(event) => setEntry(index, "url", event.target.value)} placeholder="https://…" className={input} /></label>
        {entries.length > 1 && <button type="button" onClick={() => setEntries((list) => list.filter((_, position) => position !== index))} className="h-9 cursor-pointer px-2 text-zinc-500 hover:text-red-700" aria-label="Quitar este número">✕</button>}
      </div>)}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" onClick={() => setEntries((list) => [...list, { number: "", url: "" }])} className="cursor-pointer text-emerald-700">+ Otro número de seguimiento</button>
        <label className="flex items-center gap-1.5 text-zinc-600"><input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />Avisar al cliente por correo</label>
        <button type="button" disabled={busy || !filled.length} onClick={() => void fulfill()} className="ml-auto h-9 cursor-pointer rounded-lg bg-emerald-700 px-4 font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Marcando…" : "Marcar enviado"}</button>
      </div>
      <p className="text-xs text-zinc-500">Se marca el pedido completo. Sin enlace, Shopify solo enlaza el seguimiento si reconoce el transportista.</p>
      {message && <p className={message.ok ? "text-emerald-700" : "text-red-700"}>{message.text}</p>}
    </div>}
  </div>;
}
// Cliente, direcciones, NIF, entrega y pago, tal como llegaron de Shopify (source_payload)
function OrderCustomer({ order }: { order: Order }) {
  const payload = order.source_payload ?? {};
  const shipping = payload.shippingAddress ?? null;
  const billing = payload.billingAddress ?? null;
  const nif = nifDelPedido(payload);
  const pickup = payload.fulfillmentOrders?.nodes?.find((item) => item.deliveryMethod?.methodType === "PICK_UP")?.destination?.location?.name ?? null;
  const delivery = pickup ? `Recogida en ${pickup}` : payload.shippingLine?.title ?? null;
  const payment = payload.paymentGatewayNames?.filter(Boolean).join(", ") || null;
  const phone = shipping?.phone ?? billing?.phone ?? null;
  return <div className="grid gap-3 rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700 min-[720px]:grid-cols-3">
    <section>
      <h4 className="text-xs text-zinc-500">Cliente</h4>
      <p className="font-medium">{payload.customer?.displayName ?? billing?.name ?? shipping?.name ?? "—"}</p>
      {(order.email ?? payload.email) && <p className="break-all">{order.email ?? payload.email}</p>}
      {phone && <p>{phone}</p>}
      <p className="mt-2"><span className="text-xs text-zinc-500">NIF: </span>{nif ?? <span className="text-zinc-500">no lo ha puesto</span>}</p>
      {delivery && <p><span className="text-xs text-zinc-500">Entrega: </span>{delivery}</p>}
      {payment && <p><span className="text-xs text-zinc-500">Pago: </span>{payment}</p>}
    </section>
    <AddressBlock title="Dirección de envío" address={shipping} empty={pickup ? "Recogida en tienda" : "Sin dirección de envío"} />
    <AddressBlock title="Dirección de facturación" address={billing} empty="Sin dirección de facturación" />
  </div>;
}

function AddressBlock({ title, address, empty }: { title: string; address: ShopifyAddress | null; empty: string }) {
  const name = address?.name ?? [address?.firstName, address?.lastName].filter(Boolean).join(" ");
  return <section>
    <h4 className="text-xs text-zinc-500">{title}</h4>
    {address ? <>
      {name && <p className="font-medium">{name}</p>}
      {address.company && <p><span className="text-xs text-zinc-500">Empresa: </span>{address.company}</p>}
      {[address.address1, address.address2].filter(Boolean).map((part) => <p key={part}>{part}</p>)}
      <p>{[address.zip, address.city].filter(Boolean).join(" ")}{address.province ? ` (${address.province})` : ""}{address.countryCodeV2 && address.countryCodeV2 !== "ES" ? ` · ${address.countryCodeV2}` : ""}</p>
      {address.phone && <p>{address.phone}</p>}
    </> : <p className="text-zinc-500">{empty}</p>}
  </section>;
}

function TrackingLink({ item }: { item: MhdTracking }) {
  const label = `${item.carrier_name ?? "Seguimiento"} · ${item.tracking_number}`;
  return item.carrier_url ? <a href={item.carrier_url} target="_blank" rel="noreferrer" className="font-medium text-emerald-700 underline underline-offset-2">{label}</a> : <span className="text-zinc-700">{label}</span>;
}
function date(value: string) { return new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" }).format(new Date(value)); }
function mhdDate(value: number | string | null | undefined) { return typeof value === "number" ? new Date(value).toISOString() : value ?? ""; }
function financialLabel(value: string) { return ({ PAID: "Pagado", PENDING: "Pendiente de pago", PARTIALLY_PAID: "Parcialmente pagado", REFUNDED: "Reembolsado", PARTIALLY_REFUNDED: "Reembolsado parcialmente", VOIDED: "Anulado" } as Record<string, string>)[value] ?? value; }
function fulfillmentLabel(value: string) { return ({ UNFULFILLED: "Pendiente de envío", PARTIALLY_FULFILLED: "Enviado parcialmente", FULFILLED: "Enviado", RESTOCKED: "Reintegrado" } as Record<string, string>)[value] ?? value; }
function mhdStatusClasses(exported: NonNullable<Order["exports"]>[number] | undefined) {
  if (!exported?.mhd_order_id) return exported?.status === "failed" ? "bg-red-50 text-red-800" : exported?.status === "unknown" ? "bg-amber-50 text-amber-800" : "bg-zinc-100 text-zinc-700";
  const status = (exported.mhd_status ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (status.includes("cancel")) return "bg-red-50 text-red-800";
  if (status.includes("pendiente") || status.includes("revision")) return "bg-amber-50 text-amber-800";
  if (status.includes("pagado")) return "bg-sky-50 text-sky-800";
  if (status.includes("enviado") || status.includes("entregado") || status.includes("completado")) return "bg-emerald-50 text-emerald-800";
  return "bg-zinc-100 text-zinc-700";
}
function money(value: string | null, currency: string | null) { if (value == null || !currency) return "—"; try { return new Intl.NumberFormat("es-ES", { style: "currency", currency }).format(Number(value)); } catch { return `${value} ${currency}`; } }
