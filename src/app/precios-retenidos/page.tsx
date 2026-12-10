"use client";

import { useCallback, useEffect, useState } from "react";
import { AppSidebar } from "@/components/app-sidebar";
import { createClient } from "@/lib/supabase/client";

// Precios retenidos por el freno de margen (2026-12-10; docs/SINCRONIZACIONES_MHD.md › Freno de margen).
type Product = { product_id: string; title: string; status: string; handle: string } | null;
type Mhd = { pvp: number | null; cost: number | null; iva: number; margin: number | null } | null;
type Hold = { codigo: string; drafted: boolean; drafted_at: string | null; withheld_price: number | null; withheld_cost: number | null; anomaly: string | null; shop_price: number | null; shop_cost: number | null; margin_pct: number | null; new_margin_pct: number | null; since: string; product: Product; mhd: Mhd };
type Approval = { codigo: string; price: number; cost: number | null; approved_by: string | null; approved_at: string; product: Product; mhd: Mhd };
const when = (iso: string) => new Date(iso).toLocaleString("es-ES", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" });
const euros = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${Number(value).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const pct = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${Number(value).toLocaleString("es-ES", { maximumFractionDigits: 2 })} %`;
const adminLink = (product: Product) => product ? `https://admin.shopify.com/store/electronica-vicente/products/${product.product_id.split("/").pop()}` : null;

function reasons(hold: Hold) {
  return [
    hold.drafted ? { text: "En borrador por el freno", tone: "bg-red-50 text-red-800 border-red-200" } : null,
    hold.withheld_price !== null ? { text: `Precio de MHD ${euros(hold.withheld_price)} sin publicar`, tone: "bg-amber-50 text-amber-800 border-amber-200" } : null,
    hold.anomaly === "sin-coste" ? { text: "MHD no manda triple neto", tone: "bg-zinc-100 text-zinc-700 border-zinc-200" } : null,
    hold.anomaly === "sin-pvp" ? { text: "MHD no manda PVP", tone: "bg-zinc-100 text-zinc-700 border-zinc-200" } : null,
  ].filter(Boolean) as { text: string; tone: string }[];
}

export default function MarginHoldsPage() {
  const [email, setEmail] = useState<string | null>(null);
  const [data, setData] = useState<{ minPct: number; holds: Hold[]; approvals: Approval[] } | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/precios-retenidos", { cache: "no-store" });
      const body = await response.json(); if (!response.ok) throw new Error(body.error ?? "No se pudo leer la lista.");
      setData(body);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Error inesperado."); }
  }, []);
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    createClient().auth.getUser().then(({ data: user }) => setEmail(user.user?.email ?? null));
    return () => window.clearTimeout(first);
  }, [load]);

  async function send(method: "POST" | "DELETE", codigo: string, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const response = await fetch("/api/precios-retenidos", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codigo }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error ?? "No se pudo guardar.");
      setNotice(done); await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Error inesperado."); } finally { setBusy(false); }
  }

  function approve(hold: Hold) {
    const price = hold.mhd?.pvp ?? null, cost = hold.mhd?.cost ?? null;
    if (price === null) { setError("MHD no trae precio para este producto: no hay nada que publicar."); return; }
    if (!window.confirm(`¿Publicar ${hold.codigo} igualmente a ${euros(price)} con coste ${euros(cost)} (margen ${pct(hold.mhd?.margin)})?\n\nLa vuelta siguiente (como mucho 30 minutos) publica ese precio y, si está en borrador por el freno, lo activa. Vale solo para ese precio y ese coste: si MHD cambia cualquiera de los dos, el freno vuelve a mirarlo.`)) return;
    void send("POST", hold.codigo, `${hold.codigo}: aprobado. Se publica en la vuelta siguiente.`);
  }

  const holds = data?.holds ?? [];
  return <div className="min-h-screen bg-zinc-50 lg:grid lg:grid-cols-[17.5rem_minmax(0,1fr)]"><AppSidebar active="marginHolds" userEmail={email} />
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pb-24 pt-28 sm:px-10 lg:mx-0 lg:py-16">
      <header><h1 className="text-4xl font-semibold tracking-tight text-zinc-950">Precios retenidos</h1>
        <p className="mt-3 max-w-3xl text-zinc-600">Freno de margen: no vendemos por debajo de coste. El margen es el precio sin IVA menos el coste (el triple neto de MHD), sobre el precio sin IVA; el mínimo es {data ? pct(data.minPct) : "—"}. Un precio nuevo de MHD sin margen no se publica (se queda el que había). Un producto activo cuyo precio no cubre el coste pasa a borrador y vuelve solo a activo cuando MHD lo manda con margen. Lo que llega con el PVP o el triple neto a 0 se queda como estaba. Todo avisa por correo.</p></header>
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{error}</p>}
      {notice && <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-800">{notice}</p>}
      <section className="rounded-2xl border border-zinc-200 bg-white shadow-sm">
        <h2 className="border-b border-zinc-100 px-5 py-4 text-lg font-semibold text-zinc-900">Retenidos ahora {data ? <span className="font-normal text-zinc-500">· {holds.length}</span> : null}</h2>
        {!data ? <p className="p-5 text-sm text-zinc-500">Cargando…</p> : !holds.length ? <p className="p-5 text-sm text-zinc-600">No hay nada retenido.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[56rem] text-sm">
          <thead><tr className="border-b border-zinc-100 text-left text-xs uppercase tracking-wide text-zinc-500"><th className="px-5 py-3">Producto</th><th className="px-3 py-3">Qué pasa</th><th className="px-3 py-3 text-right">Publicado</th><th className="px-3 py-3 text-right">MHD ahora</th><th className="px-3 py-3 text-right">Coste</th><th className="px-3 py-3 text-right">Margen MHD</th><th className="px-5 py-3"></th></tr></thead>
          <tbody className="divide-y divide-zinc-100">{holds.map((hold) => {
            const link = adminLink(hold.product);
            return <tr key={hold.codigo} className="align-top">
              <td className="px-5 py-3"><p className="font-medium text-zinc-900">{hold.product?.title ?? hold.codigo}</p><p className="text-xs text-zinc-500">{hold.codigo} · desde {when(hold.since)}{link ? <> · <a href={link} target="_blank" rel="noreferrer" className="font-medium text-emerald-700 hover:underline">Shopify ↗</a></> : null}</p></td>
              <td className="px-3 py-3"><div className="flex flex-wrap gap-1">{reasons(hold).map((item) => <span key={item.text} className={`rounded-full border px-2 py-0.5 text-xs ${item.tone}`}>{item.text}</span>)}</div></td>
              <td className="px-3 py-3 text-right tabular-nums">{euros(hold.shop_price)}<p className="text-xs text-zinc-500">margen {pct(hold.margin_pct)}</p></td>
              <td className="px-3 py-3 text-right tabular-nums">{euros(hold.mhd?.pvp)}</td>
              <td className="px-3 py-3 text-right tabular-nums">{euros(hold.mhd?.cost)}</td>
              <td className={`px-3 py-3 text-right font-medium tabular-nums ${hold.mhd?.margin !== null && hold.mhd?.margin !== undefined && hold.mhd.margin < (data?.minPct ?? 1) ? "text-red-700" : "text-zinc-900"}`}>{pct(hold.mhd?.margin)}</td>
              <td className="px-5 py-3 text-right"><button type="button" disabled={busy || hold.anomaly === "sin-pvp"} onClick={() => approve(hold)} className="h-9 whitespace-nowrap rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 disabled:opacity-50">Publicar igualmente</button></td>
            </tr>;
          })}</tbody></table></div>}
      </section>
      {data && data.approvals.length > 0 && <section className="rounded-2xl border border-zinc-200 bg-white shadow-sm">
        <h2 className="border-b border-zinc-100 px-5 py-4 text-lg font-semibold text-zinc-900">Publicados igualmente <span className="font-normal text-zinc-500">· {data.approvals.length}</span></h2>
        <ul className="divide-y divide-zinc-100">{data.approvals.map((approval) => {
          const current = approval.mhd && approval.mhd.pvp === Number(approval.price) && (approval.mhd.cost ?? null) === (approval.cost === null ? null : Number(approval.cost));
          return <li key={approval.codigo} className="flex flex-col gap-2 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0"><p className="font-medium text-zinc-900">{approval.product?.title ?? approval.codigo} <span className="font-normal text-zinc-500">· {approval.codigo}</span></p>
              <p className="mt-1 text-xs text-zinc-500">Aprobado {euros(approval.price)} con coste {euros(approval.cost)} por {approval.approved_by ?? "—"} el {when(approval.approved_at)}{current ? "" : " · MHD ya trae otro precio o coste: la aprobación ya no vale"}</p></div>
            <button type="button" disabled={busy} onClick={() => { if (window.confirm(`¿Quitar la aprobación de ${approval.codigo}? Si sigue sin margen, la vuelta siguiente lo vuelve a frenar.`)) void send("DELETE", approval.codigo, `${approval.codigo}: aprobación quitada.`); }} className="h-9 shrink-0 rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 disabled:opacity-50">Quitar aprobación</button>
          </li>;
        })}</ul>
      </section>}
    </main></div>;
}
