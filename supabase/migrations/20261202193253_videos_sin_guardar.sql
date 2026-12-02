-- Vídeos sin guardar (David, 2026-12-02): un vídeo puede quedarse sin archivo ni contenido si lleva el enlace de
-- Icecat de donde volver a bajarlo (meta.sourceUrl). Las fotos y etiquetas siguen necesitando su archivo.
alter table public.mhd_importer_media drop constraint mhd_importer_media_contenido;
alter table public.mhd_importer_media add constraint mhd_importer_media_contenido
  check (bytes is not null or storage_path is not null or (role = 'video' and meta ? 'sourceUrl'));
