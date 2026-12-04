-- Seguridad L3 (3 dic 2026, plan de mitigacion)
-- Las subidas publicas a Storage tenian guard de tamano (15 MB) y de tipo,
-- pero ningun limite de CANTIDAD: un anonimo podia llenar los buckets subiendo
-- archivos sin parar. Se anade cuota por usuario en el mismo guard que ya
-- esta vivo (storage_upload_guard_trigger, BEFORE INSERT en storage.objects):
-- maximo 100 archivos por usuario y bucket, y maximo 200 archivos anonimos
-- (sin dueno) por bucket en total. Subir una evidencia o una imagen sigue
-- igual para el usuario normal; solo se frena el abuso en masa.
-- El flujo de subida no cambia: el mismo error sale como antes, en espanol.

CREATE OR REPLACE FUNCTION public.storage_upload_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  v_count int;
BEGIN
  IF (NEW.bucket_id IN ('public-assets', 'evidence', 'report-evidence')) THEN
    IF coalesce((NEW.metadata ->> 'size')::bigint, 0) > 15728640 THEN
      RAISE EXCEPTION 'Archivo demasiado grande (maximo 15 MB)';
    END IF;
    IF NEW.metadata ->> 'mimetype' IS NULL
       OR NEW.metadata ->> 'mimetype' !~* '^(image/(png|jpe?g|gif|webp|avif)|application/pdf|video/(mp4|webm))$' THEN
      RAISE EXCEPTION 'Tipo de archivo no permitido';
    END IF;
    -- Cuota por usuario y bucket (L3): 100 archivos por usuario.
    IF NEW.owner IS NOT NULL THEN
      SELECT count(*) INTO v_count FROM storage.objects
      WHERE bucket_id = NEW.bucket_id AND owner = NEW.owner;
      IF v_count >= 100 THEN
        RAISE EXCEPTION 'Limite de archivos alcanzado en este bucket (maximo 100)';
      END IF;
    ELSE
      -- Sin dueno (anonimo): tope global por bucket para frenar el abuso.
      SELECT count(*) INTO v_count FROM storage.objects
      WHERE bucket_id = NEW.bucket_id AND owner IS NULL;
      IF v_count >= 200 THEN
        RAISE EXCEPTION 'Limite de archivos anonimos alcanzado en este bucket';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
