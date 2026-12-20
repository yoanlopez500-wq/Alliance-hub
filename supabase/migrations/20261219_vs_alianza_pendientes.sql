-- Vs de alianzas: quien se inscribe por enlace y no pertenece a ninguna de
-- las dos alianzas queda pendiente de confirmación. No ocupa cupo, no entra
-- en plantilla/equipo ni ve credenciales hasta que un admin lo aprueba y lo
-- asigna a un equipo. Miembro de la alianza correspondiente: confirmado
-- directo y asignado a su equipo si hay cupo. Selector manual admin: directo.

alter table public.match_teams
  add column if not exists alliance_id uuid references public.alliances(id) on delete set null;

-- Enlazar equipos existentes de duelos: 1º = alianza A/anfitriona, 2º = B.
update public.match_teams t
   set alliance_id = coalesce(m.alliance_a_id, m.alliance_id)
  from public.matches m
 where m.id = t.match_id and m.match_type = 'duel' and t.sort_order = 1
   and t.alliance_id is null;
update public.match_teams t
   set alliance_id = m.alliance_b_id
  from public.matches m
 where m.id = t.match_id and m.match_type = 'duel' and t.sort_order = 2
   and t.alliance_id is null;

create or replace function public.match_is_alliance_vs(p_match_id uuid)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select exists (
    select 1 from public.matches m
     where m.id = p_match_id and m.match_type = 'duel'
       and coalesce(m.use_teams, false) and not coalesce(m.duo_mode, false)
       and (m.alliance_a_id is not null or m.alliance_b_id is not null
            or m.alliance_id is not null)
  );
$$;

-- Equipo del vs que corresponde a la alianza del jugador (membresía aprobada
-- o alianza actual), o null si no pertenece a ninguna de las dos.
create or replace function public.player_vs_team(p_match_id uuid, p_player_id bigint)
returns uuid language sql stable security definer set search_path to 'public'
as $$
  select t.id
    from public.match_teams t
    join public.matches m on m.id = t.match_id
   where t.match_id = p_match_id
     and t.alliance_id is not null
     and t.alliance_id in (m.alliance_a_id, m.alliance_b_id, m.alliance_id)
     and (
       exists (select 1 from public.players p
                where p.id = p_player_id and p.current_alliance_id = t.alliance_id)
       or exists (select 1 from public.alliance_memberships am
                   where am.player_id = p_player_id
                     and am.alliance_id = t.alliance_id
                     and am.status = 'approved')
     )
   order by (t.alliance_id = (select current_alliance_id from public.players
                               where id = p_player_id)) desc,
            t.sort_order
   limit 1;
$$;

-- Decisión de inscripción: estado + equipo automático si procede.
create or replace function public.vs_registration_decision(
  p_match_id uuid, p_player_id bigint,
  out o_status text, out o_team_id uuid)
language plpgsql stable security definer set search_path to 'public'
as $function$
declare v_m public.matches%rowtype; v_team uuid; v_cap int;
begin
  select * into v_m from public.matches where id = p_match_id;
  if not public.match_is_alliance_vs(p_match_id) then
    o_status := case when coalesce(v_m.requires_approval, false)
                     then 'pending' else 'confirmed' end;
    o_team_id := null;
    return;
  end if;
  v_team := public.player_vs_team(p_match_id, p_player_id);
  if v_team is null then
    -- Fuera de ambas alianzas: aplicado, pendiente de confirmación.
    o_status := 'pending'; o_team_id := null; return;
  end if;
  select max_members into v_cap from public.match_teams where id = v_team;
  if v_cap is not null
     and (select count(*) from public.match_team_members where team_id = v_team) >= v_cap then
    o_status := 'pending'; o_team_id := null; return;
  end if;
  if v_m.max_players is not null
     and (select count(*) from public.match_registrations
           where match_id = p_match_id
             and status in ('confirmed','approved')
             and player_id <> p_player_id) >= v_m.max_players then
    o_status := 'pending'; o_team_id := null; return;
  end if;
  o_status := 'confirmed'; o_team_id := v_team;
end $function$;

create or replace function public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text)
returns text language plpgsql security definer set search_path to 'public'
as $function$
declare v_match_status text; v_status text; v_team uuid; v_existing text;
begin
  if not public.verify_player_token(p_player_id, p_token) then
    raise exception 'sesion de jugador invalida';
  end if;
  select status, match_status into v_existing, v_match_status from (
    select r.status, m.status as match_status
      from public.matches m
      left join public.match_registrations r
        on r.match_id = m.id and r.player_id = p_player_id
     where m.id = p_match_id) s;
  if v_match_status is null then raise exception 'partida no encontrada'; end if;
  if v_existing = 'rejected' then
    raise exception 'tu solicitud fue rechazada; contacta a la organizacion';
  end if;
  if v_existing in ('confirmed','approved') then return v_existing; end if;
  perform public.ah_expire_sanctions();
  perform public.assert_player_can_participate(p_player_id, p_match_id);
  if v_match_status <> 'open' then raise exception 'la partida no esta abierta'; end if;
  select o_status, o_team_id into v_status, v_team
    from public.vs_registration_decision(p_match_id, p_player_id);
  insert into public.match_registrations (match_id, player_id, status)
  values (p_match_id, p_player_id, v_status)
  on conflict (match_id, player_id) do update set status = excluded.status;
  if v_status = 'confirmed' and v_team is not null then
    insert into public.match_team_members (match_id, team_id, player_id, added_by)
    values (p_match_id, v_team, p_player_id, 'alliance')
    on conflict (match_id, player_id) do nothing;
  end if;
  return v_status;
end $function$;

create or replace function public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text, p_rules_fingerprint text)
returns text language plpgsql security definer set search_path to 'public'
as $function$
declare v_match record; v_existing text; v_status text; v_team uuid; v_count int;
begin
  if not public.verify_player_token(p_player_id, p_token) then
    raise exception 'sesion de jugador invalida';
  end if;
  if coalesce(trim(p_rules_fingerprint),'') = '' then
    raise exception 'debes aceptar las reglas generales y del evento';
  end if;
  select requires_approval, status, max_players, duo_closed into v_match
    from public.matches where id = p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  select status into v_existing from public.match_registrations
   where match_id = p_match_id and player_id = p_player_id;
  if v_existing in ('confirmed','approved') then
    update public.match_registrations
       set rules_accepted_at = coalesce(rules_accepted_at, now()),
           rules_fingerprint = coalesce(rules_fingerprint, p_rules_fingerprint)
     where match_id = p_match_id and player_id = p_player_id;
    return v_existing;
  end if;
  perform public.ah_expire_sanctions();
  perform public.assert_player_can_participate(p_player_id, p_match_id);
  if v_match.status <> 'open' then raise exception 'la partida no esta abierta'; end if;
  if coalesce(v_match.duo_closed,false) then raise exception 'inscripciones cerradas'; end if;
  if v_existing = 'rejected' then
    raise exception 'tu solicitud fue rechazada; contacta a la organizacion';
  end if;
  select o_status, o_team_id into v_status, v_team
    from public.vs_registration_decision(p_match_id, p_player_id);
  -- Cupos solo cuentan confirmados: un pendiente no ocupa plaza. En partidas
  -- normales sin aprobación se conserva el corte por partida llena.
  if v_status = 'confirmed' and v_match.max_players is not null
     and not public.match_is_alliance_vs(p_match_id) then
    select count(*) into v_count from public.match_registrations
     where match_id = p_match_id and status in ('confirmed','approved')
       and player_id <> p_player_id;
    if v_count >= v_match.max_players then raise exception 'partida llena'; end if;
  end if;
  insert into public.match_registrations
    (match_id, player_id, status, rules_accepted_at, rules_fingerprint)
  values (p_match_id, p_player_id, v_status, now(), p_rules_fingerprint)
  on conflict (match_id, player_id) do update
    set status = excluded.status,
        rules_accepted_at = excluded.rules_accepted_at,
        rules_fingerprint = excluded.rules_fingerprint;
  if v_status = 'confirmed' and v_team is not null then
    insert into public.match_team_members (match_id, team_id, player_id, added_by)
    values (p_match_id, v_team, p_player_id, 'alliance')
    on conflict (match_id, player_id) do nothing;
  end if;
  return v_status;
end $function$;

-- Credenciales: pendiente nunca, sea vs o partida con aprobación.
create or replace function public.match_credentials(
  p_match_id uuid, p_token text, p_share_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_me bigint := public.duo_player(p_token);
  v_m public.matches%rowtype;
  v_reg text;
begin
  perform public.ah_expire_sanctions();
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'partida no encontrada'; end if;
  if v_m.is_private and (p_share_token is null or v_m.share_token is null
                         or p_share_token <> v_m.share_token) then
    raise exception 'partida privada: enlace de invitación no válido';
  end if;
  perform public.assert_player_can_participate(v_me, p_match_id);
  select status into v_reg from public.match_registrations
   where match_id = p_match_id and player_id = v_me;
  if v_reg is null then raise exception 'debes estar inscrito para ver las credenciales'; end if;
  if v_reg not in ('confirmed','approved') then
    raise exception 'tu inscripción aún no está aprobada';
  end if;
  return jsonb_build_object('game_id', v_m.game_id, 'password', v_m.password);
end $function$;

-- En un vs, un jugador solo puede unirse al equipo de su alianza; el externo
-- aprobado por admin queda donde el admin lo asignó (no se cambia solo).
create or replace function public.player_join_team(
  p_match_id uuid, p_team_id uuid, p_token text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_player bigint := public.duo_player(p_token); v_m public.matches%rowtype;
        v_cap int;
begin
  perform public.assert_player_can_participate(v_player, p_match_id);
  select * into v_m from public.matches where id = p_match_id;
  if not found or not coalesce(v_m.use_teams,false) then
    raise exception 'esta partida no usa equipos';
  end if;
  if v_m.duo_mode then
    raise exception 'en duos se entra con solicitud confirmada por tu companero';
  end if;
  select max_members into v_cap from public.match_teams
   where id = p_team_id and match_id = p_match_id;
  if not found then raise exception 'equipo no valido para esta partida'; end if;
  if not exists (select 1 from public.match_registrations
                  where match_id = p_match_id and player_id = v_player
                    and status in ('confirmed','approved')) then
    raise exception 'debes estar registrado y confirmado en la partida';
  end if;
  if public.match_is_alliance_vs(p_match_id)
     and public.player_vs_team(p_match_id, v_player) is distinct from p_team_id then
    raise exception 'en un vs de alianzas solo puedes estar en el equipo de tu alianza; un admin asigna a los externos';
  end if;
  if v_cap is not null
     and not exists (select 1 from public.match_team_members
                      where team_id = p_team_id and player_id = v_player)
     and (select count(*) from public.match_team_members where team_id = p_team_id) >= v_cap then
    raise exception 'equipo lleno';
  end if;
  delete from public.match_team_members
   where match_id = p_match_id and player_id = v_player and team_id <> p_team_id;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (p_match_id, p_team_id, v_player, 'player')
  on conflict (match_id, player_id) do update set team_id = excluded.team_id;
end $function$;

create or replace function public.player_invite_to_team(
  p_match_id uuid, p_team_id uuid, p_target_player_id integer, p_token text)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_caller bigint := public.duo_player(p_token); v_m public.matches%rowtype;
        v_cap int;
begin
  perform public.assert_player_can_participate(v_caller, p_match_id);
  perform public.assert_player_can_participate(p_target_player_id::bigint, p_match_id);
  select * into v_m from public.matches where id = p_match_id;
  if not found or not v_m.use_teams then raise exception 'esta partida no usa equipos'; end if;
  if v_m.duo_mode then
    raise exception 'en duos tu companero debe confirmar la solicitud';
  end if;
  select max_members into v_cap from public.match_teams
   where id = p_team_id and match_id = p_match_id;
  if not found then raise exception 'equipo no valido para esta partida'; end if;
  if not exists (select 1 from public.match_team_members
                  where team_id = p_team_id and player_id = v_caller) then
    raise exception 'solo los miembros del equipo pueden invitar';
  end if;
  if not exists (select 1 from public.match_registrations
                  where match_id = p_match_id and player_id = p_target_player_id
                    and status in ('confirmed','approved')) then
    raise exception 'ese jugador no esta registrado (o no confirmado) en la partida';
  end if;
  if public.match_is_alliance_vs(p_match_id)
     and public.player_vs_team(p_match_id, p_target_player_id::bigint)
         is distinct from p_team_id then
    raise exception 'en un vs de alianzas un externo solo entra si un admin lo aprueba y lo asigna';
  end if;
  if v_cap is not null
     and (select count(*) from public.match_team_members where team_id = p_team_id) >= v_cap then
    raise exception 'equipo lleno';
  end if;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (p_match_id, p_team_id, p_target_player_id, 'player');
end $function$;

-- Aprobación/rechazo admin desde el Panel: asigna equipo y confirma, o rechaza.
create or replace function public.admin_decide_vs_registration(
  p_match_id uuid, p_player_id bigint, p_team_id uuid default null,
  p_approve boolean default true)
returns text language plpgsql security definer set search_path to 'public'
as $function$
declare v_m public.matches%rowtype; v_status text; v_cap int;
begin
  select * into v_m from public.matches where id = p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  if not (public.is_staff()
          or public.is_alliance_coleader(v_m.alliance_id)
          or public.is_alliance_coleader(v_m.alliance_a_id)
          or public.is_alliance_coleader(v_m.alliance_b_id)) then
    raise exception 'sin permiso para decidir inscripciones de esta partida';
  end if;
  select status into v_status from public.match_registrations
   where match_id = p_match_id and player_id = p_player_id for update;
  if v_status is null then raise exception 'inscripción no encontrada'; end if;
  if not p_approve then
    delete from public.match_team_members
     where match_id = p_match_id and player_id = p_player_id;
    update public.match_registrations set status = 'rejected'
     where match_id = p_match_id and player_id = p_player_id;
    return 'rejected';
  end if;
  if p_team_id is null then raise exception 'elige el equipo al aprobar'; end if;
  select max_members into v_cap from public.match_teams
   where id = p_team_id and match_id = p_match_id;
  if not found then raise exception 'equipo no válido para esta partida'; end if;
  if v_cap is not null
     and not exists (select 1 from public.match_team_members
                      where team_id = p_team_id and player_id = p_player_id)
     and (select count(*) from public.match_team_members where team_id = p_team_id) >= v_cap then
    raise exception 'equipo lleno';
  end if;
  if v_m.max_players is not null and v_status not in ('confirmed','approved')
     and (select count(*) from public.match_registrations
           where match_id = p_match_id and status in ('confirmed','approved'))
         >= v_m.max_players then
    raise exception 'partida llena de confirmados';
  end if;
  update public.match_registrations
     set status = 'confirmed', confirmed_at = now()
   where match_id = p_match_id and player_id = p_player_id;
  delete from public.match_team_members
   where match_id = p_match_id and player_id = p_player_id and team_id <> p_team_id;
  insert into public.match_team_members (match_id, team_id, player_id, added_by)
  values (p_match_id, p_team_id, p_player_id, 'panel-admin')
  on conflict (match_id, player_id) do update set team_id = excluded.team_id;
  return 'confirmed';
end $function$;

revoke all on function public.admin_decide_vs_registration(uuid, bigint, uuid, boolean) from public, anon;
grant execute on function public.admin_decide_vs_registration(uuid, bigint, uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
