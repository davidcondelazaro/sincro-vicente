-- Títulos aprobados (David, 2026-12-12): el importador los conserva al reescribir o volver a subir la ficha
-- (approvedTitles en src/lib/mhd-importer/titles.ts). Para que redacte uno de nuevo, borrar su fila.
create table public.mhd_importer_fixed_titles (
  codigo text primary key,          -- código de MHD
  title text not null,
  meta_title text not null,         -- título SEO
  created_at timestamptz not null default now()
);

alter table public.mhd_importer_fixed_titles enable row level security;
create policy "Sesión: todo" on public.mhd_importer_fixed_titles for all to authenticated using (true) with check (true);
revoke all on table public.mhd_importer_fixed_titles from anon;
grant select, insert, update, delete on table public.mhd_importer_fixed_titles to authenticated, service_role;
