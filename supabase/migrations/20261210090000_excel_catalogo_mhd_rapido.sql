-- Excel diario del catálogo de MHD (David, 2026-12-10): el primer envío (10-12, 8:00) tardó casi 2 minutos y la
-- función se llamó dos veces. Cada página de 1.000 filas volvía a calcular las 26.000 (4 s cada una), y a las 8:02 la
-- lectura siguiente ya iba cambiando `last_seen_run_id`, así que la segunda vez salieron 23.737 artículos en lugar de
-- 25.733. Ahora:
--   - Por páginas de verdad: desde un código (`p_after`), en el orden de la clave, sin recalcular el resto.
--   - Por fecha y no por lectura: los productos vistos desde el inicio de la última lectura completa (`p_desde`), es
--     decir, los de esa lectura y los que ya ha vuelto a ver la siguiente. Ese conjunto solo crece mientras se lee,
--     así que no se pierden filas aunque la lectura siguiente esté en marcha.
drop function if exists public.mhd_catalogo_excel(uuid);
create function public.mhd_catalogo_excel(p_desde timestamptz, p_after text default '', p_limit integer default 1000)
returns table (codigo text, ean text, titulo text, linea text, familia text, subfamilia text, marca text,
               proveedor_codigo integer, proveedor text, pvp numeric, triple_neto numeric, stock numeric,
               portes_peninsula numeric, portes_baleares numeric, portes_portugal_1 numeric, portes_portugal_2 numeric)
language sql stable security definer set search_path = public as $$
  select c.codigo, c.codigo_ean, c.titulo, c.nombre_linea, c.nombre_familia, c.nombre_subfamilia, c.nombre_marca,
         case when jsonb_typeof(c.source_payload->'cd_proveedor') = 'number' then (c.source_payload->>'cd_proveedor')::integer end,
         nullif(btrim(c.source_payload->>'nombre_proveedor'), ''),
         c.pvp, c.triple_neto, c.stock,
         nullif(c.source_payload->>'gastos_envio_peninsula_particulares', '')::numeric,
         nullif(c.source_payload->>'gastos_envio_baleares_particulares', '')::numeric,
         nullif(c.source_payload->>'gastos_envio_portugal_baremo_1_particulares', '')::numeric,
         nullif(c.source_payload->>'gastos_envio_portugal_baremo_2_particulares', '')::numeric
  from mhd_catalog_products c
  where c.codigo > coalesce(p_after, '') and c.last_seen_at >= p_desde and c.presence_status = 'present'
    and coalesce(c.cod_familia, '') not in ('S95', 'S93')
  order by c.codigo
  limit least(greatest(p_limit, 1), 1000);
$$;
revoke execute on function public.mhd_catalogo_excel(timestamptz, text, integer) from public, anon, authenticated;
grant execute on function public.mhd_catalogo_excel(timestamptz, text, integer) to service_role;
