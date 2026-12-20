-- Vs: aplicar = plantilla provisional visible. Verificación final admin/líder:
-- confirmar (equipo oficial + credenciales) o expulsar. Provisional no ocupa
-- cupo oficial ni ve contraseña.
alter table public.match_registrations
  add column if not exists provisional_team_id uuid references public.match_teams(id) on delete set null;

create or replace function public.vs_registration_decision(
  p_match_id uuid, p_player_id bigint, out o_status text, out o_team_id uuid)
language plpgsql stable security definer set search_path to 'public' as $function$
declare v_m public.matches%rowtype; v_team uuid; v_cap int;
begin
  select * into v_m from public.matches where id=p_match_id;
  if not public.match_is_alliance_vs(p_match_id) then
    o_status:=case when coalesce(v_m.requires_approval,false) then 'pending' else 'confirmed' end;
    o_team_id:=null; return;
  end if;
  v_team:=public.player_vs_team(p_match_id,p_player_id);
  if v_team is null then
    -- Externo: provisional en equipo anfitrión (1º); admin confirma/cambia/expulsa.
    select id into o_team_id from public.match_teams where match_id=p_match_id order by sort_order limit 1;
    o_status:='pending'; return;
  end if;
  select max_members into v_cap from public.match_teams where id=v_team;
  if (v_cap is not null and (select count(*) from public.match_team_members where team_id=v_team)>=v_cap)
     or (v_m.max_players is not null and (select count(*) from public.match_registrations where match_id=p_match_id and status in ('confirmed','approved') and player_id<>p_player_id)>=v_m.max_players) then
    o_status:='pending'; o_team_id:=v_team; return;
  end if;
  o_status:='confirmed'; o_team_id:=v_team;
end $function$;

-- Backfill pendientes actuales.
update public.match_registrations r set provisional_team_id=t.id
from public.match_teams t
where r.status='pending' and r.provisional_team_id is null and t.match_id=r.match_id
  and public.match_is_alliance_vs(r.match_id)
  and t.id=(select id from public.match_teams where match_id=r.match_id order by sort_order limit 1);

create or replace function public.player_register_match(p_match_id uuid,p_player_id bigint,p_token text)
returns text language plpgsql security definer set search_path to 'public' as $function$
declare v_match_status text; v_status text; v_team uuid; v_existing text;
begin
  if not public.verify_player_token(p_player_id,p_token) then raise exception 'sesion de jugador invalida'; end if;
  select status,match_status into v_existing,v_match_status from (
    select r.status,m.status match_status from public.matches m
    left join public.match_registrations r on r.match_id=m.id and r.player_id=p_player_id
    where m.id=p_match_id)s;
  if v_match_status is null then raise exception 'partida no encontrada'; end if;
  if v_existing='rejected' then raise exception 'tu solicitud fue rechazada; contacta a la organizacion'; end if;
  if v_existing in ('confirmed','approved','pending') then return v_existing; end if;
  perform public.ah_expire_sanctions(); perform public.assert_player_can_participate(p_player_id,p_match_id);
  if v_match_status<>'open' then raise exception 'la partida no esta abierta'; end if;
  select o_status,o_team_id into v_status,v_team from public.vs_registration_decision(p_match_id,p_player_id);
  insert into public.match_registrations(match_id,player_id,status,provisional_team_id)
  values(p_match_id,p_player_id,v_status,case when v_status='pending' then v_team end)
  on conflict(match_id,player_id) do update set status=excluded.status,provisional_team_id=excluded.provisional_team_id;
  if v_status='confirmed' and v_team is not null then
    insert into public.match_team_members(match_id,team_id,player_id,added_by) values(p_match_id,v_team,p_player_id,'alliance')
    on conflict(match_id,player_id) do nothing;
  end if;
  return v_status;
end $function$;

create or replace function public.player_register_match(p_match_id uuid,p_player_id bigint,p_token text,p_rules_fingerprint text)
returns text language plpgsql security definer set search_path to 'public' as $function$
declare v_match record; v_existing text; v_status text; v_team uuid; v_count int;
begin
  if not public.verify_player_token(p_player_id,p_token) then raise exception 'sesion de jugador invalida'; end if;
  if coalesce(trim(p_rules_fingerprint),'')='' then raise exception 'debes aceptar las reglas generales y del evento'; end if;
  select requires_approval,status,max_players,duo_closed into v_match from public.matches where id=p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  select status into v_existing from public.match_registrations where match_id=p_match_id and player_id=p_player_id;
  if v_existing in ('confirmed','approved','pending') then
    update public.match_registrations set rules_accepted_at=coalesce(rules_accepted_at,now()),rules_fingerprint=coalesce(rules_fingerprint,p_rules_fingerprint)
    where match_id=p_match_id and player_id=p_player_id; return v_existing;
  end if;
  perform public.ah_expire_sanctions(); perform public.assert_player_can_participate(p_player_id,p_match_id);
  if v_match.status<>'open' then raise exception 'la partida no esta abierta'; end if;
  if coalesce(v_match.duo_closed,false) then raise exception 'inscripciones cerradas'; end if;
  if v_existing='rejected' then raise exception 'tu solicitud fue rechazada; contacta a la organizacion'; end if;
  select o_status,o_team_id into v_status,v_team from public.vs_registration_decision(p_match_id,p_player_id);
  if v_status='confirmed' and v_match.max_players is not null and not public.match_is_alliance_vs(p_match_id) then
    select count(*) into v_count from public.match_registrations where match_id=p_match_id and status in ('confirmed','approved') and player_id<>p_player_id;
    if v_count>=v_match.max_players then raise exception 'partida llena'; end if;
  end if;
  insert into public.match_registrations(match_id,player_id,status,provisional_team_id,rules_accepted_at,rules_fingerprint)
  values(p_match_id,p_player_id,v_status,case when v_status='pending' then v_team end,now(),p_rules_fingerprint)
  on conflict(match_id,player_id) do update set status=excluded.status,provisional_team_id=excluded.provisional_team_id,
    rules_accepted_at=excluded.rules_accepted_at,rules_fingerprint=excluded.rules_fingerprint;
  if v_status='confirmed' and v_team is not null then
    insert into public.match_team_members(match_id,team_id,player_id,added_by) values(p_match_id,v_team,p_player_id,'alliance')
    on conflict(match_id,player_id) do nothing;
  end if;
  return v_status;
end $function$;

create or replace function public.admin_decide_vs_registration(
  p_match_id uuid,p_player_id bigint,p_team_id uuid default null,p_approve boolean default true)
returns text language plpgsql security definer set search_path to 'public' as $function$
declare v_m public.matches%rowtype; v_status text; v_cap int;
begin
  select * into v_m from public.matches where id=p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  if not (public.is_staff() or public.is_alliance_coleader(v_m.alliance_id)
       or public.is_alliance_coleader(v_m.alliance_a_id) or public.is_alliance_coleader(v_m.alliance_b_id)) then
    raise exception 'sin permiso para decidir inscripciones de esta partida'; end if;
  select status into v_status from public.match_registrations where match_id=p_match_id and player_id=p_player_id for update;
  if v_status is null then raise exception 'inscripción no encontrada'; end if;
  if not p_approve then
    delete from public.match_team_members where match_id=p_match_id and player_id=p_player_id;
    update public.match_registrations set status='rejected',provisional_team_id=null where match_id=p_match_id and player_id=p_player_id;
    return 'rejected';
  end if;
  if p_team_id is null then raise exception 'elige el equipo al aprobar'; end if;
  select max_members into v_cap from public.match_teams where id=p_team_id and match_id=p_match_id;
  if not found then raise exception 'equipo no válido para esta partida'; end if;
  if v_cap is not null and not exists(select 1 from public.match_team_members where team_id=p_team_id and player_id=p_player_id)
     and (select count(*) from public.match_team_members where team_id=p_team_id)>=v_cap then raise exception 'equipo lleno'; end if;
  if v_m.max_players is not null and v_status not in ('confirmed','approved')
     and (select count(*) from public.match_registrations where match_id=p_match_id and status in ('confirmed','approved'))>=v_m.max_players then
    raise exception 'partida llena de confirmados'; end if;
  update public.match_registrations set status='confirmed',confirmed_at=now(),provisional_team_id=null
   where match_id=p_match_id and player_id=p_player_id;
  delete from public.match_team_members where match_id=p_match_id and player_id=p_player_id and team_id<>p_team_id;
  insert into public.match_team_members(match_id,team_id,player_id,added_by) values(p_match_id,p_team_id,p_player_id,'panel-admin')
  on conflict(match_id,player_id) do update set team_id=excluded.team_id;
  return 'confirmed';
end $function$;
notify pgrst,'reload schema';
