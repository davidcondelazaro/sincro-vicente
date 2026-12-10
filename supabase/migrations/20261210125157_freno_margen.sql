-- Freno de margen (David, 2026-12-10: «no podemos vender por debajo de coste»). Margen = (PVP sin IVA − coste) / PVP
-- sin IVA; el coste es el triple neto de MHD (sin IVA) y el PVP lleva IVA. Por debajo de `margin_min_pct` (1 %):
--   · un precio nuevo de MHD sin margen no se publica: se queda el que había y se avisa;
--   · un producto activo cuyo precio publicado no cubre el coste pasa a borrador hasta que MHD lo mande con margen
--     (entonces vuelve a activo solo) o se apruebe a mano en utils › Precios retenidos;
--   · un producto que llega con el triple neto o el PVP a 0 o vacío se queda como estaba y se avisa.
-- Detalle en docs/SINCRONIZACIONES_MHD.md › Freno de margen.

insert into public.store_settings (key, value) values ('margin_min_pct', '1'::jsonb), ('margin_draft_max', '200'::jsonb)
on conflict (key) do nothing;

-- Un producto por fila mientras tenga algo retenido: precio sin publicar, borrador puesto por el freno o un dato a 0.
create table public.mhd_margin_holds (
  codigo text primary key,
  product_id text not null,
  variant_id text,
  drafted boolean not null default false,        -- lo pasó a borrador el freno (y lo reactiva él)
  drafted_at timestamptz,
  withheld_price numeric,                         -- PVP de MHD que no se ha publicado
  withheld_cost numeric,                          -- coste con el que se calculó
  anomaly text check (anomaly in ('sin-coste', 'sin-pvp')),
  shop_price numeric,                             -- precio publicado en la tienda
  shop_cost numeric,                              -- último coste enviado
  iva numeric,
  margin_pct numeric,                             -- margen del precio publicado con el último coste
  new_margin_pct numeric,                         -- margen que tendría el precio de MHD retenido
  since timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.mhd_margin_holds enable row level security;
create policy "Sesión: leer" on public.mhd_margin_holds for select to authenticated using (true);
grant select on table public.mhd_margin_holds to authenticated;
grant select, insert, update, delete on table public.mhd_margin_holds to service_role;

-- «Publicar igualmente»: vale para ese PVP y ese coste exactos; si MHD cambia cualquiera de los dos, el freno vuelve a mirar.
create table public.mhd_margin_approvals (
  codigo text primary key,
  price numeric not null,
  cost numeric,
  approved_by text,
  approved_at timestamptz not null default now()
);
alter table public.mhd_margin_approvals enable row level security;
create policy "Sesión: leer" on public.mhd_margin_approvals for select to authenticated using (true);
create policy "Sesión: aprobar" on public.mhd_margin_approvals for insert to authenticated with check (true);
create policy "Sesión: cambiar" on public.mhd_margin_approvals for update to authenticated using (true) with check (true);
create policy "Sesión: quitar" on public.mhd_margin_approvals for delete to authenticated using (true);
grant select, insert, update, delete on table public.mhd_margin_approvals to authenticated, service_role;

-- Margen en % sobre el precio sin IVA (null si falta un dato).
create or replace function public.mhd_margin_pct(p_price numeric, p_cost numeric, p_iva numeric)
returns numeric language sql immutable as $$
  select case when coalesce(p_price, 0) > 0 and coalesce(p_cost, 0) > 0
    then round(100 * (p_price / (1 + coalesce(p_iva, 21) / 100) - p_cost) / (p_price / (1 + coalesce(p_iva, 21) / 100)), 2) end;
$$;

-- Cambios de precio, coste y stock: los mismos de antes, con el IVA de cada producto para calcular el margen.
drop function if exists public.mhd_price_stock_changes(uuid, integer);
create function public.mhd_price_stock_changes(p_run uuid, p_limit integer default 50000)
returns table (codigo text, product_id text, variant_id text, inventory_item_id text, price numeric, stock integer, cost numeric, sent_price numeric, sent_stock integer, sent_cost numeric, iva numeric)
language sql stable security definer set search_path = public as $$
  select i.codigo, i.product_id, i.variant_id, i.inventory_item_id,
         round(c.pvp, 2), greatest(0, trunc(c.stock))::integer, case when c.triple_neto > 0 then round(c.triple_neto, 2) end,
         s.price, s.stock, s.cost, coalesce(c.iva::numeric, 21)
  from store_shopify_ids i
  join mhd_catalog_products c on c.codigo = i.codigo and c.last_seen_run_id = p_run
  left join mhd_shopify_price_stock s on s.codigo = i.codigo
  where c.pvp > 0 and i.inventory_item_id is not null and i.status in ('ACTIVE', 'DRAFT')
    and (s.codigo is null or s.price is distinct from round(c.pvp, 2) or s.stock is distinct from greatest(0, trunc(c.stock))::integer
         or (c.triple_neto > 0 and s.cost is distinct from round(c.triple_neto, 2)))
  limit p_limit;
$$;
revoke execute on function public.mhd_price_stock_changes(uuid, integer) from public, anon, authenticated;
grant execute on function public.mhd_price_stock_changes(uuid, integer) to service_role;

-- Precio publicado y último coste, con su margen, de los productos de la tienda que vienen en la lectura y le importan
-- al freno: los activos por debajo de `p_min` y los que se piden (`p_codigos`: los borradores del freno). Lo usa el freno
-- después de enviar los precios. `approved`: «Publicar igualmente» con ese mismo PVP y coste.
create or replace function public.mhd_margin_state(p_run uuid, p_min numeric, p_codigos text[] default '{}')
returns table (codigo text, product_id text, variant_id text, status text, price numeric, cost numeric, iva numeric, margin_pct numeric, approved boolean)
language sql stable security definer set search_path = public as $$
  select * from (
    select i.codigo, i.product_id, i.variant_id, i.status, s.price, s.cost, coalesce(c.iva::numeric, 21) as iva,
           public.mhd_margin_pct(s.price, s.cost, coalesce(c.iva::numeric, 21)) as margin_pct,
           exists (select 1 from mhd_margin_approvals a where a.codigo = i.codigo and a.price = s.price and a.cost is not distinct from s.cost) as approved
    from store_shopify_ids i
    join mhd_catalog_products c on c.codigo = i.codigo and c.last_seen_run_id = p_run
    join mhd_shopify_price_stock s on s.codigo = i.codigo
    where i.status in ('ACTIVE', 'DRAFT') and s.price > 0 and s.cost > 0
  ) x
  where (x.status = 'ACTIVE' and x.margin_pct < p_min) or x.codigo = any(p_codigos);
$$;
revoke execute on function public.mhd_margin_state(uuid, numeric, text[]) from public, anon, authenticated;
grant execute on function public.mhd_margin_state(uuid, numeric, text[]) to service_role;

-- Productos de la tienda (activos o en borrador) que llegan en la lectura con el PVP o el triple neto a 0 o vacío.
create or replace function public.mhd_price_anomalies(p_run uuid)
returns table (codigo text, product_id text, variant_id text, status text, pvp numeric, triple_neto numeric, sent_price numeric, sent_cost numeric)
language sql stable security definer set search_path = public as $$
  select i.codigo, i.product_id, i.variant_id, i.status, c.pvp, c.triple_neto, s.price, s.cost
  from store_shopify_ids i
  join mhd_catalog_products c on c.codigo = i.codigo and c.last_seen_run_id = p_run
  left join mhd_shopify_price_stock s on s.codigo = i.codigo
  where i.status in ('ACTIVE', 'DRAFT') and (coalesce(c.pvp, 0) <= 0 or coalesce(c.triple_neto, 0) <= 0);
$$;
revoke execute on function public.mhd_price_anomalies(uuid) from public, anon, authenticated;
grant execute on function public.mhd_price_anomalies(uuid) to service_role;
