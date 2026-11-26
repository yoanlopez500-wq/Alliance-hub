-- Integracion Batallon: la aprobacion de solicitudes ya no fuerza
-- category='alliance_hub'. La categoria sigue al tipo de partida:
-- un match_type 'batallon' crea la partida con category='batallon';
-- cualquier otro tipo sigue creando con 'alliance_hub' (defecto).
-- Redefinicion (CREATE OR REPLACE) de la funcion creada en
-- 20261022_casual_match_requests.sql; el resto del cuerpo es identico.

CREATE OR REPLACE FUNCTION public.approve_match_request(p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_req public.match_requests%ROWTYPE;
  v_match uuid;
BEGIN
  IF NOT public.is_staff() THEN RAISE EXCEPTION 'sin permisos'; END IF;
  PERFORM public.purge_expired_match_requests();

  SELECT * INTO v_req FROM public.match_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN RAISE EXCEPTION 'solicitud no encontrada'; END IF;
  IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'la solicitud ya fue revisada'; END IF;

  INSERT INTO public.matches (
    name, description, match_type, status, max_players,
    requires_approval, is_official, category, use_global_rules, use_teams,
    created_by, created_at
  ) VALUES (
    v_req.name, v_req.description, v_req.match_type, 'open', v_req.max_players,
    false, false,
    CASE WHEN v_req.match_type = 'batallon' THEN 'batallon' ELSE 'alliance_hub' END,
    true, false,
    auth.uid(), now()
  ) RETURNING id INTO v_match;

  INSERT INTO public.match_registrations (match_id, player_id, status, registered_at, confirmed_at, confirmed_by)
  VALUES (v_match, v_req.requester_id, 'confirmed', now(), now(), auth.uid());

  UPDATE public.match_requests
     SET status = 'approved', match_id = v_match, updated_at = now()
   WHERE id = p_request_id;

  RETURN v_match;
END $$;
