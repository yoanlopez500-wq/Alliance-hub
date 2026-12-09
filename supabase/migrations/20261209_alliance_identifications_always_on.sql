-- ============================================================
-- AllianceHub — formulario por alianza siempre activo
-- Fecha: 2026-12-09. Decision de Yoan (9 dic 2026).
--
-- El formulario de identificacion por alianza NO necesita
-- activarse: es una lista permanente (cada miembro se identifica
-- una vez para su alianza), no un evento temporal como una
-- partida. El interruptor se quita del todo:
-- - La RPC submit_alliance_identification ya no rechaza cuando
--   el formulario esta apagado (se quita esa comprobacion; sigue
--   verificando que la alianza exista, validando todo en servidor
--   y limitando intentos por jugador y alianza).
-- - Se borra la columna alliances.identification_form_enabled.
-- El resto no cambia: RLS, ultimos 4 solo para staff y managers
-- de la alianza, rendimiento desde la tabla players, y enlaces
-- cortos con alliance_id (mueren con la alianza, sin caducidad).
-- El interruptor de las partidas (matches) NO se toca: ahi si
-- tiene sentido, porque cada partida es un evento temporal.
-- ============================================================

CREATE OR REPLACE FUNCTION public.submit_alliance_identification(
  p_alliance_id uuid,
  p_player_id bigint,
  p_username text,
  p_whatsapp_last4 text,
  p_signups text[],
  p_available_until text,
  p_notes text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_username text;
  v_notes text;
  v_id uuid;
BEGIN
  -- Anti-spam: 10 envios por hora por jugador y alianza.
  IF NOT public.rate_limit_check(
    'ident-alliance:' || p_alliance_id::text || ':' || p_player_id::text, 10, 3600
  ) THEN
    RAISE EXCEPTION 'demasiados intentos, inténtalo más tarde';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.alliances a WHERE a.id = p_alliance_id) THEN
    RAISE EXCEPTION 'alianza no encontrada';
  END IF;

  IF p_player_id IS NULL OR p_player_id <= 0 THEN
    RAISE EXCEPTION 'ID de jugador inválido';
  END IF;
  v_username := btrim(COALESCE(p_username, ''));
  IF char_length(v_username) < 1 OR char_length(v_username) > 60 THEN
    RAISE EXCEPTION 'el nombre de usuario debe tener entre 1 y 60 caracteres';
  END IF;
  IF p_whatsapp_last4 IS NULL OR p_whatsapp_last4 !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'los últimos 4 deben ser 4 dígitos';
  END IF;
  IF COALESCE(array_length(p_signups, 1), 0) < 1
    OR NOT (p_signups <@ ARRAY['vs', 'entrenamiento', 'oro', 'solo']::text[]) THEN
    RAISE EXCEPTION 'marca al menos una opción de para qué te apuntas';
  END IF;
  IF p_available_until NOT IN ('solo_este_duelo', 'esta_semana', 'todo_el_mes', 'indefinido') THEN
    RAISE EXCEPTION 'disponibilidad inválida';
  END IF;
  v_notes := COALESCE(p_notes, '');
  IF char_length(v_notes) > 500 THEN
    RAISE EXCEPTION 'las notas no pueden pasar de 500 caracteres';
  END IF;

  INSERT INTO public.alliance_identifications
    (alliance_id, player_id, username, whatsapp_last4, signups, available_until, notes)
  VALUES (p_alliance_id, p_player_id, v_username, p_whatsapp_last4, p_signups, p_available_until, v_notes)
  ON CONFLICT (alliance_id, player_id) DO UPDATE SET
    username = EXCLUDED.username,
    whatsapp_last4 = EXCLUDED.whatsapp_last4,
    signups = EXCLUDED.signups,
    available_until = EXCLUDED.available_until,
    notes = EXCLUDED.notes,
    updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_alliance_identification(uuid, bigint, text, text, text[], text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_alliance_identification(uuid, bigint, text, text, text[], text, text) TO anon, authenticated;

-- El interruptor ya no existe: fuera la columna.
ALTER TABLE public.alliances
  DROP COLUMN IF EXISTS identification_form_enabled;
