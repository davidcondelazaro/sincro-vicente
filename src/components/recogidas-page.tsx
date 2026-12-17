"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AppSidebar } from "@/components/app-sidebar";
import { TiendaShell } from "@/components/tienda-shell";
import { useSesionViva } from "@/components/use-sesion-viva";
import type { Recogida } from "@/lib/recogidas";
import { ETIQUETA_ESTADO, pasaFiltro, type EstadoRecogida, type FiltroEstado } from "@/lib/recogidas-estado";

// utils › Recogidas (src/lib/recogidas.ts): pedidos de Shopify para recoger en tienda, con dos botones.
const ESTADO_CLASE: Record<EstadoRecogida, string> = {
  preparacion: "bg-zinc-100 text-zinc-700 ring-zinc-500/20",
  enviado: "bg-sky-50 text-sky-800 ring-sky-600/20",
  en_tienda: "bg-amber-50 text-amber-900 ring-amber-600/25",
  recogido: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
  cancelado: "bg-red-50 text-red-800 ring-red-600/20",
};
const CLAVE_TIENDA = "recogidas.tienda";
const POR_PAGINA = 10;
const FILTROS: { value: FiltroEstado; label: string }[] = [
  { value: "pendientes", label: "Pendientes de recoger" },
  { value: "preparacion", label: ETIQUETA_ESTADO.preparacion },
  { value: "enviado", label: ETIQUETA_ESTADO.enviado },
  { value: "en_tienda", label: ETIQUETA_ESTADO.en_tienda },
  { value: "recogido", label: "Recogidos" },
  { value: "todos", label: "Todos" },
];
const fecha = (iso: string | null) => (iso ? new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso)) : "—");
// Respuesta del servidor; si no es JSON (página de error, sesión caducada), un mensaje entendible en vez de «error json»
async function leer(response: Response): Promise<{ error?: string; [clave: string]: unknown }> {
  try { return await response.json(); } catch { return { error: response.redirected ? "La sesión ha caducado. Vuelve a entrar." : `El servidor no ha respondido bien (HTTP ${response.status}). Prueba de nuevo.` }; }
}
// Días esperando en la tienda, contados por fecha de Madrid
const diaMadrid = (fechaIso: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(fechaIso);
function diasDesde(iso: string) {
  const dias = Math.round((Date.parse(diaMadrid(new Date())) - Date.parse(diaMadrid(new Date(iso)))) / 86_400_000);
  return dias <= 0 ? "hoy" : dias === 1 ? "1 día" : `${dias} días`;
}
const sinAcentos = (texto: string) => texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function RecogidasPage({ modo, email }: { modo: "equipo" | "tienda"; email: string }) {
  const router = useRouter();
  useSesionViva("/recogidas");
  const [recogidas, setRecogidas] = useState<Recogida[] | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Resultado del último botón, en la ficha del pedido y en un aviso fijo abajo, para verlo esté donde esté la pantalla
  const [resultado, setResultado] = useState<{ id: string; ok: boolean; texto: string } | null>(null);
  const [tienda, setTienda] = useState("");
  const [buscar, setBuscar] = useState("");
  const [filtro, setFiltro] = useState<FiltroEstado>("pendientes");
  const [pagina, setPagina] = useState(0);
  const [enCurso, setEnCurso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true); setError(null);
    try {
      const response = await fetch("/api/recogidas", { cache: "no-store" });
      if (response.status === 401) { router.replace("/login?next=/recogidas"); return; }
      const body = await leer(response);
      if (!response.ok) throw new Error(body.error ?? "No se pudieron leer los pedidos.");
      setRecogidas(body.recogidas as Recogida[]);
      setTienda((actual) => actual || window.localStorage.getItem(CLAVE_TIENDA) || ""); // la última elegida
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudieron leer los pedidos.");
    } finally { setCargando(false); }
  }, [router]);

  useEffect(() => { const timer = window.setTimeout(() => void cargar(), 0); return () => window.clearTimeout(timer); }, [cargar]);

  function elegirTienda(valor: string) {
    setTienda(valor); setPagina(0);
    window.localStorage.setItem(CLAVE_TIENDA, valor);
  }

  async function accion(recogida: Recogida, tipo: "llegado" | "recogido") {
    const pregunta = tipo === "llegado"
      ? `¿Ha llegado ${recogida.pedido} a ${recogida.tienda ?? "la tienda"}?\n\nSe marcará «Listo para recoger» en Shopify y el cliente recibirá el aviso.`
      : `¿Ha recogido ${recogida.cliente.nombre ?? "el cliente"} el pedido ${recogida.pedido}?${recogida.estado !== "en_tienda" ? "\n\nAntes se marcará «Listo para recoger» y el cliente recibirá ese aviso." : ""}`;
    if (!window.confirm(pregunta)) return;
    setEnCurso(recogida.id); setError(null); setResultado(null);
    try {
      const response = await fetch("/api/recogidas/accion", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: recogida.id, accion: tipo }) });
      if (response.status === 401) { window.alert("La sesión ha caducado. Vuelve a entrar y repite la acción."); router.replace("/login?next=/recogidas"); return; }
      const body = await leer(response);
      if (!response.ok) throw new Error(body.error ?? "No se pudo guardar.");
      const pedido = String(body.pedido ?? recogida.pedido);
      setResultado({ id: recogida.id, ok: true, texto: body.yaEstaba ? `${pedido} ya estaba así en Shopify.` : tipo === "llegado" ? `${pedido}: listo para recoger. Se ha avisado al cliente.` : `${pedido}: recogido por el cliente.` });
      await cargar();
    } catch (caught) {
      setResultado({ id: recogida.id, ok: false, texto: `${recogida.pedido}: ${caught instanceof Error ? caught.message : "No se pudo guardar."}` });
    } finally { setEnCurso(null); }
  }

  const tiendas = useMemo(() => [...new Set((recogidas ?? []).map((item) => item.tienda).filter((item): item is string => Boolean(item)))].sort(), [recogidas]);
  const visibles = useMemo(() => {
    const texto = sinAcentos(buscar.trim());
    const digitos = buscar.replace(/\D/g, "");
    return (recogidas ?? []).filter((item) => (!tienda || item.tienda === tienda) && pasaFiltro(item.estado, filtro) && (!texto
      || sinAcentos([item.pedido, item.mhd, item.cliente.nombre, item.cliente.email].filter(Boolean).join(" ")).includes(texto)
      || (digitos.length >= 3 && (item.cliente.telefono ?? "").replace(/\D/g, "").includes(digitos))));
  }, [recogidas, tienda, filtro, buscar]);
  const paginas = Math.max(1, Math.ceil(visibles.length / POR_PAGINA));
  const actual = Math.min(pagina, paginas - 1);
  const enPagina = visibles.slice(actual * POR_PAGINA, (actual + 1) * POR_PAGINA);
  const irA = (numero: number) => { setPagina(numero); window.scrollTo({ top: 0 }); };

  const boton = (texto: string, onClick: () => void, principal: boolean, ocupado: boolean) => <button type="button" onClick={onClick} disabled={enCurso !== null}
    className={`h-10 cursor-pointer rounded-lg px-4 text-sm font-medium whitespace-nowrap disabled:cursor-default disabled:opacity-60 ${principal ? "bg-emerald-700 text-white hover:bg-emerald-800" : "border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100"}`}>{ocupado ? "Guardando…" : texto}</button>;

  const tarjeta = (item: Recogida) => <li key={item.id} className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-lg font-semibold text-zinc-950">{item.pedido}</p>
          {item.tienda && <span className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1 text-base font-semibold text-white">
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9.5 4.5 4h15L21 9.5M3 9.5h18M3 9.5V20h18V9.5M9 20v-6h6v6" /></svg>
            Recoger en {item.tienda}
          </span>}
        </div>
        <p className="mt-1 text-sm text-zinc-500">Pedido del {fecha(item.fecha)}</p>
      </div>
      <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${ESTADO_CLASE[item.estado]}`}>{ETIQUETA_ESTADO[item.estado]}{item.estado === "recogido" && item.recogidoAt ? ` el ${fecha(item.recogidoAt)}` : ""}{item.estado === "en_tienda" && item.listoAt ? ` desde el ${fecha(item.listoAt)} · ${diasDesde(item.listoAt)}` : ""}</span>
    </div>
    <div className="mt-4 grid gap-4 text-sm sm:grid-cols-3">
      <div><p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Cliente</p>
        <p className="mt-1 text-zinc-900">{item.cliente.nombre ?? "—"}</p>
        {item.cliente.telefono && <p><a href={`tel:${item.cliente.telefono.replace(/\s/g, "")}`} className="text-emerald-800 hover:underline">{item.cliente.telefono}</a></p>}
        {item.cliente.email && <p className="truncate"><a href={`mailto:${item.cliente.email}`} className="text-emerald-800 hover:underline">{item.cliente.email}</a></p>}
      </div>
      <div><p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Artículos</p>
        <ul className="mt-1 space-y-2 text-zinc-900">{item.articulos.map((articulo, indice) => {
          const contenido = <>
            {articulo.foto ? <img src={articulo.foto} alt="" loading="lazy" className="size-14 shrink-0 rounded-lg border border-zinc-200 bg-white object-contain p-1" /> : <span className="size-14 shrink-0 rounded-lg border border-zinc-200 bg-zinc-50" aria-hidden="true" />}
            <span><span className="font-semibold whitespace-nowrap">{articulo.cantidad} {articulo.cantidad === 1 ? "ud." : "uds."}</span> · {articulo.titulo}</span>
          </>;
          return <li key={indice}>{articulo.url
            ? <a href={articulo.url} target="_blank" rel="noopener noreferrer" title="Ver en la web" className="flex items-center gap-3 hover:text-emerald-800 hover:underline">{contenido}</a>
            : <div className="flex items-center gap-3">{contenido}</div>}</li>;
        })}</ul>
      </div>
      <div><p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">MHD</p>
        <p className="mt-1 text-zinc-900">{item.mhd ? `Pedido ${item.mhd}` : "Aún no enviado a MHD"}</p>
        {item.enviadoAt && <p className="text-zinc-700">Enviado el {fecha(item.enviadoAt)}</p>}
        {item.facturas.map((factura) => <p key={factura.url}><a href={factura.url} target="_blank" rel="noopener noreferrer" className="text-emerald-800 hover:underline">Factura {factura.nombre.replace(/\.pdf$/i, "")}</a></p>)}
        {item.seguimiento.map((envio) => <p key={envio.numero}>{envio.url ? <a href={envio.url} target="_blank" rel="noopener noreferrer" className="text-emerald-800 hover:underline">Seguimiento {envio.transportista ?? ""} {envio.numero}</a> : `Seguimiento ${envio.transportista ?? ""} ${envio.numero}`}</p>)}
      </div>
    </div>
    {item.estado !== "recogido" && <div className="mt-4 flex flex-wrap gap-2 border-t border-zinc-100 pt-4">
      {item.estado !== "en_tienda" && boton("Ha llegado a la tienda", () => void accion(item, "llegado"), false, false)}
      {boton("Recogido por el cliente", () => void accion(item, "recogido"), true, enCurso === item.id)}
    </div>}
    {resultado?.id === item.id && <p role={resultado.ok ? "status" : "alert"} className={`mt-3 rounded-lg border p-3 text-sm ${resultado.ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-800"}`}>{resultado.texto}</p>}
  </li>;

  const contenido = <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:py-10">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Recogidas en tienda</h1>
        <p className="mt-1 text-sm text-zinc-600">Pedidos de la web para recoger en tienda.</p>
      </div>
      <button type="button" onClick={() => void cargar()} disabled={cargando} className="h-9 cursor-pointer rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-50">{cargando ? "Cargando…" : "Actualizar"}</button>
    </div>

    <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:flex-row sm:items-end sm:p-5">
      <label className="flex flex-col gap-1 text-sm font-medium text-zinc-700 sm:w-64">Tienda
        <select value={tienda} onChange={(event) => elegirTienda(event.target.value)} className="h-11 rounded-lg border border-zinc-300 bg-white px-3 outline-none ring-emerald-600 focus:ring-2">
          <option value="">Todas</option>
          {[...new Set([...tiendas, ...(tienda ? [tienda] : [])])].map((nombre) => <option key={nombre} value={nombre}>{nombre}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium text-zinc-700 sm:w-56">Estado
        <select value={filtro} onChange={(event) => { setFiltro(event.target.value as FiltroEstado); setPagina(0); }} className="h-11 rounded-lg border border-zinc-300 bg-white px-3 outline-none ring-emerald-600 focus:ring-2">
          {FILTROS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium text-zinc-700">Buscar
        <input value={buscar} onChange={(event) => { setBuscar(event.target.value); setPagina(0); }} placeholder="Pedido, nombre, teléfono o email" autoComplete="off" spellCheck={false} className="h-11 rounded-lg border border-zinc-300 px-3 outline-none ring-emerald-600 focus:ring-2" />
      </label>
    </div>

    {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}

    {recogidas && <section className="mt-6" aria-live="polite">
      <p className="text-sm text-zinc-600">{visibles.length === 0 ? `No hay pedidos${filtro === "pendientes" ? " pendientes" : ""}${tienda ? ` en ${tienda}` : ""}.` : `${visibles.length} ${visibles.length === 1 ? "pedido" : "pedidos"}.`}</p>
      {enPagina.length > 0 && <ul className="mt-3 flex flex-col gap-3">{enPagina.map(tarjeta)}</ul>}
      {paginas > 1 && <nav className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-zinc-600" aria-label="Páginas">
        <span>{actual * POR_PAGINA + 1}–{Math.min((actual + 1) * POR_PAGINA, visibles.length)} de {visibles.length}</span>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => irA(actual - 1)} disabled={actual === 0} className="h-9 cursor-pointer rounded-lg border border-zinc-300 bg-white px-3 font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-40">Anterior</button>
          <span className="tabular-nums">Página {actual + 1} de {paginas}</span>
          <button type="button" onClick={() => irA(actual + 1)} disabled={actual >= paginas - 1} className="h-9 cursor-pointer rounded-lg border border-zinc-300 bg-white px-3 font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-40">Siguiente</button>
        </div>
      </nav>}
    </section>}
    {resultado && <div role={resultado.ok ? "status" : "alert"} className={`fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-xl items-start gap-3 rounded-xl border p-4 text-sm shadow-lg ${resultado.ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-800"}`}>
      <p className="flex-1">{resultado.texto}</p>
      <button type="button" onClick={() => setResultado(null)} className="cursor-pointer font-medium underline">Cerrar</button>
    </div>}
  </main>;

  if (modo === "equipo") return <div className="min-h-screen bg-zinc-50 lg:grid lg:grid-cols-[17.5rem_minmax(0,1fr)]"><AppSidebar active="storePickups" userEmail={email} /><div className="pt-16 lg:pt-0">{contenido}</div></div>;
  return <TiendaShell email={email} activa="/recogidas" titulo="Recogidas en tienda">{contenido}</TiendaShell>;
}
