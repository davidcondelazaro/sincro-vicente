"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

type Section = "warrantyContracts" | "storeInvoices" | "storePickups" | "home" | "customer" | "customers" | "prestashopOrders" | "catalog" | "priorities" | "icecat" | "supabase" | "mhdImport" | "mhdCatalog" | "prices" | "stock" | "orders" | "productImporter" | "chatbotStats" | "chatbotConversations" | "chatbotImprovements" | "chatbotSupport" | "chatbotErrors" | "chatbotSyncs" | "chatbotDiscounts" | "chatbotSettings" | "chatbotPrivacy" | "stockAlerts" | "priceAlerts" | "quotes" | "redirects" | "productLocks" | "familyRules" | "storeSettings" | "dailyReport" | "googleMerchant" | "marginHolds";
type IconName = "home" | "database" | "users" | "catalog" | "price" | "stock" | "sort" | "icecat" | "orders" | "bell" | "tag" | "shield" | "quote" | "spark" | "ticket" | "chart" | "chat" | "support" | "alert" | "sync" | "settings" | "export" | "lock" | "package" | "bag";

type NavEntry = { section: Section; href: string; label: string; icon: IconName };
// Apartados del menú (orden revisado con David el 2026-10-29: primero lo que más se usa): cada uno se pliega y
// despliega; el del apartado activo siempre se abre. Pladisel, la sincronización antigua, va al final y plegado.
const navigation: { label: string | null; entries: NavEntry[] }[] = [
  { label: null, entries: [{ section: "home", href: "/", label: "Inicio", icon: "home" }] },
  { label: "Integración MHD", entries: [
    { section: "dailyReport", href: "/resumen", label: "Resumen", icon: "chart" },
    { section: "mhdImport", href: "/importar-datos-mhd", label: "Sincronización con MHD", icon: "sync" },
    { section: "orders", href: "/pedidos-mhd", label: "Pedidos MHD", icon: "orders" },
    { section: "productImporter", href: "/importador-productos", label: "Importador de productos", icon: "bag" },
    { section: "familyRules", href: "/reglas-por-familia", label: "Reglas por familia", icon: "sort" },
    { section: "productLocks", href: "/productos-bloqueados", label: "Productos bloqueados", icon: "lock" },
    { section: "marginHolds", href: "/precios-retenidos", label: "Precios retenidos", icon: "price" },
    { section: "redirects", href: "/tienda/redirecciones", label: "Redirecciones", icon: "export" },
    { section: "googleMerchant", href: "/google-merchant", label: "Google Merchant", icon: "tag" },
    { section: "priorities", href: "/ordenacion-productos", label: "Ordenación de productos", icon: "sort" },
    // Los contratos se ven y se gestionan en el helpdesk (Contratos Garantía3, ficha y ticket); aquí queda lo técnico:
    // la conexión, los ajustes y la vuelta (helpdesk › docs/integracion-elvi.md § 3.8). La página sigue enseñando los contratos.
    { section: "warrantyContracts", href: "/tienda/contratos-garantia3", label: "Garantía3: conexión y ajustes", icon: "shield" },
    { section: "mhdCatalog", href: "/importacion-catalogo-mhd", label: "Consultar catálogo MHD", icon: "catalog" },
    { section: "storeSettings", href: "/configuracion", label: "Configuración", icon: "settings" },
  ] },
  // Avisos de stock y de precio: se administran desde el helpdesk (Avisos y la ficha del cliente) y no salen en el
  // menú (David, 2026-11-12); sus páginas siguen abriéndose por URL.
  // Presupuestos (Tienda) y Soporte (Chatbot IA) tampoco: las peticiones de Elvi ya entran como tickets del helpdesk
  // (David, 2026-11-13); sus páginas siguen abriéndose por URL para consultar las antiguas.
  // Lo del chatbot que ya se administra desde el helpdesk (Estadísticas, Conversaciones, Mejoras, Errores, Cupones,
  // Configuración y Datos de clientes) no sale en el menú (David, 2026-11-12); sus páginas siguen abriéndose por URL.
  { label: "Chatbot IA", entries: [
    { section: "chatbotSyncs", href: "/chatbot/sincronizaciones", label: "Sincronizaciones", icon: "sync" },
  ] },
  // Facturas de Navision por pedido, factura, DNI, nombre o teléfono (2026-12-02) y pedidos para recoger en tienda
  // (2026-12-16). La cuenta de tiendas solo ve estas dos pantallas, sin este menú (src/lib/acceso-tienda.ts).
  { label: "Tiendas", entries: [
    { section: "storeInvoices", href: "/facturas", label: "Facturas de Navision", icon: "orders" },
    { section: "storePickups", href: "/recogidas", label: "Recogidas en tienda", icon: "bag" },
  ] },
  { label: "Pladisel (antiguo)", entries: [
    { section: "supabase", href: "/importar-datos-sql-server", label: "Importar de SQL Server", icon: "database" },
    { section: "customers", href: "/importacion-clientes", label: "Importación de clientes", icon: "users" },
    { section: "prestashopOrders", href: "/importacion-pedidos", label: "Importación de pedidos", icon: "orders" },
    { section: "catalog", href: "/importacion-catalogo", label: "Importación catálogo", icon: "catalog" },
    { section: "prices", href: "/importacion-precios", label: "Importación de precios", icon: "price" },
    { section: "stock", href: "/importacion-stock", label: "Importación de stock", icon: "stock" },
    { section: "icecat", href: "/importacion-icecat", label: "Importación Icecat", icon: "icecat" },
  ] },
];

// Apartados plegados, recordados en este navegador. Mientras no se toque nada, Pladisel va plegado (2026-10-29); sin
// almacenamiento, todo abierto. La clave es nueva para que el plegado por defecto llegue también a quien ya tenía menú.
const COLLAPSED_KEY = "menu-apartados-plegados-v2";
const DEFAULT_COLLAPSED = JSON.stringify(["Pladisel (antiguo)"]);
function readCollapsed() { try { return localStorage.getItem(COLLAPSED_KEY) ?? DEFAULT_COLLAPSED; } catch { return "[]"; } }
function saveCollapsed(labels: string[]) { try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(labels)); } catch { /* sin almacenamiento */ } window.dispatchEvent(new Event(COLLAPSED_KEY)); }
function subscribeCollapsed(callback: () => void) { window.addEventListener(COLLAPSED_KEY, callback); return () => window.removeEventListener(COLLAPSED_KEY, callback); }

export function AppSidebar({ active, userEmail }: { active: Section; userEmail: string | null }) {
  const [open, setOpen] = useState(false);
  const itemClass = (section: Section) => `group flex min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-sm ${active === section ? "bg-emerald-50 font-semibold text-emerald-900" : "text-zinc-600 hover:bg-zinc-100"}`;
  const close = () => setOpen(false);
  const collapsed = JSON.parse(useSyncExternalStore(subscribeCollapsed, readCollapsed, () => "[]")) as string[];
  const toggle = (label: string) => saveCollapsed(collapsed.includes(label) ? collapsed.filter((item) => item !== label) : [...collapsed, label]);

  // En móvil y tableta (<1024 px) el menú es un panel que entra desde la izquierda, como en el helpdesk: se abre con ☰
  // y se cierra al elegir un apartado, al pulsar fuera o con Escape. Mientras está abierto, la página no se desplaza.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = overflow; document.removeEventListener("keydown", onKey); };
  }, [open]);

  return <>
    <title>{pageTitle(active)}</title>
    <header className="fixed inset-x-0 top-0 z-30 flex items-center gap-3 border-b border-zinc-200 bg-white px-4 py-3 shadow-sm lg:hidden">
      <button type="button" onClick={() => setOpen(true)} className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-lg text-zinc-700 hover:bg-zinc-100" aria-label="Abrir menú" aria-expanded={open} aria-controls="menu-lateral"><svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg></button>
      <Link href="/" className="flex min-w-0 items-center gap-2" aria-label="Ir al inicio"><Image src="/electronica-vicente.svg" alt="Electrónica Vicente" width={2124} height={462} priority className="h-auto w-36" /><AppLabels className="hidden sm:flex" /></Link>
    </header>
    <div className="hidden lg:block" aria-hidden="true" />
    <div onClick={close} className={`fixed inset-0 z-40 bg-zinc-950/30 transition-opacity duration-200 lg:hidden ${open ? "opacity-100" : "pointer-events-none opacity-0"}`} aria-hidden="true" />
    <aside id="menu-lateral" className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] min-w-0 flex-col overflow-hidden border-r border-zinc-200 bg-white px-5 pt-5 transition-transform duration-200 ease-out lg:w-[17.5rem] lg:max-w-none lg:shadow-none lg:transition-none ${open ? "translate-x-0 shadow-xl" : "-translate-x-full lg:translate-x-0"}`}>
      <div className="hidden min-w-0 px-3 lg:block"><Link href="/" className="block" aria-label="Ir al inicio"><Image src="/electronica-vicente.svg" alt="Electrónica Vicente" width={2124} height={462} priority className="h-auto w-full max-w-[13rem]" /><AppLabels className="mt-3 flex" /></Link></div>
      <div className="flex items-center justify-between lg:hidden"><p className="text-sm font-semibold text-zinc-900">MENÚ</p><button type="button" onClick={close} className="grid h-11 w-11 place-items-center rounded-lg text-3xl leading-none text-zinc-600 hover:bg-zinc-100" aria-label="Cerrar menú">×</button></div>
      <nav className="-mx-1 mt-5 flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-y-auto px-1 lg:mt-6" aria-label="Módulos de la aplicación">{navigation.map((group) => {
        const containsActive = group.entries.some((entry) => entry.section === active);
        const expanded = !group.label || containsActive || !collapsed.includes(group.label);
        const links = group.entries.map((entry) => <a key={entry.section} onClick={close} href={entry.href} className={itemClass(entry.section)}><Icon name={entry.icon} /><span className="min-w-0 truncate">{entry.label}</span></a>);
        if (!group.label) return <div key="inicio" className="flex flex-col gap-1">{links}</div>;
        const id = `menu-${group.label.toLowerCase().replaceAll(" ", "-")}`;
        return <div key={group.label} className="mt-3">
          <button type="button" onClick={() => toggle(group.label!)} disabled={containsActive} aria-expanded={expanded} aria-controls={id} className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs font-medium tracking-wide text-zinc-500 uppercase hover:bg-zinc-100 disabled:cursor-default disabled:hover:bg-transparent enabled:cursor-pointer">
            <span>{group.label}</span>{!containsActive && <svg viewBox="0 0 24 24" className={`h-4 w-4 transition-transform ${expanded ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>}
          </button>
          {expanded && <div id={id} className="mt-1 flex flex-col gap-1">{links}</div>}
        </div>;
      })}</nav>
      <UserMenu email={userEmail} />
    </aside>
  </>;
}

function AppLabels({ className }: { className: string }) {
  const label = "rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-emerald-700 ring-1 ring-emerald-600/15 ring-inset";
  return <span className={`${className} flex-wrap gap-1.5`}><span className={label}>Conector</span><span className={label}>Utilidades</span></span>;
}

// Título de la pestaña: "Apartado · Grupo · Utilidades Electrónica Vicente".
function pageTitle(section: Section) {
  const group = navigation.find((item) => item.entries.some((entry) => entry.section === section));
  const entry = group?.entries.find((item) => item.section === section);
  if (!entry || section === "home") return "Utilidades Electrónica Vicente";
  return [entry.label, group?.label, "Utilidades Electrónica Vicente"].filter(Boolean).join(" · ");
}

function UserMenu({ email }: { email: string | null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const label = email ?? "Comprobando…";
  const name = email ? email.split("@")[0] : "";

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return <div ref={ref} className="relative -mx-5 mt-4 flex h-14 shrink-0 items-center border-t border-zinc-200 px-6">
    {open && <div role="menu" className="absolute inset-x-4 bottom-full mb-2 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-lg">
      <div className="border-b border-zinc-100 px-3 py-2.5"><p className="truncate text-sm font-medium text-zinc-900">{name || label}</p><p className="truncate text-xs text-zinc-500">{label}</p></div>
      <form action="/auth/logout" method="post" className="p-1"><button type="submit" role="menuitem" className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-zinc-700 hover:bg-zinc-100"><Icon name="export" />Cerrar sesión</button></form>
    </div>}
    <button type="button" onClick={() => setOpen((value) => !value)} aria-haspopup="menu" aria-expanded={open} className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-zinc-100">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-emerald-500 to-lime-400 text-sm font-semibold text-white uppercase" aria-hidden="true">{email ? email[0] : ""}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800">{name || label}</span>
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-zinc-200 text-zinc-500" aria-hidden="true"><svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg></span>
    </button>
  </div>;
}

function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    home: <><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V10Z" /><path d="M9 21v-6h6v6" /></>,
    database: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7" /></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    catalog: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M8 4v16" /></>,
    price: <><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z" /><circle cx="7.5" cy="7.5" r="1" /></>,
    stock: <><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Z" /><path d="m3.5 7.8 8.5 4.5 8.5-4.5M12 12.5V21" /></>,
    sort: <><path d="M8 6h13M8 12h10M8 18h7M3 6h.01M3 12h.01M3 18h.01" /></>,
    icecat: <><circle cx="12" cy="12" r="9" /><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
    orders: <><path d="M6 3h12v18H6z" /><path d="M9 3v3h6V3M9 10h6M9 14h6M9 18h3" /></>,
    ticket: <><path d="M3 9a2 2 0 0 0 0 6v3a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-3a2 2 0 0 1 0-6V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v3Z" /><path d="M13 5v2M13 11v2M13 17v2" /></>,
    quote: <><path d="M7 3h10a1 1 0 0 1 1 1v17l-3-2-3 2-3-2-3 2V4a1 1 0 0 1 1-1Z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
    shield: <><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" /></>,
    lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
    package: <><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3 8 9 5 9-5M12 13v8" /></>,
    bag: <><path d="M5 8h14l-1 12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
    tag: <><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Z" /><circle cx="7.5" cy="7.5" r="1.5" /></>,
    bell: <><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" /></>,
    spark: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />,
    chart: <><path d="M3 3v18h18" /><path d="M7 16v-4M12 16V8M17 16v-7" /></>,
    chat: <path d="M21 12a8 8 0 0 1-11.8 7L4 20.5l1.4-4.6A8 8 0 1 1 21 12Z" />,
    support: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><path d="m5.6 5.6 3.6 3.6M14.8 14.8l3.6 3.6M14.8 9.2l3.6-3.6M5.6 18.4l3.6-3.6" /></>,
    alert: <><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></>,
    sync: <><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5M3 21v-5h5" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></>,
    export: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></>,
  };
  return <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 transition-transform group-hover:scale-110" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
