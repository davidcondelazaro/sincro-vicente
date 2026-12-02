-- Precio de compra en Shopify (David, 2026-12-02): el `triple_neto` del listado de MHD, sin IVA, va como coste por
-- artículo de la variante. Se apunta lo último enviado, como el precio y el stock, para mandar solo lo que cambia.
alter table public.mhd_shopify_price_stock add column cost numeric;

-- Cambios de precio, coste y stock respecto a lo último enviado. El coste cuenta solo si MHD trae triple neto (> 0):
-- sin él no se envía nada (nunca un 0) y no se considera cambio.
drop function if exists public.mhd_price_stock_changes(uuid, integer);
create function public.mhd_price_stock_changes(p_run uuid, p_limit integer default 50000)
returns table (codigo text, product_id text, variant_id text, inventory_item_id text, price numeric, stock integer, cost numeric, sent_price numeric, sent_stock integer, sent_cost numeric)
language sql stable security definer set search_path = public as $$
  select i.codigo, i.product_id, i.variant_id, i.inventory_item_id,
         round(c.pvp, 2), greatest(0, trunc(c.stock))::integer, case when c.triple_neto > 0 then round(c.triple_neto, 2) end,
         s.price, s.stock, s.cost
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
