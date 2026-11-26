-- Entregas: la lectura puede venir también de la API del transportista (ON TIME, 26-11-2026)
alter table public.mhd_order_deliveries drop constraint if exists mhd_order_deliveries_fuente_check;
alter table public.mhd_order_deliveries add constraint mhd_order_deliveries_fuente_check check (fuente = any (array['lectura'::text, 'ia'::text, 'api'::text]));
