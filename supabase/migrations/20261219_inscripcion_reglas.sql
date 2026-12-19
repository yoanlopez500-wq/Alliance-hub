-- Inscripción: aceptación de reglas registrada + cupo/cierre/estados seguros.
ALTER TABLE public.match_registrations
  ADD COLUMN IF NOT EXISTS rules_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS rules_fingerprint text;

-- Los 21 Imperios: rige reglamento general + reglas exclusivas.
UPDATE public.matches SET use_global_rules = true WHERE slug = 'los-21-imperios';

CREATE OR REPLACE FUNCTION public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text, p_rules_fingerprint text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_match record; v_existing text; v_status text; v_count int;
BEGIN
  IF NOT public.verify_player_token(p_player_id, p_token) THEN
    RAISE EXCEPTION 'sesion de jugador invalida';
  END IF;
  IF NOT public.is_valid_player(p_player_id) THEN
    RAISE EXCEPTION 'jugador invalido o inactivo';
  END IF;
  IF coalesce(trim(p_rules_fingerprint), '') = '' THEN
    RAISE EXCEPTION 'debes aceptar las reglas generales y del evento';
  END IF;
  SELECT requires_approval, status, max_players, duo_closed INTO v_match
  FROM public.matches WHERE id = p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'partida no encontrada'; END IF;
  IF v_match.status <> 'open' THEN RAISE EXCEPTION 'la partida no esta abierta'; END IF;
  IF coalesce(v_match.duo_closed, false) THEN RAISE EXCEPTION 'inscripciones cerradas'; END IF;

  SELECT status INTO v_existing FROM public.match_registrations
  WHERE match_id = p_match_id AND player_id = p_player_id;
  IF v_existing IN ('confirmed','approved','pending') THEN
    UPDATE public.match_registrations
    SET rules_accepted_at = coalesce(rules_accepted_at, now()),
        rules_fingerprint = coalesce(rules_fingerprint, p_rules_fingerprint)
    WHERE match_id = p_match_id AND player_id = p_player_id;
    RETURN v_existing;
  END IF;
  IF v_existing = 'rejected' THEN
    RAISE EXCEPTION 'tu solicitud fue rechazada; contacta a la organizacion';
  END IF;

  IF v_match.max_players IS NOT NULL THEN
    SELECT count(*) INTO v_count FROM public.match_registrations
    WHERE match_id = p_match_id AND status IN ('confirmed','approved','pending');
    IF v_count >= v_match.max_players THEN RAISE EXCEPTION 'partida llena'; END IF;
  END IF;

  v_status := CASE WHEN coalesce(v_match.requires_approval,false) THEN 'pending' ELSE 'confirmed' END;
  INSERT INTO public.match_registrations
    (match_id, player_id, status, rules_accepted_at, rules_fingerprint)
  VALUES (p_match_id, p_player_id, v_status, now(), p_rules_fingerprint)
  ON CONFLICT (match_id, player_id) DO UPDATE
    SET status = excluded.status,
        rules_accepted_at = excluded.rules_accepted_at,
        rules_fingerprint = excluded.rules_fingerprint;
  RETURN v_status;
END; $$;

GRANT EXECUTE ON FUNCTION public.player_register_match(uuid,bigint,text,text) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
