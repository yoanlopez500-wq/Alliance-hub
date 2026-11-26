-- Imagen de portada de partida (Batallon / AllianceHub).
-- Solo aditivo: nada se borra ni se quita.
-- - matches.image_url ya existe en vivo (la anadio la migracion anterior del
--   Batallon en Supabase), aqui queda reflejada en el repo; en
--   match_requests es columna nueva.
-- - Las partidas propias se suben comprimidas a WebP (cliente, lib/image.ts)
--   al bucket public-assets, carpeta match-images/. Las del Batallon llegan
--   como URL externa (events.image) y NO pasan por aqui.
-- - Politica de subida: como la de anuncios (announcements_image_upload),
--   solo la carpeta match-images/, y el trigger storage_upload_guard ya
--   limita tamano (15 MB) y tipos MIME. Sin ella, un jugador que propone
--   partida solo con token (sin sesion Auth) no podria subir.

ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE public.match_requests ADD COLUMN IF NOT EXISTS image_url text;

-- Vista publica: misma definicion que hay en vivo + image_url (ya la
-- exponia en vivo; aqui queda en el repo).
CREATE OR REPLACE VIEW public.public_matches_view AS
 SELECT id,
    name,
    match_type,
    status,
    alliance_id,
    alliance_a_id,
    alliance_b_id,
    league_id,
    max_players,
    winners_declared,
    requires_approval,
    is_private,
    created_at,
    category,
    image_url
   FROM matches
  WHERE (status <> ALL (ARRAY['draft'::text, 'finished'::text, 'archived'::text])) AND match_type <> 'internal'::text AND is_private = false;

GRANT SELECT ON public.public_matches_view TO anon, authenticated;

-- Vista de solicitudes pendientes: expone image_url para el lobby.
CREATE OR REPLACE VIEW public.public_match_requests_view AS
  SELECT id, name, description, match_type, max_players, status, created_at, image_url
  FROM public.match_requests
  WHERE status = 'pending';

GRANT SELECT ON public.public_match_requests_view TO anon, authenticated;

-- Subida publica solo a la carpeta match-images/ (precedente: anuncios).
CREATE POLICY match_images_public_upload ON storage.objects
  FOR INSERT TO public
  WITH CHECK (bucket_id = 'public-assets' AND (storage.foldername(name))[1] = 'match-images');

-- La propuesta de partida ya puede llevar imagen (opcional).
CREATE OR REPLACE FUNCTION public.player_create_match_request(
  p_token text, p_name text, p_description text DEFAULT NULL,
  p_match_type text DEFAULT 'public_quick', p_max_players integer DEFAULT 10,
  p_image_url text DEFAULT NULL
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_player bigint;
  v_status text;
  v_id uuid;
BEGIN
  SELECT player_id INTO v_player FROM public.player_tokens WHERE token = p_token LIMIT 1;
  IF v_player IS NULL OR NOT public.verify_player_token(v_player, p_token) THEN
    RAISE EXCEPTION 'sesion de jugador invalida';
  END IF;

  SELECT status INTO v_status FROM public.players WHERE id = v_player;
  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tu cuenta no puede crear partidas ahora mismo';
  END IF;

  PERFORM public.purge_expired_match_requests();

  IF EXISTS (SELECT 1 FROM public.match_requests WHERE requester_id = v_player AND status = 'pending') THEN
    RAISE EXCEPTION 'ya tienes una solicitud pendiente; espera a que el staff la revise';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.match_types WHERE id = p_match_type AND is_active AND scope = 'global') THEN
    RAISE EXCEPTION 'tipo de partida no valido';
  END IF;

  INSERT INTO public.match_requests (requester_id, name, description, match_type, max_players, image_url)
  VALUES (v_player, trim(p_name), nullif(trim(coalesce(p_description, '')), ''), p_match_type, p_max_players, nullif(trim(coalesce(p_image_url, '')), ''))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

GRANT EXECUTE ON FUNCTION public.player_create_match_request(text, text, text, text, integer, text) TO anon, authenticated;

-- La aprobacion copia la imagen de la propuesta a la partida creada.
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
    image_url, created_by, created_at
  ) VALUES (
    v_req.name, v_req.description, v_req.match_type, 'open', v_req.max_players,
    false, false,
    CASE WHEN v_req.match_type = 'batallon' THEN 'batallon' ELSE 'alliance_hub' END,
    true, false,
    v_req.image_url, auth.uid(), now()
  ) RETURNING id INTO v_match;

  INSERT INTO public.match_registrations (match_id, player_id, status, registered_at, confirmed_at, confirmed_by)
  VALUES (v_match, v_req.requester_id, 'confirmed', now(), now(), auth.uid());

  UPDATE public.match_requests
     SET status = 'approved', match_id = v_match, updated_at = now()
   WHERE id = p_request_id;

  RETURN v_match;
END $$;

NOTIFY pgrst, 'reload schema';
