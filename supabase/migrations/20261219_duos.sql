-- Dúos: capa aditiva sobre equipos (max_members=2). No borra ni mueve datos.
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS duo_mode boolean NOT NULL DEFAULT false;
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS duo_closed boolean NOT NULL DEFAULT false;
ALTER TABLE public.matches ADD COLUMN IF NOT EXISTS starts_at timestamptz;

CREATE TABLE IF NOT EXISTS public.match_duo_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  from_player_id bigint NOT NULL,
  to_player_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CHECK (from_player_id <> to_player_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_duo_request_pending_pair
  ON public.match_duo_requests (match_id, least(from_player_id,to_player_id), greatest(from_player_id,to_player_id))
  WHERE status='pending';
ALTER TABLE public.match_duo_requests ENABLE ROW LEVEL SECURITY;
-- Sin políticas directas: solo RPCs con token de jugador / staff.

CREATE OR REPLACE FUNCTION public.duo_player(p_token text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v bigint;
BEGIN
  SELECT player_id INTO v FROM public.player_tokens WHERE token=p_token LIMIT 1;
  IF v IS NULL OR NOT public.verify_player_token(v,p_token) THEN RAISE EXCEPTION 'sesion de jugador invalida'; END IF;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.player_duo_request(p_match_id uuid, p_target_player_id bigint, p_token text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_me bigint := public.duo_player(p_token); v_m public.matches%ROWTYPE; v_id uuid;
  v_my_team uuid; v_target_team uuid;
BEGIN
  SELECT * INTO v_m FROM public.matches WHERE id=p_match_id;
  IF NOT FOUND OR NOT v_m.duo_mode THEN RAISE EXCEPTION 'esta partida no es de duos'; END IF;
  IF v_m.duo_closed OR v_m.status <> 'open' THEN RAISE EXCEPTION 'inscripciones de duos cerradas'; END IF;
  IF v_me = p_target_player_id THEN RAISE EXCEPTION 'no puedes invitarte a ti mismo'; END IF;
  IF (SELECT count(*) FROM public.match_registrations WHERE match_id=p_match_id AND player_id IN (v_me,p_target_player_id) AND status IN ('confirmed','approved')) <> 2 THEN
    RAISE EXCEPTION 'ambos deben estar inscritos y confirmados'; END IF;
  SELECT team_id INTO v_my_team FROM public.match_team_members WHERE match_id=p_match_id AND player_id=v_me;
  SELECT team_id INTO v_target_team FROM public.match_team_members WHERE match_id=p_match_id AND player_id=p_target_player_id;
  IF v_my_team IS NOT NULL AND v_my_team = v_target_team THEN RAISE EXCEPTION 'ya son un duo'; END IF;
  IF v_my_team IS NOT NULL AND v_target_team IS NOT NULL THEN RAISE EXCEPTION 'uno de los dos ya esta en un duo incompleto; sal de el primero'; END IF;
  IF EXISTS (SELECT 1 FROM public.match_team_members mm WHERE mm.match_id=p_match_id AND mm.player_id IN (v_me,p_target_player_id)
             AND (SELECT count(*) FROM public.match_team_members x WHERE x.team_id=mm.team_id) >= 2) THEN
    RAISE EXCEPTION 'uno de los dos ya tiene duo completo'; END IF;
  INSERT INTO public.match_duo_requests(match_id,from_player_id,to_player_id) VALUES (p_match_id,v_me,p_target_player_id)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'ya hay una solicitud pendiente entre ustedes';
END $$;

CREATE OR REPLACE FUNCTION public.player_duo_requests(p_match_id uuid, p_token text)
RETURNS TABLE(id uuid, from_player_id bigint, to_player_id bigint, status text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_me bigint := public.duo_player(p_token);
BEGIN
  RETURN QUERY SELECT r.id,r.from_player_id,r.to_player_id,r.status,r.created_at
    FROM public.match_duo_requests r
    WHERE r.match_id=p_match_id AND r.status='pending' AND v_me IN (r.from_player_id,r.to_player_id)
    ORDER BY r.created_at;
END $$;

CREATE OR REPLACE FUNCTION public.player_duo_respond(p_request_id uuid, p_accept boolean, p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_me bigint := public.duo_player(p_token); r public.match_duo_requests%ROWTYPE;
  v_m public.matches%ROWTYPE; v_team uuid; v_other_team uuid; v_n int;
BEGIN
  SELECT * INTO r FROM public.match_duo_requests WHERE id=p_request_id FOR UPDATE;
  IF NOT FOUND OR r.status <> 'pending' THEN RAISE EXCEPTION 'solicitud no vigente'; END IF;
  IF r.to_player_id <> v_me THEN RAISE EXCEPTION 'solo el invitado puede responder'; END IF;
  IF NOT p_accept THEN
    UPDATE public.match_duo_requests SET status='declined',responded_at=now() WHERE id=r.id; RETURN;
  END IF;
  SELECT * INTO v_m FROM public.matches WHERE id=r.match_id;
  IF v_m.duo_closed OR v_m.status <> 'open' THEN RAISE EXCEPTION 'inscripciones de duos cerradas'; END IF;
  IF (SELECT count(*) FROM public.match_registrations WHERE match_id=r.match_id AND player_id IN (r.from_player_id,r.to_player_id) AND status IN ('confirmed','approved')) <> 2 THEN
    RAISE EXCEPTION 'ambos deben estar inscritos y confirmados'; END IF;
  SELECT team_id INTO v_team FROM public.match_team_members WHERE match_id=r.match_id AND player_id=r.from_player_id;
  SELECT team_id INTO v_other_team FROM public.match_team_members WHERE match_id=r.match_id AND player_id=r.to_player_id;
  IF v_team IS NOT NULL AND v_other_team IS NOT NULL AND v_team <> v_other_team THEN
    RAISE EXCEPTION 'uno de los dos ya esta en otro duo incompleto'; END IF;
  v_team := coalesce(v_team, v_other_team);
  IF v_team IS NULL THEN
    SELECT t.id INTO v_team FROM public.match_teams t WHERE t.match_id=r.match_id AND coalesce(t.max_members,2)=2
      AND NOT EXISTS (SELECT 1 FROM public.match_team_members mm WHERE mm.team_id=t.id)
      ORDER BY t.sort_order LIMIT 1 FOR UPDATE;
    IF v_team IS NULL THEN
      SELECT count(*)+1 INTO v_n FROM public.match_teams WHERE match_id=r.match_id;
      INSERT INTO public.match_teams(match_id,name,sort_order,max_members)
      VALUES (r.match_id,'Dúo '||v_n,v_n,2) RETURNING id INTO v_team;
    END IF;
  END IF;
  INSERT INTO public.match_team_members(match_id,team_id,player_id,added_by) VALUES (r.match_id,v_team,r.from_player_id,'duo')
    ON CONFLICT (match_id,player_id) DO NOTHING;
  INSERT INTO public.match_team_members(match_id,team_id,player_id,added_by) VALUES (r.match_id,v_team,r.to_player_id,'duo')
    ON CONFLICT (match_id,player_id) DO NOTHING;
  UPDATE public.match_duo_requests SET status='accepted',responded_at=now() WHERE id=r.id;
  UPDATE public.match_duo_requests SET status='cancelled',responded_at=now()
   WHERE match_id=r.match_id AND status='pending' AND id<>r.id
     AND (from_player_id IN (r.from_player_id,r.to_player_id) OR to_player_id IN (r.from_player_id,r.to_player_id));
END $$;

CREATE OR REPLACE FUNCTION public.player_duo_cancel(p_request_id uuid, p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_me bigint := public.duo_player(p_token);
BEGIN
  UPDATE public.match_duo_requests SET status='cancelled',responded_at=now()
   WHERE id=p_request_id AND status='pending' AND from_player_id=v_me;
  IF NOT FOUND THEN RAISE EXCEPTION 'solicitud no vigente'; END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.player_duo_request(uuid,bigint,text) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.player_duo_requests(uuid,text) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.player_duo_respond(uuid,boolean,text) TO anon,authenticated;
GRANT EXECUTE ON FUNCTION public.player_duo_cancel(uuid,text) TO anon,authenticated;

-- En modo dúos nadie entra ni mete a otro sin confirmación; cerrado = bloqueado.
CREATE OR REPLACE FUNCTION public.player_join_team(p_match_id uuid, p_team_id uuid, p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_player bigint := public.duo_player(p_token); v_m public.matches%ROWTYPE;
BEGIN
  SELECT * INTO v_m FROM public.matches WHERE id=p_match_id;
  IF NOT FOUND OR NOT coalesce(v_m.use_teams,false) THEN RAISE EXCEPTION 'esta partida no usa equipos'; END IF;
  IF v_m.duo_mode THEN RAISE EXCEPTION 'en duos se entra con solicitud confirmada por tu companero'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_teams WHERE id=p_team_id AND match_id=p_match_id) THEN RAISE EXCEPTION 'equipo no valido para esta partida'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_registrations WHERE match_id=p_match_id AND player_id=v_player AND status IN ('confirmed','approved')) THEN
    RAISE EXCEPTION 'debes estar registrado en la partida'; END IF;
  DELETE FROM public.match_team_members WHERE match_id=p_match_id AND player_id=v_player AND team_id<>p_team_id;
  INSERT INTO public.match_team_members(match_id,team_id,player_id,added_by) VALUES (p_match_id,p_team_id,v_player,'player')
  ON CONFLICT (team_id,player_id) DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION public.player_leave_team(p_match_id uuid, p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_player bigint := public.duo_player(p_token); v_closed boolean;
BEGIN
  SELECT duo_closed INTO v_closed FROM public.matches WHERE id=p_match_id;
  IF coalesce(v_closed,false) THEN RAISE EXCEPTION 'duos cerrados por la organizacion'; END IF;
  DELETE FROM public.match_team_members WHERE match_id=p_match_id AND player_id=v_player;
  UPDATE public.match_duo_requests SET status='cancelled',responded_at=now()
   WHERE match_id=p_match_id AND status='pending' AND v_player IN (from_player_id,to_player_id);
END $$;

NOTIFY pgrst, 'reload schema';

CREATE OR REPLACE FUNCTION public.player_invite_to_team(p_match_id uuid,p_team_id uuid,p_target_player_id integer,p_token text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_caller bigint := public.duo_player(p_token); v_m public.matches%ROWTYPE;
BEGIN
  SELECT * INTO v_m FROM public.matches WHERE id=p_match_id;
  IF NOT FOUND OR NOT v_m.use_teams THEN RAISE EXCEPTION 'esta partida no usa equipos'; END IF;
  IF v_m.duo_mode THEN RAISE EXCEPTION 'en duos tu companero debe confirmar la solicitud'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_teams WHERE id=p_team_id AND match_id=p_match_id) THEN RAISE EXCEPTION 'equipo no valido para esta partida'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_team_members WHERE team_id=p_team_id AND player_id=v_caller) THEN RAISE EXCEPTION 'solo los miembros del equipo pueden invitar'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.match_registrations WHERE match_id=p_match_id AND player_id=p_target_player_id AND status IN ('confirmed','approved')) THEN
    RAISE EXCEPTION 'ese jugador no esta registrado (o no confirmado) en la partida'; END IF;
  INSERT INTO public.match_team_members(match_id,team_id,player_id,added_by) VALUES (p_match_id,p_team_id,p_target_player_id,'player');
END $$;
GRANT EXECUTE ON FUNCTION public.player_invite_to_team(uuid,uuid,integer,text) TO anon,authenticated;
NOTIFY pgrst, 'reload schema';
