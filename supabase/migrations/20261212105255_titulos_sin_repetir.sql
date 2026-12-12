-- Títulos sin repetir (David, 2026-12-12; src/lib/mhd-importer/titles.ts). El importador reserva aquí el título y el
-- título SEO de cada producto que sube; si ya lo tiene otro, añade el color o la referencia del fabricante. Se rellena con lo ya publicado:
-- donde hoy hay varios productos con el mismo título, se lo queda el primero que se subió.
create table public.mhd_importer_titles (
  kind text not null check (kind in ('titulo', 'seo')),
  title_key text not null,            -- huella: minúsculas, sin tildes ni signos (titleKey en titles.ts)
  title text not null,
  codigo text not null,               -- código de MHD
  model_key text not null default '',
  reference_key text not null default '', -- referencia del fabricante (nunca EAN ni código de MHD)
  color_key text not null default '',
  cost numeric,                       -- triple neto
  supplier text,
  created_at timestamptz not null default now(),
  primary key (kind, title_key)
);
create index mhd_importer_titles_codigo_idx on public.mhd_importer_titles (codigo);

alter table public.mhd_importer_titles enable row level security;
create policy "Sesión: todo" on public.mhd_importer_titles for all to authenticated using (true) with check (true);
revoke all on table public.mhd_importer_titles from anon;
grant select, insert, update, delete on table public.mhd_importer_titles to authenticated, service_role;

with plain as (
  -- La última prueba subida de cada producto que no esté archivado.
  select distinct on (r.codigo) r.codigo, r.result,
         min(r.created_at) over (partition by r.codigo) as first_at
    from public.mhd_importer_product_runs r
    left join public.store_shopify_ids s on s.codigo = r.codigo
   where r.status = 'ok' and r.shopify_product_id is not null and s.status is distinct from 'ARCHIVED'
   order by r.codigo, r.created_at desc
), data as (
  select p.codigo, p.first_at, k.kind, k.title,
         translate(lower(coalesce(p.result ->> 'model', '')), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc') as model,
         translate(lower(coalesce(p.result -> 'filters' ->> 'filtro.color', '')), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc') as color,
         nullif(p.result -> 'price' -> 'ignored' ->> 'cost', '')::numeric as cost,
         (select m ->> 'value' from jsonb_array_elements(p.result -> 'shopify' -> 'metafields') m
           where m ->> 'namespace' = 'custom' and m ->> 'key' = 'proveedor_codigo' limit 1) as supplier
    from plain p
   cross join lateral (values ('titulo', p.result -> 'shopify' ->> 'title'), ('seo', p.result -> 'shopify' -> 'seo' ->> 'title')) k(kind, title)
)
insert into public.mhd_importer_titles (kind, title_key, title, codigo, model_key, color_key, cost, supplier)
select kind,
       btrim(regexp_replace(translate(lower(title), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc'), '[^a-z0-9+]+', ' ', 'g')),
       title, codigo,
       regexp_replace(model, '[^a-z0-9+]', '', 'g'),
       btrim(regexp_replace(color, '[^a-z0-9+]+', ' ', 'g')),
       case when cost > 0 then cost end, supplier
  from data
 where coalesce(title, '') <> ''
 order by first_at, codigo
on conflict (kind, title_key) do nothing;
