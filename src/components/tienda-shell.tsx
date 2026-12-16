import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

// Marco de la cuenta de tiendas (src/lib/acceso-tienda.ts): logo, sus dos pantallas y cerrar sesión. El equipo ve las
// mismas pantallas con el menú de utils.
const PESTANAS = [
  { href: "/facturas", label: "Facturas" },
  { href: "/recogidas", label: "Recogidas" },
] as const;

export function TiendaShell({ email, activa, titulo, children }: { email: string; activa: "/facturas" | "/recogidas"; titulo: string; children: ReactNode }) {
  return <div className="min-h-screen bg-zinc-50"><title>{`${titulo} · Electrónica Vicente`}</title>
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Image src="/electronica-vicente.svg" alt="Electrónica Vicente" width={2124} height={462} priority className="h-auto w-36 sm:w-44" />
        <div className="flex min-w-0 items-center gap-3"><span className="hidden truncate text-sm text-zinc-500 sm:inline">{email}</span>
          <form action="/auth/logout" method="post"><button type="submit" className="h-9 cursor-pointer rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 hover:bg-zinc-100">Cerrar sesión</button></form>
        </div>
      </div>
      <nav className="mx-auto flex w-full max-w-6xl gap-1 px-4 sm:px-6" aria-label="Secciones">
        {PESTANAS.map((item) => <Link key={item.href} href={item.href} aria-current={item.href === activa ? "page" : undefined}
          className={`border-b-2 px-3 py-2 text-sm font-medium ${item.href === activa ? "border-emerald-700 text-emerald-800" : "border-transparent text-zinc-600 hover:text-zinc-900"}`}>{item.label}</Link>)}
      </nav>
    </header>
    {children}
  </div>;
}
