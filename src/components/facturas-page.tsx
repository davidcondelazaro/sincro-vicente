"use client";

import Image from "next/image";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { AppSidebar } from "@/components/app-sidebar";
import type { Campo, Factura } from "@/lib/facturas";

// Anticipos de tienda (VFP…) y sus abonos (VBP…): mismo criterio que esAnticipo de src/lib/facturas.ts.
const esAnticipo = (numero: string) => /^V[FB]P/i.test(numero);

// utils › Facturas (src/lib/facturas.ts): buscar facturas de Navision y descargar su PDF.
const CAMPOS: { value: Campo; label: string; placeholder: string; inputMode?: "numeric" | "tel" }[] = [
  { value: "pedido", label: "Número de pedido", placeholder: "4-5108084, 5108084 o 2026Y1/0003640" },
  { value: "factura", label: "Número de factura", placeholder: "FW26V002955" },
  { value: "dni", label: "DNI / NIF", placeholder: "12345678Z" },
  { value: "nombre", label: "Nombre", placeholder: "Nombre y apellidos, al menos 3 letras" },
  { value: "telefono", label: "Teléfono", placeholder: "600 123 456", inputMode: "tel" },
];

const POR_PAGINA = 20;
const euros = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" });
const importe = (value: Factura["importe_total"]) => (value === null || value === "" || Number.isNaN(Number(value)) ? "—" : euros.format(Number(value)));
const fecha = (value: string | null) => { const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})/); return match ? `${match[3]}/${match[2]}/${match[1]}` : "—"; };
const pedido = (factura: Factura) => factura.num_pedido || factura.ref_cliente || "—";
const TIPO_CLASE: Record<string, string> = {
  factura: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
  abono: "bg-red-50 text-red-800 ring-red-600/20",
  anticipo: "bg-amber-50 text-amber-800 ring-amber-600/25",
  "abono de anticipo": "bg-amber-50 text-amber-800 ring-amber-600/25",
};

export function FacturasPage({ modo, email }: { modo: "equipo" | "tienda"; email: string }) {
  const router = useRouter();
  const [campo, setCampo] = useState<Campo>("pedido");
  const [valor, setValor] = useState("");
  const [anticipos, setAnticipos] = useState(false);
  const [pagina, setPagina] = useState(0);
  const [ultima, setUltima] = useState<{ campo: Campo; valor: string } | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ facturas: Factura[]; hayMas: boolean; buscado: string } | null>(null);
  // Facturas que se están descargando: solo se desactiva el botón pulsado; los demás siguen disponibles.
  const [descargando, setDescargando] = useState<string[]>([]);
  const [errorPdf, setErrorPdf] = useState<{ factura: string; error: string } | null>(null);
  const actual = CAMPOS.find((item) => item.value === campo)!;

  function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valor.trim()) void ejecutar(campo, valor, anticipos);
  }

  // Al marcar o desmarcar «Mostrar anticipos» se repite la última búsqueda.
  function cambiarAnticipos(value: boolean) {
    setAnticipos(value);
    if (ultima) void ejecutar(ultima.campo, ultima.valor, value);
  }

  async function ejecutar(campo: Campo, valor: string, anticipos: boolean) {
    const etiqueta = CAMPOS.find((item) => item.value === campo)!.label.toLowerCase();
    setBuscando(true); setError(null); setErrorPdf(null);
    try {
      const response = await fetch("/api/facturas/buscar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ campo, valor, anticipos }) });
      if (response.status === 401) { router.replace("/login?next=/facturas"); return; }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "No se pudo buscar.");
      setResultado({ facturas: body.facturas, hayMas: body.hayMas, buscado: `${etiqueta} «${valor.trim()}»` });
      setUltima({ campo, valor });
      setPagina(0);
    } catch (caught) {
      setResultado(null); setUltima(null);
      setError(caught instanceof Error ? caught.message : "No se pudo buscar.");
    } finally { setBuscando(false); }
  }

  async function descargar(factura: string) {
    setDescargando((lista) => [...lista, factura]); setErrorPdf(null);
    try {
      const response = await fetch(`/api/facturas/pdf?factura=${encodeURIComponent(factura)}`, { cache: "no-store" });
      if (response.status === 401) { router.replace("/login?next=/facturas"); return; }
      if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error ?? "No se pudo descargar el PDF."); }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = `${factura}.pdf`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (caught) {
      setErrorPdf({ factura, error: caught instanceof Error ? caught.message : "No se pudo descargar el PDF." });
    } finally { setDescargando((lista) => lista.filter((item) => item !== factura)); }
  }

  const boton = (factura: Factura) => esAnticipo(factura.num_factura) ? <span className="text-sm whitespace-nowrap text-zinc-400">Sin PDF</span> : <button type="button" onClick={() => void descargar(factura.num_factura)} disabled={descargando.includes(factura.num_factura)}
    className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-sm font-medium whitespace-nowrap text-white hover:bg-emerald-800 disabled:cursor-default disabled:opacity-60">
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12m0 0-4-4m4 4 4-4M5 21h14" /></svg>
    {descargando.includes(factura.num_factura) ? "Descargando…" : "Descargar PDF"}
  </button>;
  // Resultados de 20 en 20 (David, 2026-12-02): se pagina en pantalla sobre lo ya cargado (como mucho 200).
  const paginas = resultado ? Math.max(1, Math.ceil(resultado.facturas.length / POR_PAGINA)) : 1;
  const visibles = resultado ? resultado.facturas.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA) : [];
  const etiqueta = (tipo: string) => <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${TIPO_CLASE[tipo] ?? "bg-zinc-100 text-zinc-700 ring-zinc-500/20"}`}>{tipo}</span>;

  const contenido = <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:py-10">
    <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Facturas de Navision</h1>
    <p className="mt-1 text-sm text-zinc-600">Busca facturas de clientes y descarga su PDF.</p>

    <form onSubmit={buscar} className="mt-6 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:p-5"><div className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <label className="flex flex-col gap-1 text-sm font-medium text-zinc-700 sm:w-56">Buscar por
        <select value={campo} onChange={(event) => { setCampo(event.target.value as Campo); setError(null); }} className="h-11 rounded-lg border border-zinc-300 bg-white px-3 outline-none ring-emerald-600 focus:ring-2">
          {CAMPOS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium text-zinc-700">{actual.label}
        <input value={valor} onChange={(event) => setValor(event.target.value)} placeholder={actual.placeholder} inputMode={actual.inputMode} maxLength={80} autoFocus autoComplete="off" spellCheck={false}
          className="h-11 rounded-lg border border-zinc-300 px-3 outline-none ring-emerald-600 focus:ring-2" />
      </label>
      <button disabled={buscando || !valor.trim()} className="h-11 cursor-pointer rounded-lg bg-zinc-900 px-5 font-medium text-white hover:bg-zinc-800 disabled:cursor-default disabled:opacity-50">{buscando ? "Buscando…" : "Buscar"}</button>
    </div>
      <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-sm text-zinc-700"><input type="checkbox" checked={anticipos} disabled={buscando} onChange={(event) => cambiarAnticipos(event.target.checked)} className="h-4 w-4 cursor-pointer accent-emerald-700" />Mostrar anticipos (los PDF no están disponibles)</label>
    </form>

    {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {errorPdf && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{errorPdf.factura}: {errorPdf.error}</p>}

    {resultado && <section className="mt-6" aria-live="polite">
      <p className="text-sm text-zinc-600">{resultado.facturas.length === 0 ? `No hay facturas con ${resultado.buscado}.` : `${resultado.facturas.length} ${resultado.facturas.length === 1 ? "documento" : "documentos"} con ${resultado.buscado}.`}</p>
      {resultado.hayMas && <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Hay más resultados de los que se muestran. Afina la búsqueda (por ejemplo, nombre y apellidos completos, o el DNI).</p>}
      {resultado.facturas.length > 0 && <>
        <div className="mt-3 hidden overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm md:block">
          <table className="w-full text-left text-sm">
            <thead className="bg-zinc-50 text-xs tracking-wide text-zinc-500 uppercase"><tr>
              <th className="px-4 py-3 font-medium">Fecha</th><th className="px-4 py-3 font-medium">Documento</th><th className="px-4 py-3 font-medium">Cliente</th>
              <th className="px-4 py-3 font-medium">Pedido</th><th className="px-4 py-3 text-right font-medium">Importe</th><th className="px-4 py-3"><span className="sr-only">PDF</span></th>
            </tr></thead>
            <tbody className="divide-y divide-zinc-100">{visibles.map((factura) => <tr key={factura.num_factura} className="align-top">
              <td className="px-4 py-3 whitespace-nowrap text-zinc-700">{fecha(factura.fecha)}</td>
              <td className="px-4 py-3"><p className="font-medium whitespace-nowrap text-zinc-900">{factura.num_factura}</p><div className="mt-1">{etiqueta(factura.tipo)}</div></td>
              <td className="px-4 py-3"><p className="text-zinc-900">{factura.nombre || "—"}</p><p className="text-xs text-zinc-500">{[factura.dni, factura.telefono].filter(Boolean).join(" · ") || "—"}</p></td>
              <td className="px-4 py-3 whitespace-nowrap text-zinc-700">{pedido(factura)}</td>
              <td className="px-4 py-3 text-right whitespace-nowrap tabular-nums text-zinc-900">{importe(factura.importe_total)}</td>
              <td className="px-4 py-3 text-right">{boton(factura)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <ul className="mt-3 flex flex-col gap-3 md:hidden">{visibles.map((factura) => <li key={factura.num_factura} className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
          <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-medium text-zinc-900">{factura.num_factura}</p><p className="text-sm text-zinc-500">{fecha(factura.fecha)} · Pedido {pedido(factura)}</p></div><p className="font-medium whitespace-nowrap tabular-nums text-zinc-900">{importe(factura.importe_total)}</p></div>
          <div className="mt-2">{etiqueta(factura.tipo)}</div>
          <p className="mt-2 text-sm text-zinc-800">{factura.nombre || "—"}</p><p className="text-xs text-zinc-500">{[factura.dni, factura.telefono].filter(Boolean).join(" · ") || "—"}</p>
          <div className="mt-3">{boton(factura)}</div>
        </li>)}</ul>
        {paginas > 1 && <nav className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-zinc-600" aria-label="Páginas de resultados">
          <span>{pagina * POR_PAGINA + 1}–{Math.min((pagina + 1) * POR_PAGINA, resultado.facturas.length)} de {resultado.facturas.length}</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => { setPagina((p) => Math.max(0, p - 1)); window.scrollTo({ top: 0 }); }} disabled={pagina === 0} className="h-9 cursor-pointer rounded-lg border border-zinc-300 bg-white px-3 font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-40">Anterior</button>
            <span className="tabular-nums">Página {pagina + 1} de {paginas}</span>
            <button type="button" onClick={() => { setPagina((p) => Math.min(paginas - 1, p + 1)); window.scrollTo({ top: 0 }); }} disabled={pagina >= paginas - 1} className="h-9 cursor-pointer rounded-lg border border-zinc-300 bg-white px-3 font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-default disabled:opacity-40">Siguiente</button>
          </div>
        </nav>}
      </>}
    </section>}
  </main>;

  if (modo === "equipo") return <div className="min-h-screen bg-zinc-50 lg:grid lg:grid-cols-[17.5rem_minmax(0,1fr)]"><AppSidebar active="storeInvoices" userEmail={email} /><div className="pt-16 lg:pt-0">{contenido}</div></div>;

  return <div className="min-h-screen bg-zinc-50"><title>Facturas de Navision · Electrónica Vicente</title>
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Image src="/electronica-vicente.svg" alt="Electrónica Vicente" width={2124} height={462} priority className="h-auto w-36 sm:w-44" />
        <div className="flex min-w-0 items-center gap-3"><span className="hidden truncate text-sm text-zinc-500 sm:inline">{email}</span>
          <form action="/auth/logout" method="post"><button type="submit" className="h-9 cursor-pointer rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 hover:bg-zinc-100">Cerrar sesión</button></form>
        </div>
      </div>
    </header>
    {contenido}
  </div>;
}
