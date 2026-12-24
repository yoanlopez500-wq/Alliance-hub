-- P1 del crítico antes de soltar el Panel a líderes (24 dic 2026).
-- Mismo SQL en panel-de-alianzas (0027) y en Alliance-hub
-- (20261224_panel_partidas_p1.sql); idempotente.
--
-- Resumen:
-- * matches deja de ser enumerable: anon/authenticated solo listan
--   partidas públicas abiertas/cerradas/en curso (y finalizadas
--   públicas); privada/borrador/interna/cancelada solo la ven staff,
--   creador, co-líderes de anfitriona/A/B y líderes del Panel con
--   permiso en la sección vinculada. La ficha exacta (slug + token si
--   privada) va por public_match_get, no por lectura directa.
-- * Enlaces cortos solo por RPC validada (destino interno, propiedad,
--   reutilización entre líderes); resolver rechaza destinos externos,
--   tokens viejos y partidas borrador/canceladas.
-- * Cambiar privacidad rota el token y revoca los cortos que ya no
--   deben valer.
-- * RPC del Panel: no suplantar anfitriona/A/evento/reglas/categoría/
--   tipo; rival B legítimo sí; no materializar rival/reglas sin su
--   vinculación previa (salvo staff); equipos/dúos validados.
-- * Buckets de portadas no enumerables por API y subida restringida.

begin;

-- ---------- helpers de visibilidad ----------
create or replace function public.match_is_publicly_listable(
  p_status text, p_match_type text, p_is_private boolean)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(p_is_private, false) = false
     and coalesce(p_match_type, '') <> 'internal'
     and p_status in ('open', 'closed', 'in_progress')
$$;

create or replace function public.match_can_view_row(
  p_alliance_id uuid, p_alliance_a_id uuid, p_alliance_b_id uuid,
  p_created_by uuid)
returns boolean language sql stable security definer
set search_path = public as $$
  select public.is_staff()
      or (auth.uid() is not null and p_created_by = auth.uid())
      or public.is_alliance_coleader(p_alliance_id)
      or public.is_alliance_coleader(p_alliance_a_id)
      or public.is_alliance_coleader(p_alliance_b_id)
      or exists (
        select 1 from public.census_sections s
         where s.alliancehub_alliance_id in
                 (p_alliance_id, p_alliance_a_id, p_alliance_b_id)
           and public.census_has_any_permission(s.id, array[
                 'matches.manage', 'events.manage', 'matches.view_vs_ids',
                 'matches.record_result', 'duels.challenge',
                 'duels.respond', 'duels.lineup']))
$$;

create or replace function public.match_can_view_id(p_match_id uuid)
returns boolean language sql stable security definer
set search_path = public as $$
  select exists (
    select 1 from public.matches m
     where m.id = p_match_id
       and (public.match_is_publicly_listable(m.status, m.match_type, m.is_private)
            or (m.status = 'finished'
                and coalesce(m.is_private, false) = false
                and coalesce(m.match_type, '') <> 'internal')
            or public.match_can_view_row(
                 m.alliance_id, m.alliance_a_id, m.alliance_b_id, m.created_by)))
$$;

-- ¿Puede gestionar (editar/estado) esta partida desde el Panel?
-- Anfitriona o lado A; el rival B solo ve/anuncia/enlaza.
create or replace function public.census_panel_match_is_mine(
  p_section uuid, p_match public.matches)
returns boolean language plpgsql stable security definer
set search_path = public as $$
declare v_alliance uuid;
begin
  if public.is_staff() then return true; end if;
  if p_section is null then return false; end if;
  if not exists (select 1 from public.census_sections
                  where id = p_section and verified) then
    return false;
  end if;
  v_alliance := public.census_panel_match_section_alliance(p_section);
  return v_alliance is not null
     and v_alliance in (p_match.alliance_id, p_match.alliance_a_id);
end $$;

create or replace function public.census_panel_can_manage_matches(p_section uuid)
returns boolean language plpgsql stable security definer
set search_path = public as $$
begin
  if public.is_staff() then return true; end if;
  if p_section is null then return false; end if;
  return public.census_has_permission(p_section, 'matches.manage')
     and exists (select 1 from public.census_sections
                  where id = p_section and verified);
end $$;

-- ---------- RLS matches: nada enumerable que no sea público ----------
drop policy if exists "Allow public read on matches" on public.matches;
drop policy if exists "matches_public_read" on public.matches;
drop policy if exists "matches_select" on public.matches;
drop policy if exists "matches_select_public_or_manager" on public.matches;
create policy "matches_select_public_or_manager" on public.matches
  for select to anon, authenticated
  using (
    public.match_is_publicly_listable(status, match_type, is_private)
    or (status = 'finished' and coalesce(is_private, false) = false
        and coalesce(match_type, '') <> 'internal')
    or public.match_can_view_row(
         alliance_id, alliance_a_id, alliance_b_id, created_by));

-- anon nunca escribe directo; authenticated conserva insert/update/delete
-- acotados por RLS + trigger anti-suplantación de abajo.
revoke insert, update, delete, truncate, references, trigger
  on public.matches from anon;
revoke truncate, references, trigger on public.matches from authenticated;
-- game_id/password/share_token siguen sin grant de columna a nadie.

-- Vista pública: solo listables (abierta/cerrada/en curso, no interna,
-- no privada). Finalizadas quedan fuera de la lista, como antes.
create or replace view public.public_matches_view as
  select id, name, match_type, status, alliance_id, alliance_a_id,
         alliance_b_id, league_id, max_players, winners_declared,
         requires_approval, is_private, created_at, category, image_url,
         event_id, slug, starts_at, starts_mode, starts_label, map_name,
         game_speed, description, use_teams, duo_mode, duo_closed
    from public.matches
   where public.match_is_publicly_listable(status, match_type, is_private);
grant select on public.public_matches_view to anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on public.public_matches_view from anon, authenticated;

-- El conteo de salas de un evento solo suma salas públicas listables.
create or replace view public.public_match_events_view as
  select e.id, e.name, e.description, e.image_url, e.start_date,
         e.end_date, e.status, e.match_type, e.is_official,
         e.organizer_alliance_id, e.created_at,
         count(m.id) as room_count,
         coalesce(sum(m.max_players), 0)::bigint as max_players,
         coalesce(sum(rc.confirmed), 0)::numeric as registered_players,
         e.slug
    from public.match_events e
    left join public.matches m
      on m.event_id = e.id
     and public.match_is_publicly_listable(m.status, m.match_type, m.is_private)
    left join lateral (
      select count(*) as confirmed from public.match_registrations r
       where r.match_id = m.id and r.status = 'confirmed') rc on true
   group by e.id;
grant select on public.public_match_events_view to anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on public.public_match_events_view from anon, authenticated;

-- Equipos/inscritos/miembros: misma frontera que la partida.
drop policy if exists "Allow public read on match_registrations"
  on public.match_registrations;
drop policy if exists "match_registrations_select_visible"
  on public.match_registrations;
create policy "match_registrations_select_visible"
  on public.match_registrations
  for select to anon, authenticated
  using (public.match_can_view_id(match_id));
drop policy if exists "match_teams_select" on public.match_teams;
drop policy if exists "match_teams_select_visible" on public.match_teams;
create policy "match_teams_select_visible" on public.match_teams
  for select to anon, authenticated
  using (public.match_can_view_id(match_id));
drop policy if exists "match_team_members_select" on public.match_team_members;
drop policy if exists "match_team_members_select_visible"
  on public.match_team_members;
create policy "match_team_members_select_visible"
  on public.match_team_members
  for select to anon, authenticated
  using (public.match_can_view_id(match_id));
revoke insert, update, delete, truncate, references, trigger
  on public.match_registrations, public.match_teams,
     public.match_team_members from anon;
revoke truncate, references, trigger
  on public.match_registrations, public.match_teams,
     public.match_team_members from authenticated;

-- ---------- ficha exacta por RPC (GamePage/Register no leen la tabla) ----------
create or replace function public.public_match_get(
  p_ref text, p_share_token text default null,
  p_player_token text default null)
returns jsonb language plpgsql security definer
set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_manager boolean;
  v_player bigint;
  v_reg text;
begin
  if p_ref is null or trim(p_ref) = '' then
    return jsonb_build_object('found', false);
  end if;
  if trim(p_ref) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select * into v_m from public.matches where id = trim(p_ref)::uuid;
  else
    select * into v_m from public.matches where slug = lower(trim(p_ref));
  end if;
  if not found then return jsonb_build_object('found', false); end if;

  v_manager := public.match_can_view_row(
    v_m.alliance_id, v_m.alliance_a_id, v_m.alliance_b_id, v_m.created_by);

  -- Borrador/cancelada/archivada: ni con slug exacto, salvo gestión.
  if v_m.status in ('draft', 'cancelled', 'archived') and not v_manager then
    return jsonb_build_object('found', false);
  end if;
  -- Privada: token de invitación obligatorio, salvo gestión.
  if coalesce(v_m.is_private, false) and not v_manager
     and (p_share_token is null or v_m.share_token is null
          or p_share_token <> v_m.share_token::text) then
    return jsonb_build_object('found', true, 'private', true);
  end if;

  if p_player_token is not null and trim(p_player_token) <> '' then
    begin
      v_player := public.duo_player(p_player_token);
    exception when others then
      v_player := null;
    end;
  end if;
  if v_player is not null then
    select status into v_reg from public.match_registrations
     where match_id = v_m.id and player_id = v_player;
  end if;

  return jsonb_build_object(
    'found', true, 'private', false,
    'my_reg_status', v_reg,
    'match', jsonb_build_object(
      'id', v_m.id, 'slug', v_m.slug, 'name', v_m.name,
      'description', v_m.description, 'status', v_m.status,
      'match_type', v_m.match_type, 'category', v_m.category,
      'alliance_id', v_m.alliance_id, 'alliance_a_id', v_m.alliance_a_id,
      'alliance_b_id', v_m.alliance_b_id,
      'is_private', coalesce(v_m.is_private, false),
      'winners_declared', coalesce(v_m.winners_declared, false),
      'requires_approval', coalesce(v_m.requires_approval, false),
      'max_players', v_m.max_players, 'created_at', v_m.created_at,
      'csv_imported', coalesce(v_m.csv_imported, false),
      'is_official', coalesce(v_m.is_official, false),
      'use_global_rules', coalesce(v_m.use_global_rules, true),
      'rules_alliance_id', v_m.rules_alliance_id,
      'custom_rules_text', v_m.custom_rules_text,
      'use_teams', coalesce(v_m.use_teams, false),
      'duo_mode', coalesce(v_m.duo_mode, false),
      'duo_closed', coalesce(v_m.duo_closed, false),
      'starts_at', v_m.starts_at, 'starts_mode', v_m.starts_mode,
      'starts_label', v_m.starts_label, 'map_name', v_m.map_name,
      'game_speed', v_m.game_speed, 'image_url', v_m.image_url,
      'event_id', v_m.event_id,
      'identification_form_enabled',
        coalesce(v_m.identification_form_enabled, false),
      'has_password', coalesce(trim(v_m.password), '') <> '',
      'has_game_id', coalesce(trim(v_m.game_id), '') <> ''),
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'name', t.name, 'color', t.color,
               'sort_order', t.sort_order, 'max_members', t.max_members)
             order by t.sort_order, t.name)
        from public.match_teams t where t.match_id = v_m.id), '[]'::jsonb),
    'team_members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'team_id', tm.team_id, 'player_id', tm.player_id))
        from public.match_team_members tm where tm.match_id = v_m.id),
      '[]'::jsonb),
    'registrations', coalesce((
      select jsonb_agg(jsonb_build_object(
               'player_id', r.player_id, 'nation', r.nation,
               'registered_at', r.registered_at,
               'username', p.current_username, 'player_slug', p.slug)
             order by r.registered_at desc)
        from public.match_registrations r
        left join public.players p on p.id = r.player_id
       where r.match_id = v_m.id
         and r.status in ('confirmed', 'approved')), '[]'::jsonb));
end $$;
revoke execute on function public.public_match_get(text, text, text)
  from public;
grant execute on function public.public_match_get(text, text, text)
  to anon, authenticated;

-- Formulario de identificación: solo lo mínimo, solo si está activo y
-- la partida no es borrador/cancelada/archivada/finalizada.
create or replace function public.match_identification_info(p_ref text)
returns jsonb language plpgsql security definer
set search_path = public as $$
declare v_m public.matches%rowtype;
begin
  if p_ref is null or trim(p_ref) = '' then return null; end if;
  if trim(p_ref) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select * into v_m from public.matches where id = trim(p_ref)::uuid;
  else
    select * into v_m from public.matches where slug = lower(trim(p_ref));
  end if;
  if not found
     or not coalesce(v_m.identification_form_enabled, false)
     or v_m.status not in ('open', 'closed', 'in_progress') then
    return null;
  end if;
  return jsonb_build_object('id', v_m.id, 'slug', v_m.slug,
    'name', v_m.name, 'identification_form_enabled', true,
    'status', v_m.status, 'starts_at', v_m.starts_at,
    'starts_mode', v_m.starts_mode, 'starts_label', v_m.starts_label,
    'map_name', v_m.map_name, 'game_speed', v_m.game_speed,
    'image_url', v_m.image_url);
end $$;
revoke execute on function public.match_identification_info(text) from public;
grant execute on function public.match_identification_info(text)
  to anon, authenticated;

-- Partidas de la alianza del jugador identificado (token verificado en
-- servidor; antes el cliente mandaba un player_id de localStorage).
-- Sin privadas ni borrador/cancelada: la interna no privada sí sale.
create or replace function public.player_alliance_matches(p_token text)
returns jsonb language plpgsql security definer
set search_path = public as $$
declare v_player bigint; v_alliance uuid;
begin
  begin
    v_player := public.duo_player(p_token);
  exception when others then
    return '[]'::jsonb;
  end;
  select current_alliance_id into v_alliance
    from public.players where id = v_player;
  if v_alliance is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', m.id, 'slug', m.slug, 'name', m.name, 'status', m.status,
             'match_type', m.match_type, 'category', m.category,
             'alliance_id', m.alliance_id,
             'alliance_a_id', m.alliance_a_id,
             'alliance_b_id', m.alliance_b_id,
             'max_players', m.max_players, 'created_at', m.created_at,
             'event_id', m.event_id, 'starts_at', m.starts_at,
             'starts_mode', m.starts_mode, 'starts_label', m.starts_label,
             'map_name', m.map_name, 'game_speed', m.game_speed,
             'image_url', m.image_url)
           order by m.created_at desc)
      from (select * from public.matches
             where alliance_id = v_alliance
               and coalesce(is_private, false) = false
               and status in ('open', 'closed', 'in_progress')
             order by created_at desc limit 50) m), '[]'::jsonb);
end $$;
revoke execute on function public.player_alliance_matches(text) from public;
grant execute on function public.player_alliance_matches(text)
  to anon, authenticated;

-- Mis inscripciones con token verificado (antes: player_id a pelo).
create or replace function public.player_my_registrations(p_token text)
returns jsonb language plpgsql security definer
set search_path = public as $$
declare v_player bigint;
begin
  begin
    v_player := public.duo_player(p_token);
  exception when others then
    return '[]'::jsonb;
  end;
  return coalesce((
    select jsonb_agg(x.obj order by x.registered_at desc)
      from (select r.registered_at, jsonb_build_object(
                     'id', r.id, 'status', r.status,
                     'registered_at', r.registered_at,
                     'match', jsonb_build_object(
                       'id', m.id, 'slug', m.slug, 'name', m.name,
                       'status', m.status, 'match_type', m.match_type,
                       'starts_at', m.starts_at,
                       'starts_mode', m.starts_mode,
                       'starts_label', m.starts_label,
                       'map_name', m.map_name,
                       'game_speed', m.game_speed,
                       'image_url', m.image_url)) as obj
              from public.match_registrations r
              join public.matches m on m.id = r.match_id
             where r.player_id = v_player
             order by r.registered_at desc limit 20) x), '[]'::jsonb);
end $$;
revoke execute on function public.player_my_registrations(text) from public;
grant execute on function public.player_my_registrations(text)
  to anon, authenticated;

-- Inscribirse en privada exige el token de invitación. La firma vieja
-- (sin token) delega con null: en privada rechaza, en pública igual.
create or replace function public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text,
  p_rules_fingerprint text, p_share_token text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_match record; v_existing text; v_status text; v_team uuid; v_count int;
begin
  if not public.verify_player_token(p_player_id, p_token) then
    raise exception 'sesion de jugador invalida';
  end if;
  if coalesce(trim(p_rules_fingerprint), '') = '' then
    raise exception 'debes aceptar las reglas generales y del evento';
  end if;
  select requires_approval, status, max_players, duo_closed,
         is_private, share_token
    into v_match from public.matches where id = p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  if coalesce(v_match.is_private, false)
     and (p_share_token is null or v_match.share_token is null
          or p_share_token <> v_match.share_token::text) then
    raise exception 'partida privada: enlace de invitación no válido';
  end if;
  select status into v_existing from public.match_registrations
   where match_id = p_match_id and player_id = p_player_id;
  if v_existing in ('confirmed', 'approved', 'pending') then
    update public.match_registrations
       set rules_accepted_at = coalesce(rules_accepted_at, now()),
           rules_fingerprint = coalesce(rules_fingerprint, p_rules_fingerprint)
     where match_id = p_match_id and player_id = p_player_id;
    return v_existing;
  end if;
  perform public.ah_expire_sanctions();
  perform public.assert_player_can_participate(p_player_id, p_match_id);
  if v_match.status <> 'open' then
    raise exception 'la partida no esta abierta';
  end if;
  if coalesce(v_match.duo_closed, false) then
    raise exception 'inscripciones cerradas';
  end if;
  if v_existing = 'rejected' then
    raise exception 'tu solicitud fue rechazada; contacta a la organizacion';
  end if;
  select o_status, o_team_id into v_status, v_team
    from public.vs_registration_decision(p_match_id, p_player_id);
  if v_status = 'confirmed' and v_match.max_players is not null
     and not public.match_is_alliance_vs(p_match_id) then
    select count(*) into v_count from public.match_registrations
     where match_id = p_match_id
       and status in ('confirmed', 'approved')
       and player_id <> p_player_id;
    if v_count >= v_match.max_players then
      raise exception 'partida llena';
    end if;
  end if;
  insert into public.match_registrations(
    match_id, player_id, status, provisional_team_id,
    rules_accepted_at, rules_fingerprint)
  values (p_match_id, p_player_id, v_status,
          case when v_status = 'pending' then v_team end,
          now(), p_rules_fingerprint)
  on conflict (match_id, player_id) do update
    set status = excluded.status,
        provisional_team_id = excluded.provisional_team_id,
        rules_accepted_at = excluded.rules_accepted_at,
        rules_fingerprint = excluded.rules_fingerprint;
  if v_status = 'confirmed' and v_team is not null then
    insert into public.match_team_members(match_id, team_id, player_id, added_by)
    values (p_match_id, v_team, p_player_id, 'alliance')
    on conflict (match_id, player_id) do nothing;
  end if;
  return v_status;
end $$;

create or replace function public.player_register_match(
  p_match_id uuid, p_player_id bigint, p_token text,
  p_rules_fingerprint text)
returns text language sql security definer set search_path = public as $$
  select public.player_register_match(
    p_match_id, p_player_id, p_token, p_rules_fingerprint, null)
$$;
revoke execute on function
  public.player_register_match(uuid, bigint, text, text, text) from public;
grant execute on function
  public.player_register_match(uuid, bigint, text, text, text)
  to anon, authenticated;

-- Identificación: no en borrador/cancelada/archivada/finalizada.
create or replace function public.submit_match_identification(
  p_match_id uuid, p_player_id bigint, p_username text,
  p_whatsapp_last4 text, p_signups text[], p_available_until text,
  p_notes text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_enabled boolean; v_status text; v_username text; v_notes text; v_id uuid;
begin
  if not public.rate_limit_check(
       'ident:' || p_match_id::text || ':' || p_player_id::text, 10, 3600) then
    raise exception 'demasiados intentos, inténtalo más tarde';
  end if;
  select m.identification_form_enabled, m.status
    into v_enabled, v_status
    from public.matches m where m.id = p_match_id;
  if not found then raise exception 'partida no encontrada'; end if;
  if not coalesce(v_enabled, false) then
    raise exception 'el formulario no está activo para esta partida';
  end if;
  if v_status not in ('open', 'closed', 'in_progress') then
    raise exception 'esta partida ya no acepta identificaciones';
  end if;
  if p_player_id is null or p_player_id <= 0 then
    raise exception 'ID de jugador inválido';
  end if;
  v_username := btrim(coalesce(p_username, ''));
  if char_length(v_username) < 1 or char_length(v_username) > 60 then
    raise exception 'el nombre de usuario debe tener entre 1 y 60 caracteres';
  end if;
  if p_whatsapp_last4 is null or p_whatsapp_last4 !~ '^[0-9]{4}$' then
    raise exception 'los últimos 4 deben ser 4 dígitos';
  end if;
  if coalesce(array_length(p_signups, 1), 0) < 1
     or not (p_signups <@ array['vs', 'entrenamiento', 'oro', 'solo']::text[]) then
    raise exception 'marca al menos una opción de para qué te apuntas';
  end if;
  if p_available_until not in
       ('solo_este_duelo', 'esta_semana', 'todo_el_mes', 'indefinido') then
    raise exception 'disponibilidad inválida';
  end if;
  v_notes := coalesce(p_notes, '');
  if char_length(v_notes) > 500 then
    raise exception 'las notas no pueden pasar de 500 caracteres';
  end if;
  insert into public.match_identifications(
    match_id, player_id, username, whatsapp_last4, signups,
    available_until, notes)
  values (p_match_id, p_player_id, v_username, p_whatsapp_last4,
          p_signups, p_available_until, v_notes)
  on conflict (match_id, player_id) do update set
    username = excluded.username,
    whatsapp_last4 = excluded.whatsapp_last4,
    signups = excluded.signups,
    available_until = excluded.available_until,
    notes = excluded.notes,
    updated_at = now()
  returning id into v_id;
  return v_id;
end $$;

-- ---------- privacidad: rotar token y revocar cortos ----------
create or replace function public.guard_match_privacy_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(new.is_private, false) and new.share_token is null then
      new.share_token := gen_random_uuid();
    end if;
    return new;
  end if;
  if coalesce(old.is_private, false) is distinct from
     coalesce(new.is_private, false) then
    -- En ambos sentidos el token viejo deja de valer.
    new.share_token := gen_random_uuid();
    if coalesce(new.is_private, false) then
      -- Pública -> privada: los cortos públicos/adivinables mueren.
      update public.short_links set revoked = true
       where match_id = new.id and not revoked;
    else
      -- Privada -> pública: mueren los cortos con token secreto; un
      -- corto con nombre sin token (si existía) sigue valiendo.
      update public.short_links set revoked = true
       where match_id = new.id and not revoked
         and target_url like '%token=%';
    end if;
  elsif coalesce(new.is_private, false) and new.share_token is null then
    new.share_token := gen_random_uuid();
  end if;
  -- Si el slug cambia, los cortos apuntan al slug nuevo (el código
  -- viejo queda como alias).
  if old.slug is not null and new.slug is not null
     and old.slug <> new.slug then
    update public.short_links
       set target_url = replace(target_url,
             '/partidas/' || old.slug, '/partidas/' || new.slug)
     where match_id = new.id
       and target_url like '%/partidas/' || old.slug || '%';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_match_privacy on public.matches;
create trigger trg_guard_match_privacy
  before insert or update on public.matches
  for each row execute function public.guard_match_privacy_change();

-- ---------- anti-suplantación en escritura directa (no RPC del Panel) ----------
-- La RPC del Panel marca la transacción con app.panel_match_rpc=1 y
-- hace sus propias comprobaciones; el resto de authenticated no-staff
-- no puede mover una partida a otra alianza/evento/categoría ni
-- tocar token/creador.
create or replace function public.guard_match_direct_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_staff()
     or coalesce(current_setting('app.panel_match_rpc', true), '') = '1' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.alliance_id is null
       or not public.is_alliance_coleader(new.alliance_id) then
      raise exception 'Solo puedes crear partidas de tu alianza.';
    end if;
    if new.alliance_a_id is not null
       and new.alliance_a_id is distinct from new.alliance_id then
      raise exception 'El lado A debe ser tu alianza.';
    end if;
    if new.category is distinct from 'alliance_hub' then
      raise exception 'La categoría la asigna el staff.';
    end if;
    if new.event_id is not null and not exists (
         select 1 from public.match_events e
          where e.id = new.event_id
            and (e.organizer_alliance_id = new.alliance_id
                 or e.created_by = auth.uid())) then
      raise exception 'Ese evento no es de tu alianza.';
    end if;
    if new.rules_alliance_id is not null
       and new.rules_alliance_id is distinct from new.alliance_id
       and not exists (select 1 from public.alliances a
                        where a.id = new.rules_alliance_id
                          and a.verification_status = 'verified'
                          and coalesce(a.status, 'active') <> 'inactive') then
      raise exception 'Solo puedes usar reglas de alianzas confirmadas.';
    end if;
    new.created_by := auth.uid();
    return new;
  end if;
  if new.alliance_id is distinct from old.alliance_id
     or new.alliance_a_id is distinct from old.alliance_a_id
     or new.alliance_b_id is distinct from old.alliance_b_id
     or new.rules_alliance_id is distinct from old.rules_alliance_id
     or new.event_id is distinct from old.event_id
     or new.category is distinct from old.category
     or new.created_by is distinct from old.created_by
     or new.share_token is distinct from old.share_token
     or new.slug is distinct from old.slug then
    raise exception 'Ese cambio se hace desde el Panel de líderes o con el staff.';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_match_direct_write on public.matches;
create trigger trg_guard_match_direct_write
  before insert or update on public.matches
  for each row execute function public.guard_match_direct_write();

-- ---------- short_links: solo por RPC validada ----------
revoke insert, update, delete, truncate, references, trigger
  on public.short_links from anon, authenticated;
-- select propio se conserva (RLS short_links_select_own).

create or replace function public.short_link_target_ok(p_target text)
returns boolean language sql immutable set search_path = public as $$
  select p_target ~
    '^https://alliancehub\.app/(partidas/[a-z0-9]+(-[a-z0-9]+)*(/identificacion)?(\?token=[0-9a-f-]{36})?|alianzas/[a-z0-9]+(-[a-z0-9]+)*(/identificacion)?|registro/oficial\?code=[A-Za-z0-9_-]+)$'
$$;

create or replace function public.guard_short_link_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.code is not distinct from old.code
     and new.target_url is not distinct from old.target_url
     and new.match_id is not distinct from old.match_id
     and new.alliance_id is not distinct from old.alliance_id
     and new.created_by is not distinct from old.created_by then
    return new; -- clicks/revoked/expires: lo gestionan las RPC
  end if;
  if not public.short_link_target_ok(new.target_url) then
    raise exception 'Destino de enlace corto no permitido.';
  end if;
  if new.code ~* '^(admin|api|login|registro|partidas|alianzas|jugador|reglas|j|panel|alliancehub|soporte|staff)$' then
    raise exception 'Ese nombre de enlace está reservado.';
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_short_link_write on public.short_links;
create trigger trg_guard_short_link_write
  before insert or update on public.short_links
  for each row execute function public.guard_short_link_write();

-- ¿Puede este usuario crear/reutilizar enlaces de esta partida?
create or replace function public.match_can_share(p_match_id uuid)
returns boolean language sql stable security definer
set search_path = public as $$
  select exists (
    select 1 from public.matches m
     where m.id = p_match_id
       and (public.is_staff()
            or (auth.uid() is not null and m.created_by = auth.uid())
            or public.is_alliance_coleader(m.alliance_id)
            or public.is_alliance_coleader(m.alliance_a_id)
            or public.is_alliance_coleader(m.alliance_b_id)
            or exists (
              select 1 from public.census_sections s
               where s.verified
                 and s.alliancehub_alliance_id in
                       (m.alliance_id, m.alliance_a_id, m.alliance_b_id)
                 and public.census_has_permission(s.id, 'matches.manage'))))
$$;

create or replace function public.short_link_create(
  p_target_url text, p_desired_name text, p_match_id uuid default null,
  p_alliance_id uuid default null, p_secret_suffix boolean default false)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_a public.alliances%rowtype;
  v_base text;
  v_code text;
  v_secret boolean := coalesce(p_secret_suffix, false);
  v_existing text;
  v_n int;
  v_path text;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para crear el enlace con nombre.';
  end if;
  if not public.short_link_target_ok(p_target_url) then
    raise exception 'Destino de enlace corto no permitido.';
  end if;
  v_path := substring(p_target_url from '^https://alliancehub\.app(/.*)$');

  if p_match_id is not null then
    select * into v_m from public.matches where id = p_match_id;
    if not found then raise exception 'Partida no encontrada.'; end if;
    if not public.match_can_share(p_match_id) then
      raise exception 'No tienes permiso para enlazar esta partida.';
    end if;
    -- El destino debe ser ESTA partida (slug o uuid, ficha o formulario).
    if v_path not like '/partidas/' || coalesce(v_m.slug, v_m.id::text) || '%'
       and v_path not like '/partidas/' || v_m.id::text || '%' then
      raise exception 'El enlace no apunta a esta partida.';
    end if;
    if coalesce(v_m.is_private, false)
       and v_path not like '%/identificacion' then
      v_secret := true;
      if p_target_url not like '%?token=' || v_m.share_token::text then
        raise exception 'Partida privada: el enlace debe llevar su token de invitación.';
      end if;
    end if;
  elsif p_alliance_id is not null then
    select * into v_a from public.alliances where id = p_alliance_id;
    if not found then raise exception 'Alianza no encontrada.'; end if;
    if not (public.is_staff()
            or public.is_alliance_coleader(p_alliance_id)
            or exists (select 1 from public.census_sections s
                        where s.verified
                          and s.alliancehub_alliance_id = p_alliance_id
                          and public.census_has_permission(
                                s.id, 'matches.manage'))) then
      raise exception 'No tienes permiso para enlazar esta alianza.';
    end if;
    if v_path like '/registro/oficial%' then
      v_secret := true;
      if not exists (
           select 1 from public.admin_invites i
            where i.alliance_id = p_alliance_id
              and not coalesce(i.used, false)
              and (i.expires_at is null or i.expires_at > now())
              and p_target_url like '%?code=' || i.code) then
        raise exception 'Esa invitación no es válida para tu alianza.';
      end if;
    elsif v_path not like '/alianzas/' || coalesce(v_a.slug, v_a.id::text) || '%'
          and v_path not like '/alianzas/' || v_a.id::text || '%' then
      raise exception 'El enlace no apunta a esta alianza.';
    end if;
  else
    raise exception 'El enlace debe pertenecer a una partida o alianza.';
  end if;

  v_base := left(public.ah_slugify(coalesce(p_desired_name, ''), 'enlace'), 70);
  v_base := rtrim(v_base, '-');
  if v_base = '' then v_base := 'enlace'; end if;

  -- Reutilizar el existente correcto, lo haya creado quien lo haya
  -- creado (otro líder de la misma partida no duplica con -2).
  select code into v_existing from public.short_links
   where target_url = p_target_url and not revoked
     and (expires_at is null or expires_at > now())
     and (code = v_base or code like v_base || '-%')
   order by (code = v_base) desc, created_at
   limit 1;
  if v_existing is not null then return v_existing; end if;

  if v_secret then
    for v_n in 1..20 loop
      v_code := v_base || '-' ||
        lower(substr(md5(gen_random_uuid()::text), 1, 6));
      begin
        insert into public.short_links(
          code, target_url, match_id, alliance_id, created_by)
        values (v_code, p_target_url, p_match_id, p_alliance_id, auth.uid());
        return v_code;
      exception when unique_violation then
        -- choque de código: probar otro
      end;
    end loop;
    raise exception 'No se pudo crear el enlace con nombre.';
  end if;

  for v_n in 1..30 loop
    v_code := case when v_n = 1 then v_base
                   else v_base || '-' || v_n::text end;
    begin
      insert into public.short_links(
        code, target_url, match_id, alliance_id, created_by)
      values (v_code, p_target_url, p_match_id, p_alliance_id, auth.uid());
      return v_code;
    exception when unique_violation then
      -- Ese nombre ya existe: si es para este destino, reutilizarlo.
      select code into v_existing from public.short_links
       where code = v_code and target_url = p_target_url and not revoked;
      if v_existing is not null then return v_existing; end if;
    end;
  end loop;
  raise exception 'No se pudo crear el enlace con nombre.';
end $$;
revoke execute on function
  public.short_link_create(text, text, uuid, uuid, boolean) from public, anon;
grant execute on function
  public.short_link_create(text, text, uuid, uuid, boolean)
  to authenticated;

create or replace function public.short_link_revoke(p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_s public.short_links%rowtype;
begin
  select * into v_s from public.short_links where code = p_code;
  if not found then return false; end if;
  if not (public.is_staff() or v_s.created_by = auth.uid()
          or (v_s.match_id is not null
              and public.match_can_share(v_s.match_id))) then
    raise exception 'No tienes permiso para revocar este enlace.';
  end if;
  update public.short_links set revoked = true where code = p_code;
  return true;
end $$;
revoke execute on function public.short_link_revoke(text) from public, anon;
grant execute on function public.short_link_revoke(text) to authenticated;

-- Resolver: solo destinos internos vigentes; token viejo no vale;
-- borrador/cancelada/archivada no resuelve (salvo formulario activo
-- en abierta/cerrada/en curso, que ya exige ese estado).
create or replace function public.resolve_short_link(p_code text)
returns table(target_url text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  update public.short_links s
     set clicks = s.clicks + 1
   where not s.revoked
     and (s.expires_at is null or s.expires_at > now())
     and (s.code = p_code
          or (s.code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
              and s.code = lower(p_code)))
     and public.short_link_target_ok(s.target_url)
     and (s.alliance_id is null or exists (
            select 1 from public.alliances a where a.id = s.alliance_id))
     and (s.match_id is null or exists (
            select 1 from public.matches m
             where m.id = s.match_id
               and m.status in ('open', 'closed', 'in_progress', 'finished')
               and (not coalesce(m.is_private, false)
                    or s.target_url like '%/identificacion'
                    or s.target_url like '%?token=' || m.share_token::text)))
  returning s.target_url;
end $$;

-- ---------- materializar alianzas sin adoptar ajenas ----------
create unique index if not exists census_sections_alliancehub_unique
  on public.census_sections (alliancehub_alliance_id)
  where alliancehub_alliance_id is not null;
create unique index if not exists alliances_slug_unique
  on public.alliances (slug) where slug is not null;

create or replace function public.census_ensure_section_alliance(p_section uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_s public.census_sections%rowtype;
  v_id uuid;
  v_tag text;
  v_base text;
  v_slug text;
  v_n int := 1;
begin
  select * into v_s from public.census_sections
   where id = p_section for update;
  if not found or not v_s.verified then
    raise exception 'Esa alianza del Panel no está confirmada.';
  end if;
  -- Serializa materializaciones del mismo nombre (anti-duplicados).
  perform pg_advisory_xact_lock(
    hashtextextended('ensure-alliance:' ||
      public.normalize_alliance_name(v_s.name), 0));
  select * into v_s from public.census_sections where id = p_section;
  if v_s.alliancehub_alliance_id is not null then
    if exists (select 1 from public.alliances a
                where a.id = v_s.alliancehub_alliance_id
                  and (a.verification_status = 'rejected'
                       or coalesce(a.status, 'active') = 'inactive')) then
      raise exception 'Tu alianza vinculada está rechazada o inactiva en AllianceHub; pide revisión al staff.';
    end if;
    return v_s.alliancehub_alliance_id;
  end if;

  -- Mismo nombre normalizado ya en AllianceHub:
  -- * vinculada a otra sección -> no adoptar ni duplicar.
  -- * confirmada y activa y libre -> vincular esa.
  -- * sin verificar/rechazada/inactiva -> no adoptar ni duplicar;
  --   lo revisa el staff (podría ser suplantación).
  if exists (
       select 1 from public.alliances a
       join public.census_sections s2
         on s2.alliancehub_alliance_id = a.id and s2.id <> p_section
        where public.normalize_alliance_name(a.name)
              = public.normalize_alliance_name(v_s.name)) then
    raise exception 'Ya existe una alianza con ese nombre vinculada a otra sección del Panel; pide revisión al staff.';
  end if;
  select a.id into v_id from public.alliances a
   where public.normalize_alliance_name(a.name)
         = public.normalize_alliance_name(v_s.name)
     and a.verification_status = 'verified'
     and coalesce(a.status, 'active') <> 'inactive'
   order by a.created_at limit 1;
  if v_id is null and exists (
       select 1 from public.alliances a
        where public.normalize_alliance_name(a.name)
              = public.normalize_alliance_name(v_s.name)) then
    raise exception 'Ya existe una alianza con ese nombre sin verificar, rechazada o inactiva en AllianceHub; pide revisión al staff antes de vincularla.';
  end if;

  if v_id is null then
    select upper(string_agg(left(w, 1), '')) into v_base
      from unnest(string_to_array(
             public.normalize_alliance_name(v_s.name), ' ')) as w
     where w <> '';
    if v_base is null or length(v_base) < 2 then
      v_base := upper(left(replace(
        public.normalize_alliance_name(v_s.name), ' ', ''), 3));
    end if;
    v_base := left(v_base, 8);
    v_slug := coalesce(nullif(v_s.slug, ''),
                       public.ah_slugify(v_s.name, 'alianza'));
    if exists (select 1 from public.alliances where slug = v_slug) then
      v_slug := v_slug || '-' || substr(md5(p_section::text), 1, 6);
    end if;
    loop
      v_tag := case when v_n = 1 then v_base
                    else left(v_base, 8) || v_n::text end;
      begin
        insert into public.alliances(
          name, tag, status, verification_status, slug)
        values (v_s.name, v_tag, 'active', 'verified', v_slug)
        returning id into v_id;
        exit;
      exception when unique_violation then
        v_n := v_n + 1;
        if v_n > 50 then
          raise exception 'No se pudo crear la alianza en AllianceHub.';
        end if;
      end;
    end loop;
  end if;

  update public.census_sections
     set alliancehub_alliance_id = v_id
   where id = p_section and alliancehub_alliance_id is null;
  select alliancehub_alliance_id into v_id
    from public.census_sections where id = p_section;
  return v_id;
end $$;

-- Resolver referencia del selector. Una sección ajena sin vincular NO
-- se materializa como rival/reglas sin su confirmación: solo la
-- propia (anfitriona/A) o el staff pueden materializarla.
create or replace function public.census_resolve_panel_alliance(
  p_section uuid, p_ref uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_a public.alliances%rowtype;
  v_s public.census_sections%rowtype;
  v_own uuid := public.census_panel_match_section_alliance(p_section);
begin
  if p_ref is null then return null; end if;
  select * into v_a from public.alliances where id = p_ref;
  if found then
    if v_a.verification_status = 'rejected'
       or coalesce(v_a.status, 'active') = 'inactive' then
      raise exception 'Esa alianza no está disponible (rechazada o inactiva).';
    end if;
    if not public.is_staff()
       and v_a.verification_status <> 'verified'
       and p_ref is distinct from v_own then
      raise exception 'Solo puedes elegir alianzas confirmadas.';
    end if;
    return v_a.id;
  end if;
  select * into v_s from public.census_sections where id = p_ref;
  if found then
    if not v_s.verified then
      raise exception 'Esa alianza del Panel no está confirmada.';
    end if;
    if v_s.alliancehub_alliance_id is not null then
      return public.census_resolve_panel_alliance(
        p_section, v_s.alliancehub_alliance_id);
    end if;
    if public.is_staff() or p_ref = p_section then
      return public.census_ensure_section_alliance(p_ref);
    end if;
    raise exception '«%» está confirmada en el Panel pero aún no vinculada en AllianceHub. No se crea en su nombre: pídele que cree su primera partida desde el Panel (se vincula sola) o que el staff la vincule.', v_s.name;
  end if;
  raise exception 'Alianza no encontrada o no confirmada.';
end $$;

-- Selector: sin section_id ajeno para líderes (solo el propio/staff).
create or replace function public.census_panel_match_alliances(p_section uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_staff boolean := public.is_staff();
begin
  if not v_staff and not (
       p_section is not null
       and exists (select 1 from public.census_sections
                    where id = p_section and verified)
       and public.census_has_permission(p_section, 'matches.manage')) then
    raise exception 'No tienes permiso para elegir alianzas de partidas.';
  end if;
  return coalesce((
    select jsonb_agg(x.obj order by x.name)
    from (
      select a.name, jsonb_build_object(
        'id', a.id, 'name', a.name, 'tag', a.tag,
        'verified', a.verification_status = 'verified',
        'source', 'alliancehub',
        'section_id', case
          when v_staff then (select s.id from public.census_sections s
                              where s.alliancehub_alliance_id = a.id
                              order by s.created_at limit 1)
          when exists (select 1 from public.census_sections s
                        where s.id = p_section
                          and s.alliancehub_alliance_id = a.id)
            then p_section
          else null end
      ) as obj
      from public.alliances a
      where a.verification_status <> 'rejected'
        and coalesce(a.status, 'active') <> 'inactive'
        and (v_staff
             or a.verification_status = 'verified'
             or a.id = public.census_panel_match_section_alliance(p_section))
      union all
      select s.name, jsonb_build_object(
        'id', s.id, 'name', s.name, 'tag', null,
        'verified', true, 'source', 'panel_section',
        'section_id', case when v_staff or s.id = p_section
                           then s.id else null end
      )
      from public.census_sections s
      where s.verified and s.alliancehub_alliance_id is null
    ) x
  ), '[]'::jsonb);
end $$;

-- ---------- lista del Panel (resuelve el vínculo en servidor) ----------
-- Así la primera partida de una sección sin vincular aparece al
-- recargar la lista, sin esperar a que la sesión refresque la sección.
create or replace function public.census_panel_match_list(p_section uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_staff boolean := public.is_staff();
  v_alliance uuid := public.census_panel_match_section_alliance(p_section);
  v_verified boolean := exists (
    select 1 from public.census_sections
     where id = p_section and verified);
begin
  if v_staff and p_section is null then
    null; -- globales
  elsif p_section is null
        or not public.census_has_any_permission(p_section, array[
             'matches.manage', 'events.manage', 'matches.view_vs_ids',
             'matches.record_result']) then
    raise exception 'No tienes permiso para ver las partidas.';
  end if;
  return coalesce((
    select jsonb_agg(x.obj order by x.created_at desc)
    from (
      select m.created_at, jsonb_build_object(
        'id', m.id, 'slug', m.slug, 'name', m.name,
        'description', m.description, 'status', m.status,
        'match_type', m.match_type, 'category', m.category,
        'max_players', m.max_players, 'starts_at', m.starts_at,
        'starts_mode', m.starts_mode, 'starts_label', m.starts_label,
        'map_name', m.map_name, 'game_speed', m.game_speed,
        'image_url', m.image_url,
        'is_private', coalesce(m.is_private, false),
        'alliance_id', m.alliance_id,
        'alliance_a_id', m.alliance_a_id,
        'alliance_b_id', m.alliance_b_id,
        'use_teams', coalesce(m.use_teams, false),
        'duo_mode', coalesce(m.duo_mode, false),
        'duo_closed', coalesce(m.duo_closed, false),
        'can_edit', v_staff or (v_verified and v_alliance is not null
          and v_alliance in (m.alliance_id, m.alliance_a_id)
          and public.census_has_permission(p_section, 'matches.manage')),
        'can_delete', v_staff or (v_verified and v_alliance is not null
          and m.alliance_id = v_alliance
          and public.census_has_permission(p_section, 'matches.manage')),
        'is_rival_b', v_alliance is not null
          and m.alliance_b_id = v_alliance
          and coalesce(m.alliance_id, m.alliance_a_id) is distinct from v_alliance,
        'registeredNames', coalesce((
          select jsonb_agg(coalesce(p.current_username,
                                    'ID ' || r.player_id::text)
                           order by r.registered_at)
            from public.match_registrations r
            left join public.players p on p.id = r.player_id
           where r.match_id = m.id
             and r.status in ('confirmed', 'approved')), '[]'::jsonb),
        'pending', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'player_id', r.player_id,
                   'name', coalesce(p.current_username,
                                    'ID ' || r.player_id::text),
                   'provisional_team_id', r.provisional_team_id)
                 order by r.registered_at)
            from public.match_registrations r
            left join public.players p on p.id = r.player_id
           where r.match_id = m.id and r.status = 'pending'), '[]'::jsonb),
        'teams', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'id', t.id, 'name', t.name,
                   'max_members', t.max_members)
                 order by t.sort_order, t.name)
            from public.match_teams t where t.match_id = m.id),
          '[]'::jsonb)
      ) as obj
      from public.matches m
      where case
              when v_staff and p_section is null
                then m.alliance_id is null
              else v_alliance is not null
               and v_alliance in
                     (m.alliance_id, m.alliance_a_id, m.alliance_b_id)
            end
      order by m.created_at desc
      limit 50
    ) x), '[]'::jsonb);
end $$;
revoke execute on function public.census_panel_match_list(uuid)
  from public, anon;
grant execute on function public.census_panel_match_list(uuid)
  to authenticated;

-- Enlace + descripción segura para anuncio. Rival B sí puede pedirlo
-- (anuncio/enlaces/ver); privada lleva token solo si la sección está
-- confirmada y tiene matches.manage, o staff.
create or replace function public.census_panel_match_link(
  p_section uuid, p_match_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_staff boolean := public.is_staff();
  v_alliance uuid := public.census_panel_match_section_alliance(p_section);
  v_ok boolean;
  v_long text;
  v_short text;
  v_desc text;
begin
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'Partida no encontrada.'; end if;
  v_ok := v_staff or (
    p_section is not null and v_alliance is not null
    and v_alliance in (v_m.alliance_id, v_m.alliance_a_id, v_m.alliance_b_id)
    and exists (select 1 from public.census_sections
                 where id = p_section and verified)
    and public.census_has_permission(p_section, 'matches.manage'));
  if not v_ok then
    raise exception 'No tienes permiso para enlazar esta partida.';
  end if;
  v_long := 'https://alliancehub.app/partidas/' ||
            coalesce(v_m.slug, v_m.id::text) ||
            case when coalesce(v_m.is_private, false)
                 then '?token=' || v_m.share_token::text else '' end;
  if v_m.status in ('open', 'closed', 'in_progress', 'finished') then
    v_short := 'https://alliancehub.app/j/' || public.short_link_create(
      v_long, coalesce(v_m.slug, v_m.name), v_m.id, null,
      coalesce(v_m.is_private, false));
  end if;
  -- Descripción segura: fuera líneas de contraseña y la contraseña/ID
  -- exactos aunque vayan sueltos en el texto.
  v_desc := v_m.description;
  if v_desc is not null then
    select string_agg(line, E'\n') into v_desc
      from unnest(string_to_array(
             replace(v_desc, E'\r\n', E'\n'), E'\n')) as line
     where line !~* '(contrase|password|passwd|clave\s*(de\s*)?(la\s*)?partida)\s*[:=]';
    if v_m.password is not null and length(v_m.password) >= 3 then
      v_desc := replace(v_desc, v_m.password, '🔒');
    end if;
    if v_m.game_id is not null and length(v_m.game_id) >= 5 then
      v_desc := replace(v_desc, v_m.game_id, '🔒');
    end if;
  end if;
  return jsonb_build_object(
    'id', v_m.id, 'slug', v_m.slug, 'status', v_m.status,
    'match_type', v_m.match_type,
    'is_private', coalesce(v_m.is_private, false),
    'long_url', v_long, 'short_url', v_short,
    'safe_description', v_desc);
end $$;
revoke execute on function public.census_panel_match_link(uuid, uuid)
  from public, anon;
grant execute on function public.census_panel_match_link(uuid, uuid)
  to authenticated;

-- ---------- crear / editar endurecido ----------
create or replace function public.census_panel_match_upsert(
  p_section uuid, p_match_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_existing public.matches%rowtype;
  v_staff boolean := public.is_staff();
  v_section_alliance uuid :=
    public.census_panel_match_section_alliance(p_section);
  v_creds boolean := public.census_panel_can_see_credentials(p_section);
  v_name text := nullif(trim(coalesce(p_payload->>'name', '')), '');
  v_status text := coalesce(nullif(p_payload->>'status', ''), 'draft');
  v_mode text := coalesce(nullif(p_payload->>'starts_mode', ''), 'tba');
  v_max int := nullif(p_payload->>'max_players', '')::int;
  v_duo boolean := coalesce((p_payload->>'duo_mode')::boolean, false);
  v_teams boolean :=
    coalesce((p_payload->>'use_teams')::boolean, false) or v_duo;
  v_type text := nullif(p_payload->>'match_type', '');
  v_category text := nullif(p_payload->>'category', '');
  v_private boolean;
  v_host uuid; v_a uuid; v_b uuid; v_rules uuid; v_event uuid;
  v_ref uuid;
  v_team jsonb; v_team_id uuid; v_keep uuid[] := array[]::uuid[];
  v_idx int := 0;
  v_team_count int := 0;
  v_cap_sum int := 0;
  v_cap int;
  v_confirmed int := 0;
  v_game_id text;
  v_password text;
  v_type_scope text; v_type_alliance uuid;
begin
  perform set_config('app.panel_match_rpc', '1', true);
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel (falta matches.manage o tu alianza no está confirmada).';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'Escribe el nombre de la partida (máximo 120 caracteres).';
  end if;
  if v_status not in
       ('draft', 'open', 'closed', 'in_progress', 'finished', 'cancelled') then
    raise exception 'Estado no válido.';
  end if;
  if v_mode not in ('exact', 'soon', 'tba') then
    raise exception 'Modo de fecha no válido.';
  end if;
  if v_mode = 'exact' and nullif(p_payload->>'starts_at', '') is null then
    raise exception 'Fecha exacta: elige fecha y hora, o cambia el modo a próximamente / por anunciar.';
  end if;
  if v_max is not null and (v_max <= 0 or v_max > 10000) then
    raise exception 'El cupo debe ser un número positivo.';
  end if;
  if v_duo and v_max is not null and v_max % 2 <> 0 then
    raise exception 'En modo dúos el cupo debe ser par (equipos de 2).';
  end if;
  if char_length(coalesce(p_payload->>'description', '')) > 4000
     or char_length(coalesce(p_payload->>'custom_rules_text', '')) > 20000
     or char_length(coalesce(p_payload->>'starts_label', '')) > 80
     or char_length(coalesce(p_payload->>'map_name', '')) > 80
     or char_length(coalesce(p_payload->>'game_speed', '')) > 40 then
    raise exception 'Algún texto supera el límite permitido.';
  end if;
  if nullif(p_payload->>'image_url', '') is not null
     and (p_payload->>'image_url' !~ '^https://'
          or char_length(p_payload->>'image_url') > 500) then
    raise exception 'La imagen debe ser una URL https.';
  end if;

  if p_match_id is not null then
    select * into v_existing from public.matches
     where id = p_match_id for update;
    if not found then raise exception 'Partida no encontrada.'; end if;
    if not public.census_panel_match_is_mine(p_section, v_existing) then
      raise exception 'Esa partida no es de tu alianza (el rival solo puede verla y anunciarla).';
    end if;
  end if;
  -- matches.max_players es NOT NULL: sin cupo en el formulario se
  -- conserva el guardado o se usa 31 (como AllianceHub).
  v_max := coalesce(v_max, v_existing.max_players, 31);

  -- Tipo: existe, activo, sin suplantar tipos exclusivos ajenos ni
  -- el tipo Batallón sin staff.
  v_type := coalesce(v_type, v_existing.match_type, 'public_31');
  select scope, alliance_id into v_type_scope, v_type_alliance
    from public.match_types where id = v_type and is_active;
  if not found then
    raise exception 'Tipo de partida no válido o inactivo: %.', v_type;
  end if;

  -- Anfitriona.
  if v_staff then
    v_host := public.census_resolve_panel_alliance(p_section,
                nullif(p_payload->>'alliance_id', '')::uuid);
  else
    v_ref := nullif(p_payload->>'alliance_id', '')::uuid;
    if p_match_id is not null then
      v_host := v_existing.alliance_id;
      if v_ref is not null
         and v_ref is distinct from v_existing.alliance_id
         and v_ref is distinct from p_section
         and v_ref is distinct from v_section_alliance then
        raise exception 'No puedes cambiar la alianza anfitriona.';
      end if;
    else
      if v_ref is not null
         and v_ref is distinct from p_section
         and v_ref is distinct from v_section_alliance then
        raise exception 'La anfitriona debe ser tu alianza.';
      end if;
      v_host := public.census_resolve_panel_alliance(p_section, p_section);
      v_section_alliance := v_host;
    end if;
  end if;
  if v_type_scope = 'exclusive'
     and v_type_alliance is distinct from v_host then
    raise exception 'Ese tipo de partida es exclusivo de otra alianza.';
  end if;
  if not v_staff and v_type = 'batallon'
     and (p_match_id is null or v_existing.match_type <> 'batallon') then
    raise exception 'El tipo Batallón lo asigna el staff.';
  end if;

  -- Lado A: el propio (o el ya guardado si lo creó el staff).
  v_ref := nullif(p_payload->>'alliance_a_id', '')::uuid;
  if p_match_id is not null
     and v_ref is not distinct from v_existing.alliance_a_id then
    v_a := v_existing.alliance_a_id;
  elsif v_ref is null then
    v_a := null;
  elsif v_staff or v_ref = p_section
        or v_ref is not distinct from v_section_alliance
        or v_ref is not distinct from v_host then
    v_a := public.census_resolve_panel_alliance(p_section, v_ref);
  else
    raise exception 'El lado A debe ser tu alianza; la otra alianza va como rival (lado B).';
  end if;

  -- Rival B legítimo: alianza confirmada o ya vinculada. Una sección
  -- ajena sin vincular no se materializa sin su confirmación (la
  -- excepción la da census_resolve_panel_alliance).
  v_ref := nullif(p_payload->>'alliance_b_id', '')::uuid;
  if p_match_id is not null
     and v_ref is not distinct from v_existing.alliance_b_id then
    v_b := v_existing.alliance_b_id;
  else
    v_b := public.census_resolve_panel_alliance(p_section, v_ref);
  end if;
  if v_b is not null and (v_b is not distinct from v_a
                          or (v_a is null
                              and v_b is not distinct from v_host)) then
    raise exception 'El rival no puede ser tu propia alianza.';
  end if;
  if v_type = 'duel' and (v_a is null or v_b is null) then
    raise exception 'Un duelo necesita lado A y rival (lado B). Elige ambas alianzas o cambia el tipo.';
  end if;

  -- Reglas de alianza: propia, confirmada o la ya guardada.
  v_ref := nullif(p_payload->>'rules_alliance_id', '')::uuid;
  if p_match_id is not null
     and v_ref is not distinct from v_existing.rules_alliance_id then
    v_rules := v_existing.rules_alliance_id;
  else
    v_rules := public.census_resolve_panel_alliance(p_section, v_ref);
  end if;

  -- Evento/sala: propio, creado por mí, el ya guardado, o staff.
  v_event := nullif(p_payload->>'event_id', '')::uuid;
  if v_event is not null
     and (p_match_id is null
          or v_event is distinct from v_existing.event_id) then
    if not exists (select 1 from public.match_events e
                    where e.id = v_event) then
      raise exception 'Ese evento no existe.';
    end if;
    if not v_staff and not exists (
         select 1 from public.match_events e
          where e.id = v_event
            and (e.organizer_alliance_id is not distinct from v_host
                 or e.organizer_alliance_id is not distinct from
                      v_section_alliance
                 or e.created_by = auth.uid())) then
      raise exception 'Ese evento no es de tu alianza; no puedes meter tu partida en su sala.';
    end if;
  end if;

  -- Categoría: líderes solo alliance_hub (o la ya guardada).
  if v_staff then
    v_category := coalesce(v_category, v_existing.category, 'alliance_hub');
    if v_category not in ('alliance_hub', 'batallon') then
      raise exception 'Categoría no válida.';
    end if;
  else
    if v_category is not null
       and v_category is distinct from coalesce(v_existing.category,
                                                'alliance_hub') then
      raise exception 'La categoría la asigna el staff.';
    end if;
    v_category := coalesce(v_existing.category, 'alliance_hub');
  end if;

  v_private := coalesce((p_payload->>'is_private')::boolean,
                        v_existing.is_private, false);

  -- Credenciales: sin permiso se conservan; con permiso, un campo
  -- vacío solo borra si el cliente confirma el borrado explícito
  -- (un formulario que cargó mal no puede borrarlas en silencio).
  if not v_creds then
    v_game_id := v_existing.game_id;
    v_password := v_existing.password;
  else
    v_game_id := case
      when not (p_payload ? 'game_id') then v_existing.game_id
      when nullif(trim(coalesce(p_payload->>'game_id', '')), '') is null
        then case when coalesce(
                    (p_payload->>'clear_game_id')::boolean, false)
                  or p_match_id is null
                  then null else v_existing.game_id end
      else trim(p_payload->>'game_id') end;
    v_password := case
      when not (p_payload ? 'password') then v_existing.password
      when nullif(p_payload->>'password', '') is null
        then case when coalesce(
                    (p_payload->>'clear_password')::boolean, false)
                  or p_match_id is null
                  then null else v_existing.password end
      else p_payload->>'password' end;
  end if;
  -- La descripción/reglas públicas nunca llevan las credenciales.
  if v_password is not null and length(v_password) >= 3
     and (coalesce(p_payload->>'description', '') like
            '%' || v_password || '%'
          or coalesce(p_payload->>'custom_rules_text', '') like
            '%' || v_password || '%') then
    raise exception 'La descripción o las reglas contienen la contraseña exacta. Quítala: solo la ven los inscritos confirmados.';
  end if;
  if v_game_id is not null and length(v_game_id) >= 5
     and (coalesce(p_payload->>'description', '') like
            '%' || v_game_id || '%'
          or coalesce(p_payload->>'custom_rules_text', '') like
            '%' || v_game_id || '%') then
    raise exception 'La descripción o las reglas contienen el ID exacto de la partida. Quítalo: solo lo ven los inscritos confirmados.';
  end if;

  -- Cupo: no bajar bajo inscritos confirmados/aprobados.
  if p_match_id is not null then
    select count(*) into v_confirmed from public.match_registrations
     where match_id = p_match_id
       and status in ('confirmed', 'approved');
    if v_max is not null and v_max < v_confirmed then
      raise exception 'Ya hay % inscritos confirmados: el cupo no puede bajar de ahí.', v_confirmed;
    end if;
  end if;

  -- Equipos/dúos: validación completa antes de tocar nada.
  if v_teams then
    if jsonb_typeof(p_payload->'teams') is distinct from 'array'
       or jsonb_array_length(p_payload->'teams') = 0 then
      raise exception 'Con equipos activados hace falta al menos un equipo.';
    end if;
    if v_duo and jsonb_array_length(p_payload->'teams') < 1 then
      raise exception 'En modo dúos hace falta al menos un dúo.';
    end if;
    for v_team in select * from jsonb_array_elements(p_payload->'teams') loop
      v_team_count := v_team_count + 1;
      if coalesce(trim(v_team->>'name'), '') = ''
         or char_length(trim(v_team->>'name')) > 60 then
        raise exception 'Cada equipo necesita un nombre (máx. 60).';
      end if;
      v_cap := case when v_duo then 2
                    else nullif(v_team->>'max_members', '')::int end;
      if v_cap is null or v_cap <= 0 or v_cap > 10000 then
        raise exception 'El cupo de «%» debe ser un entero positivo.', trim(v_team->>'name');
      end if;
      if v_duo and coalesce(nullif(v_team->>'max_members', '')::int, 2) <> 2 then
        raise exception 'En modo dúos cada equipo es de 2.';
      end if;
      v_cap_sum := v_cap_sum + v_cap;
      v_team_id := nullif(v_team->>'id', '')::uuid;
      if v_team_id is not null and p_match_id is not null then
        if not exists (select 1 from public.match_teams
                        where id = v_team_id and match_id = p_match_id) then
          raise exception 'Un equipo enviado no pertenece a esta partida.';
        end if;
        if (select count(*) from public.match_team_members
             where team_id = v_team_id) > v_cap then
          raise exception '«%» ya tiene más jugadores que el cupo nuevo.', trim(v_team->>'name');
        end if;
      end if;
    end loop;
    if exists (
         select 1 from (
           select lower(trim(t->>'name')) as n
             from jsonb_array_elements(p_payload->'teams') t
            group by 1 having count(*) > 1) dup) then
      raise exception 'Hay equipos con el mismo nombre.';
    end if;
    if v_max is not null and v_cap_sum <> v_max then
      raise exception 'La suma de cupos de equipos (%) debe ser el cupo total (%). Ajusta equipos o cupo.', v_cap_sum, v_max;
    end if;
    if v_max is null and v_cap_sum < v_confirmed then
      raise exception 'La suma de cupos de equipos no puede bajar de los % inscritos confirmados.', v_confirmed;
    end if;
  elsif p_match_id is not null and coalesce(v_existing.use_teams, false) then
    -- Apagar equipos con jugadores dentro: no, sin vaciarlos antes.
    if exists (select 1 from public.match_team_members
                where match_id = p_match_id) then
      raise exception 'Hay jugadores en equipos: vacíalos antes de apagar los equipos (si no, al reactivar reaparecerían).';
    end if;
  end if;

  if p_match_id is null then
    insert into public.matches (
      name, description, status, match_type, category, alliance_id,
      alliance_a_id, alliance_b_id, event_id, max_players, starts_at,
      starts_mode, starts_label, map_name, game_speed, image_url,
      is_private, is_official, requires_approval, use_global_rules,
      rules_alliance_id, custom_rules_text, use_teams, duo_mode, duo_closed,
      identification_form_enabled, game_id, password, share_token, created_by)
    values (
      v_name,
      nullif(trim(coalesce(p_payload->>'description', '')), ''),
      v_status, v_type, v_category, v_host, v_a, v_b, v_event, v_max,
      nullif(p_payload->>'starts_at', '')::timestamptz,
      v_mode,
      nullif(trim(coalesce(p_payload->>'starts_label', '')), ''),
      nullif(trim(coalesce(p_payload->>'map_name', '')), ''),
      nullif(trim(coalesce(p_payload->>'game_speed', '')), ''),
      nullif(p_payload->>'image_url', ''),
      v_private,
      case when v_staff
           then coalesce((p_payload->>'is_official')::boolean, false)
           else false end,
      coalesce((p_payload->>'requires_approval')::boolean, false),
      coalesce((p_payload->>'use_global_rules')::boolean, false),
      v_rules,
      nullif(trim(coalesce(p_payload->>'custom_rules_text', '')), ''),
      v_teams, v_duo,
      coalesce((p_payload->>'duo_closed')::boolean, false),
      coalesce((p_payload->>'identification_form_enabled')::boolean, false),
      v_game_id, v_password,
      case when v_private then gen_random_uuid() end,
      auth.uid())
    returning * into v_m;
  else
    update public.matches set
      name = v_name,
      description = nullif(trim(coalesce(p_payload->>'description', '')), ''),
      status = v_status,
      match_type = v_type,
      category = v_category,
      alliance_id = v_host,
      alliance_a_id = v_a,
      alliance_b_id = v_b,
      event_id = v_event,
      max_players = v_max,
      starts_at = nullif(p_payload->>'starts_at', '')::timestamptz,
      starts_mode = v_mode,
      starts_label = nullif(trim(coalesce(p_payload->>'starts_label', '')), ''),
      map_name = nullif(trim(coalesce(p_payload->>'map_name', '')), ''),
      game_speed = nullif(trim(coalesce(p_payload->>'game_speed', '')), ''),
      image_url = nullif(p_payload->>'image_url', ''),
      is_private = v_private,
      is_official = case when v_staff
        then coalesce((p_payload->>'is_official')::boolean, is_official)
        else is_official end,
      requires_approval = coalesce(
        (p_payload->>'requires_approval')::boolean, requires_approval),
      use_global_rules = coalesce(
        (p_payload->>'use_global_rules')::boolean, use_global_rules),
      rules_alliance_id = v_rules,
      custom_rules_text =
        nullif(trim(coalesce(p_payload->>'custom_rules_text', '')), ''),
      use_teams = v_teams, duo_mode = v_duo,
      duo_closed = coalesce((p_payload->>'duo_closed')::boolean, duo_closed),
      identification_form_enabled = coalesce(
        (p_payload->>'identification_form_enabled')::boolean,
        identification_form_enabled),
      game_id = v_game_id,
      password = v_password
    where id = p_match_id
    returning * into v_m;
  end if;

  if v_teams then
    for v_team in select * from jsonb_array_elements(p_payload->'teams') loop
      v_idx := v_idx + 1;
      v_cap := case when v_duo then 2
                    else nullif(v_team->>'max_members', '')::int end;
      v_team_id := nullif(v_team->>'id', '')::uuid;
      if v_team_id is not null and exists (
           select 1 from public.match_teams
            where id = v_team_id and match_id = v_m.id) then
        update public.match_teams
           set name = trim(v_team->>'name'), max_members = v_cap,
               sort_order = v_idx
         where id = v_team_id;
      else
        insert into public.match_teams(match_id, name, max_members, sort_order)
        values (v_m.id, trim(v_team->>'name'), v_cap, v_idx)
        returning id into v_team_id;
      end if;
      v_keep := v_keep || v_team_id;
    end loop;
    -- Quitar un equipo con jugadores: no en silencio.
    if exists (select 1 from public.match_teams t
                join public.match_team_members mm on mm.team_id = t.id
               where t.match_id = v_m.id
                 and not (t.id = any(v_keep))) then
      raise exception 'Un equipo que quitas tiene jugadores. Muévelos o sácalos antes de quitarlo.';
    end if;
    delete from public.match_teams
     where match_id = v_m.id and not (id = any(v_keep));
  elsif p_match_id is not null then
    -- Apagados y vacíos: se borran para que no resuciten al reactivar.
    delete from public.match_teams where match_id = v_m.id;
  end if;

  if p_section is not null then
    perform public.census_audit(p_section,
      case when p_match_id is null then 'ah_match.create'
           else 'ah_match.update' end,
      jsonb_build_object('match_id', v_m.id, 'name', v_m.name,
                         'slug', v_m.slug, 'status', v_m.status));
  end if;

  return jsonb_build_object(
    'id', v_m.id, 'slug', v_m.slug, 'status', v_m.status,
    'is_private', coalesce(v_m.is_private, false),
    'match_type', v_m.match_type,
    'host_alliance_id', v_m.alliance_id,
    'credentials_visible', v_creds,
    'share_token', case when v_creds then v_m.share_token else null end);
end $$;

-- Estado/borrar con la misma frontera (rival B no).
create or replace function public.census_panel_match_set_status(
  p_section uuid, p_match_id uuid, p_status text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_m public.matches%rowtype;
begin
  perform set_config('app.panel_match_rpc', '1', true);
  if p_status not in
       ('draft', 'open', 'closed', 'in_progress', 'finished', 'cancelled') then
    raise exception 'Estado no válido.';
  end if;
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel.';
  end if;
  select * into v_m from public.matches where id = p_match_id for update;
  if not found then raise exception 'Partida no encontrada.'; end if;
  if not public.census_panel_match_is_mine(p_section, v_m) then
    raise exception 'Esa partida no es de tu alianza (el rival solo puede verla y anunciarla).';
  end if;
  update public.matches set status = p_status where id = p_match_id;
  if p_section is not null then
    perform public.census_audit(p_section, 'ah_match.status',
      jsonb_build_object('match_id', p_match_id, 'name', v_m.name,
                         'from', v_m.status, 'to', p_status));
  end if;
  return true;
end $$;

drop function if exists public.census_panel_match_delete(uuid, uuid);
create function public.census_panel_match_delete(
  p_section uuid, p_match_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_m public.matches%rowtype; v_alliance uuid;
begin
  perform set_config('app.panel_match_rpc', '1', true);
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel.';
  end if;
  select * into v_m from public.matches where id = p_match_id for update;
  if not found then raise exception 'Partida no encontrada.'; end if;
  v_alliance := public.census_panel_match_section_alliance(p_section);
  if not public.is_staff()
     and (v_alliance is null
          or v_m.alliance_id is distinct from v_alliance) then
    raise exception 'Solo la alianza anfitriona (o un admin) puede borrar esta partida.';
  end if;
  delete from public.matches where id = p_match_id;
  if p_section is not null then
    perform public.census_audit(p_section, 'ah_match.delete',
      jsonb_build_object('match_id', p_match_id, 'name', v_m.name,
                         'slug', v_m.slug));
  end if;
  -- image_url para que el cliente limpie el objeto de portada.
  return jsonb_build_object('deleted', true, 'image_url', v_m.image_url);
end $$;

-- Decidir inscripciones provisionales: también líder del Panel con
-- matches.manage en anfitriona/A/B (antes solo co-líder AllianceHub).
create or replace function public.admin_decide_vs_registration(
  p_match_id uuid, p_player_id bigint, p_team_id uuid default null,
  p_approve boolean default true)
returns text language plpgsql security definer set search_path = public as $$
declare v_m public.matches%rowtype; v_status text; v_cap int;
begin
  select * into v_m from public.matches where id = p_match_id for update;
  if not found then raise exception 'partida no encontrada'; end if;
  if not (public.is_staff()
          or public.is_alliance_coleader(v_m.alliance_id)
          or public.is_alliance_coleader(v_m.alliance_a_id)
          or public.is_alliance_coleader(v_m.alliance_b_id)
          or exists (select 1 from public.census_sections s
                      where s.verified
                        and s.alliancehub_alliance_id in
                              (v_m.alliance_id, v_m.alliance_a_id,
                               v_m.alliance_b_id)
                        and public.census_has_permission(
                              s.id, 'matches.manage'))) then
    raise exception 'sin permiso para decidir inscripciones de esta partida';
  end if;
  select status into v_status from public.match_registrations
   where match_id = p_match_id and player_id = p_player_id for update;
  if v_status is null then raise exception 'inscripción no encontrada'; end if;
  if not p_approve then
    delete from public.match_team_members
     where match_id = p_match_id and player_id = p_player_id;
    update public.match_registrations
       set status = 'rejected', provisional_team_id = null
     where match_id = p_match_id and player_id = p_player_id;
    return 'rejected';
  end if;
  if p_team_id is null then raise exception 'elige el equipo al aprobar'; end if;
  select max_members into v_cap from public.match_teams
   where id = p_team_id and match_id = p_match_id;
  if not found then raise exception 'equipo no válido para esta partida'; end if;
  if v_cap is not null
     and not exists (select 1 from public.match_team_members
                      where team_id = p_team_id
                        and player_id = p_player_id)
     and (select count(*) from public.match_team_members
           where team_id = p_team_id) >= v_cap then
    raise exception 'equipo lleno';
  end if;
  if v_m.max_players is not null
     and v_status not in ('confirmed', 'approved')
     and (select count(*) from public.match_registrations
           where match_id = p_match_id
             and status in ('confirmed', 'approved')) >= v_m.max_players then
    raise exception 'partida llena de confirmados';
  end if;
  update public.match_registrations
     set status = 'confirmed', confirmed_at = now(),
         provisional_team_id = null
   where match_id = p_match_id and player_id = p_player_id;
  delete from public.match_team_members
   where match_id = p_match_id and player_id = p_player_id
     and team_id <> p_team_id;
  insert into public.match_team_members(match_id, team_id, player_id, added_by)
  values (p_match_id, p_team_id, p_player_id, 'panel-admin')
  on conflict (match_id, player_id)
    do update set team_id = excluded.team_id;
  return 'confirmed';
end $$;

-- Detalle para el editor: solo anfitriona/A/staff (rival B no edita).
create or replace function public.census_panel_match_get(
  p_section uuid, p_match_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_staff boolean := public.is_staff();
  v_alliance uuid := public.census_panel_match_section_alliance(p_section);
  v_creds boolean := public.census_panel_can_see_credentials(p_section);
begin
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel.';
  end if;
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'Partida no encontrada.'; end if;
  if not public.census_panel_match_is_mine(p_section, v_m) then
    raise exception 'Esa partida no es de tu alianza (el rival solo puede verla y anunciarla).';
  end if;
  return jsonb_build_object(
    'id', v_m.id, 'slug', v_m.slug, 'name', v_m.name,
    'description', v_m.description, 'status', v_m.status,
    'match_type', v_m.match_type, 'category', v_m.category,
    'alliance_id', v_m.alliance_id,
    'alliance_a_id', v_m.alliance_a_id,
    'alliance_b_id', v_m.alliance_b_id,
    'event_id', v_m.event_id, 'max_players', v_m.max_players,
    'starts_at', v_m.starts_at, 'starts_mode', v_m.starts_mode,
    'starts_label', v_m.starts_label, 'map_name', v_m.map_name,
    'game_speed', v_m.game_speed, 'image_url', v_m.image_url,
    'is_private', coalesce(v_m.is_private, false),
    'is_official', coalesce(v_m.is_official, false),
    'requires_approval', coalesce(v_m.requires_approval, false),
    'use_global_rules', coalesce(v_m.use_global_rules, false),
    'rules_alliance_id', v_m.rules_alliance_id,
    'custom_rules_text', v_m.custom_rules_text,
    'use_teams', coalesce(v_m.use_teams, false),
    'duo_mode', coalesce(v_m.duo_mode, false),
    'duo_closed', coalesce(v_m.duo_closed, false),
    'identification_form_enabled',
      coalesce(v_m.identification_form_enabled, false),
    'credentials_visible', v_creds,
    'can_delete', v_staff or (v_alliance is not null
                               and v_m.alliance_id = v_alliance),
    'confirmed_count', (select count(*) from public.match_registrations
                         where match_id = v_m.id
                           and status in ('confirmed', 'approved')),
    'game_id', case when v_creds then v_m.game_id else null end,
    'password', case when v_creds then v_m.password else null end,
    'share_token', case when v_creds then v_m.share_token else null end,
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'name', t.name,
               'max_members', t.max_members,
               'members', (select count(*) from public.match_team_members mm
                            where mm.team_id = t.id))
             order by t.sort_order, t.name)
        from public.match_teams t where t.match_id = v_m.id),
      '[]'::jsonb));
end $$;

-- Enlazar registro interno del Panel con partida de AllianceHub:
-- permiso en la sección y la partida debe ser de esa alianza.
create or replace function public.census_link_internal_match(
  p_id uuid, p_alliancehub_match_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_existing public.census_matches%rowtype;
  v_perm text;
  v_alliance uuid;
  v_m public.matches%rowtype;
begin
  select * into v_existing from public.census_matches where id = p_id;
  if not found then raise exception 'Registro interno no encontrado.'; end if;
  v_perm := case when v_existing.kind = 'evento'
                 then 'events.manage' else 'matches.manage' end;
  if not public.census_has_permission(v_existing.section_id, v_perm) then
    raise exception 'No tienes permiso para gestionar partidas/eventos.';
  end if;
  if p_alliancehub_match_id is not null then
    select * into v_m from public.matches
     where id = p_alliancehub_match_id;
    if not found then
      raise exception 'La partida de AllianceHub no existe.';
    end if;
    v_alliance := public.census_panel_match_section_alliance(
      v_existing.section_id);
    if not public.is_staff()
       and (v_alliance is null
            or v_alliance not in
                 (v_m.alliance_id, v_m.alliance_a_id, v_m.alliance_b_id)) then
      raise exception 'Solo puedes enlazar partidas de tu alianza.';
    end if;
  end if;
  update public.census_matches
     set alliancehub_match_id = p_alliancehub_match_id, updated_at = now()
   where id = p_id;
  return true;
end $$;

-- ---------- storage: portadas no enumerables ni abusivas ----------
create or replace function public.match_cover_can_manage()
returns boolean language sql stable security definer
set search_path = public as $$
  select public.is_staff()
      or exists (select 1 from public.census_sections s
                  where s.verified
                    and public.census_has_permission(s.id, 'matches.manage'))
      or exists (select 1 from public.admin_users au
                  where au.id = auth.uid() and au.status = 'active'
                    and au.role = 'alliance_leader')
      or exists (select 1 from public.alliance_officers o
                  where o.auth_user_id = auth.uid()
                    and o.is_active = true and o.role = 'co_leader')
$$;

-- census-matches: la URL directa (UUID) sigue sirviendo la imagen,
-- pero la API ya no lista el bucket a anon/authenticated sin permiso.
drop policy if exists census_matches_read on storage.objects;
create policy census_matches_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'census-matches'
         and (public.is_staff()
              or public.census_can_delete_match_image(name)
              or exists (
                select 1 from public.matches m
                 where m.image_url like '%/census-matches/' || objects.name
                   and public.match_is_publicly_listable(m.status, m.match_type, m.is_private))));

-- public-assets: tope y tipos (la guía PDF sigue valiendo), y fuera
-- las políticas de subida pública/genérica.
update storage.buckets
   set file_size_limit = 2097152,
       allowed_mime_types = array[
         'image/webp', 'image/jpeg', 'image/png', 'application/pdf']
 where id = 'public-assets';

drop policy if exists match_images_public_upload on storage.objects;
drop policy if exists announcements_image_upload on storage.objects;
drop policy if exists public_assets_write on storage.objects;
drop policy if exists public_assets_read on storage.objects;

create policy match_images_upload on storage.objects
  for insert to authenticated
  with check (bucket_id = 'public-assets'
              and name like 'match-images/' || auth.uid()::text || '/%'
              and public.match_cover_can_manage());
create policy match_images_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'public-assets'
         and name like 'match-images/%'
         and (public.is_staff()
              or name like 'match-images/' || auth.uid()::text || '/%'));
create policy public_assets_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'public-assets'
         and (public.is_staff()
              or name like 'match-images/' || auth.uid()::text || '/%'
              or (name ~ '^(alliance-profiles|announcements)/[0-9a-f-]{36}/'
                  and public.is_alliance_coleader(
                        split_part(name, '/', 2)::uuid))));

-- ---------- grants finales ----------
-- Los helpers booleanos SÍ necesitan EXECUTE para anon/authenticated:
-- las políticas RLS se evalúan como el rol que consulta. Solo devuelven
-- sí/no, no datos. Los que escriben (ensure/resolve) quedan cerrados.
revoke execute on function
  public.census_ensure_section_alliance(uuid),
  public.census_resolve_panel_alliance(uuid, uuid)
  from public, anon, authenticated;
grant execute on function
  public.match_is_publicly_listable(text, text, boolean),
  public.match_can_view_row(uuid, uuid, uuid, uuid),
  public.match_can_view_id(uuid), public.match_can_share(uuid),
  public.short_link_target_ok(text),
  public.match_cover_can_manage()
  to anon, authenticated;
revoke execute on function public.census_panel_match_alliances(uuid),
  public.census_panel_match_get(uuid, uuid),
  public.census_panel_match_upsert(uuid, uuid, jsonb),
  public.census_panel_match_set_status(uuid, uuid, text),
  public.census_panel_match_delete(uuid, uuid)
  from public, anon;
grant execute on function public.census_panel_match_alliances(uuid),
  public.census_panel_match_get(uuid, uuid),
  public.census_panel_match_upsert(uuid, uuid, jsonb),
  public.census_panel_match_set_status(uuid, uuid, text),
  public.census_panel_match_delete(uuid, uuid)
  to authenticated;

-- La política de evidencia aprobada referenciaba case_contributions
-- sin grant para anon: listar cualquier bucket como anon explotaba.
create or replace function public.evidence_case_approved(p_name text)
returns boolean language sql stable security definer
set search_path = public as $$
  select exists (select 1 from public.case_contributions ct
                  where ct.status = 'approved'
                    and p_name = any(ct.image_paths))
$$;
grant execute on function public.evidence_case_approved(text)
  to anon, authenticated;
drop policy if exists evidence_select_approved_case on storage.objects;
create policy evidence_select_approved_case on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'evidence'
         and public.evidence_case_approved(name));

-- Helpers booleanos usados en políticas de storage: EXECUTE para los
-- roles que consultan (si no, listar como anon explota). Y la política
-- de portadas debe comparar contra objects.name, no matches.name.
grant execute on function
  public.census_can_delete_match_image(text),
  public.census_image_readable(text, text),
  public.census_can_read_strike_evidence(text),
  public.is_staff(), public.is_admin(),
  public.is_alliance_coleader(uuid)
  to anon, authenticated;
drop policy if exists census_matches_read on storage.objects;
create policy census_matches_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'census-matches'
         and (public.is_staff()
              or public.census_can_delete_match_image(name)
              or exists (
                select 1 from public.matches m
                 where m.image_url like
                         '%/census-matches/' || objects.name
                   and public.match_is_publicly_listable(
                         m.status, m.match_type, m.is_private))));

commit;
notify pgrst, 'reload schema';
