-- Ordenación de productos en las colecciones (David, 2026-12-09; src/lib/collection-order y docs/ORDENACION_COLECCIONES.md).
-- Criterio: SuperOferta, Oferta, proveedor Jofer (código 5), el resto y, al final, los agotados que no se pueden comprar.
-- Sustituye a la ordenación por custom.prioridad del importador antiguo (sync-priority-imports, apagada desde agosto).

-- Una pasada por fila. Se trabaja por tandas desde /api/ordenacion/trabajar (pg_cron cada minuto), con un turno
-- reservado (`lease_until`) para que dos llamadas no trabajen a la vez.
create table public.collection_order_runs (
  id uuid primary key default gen_random_uuid(),
  origin text not null check (origin in ('programada', 'manual', 'prueba')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'stopped')),
  phase text not null default 'productos' check (phase in ('productos', 'colecciones', 'ordenar')),
  only_handles text[],                                   -- prueba: solo estas colecciones
  products_cursor text,                                  -- página de la lectura de productos
  products_read integer not null default 0,
  collections jsonb not null default '[]'::jsonb,        -- [{id, handle, title, sortOrder, count}]
  collection_index integer not null default 0,
  current jsonb,                                         -- colección a medias: {moved, attempts}
  collections_checked integer not null default 0,
  collections_changed integer not null default 0,
  collections_skipped integer not null default 0,
  products_moved integer not null default 0,
  errors jsonb not null default '[]'::jsonb,
  lease_until timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  last_activity_at timestamptz
);
create unique index collection_order_runs_one_active_idx on public.collection_order_runs ((true)) where status in ('queued', 'running');
create index collection_order_runs_created_idx on public.collection_order_runs (created_at desc);
alter table public.collection_order_runs enable row level security;

-- Grupo de cada producto, leído al principio de cada pasada.
create table public.collection_order_groups (
  product_id text primary key,                           -- gid://shopify/Product/…
  grupo smallint not null,
  read_at timestamptz not null default now()
);
alter table public.collection_order_groups enable row level security;

revoke all on public.collection_order_runs, public.collection_order_groups from anon, authenticated;
grant all on public.collection_order_runs, public.collection_order_groups to service_role;

-- El trabajador, cada minuto (no hace nada si no hay pasada en marcha).
select cron.schedule('sincro-vicente-ordenacion-trabajar', '* * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sincro_vicente_app_url') || '/api/ordenacion/trabajar',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-mhd-import-token', (select decrypted_secret from vault.decrypted_secrets where name = 'mhd_catalog_import_token')),
    body := '{}'::jsonb, timeout_milliseconds := 300000);
$$);

-- La pasada de cada noche a las 4:00 de Madrid: se llama a las 2:00 y 3:00 UTC y solo actúa la que cae a las 4.
-- Se crea apagada: se activa cuando David dé el visto bueno a la primera pasada completa.
select cron.schedule('sincro-vicente-ordenacion-noche', '0 2,3 * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sincro_vicente_app_url') || '/api/ordenacion/trabajar?programada=1',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-mhd-import-token', (select decrypted_secret from vault.decrypted_secrets where name = 'mhd_catalog_import_token')),
    body := '{}'::jsonb, timeout_milliseconds := 300000);
$$);
select cron.alter_job((select jobid from cron.job where jobname = 'sincro-vicente-ordenacion-noche'), active := false);

-- Para la pantalla: si la pasada de la noche está encendida.
create or replace function public.collection_order_night_active()
returns boolean language sql stable security definer set search_path = public, cron as $$
  select coalesce((select active from cron.job where jobname = 'sincro-vicente-ordenacion-noche'), false);
$$;
revoke execute on function public.collection_order_night_active() from public, anon, authenticated;
grant execute on function public.collection_order_night_active() to service_role;
