-- Excel diario del catálogo de MHD por correo (David, 2026-12-09; src/lib/mhd-catalog-excel.ts y
-- src/app/api/catalogo-mhd-excel). Cada día a las 8:00 de Madrid, los artículos de la última lectura completa del
-- listado de MHD (sin garantías) con EAN, familias, marca, proveedor, PVP, triple neto, stock y portes por zona.

-- Filas del Excel: lo que MHD envía en esa lectura (`p_run`), sin las garantías y servicios de Garantía3 (S95, S93).
create or replace function public.mhd_catalogo_excel(p_run uuid)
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
  where c.last_seen_run_id = p_run and c.presence_status = 'present' and coalesce(c.cod_familia, '') not in ('S95', 'S93')
  order by c.codigo;
$$;
revoke execute on function public.mhd_catalogo_excel(uuid) from public, anon, authenticated;
grant execute on function public.mhd_catalogo_excel(uuid) to service_role;

-- Destinatarios (se cambian en store_settings, sin desplegar).
insert into public.store_settings (key, value, updated_by) values
  ('catalogo_mhd_excel_emails', '{"para": ["rubennebreda@mihogardigital.es"], "copia": []}'::jsonb, 'migración 20261209120000')
on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();

-- Cada día a las 8:00 de Madrid. pg_cron va en UTC: se llama a las 6:00 y a las 7:00 UTC con `?programada=1` y la ruta
-- solo actúa en la que cae a las 8 de Madrid (7:00 UTC en invierno, 6:00 UTC en verano).
select cron.schedule('sincro-vicente-catalogo-mhd-excel', '0 6,7 * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sincro_vicente_app_url') || '/api/catalogo-mhd-excel?programada=1',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-mhd-import-token', (select decrypted_secret from vault.decrypted_secrets where name = 'mhd_catalog_import_token')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$$);
