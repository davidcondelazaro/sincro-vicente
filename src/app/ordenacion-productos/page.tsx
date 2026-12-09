"use client";

import { useCallback, useEffect, useState } from "react";
import { AppSidebar } from "@/components/app-sidebar";

// Ordenación de productos en las colecciones (src/lib/collection-order, docs/ORDENACION_COLECCIONES.md).
type Run = {
  id: string; origin: "programada" | "manual" | "prueba"; status: "queued" | "running" | "done" | "failed" | "stopped"; phase: "productos" | "colecciones" | "ordenar";
  only_handles: string[] | null; products_read: number; collection_index: number; collections_total: number; collections_checked: number; collections_changed: number;
  collections_skipped: number; products_moved: number; errors: { collection: string; error: string }[]; created_by: string | null; created_at: string; started_at: string | null; finished_at: string | null; last_activity_at: string | null;
};

const STATUS: Record<Run["status"], string> = { queued: "En cola", running: "En marcha", done: "Terminada", failed: "Con error", stopped: "Detenida" };
const ORIGIN: Record<Run["origin"], string> = { programada: "De la noche", manual: "Lanzada a mano", prueba: "Prueba" };
const PHASE: Record<Run["phase"], string> = { productos: "Leyendo productos", colecciones: "Leyendo colecciones", ordenar: "Ordenando colecciones" };

export default function ProductOrderingPage() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [nightly, setNightly] = useState(false);
  const [handles, setHandles] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/ordenacion", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "No se pudo cargar el historial.");
    setRuns(data.runs); setNightly(data.nightly);
  }, []);
  const active = runs.find((run) => run.status === "queued" || run.status === "running") ?? null;
  const activeId = active?.id ?? null;
  // Primera carga en el siguiente ciclo (no dentro del efecto) y, con una pasada en marcha, cada 5 s.
  useEffect(() => { const first = window.setTimeout(() => load().catch((reason) => setError(String(reason.message ?? reason))), 0); return () => window.clearTimeout(first); }, [load]);
  useEffect(() => { if (!activeId) return; const timer = window.setInterval(() => load().catch(() => undefined), 5000); return () => window.clearInterval(timer); }, [load, activeId]);

  async function start(onlyHandles: string) {
    setBusy(true); setError(null);
    try { const response = await fetch("/api/ordenacion", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handles: onlyHandles }) }); const data = await response.json(); if (!response.ok) throw new Error(data.reason ?? data.error ?? "No se pudo lanzar."); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(false); }
  }
  async function stop(id: string) {
    setBusy(true);
    try { await fetch("/api/ordenacion", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }); await load(); } finally { setBusy(false); }
  }

  return <div className="min-h-screen bg-zinc-50 lg:grid lg:grid-cols-[17.5rem_minmax(0,1fr)]"><AppSidebar active="priorities" userEmail={null} /><main className="mx-auto flex w-full max-w-5xl flex-col gap-7 px-6 pb-24 pt-28 sm:px-10 lg:mx-0 lg:py-16">
    <header><h1 className="text-4xl font-semibold tracking-tight text-zinc-950">Ordenación de productos</h1><p className="mt-3 max-w-3xl text-zinc-600">Ordena los productos de cada colección de Shopify, de arriba abajo: <b>SuperOferta</b>, <b>Oferta</b>, <b>proveedor Jofer</b>, todo lo demás y, al final, los <b>agotados que no se pueden comprar</b>. Dentro de cada grupo se mantiene el orden que ya tienen y solo se mueve lo que cambia de grupo.</p><p className="mt-2 text-sm text-zinc-500">No se ordenan «Novedades» (va por fecha), las colecciones internas ni las vacías. Pasada de cada noche a las 4:00: <b>{nightly ? "encendida" : "apagada"}</b>.</p></header>
    <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"><h2 className="text-xl font-semibold">Lanzar una pasada</h2>
      <div className="mt-4 flex flex-wrap gap-3"><button disabled={busy || Boolean(active)} onClick={() => start("")} className="h-11 rounded-lg bg-emerald-700 px-5 font-medium text-white hover:bg-emerald-800 disabled:opacity-60">Ordenar todas las colecciones</button></div>
      <label className="mt-5 block text-sm font-medium text-zinc-700">Solo algunas colecciones (prueba)<span className="font-normal text-zinc-500"> · su dirección (handle), separadas por comas</span><input value={handles} onChange={(event) => setHandles(event.target.value)} className="mt-1 block h-11 w-full rounded-lg border border-zinc-300 px-3" placeholder="estufas, arroceras" disabled={busy || Boolean(active)} /></label>
      <button disabled={busy || Boolean(active) || !handles.trim()} onClick={() => start(handles)} className="mt-3 h-10 rounded-lg border border-zinc-300 px-4 font-medium disabled:opacity-60">Ordenar solo estas</button>
      <p className="mt-3 text-sm text-zinc-500">Cada pasada empieza leyendo todos los productos (unos minutos) y después recorre las colecciones de pequeñas a grandes.</p>
      {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{error}</p>}</section>
    {active && <section className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-semibold">Pasada en marcha</h2><p className="mt-1 text-sm text-zinc-600">{ORIGIN[active.origin]} · {PHASE[active.phase]}{active.phase === "productos" ? ` · ${active.products_read} leídos` : ""}</p></div><button disabled={busy} onClick={() => stop(active.id)} className="rounded-lg border border-red-300 px-4 py-2 font-medium text-red-800">Detener</button></div>
      {active.phase === "ordenar" && <Progress run={active} />}<Counters run={active} /></section>}
    <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"><h2 className="text-xl font-semibold">Pasadas</h2><ul className="mt-4 divide-y divide-zinc-100 rounded-xl border border-zinc-200">{runs.length ? runs.map((run) => <li key={run.id} className="p-4 text-sm"><div className="flex flex-wrap items-center gap-x-4 gap-y-1"><span className="font-semibold">{ORIGIN[run.origin]}</span><span className="text-zinc-600">{formatDate(run.created_at)}</span><span className="text-zinc-600">Duración: {duration(run)}</span><span>{run.collections_changed} reordenadas · {run.collections_checked} revisadas · {run.products_moved} productos movidos</span><span className="ml-auto">{STATUS[run.status]}</span></div>{run.only_handles && <p className="mt-1 text-zinc-500">Solo: {run.only_handles.join(", ")}</p>}{run.errors.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-red-700">{run.errors.length} con errores</summary><ul className="mt-1 list-disc pl-5 text-zinc-600">{run.errors.slice(0, 30).map((item, index) => <li key={index}>{item.collection}: {item.error}</li>)}</ul></details>}</li>) : <li className="p-4 text-sm text-zinc-500">Todavía no hay pasadas.</li>}</ul></section>
  </main></div>;
}

function Progress({ run }: { run: Run }) {
  const progress = run.collections_total ? Math.round((run.collection_index / run.collections_total) * 100) : 0;
  return <div><div className="mb-2 flex justify-between text-sm font-medium"><span>{run.collection_index} de {run.collections_total} colecciones</span><span>{progress}%</span></div><div className="h-3 overflow-hidden rounded-full bg-zinc-100"><div className="h-full bg-emerald-600 transition-all" style={{ width: `${progress}%` }} /></div></div>;
}
function Counters({ run }: { run: Run }) {
  const items: [string, number][] = [["Reordenadas", run.collections_changed], ["Revisadas", run.collections_checked], ["Saltadas", run.collections_skipped], ["Productos movidos", run.products_moved], ["Errores", run.errors.length]];
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">{items.map(([label, value]) => <div key={label} className="rounded-xl border border-zinc-200 p-3"><p className="text-xs text-zinc-500">{label}</p><p className="mt-1 text-xl font-semibold">{value}</p></div>)}</div>;
}
function formatDate(value: string) { return new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" }).format(new Date(value)); }
function duration(run: Run) {
  if (!run.started_at) return "sin empezar";
  const ms = Math.max(0, (run.finished_at ? new Date(run.finished_at).getTime() : Date.now()) - new Date(run.started_at).getTime());
  const minutes = Math.round(ms / 60000); return minutes < 1 ? `${Math.round(ms / 1000)} s` : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
