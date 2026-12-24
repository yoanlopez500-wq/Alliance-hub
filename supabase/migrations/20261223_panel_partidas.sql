-- Panel como sistema principal de líderes: crear/editar partidas reales
-- de AllianceHub sin salir del Panel (23 dic 2026).
-- Idempotente: el mismo SQL vive en panel-de-alianzas (0025) y en
-- Alliance-hub (20261223_panel_partidas.sql); aplicarlo dos veces no rompe.
--
-- Seguridad:
-- * Todo pasa por RPC SECURITY DEFINER que exige el permiso del Panel
--   matches.manage en la sección vinculada a la alianza anfitriona
--   (o staff de AllianceHub para partidas globales). El RLS directo de
--   matches no se afloja.
-- * game_id/password solo se leen/escriben con matches.view_vs_ids
--   (líder/admin lo tienen) o staff; sin ese permiso se conservan los
--   existentes y nunca salen en la respuesta.
-- * Ningún teléfono entra ni sale por estas RPC.

begin;

-- ---------- columnas nuevas ----------
alter table public.matches add column if not exists starts_mode text;
alter table public.matches add column if not exists starts_label text;
alter table public.matches add column if not exists map_name text;
alter table public.matches add column if not exists game_speed text;

update public.matches
   set starts_mode = case when starts_at is not null then 'exact' else 'tba' end
 where starts_mode is null;

alter table public.matches alter column starts_mode set default 'tba';
alter table public.matches alter column starts_mode set not null;

do $$ begin
  alter table public.matches add constraint matches_starts_mode_check
    check (starts_mode in ('exact','soon','tba'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.matches add constraint matches_starts_label_len
    check (starts_label is null or char_length(starts_label) <= 80);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.matches add constraint matches_map_name_len
    check (map_name is null or char_length(map_name) <= 80);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.matches add constraint matches_game_speed_len
    check (game_speed is null or char_length(game_speed) <= 40);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.matches add constraint matches_max_players_positive
    check (max_players is null or max_players > 0);
exception when duplicate_object then null; end $$;

-- Lectura pública de las columnas nuevas (game_id/password siguen fuera).
grant select (starts_mode, starts_label, map_name, game_speed)
  on public.matches to anon, authenticated;

-- Vista pública: suma fecha/etiqueta/mapa/velocidad y deja fuera
-- borradores, finalizadas, archivadas y canceladas (como antes + cancelled).
create or replace view public.public_matches_view as
  select id, name, match_type, status, alliance_id, alliance_a_id,
         alliance_b_id, league_id, max_players, winners_declared,
         requires_approval, is_private, created_at, category, image_url,
         event_id, slug, starts_at, starts_mode, starts_label, map_name,
         game_speed, description, use_teams, duo_mode, duo_closed
    from public.matches
   where status <> all (array['draft','finished','archived','cancelled'])
     and match_type <> 'internal'
     and is_private = false;
grant select on public.public_matches_view to anon, authenticated;

-- ---------- registro interno enlazado (opcional) ----------
alter table public.census_matches
  add column if not exists alliancehub_match_id uuid
  references public.matches(id) on delete set null;
create index if not exists census_matches_alliancehub_match_idx
  on public.census_matches (alliancehub_match_id);

-- census_list_matches: suma el enlace a la partida real si existe.
create or replace function public.census_list_matches(p_section uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_see_link boolean := public.census_has_permission(p_section, 'matches.view_vs_ids');
begin
  if not public.census_has_any_permission(p_section,
       array['matches.manage','events.manage','matches.view_vs_ids',
             'matches.record_result']) then
    raise exception 'No tienes permiso para ver las partidas.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'kind', m.kind, 'name', m.name, 'slug', m.slug,
      'match_date', m.match_date,
      'link_or_id', case when v_see_link then m.link_or_id else null end,
      'has_link', m.link_or_id is not null,
      'result', m.result, 'kd', m.kd, 'notes', m.notes,
      'alliancehub_match_id', m.alliancehub_match_id,
      'alliancehub_name', ah.name, 'alliancehub_slug', ah.slug,
      'created_at', m.created_at
    ) order by coalesce(m.match_date, m.created_at::date) desc, m.created_at desc)
    from public.census_matches m
    left join public.matches ah on ah.id = m.alliancehub_match_id
    where m.section_id = p_section
  ), '[]'::jsonb);
end $$;

create or replace function public.census_link_internal_match(
  p_id uuid, p_alliancehub_match_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_existing public.census_matches%rowtype; v_perm text;
begin
  select * into v_existing from public.census_matches where id = p_id;
  if not found then raise exception 'Registro interno no encontrado.'; end if;
  v_perm := case when v_existing.kind = 'evento'
                 then 'events.manage' else 'matches.manage' end;
  if not public.census_has_permission(v_existing.section_id, v_perm) then
    raise exception 'No tienes permiso para gestionar partidas/eventos.';
  end if;
  if p_alliancehub_match_id is not null
     and not exists (select 1 from public.matches where id = p_alliancehub_match_id) then
    raise exception 'La partida de AllianceHub no existe.';
  end if;
  update public.census_matches
     set alliancehub_match_id = p_alliancehub_match_id, updated_at = now()
   where id = p_id;
  return true;
end $$;

-- ---------- bucket de portadas de partida ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('census-matches', 'census-matches', true, 614400,
        array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = true, file_size_limit = 614400,
      allowed_mime_types = array['image/webp', 'image/jpeg'];

create or replace function public.census_can_upload_match_image(p_name text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_section uuid := public.census_image_section(p_name);
begin
  if public.is_staff() then
    return p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg|jpeg)$';
  end if;
  return v_section is not null
    and p_name ~ ('^' || v_section::text || '/[0-9a-f-]{36}\.(webp|jpg|jpeg)$')
    and exists (select 1 from public.census_sections
                where id = v_section and verified)
    and public.census_has_permission(v_section, 'matches.manage');
end $$;

create or replace function public.census_can_delete_match_image(p_name text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_section uuid := public.census_image_section(p_name);
begin
  if public.is_staff() then return true; end if;
  return v_section is not null
    and p_name like v_section::text || '/%'
    and public.census_has_permission(v_section, 'matches.manage');
end $$;

drop policy if exists "census_matches_read" on storage.objects;
create policy "census_matches_read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'census-matches');
drop policy if exists "census_matches_insert" on storage.objects;
create policy "census_matches_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'census-matches'
              and public.census_can_upload_match_image(name));
drop policy if exists "census_matches_delete" on storage.objects;
create policy "census_matches_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'census-matches'
         and public.census_can_delete_match_image(name));

-- ---------- helpers de permiso ----------
create or replace function public.census_panel_match_section_alliance(p_section uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select alliancehub_alliance_id from public.census_sections where id = p_section
$$;

-- ¿Puede este usuario gestionar partidas reales desde esta sección?
-- p_section null = partida global, solo staff.
create or replace function public.census_panel_can_manage_matches(p_section uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_staff() then return true; end if;
  if p_section is null then return false; end if;
  return public.census_has_permission(p_section, 'matches.manage')
     and public.census_panel_match_section_alliance(p_section) is not null;
end $$;

create or replace function public.census_panel_can_see_credentials(p_section uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if public.is_staff() then return true; end if;
  if p_section is null then return false; end if;
  return public.census_has_permission(p_section, 'matches.view_vs_ids');
end $$;

-- La partida es «de» la sección si su alianza vinculada es anfitriona
-- o lado A del vs. Staff puede con todas.
create or replace function public.census_panel_match_is_mine(
  p_section uuid, p_match public.matches)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_alliance uuid;
begin
  if public.is_staff() then return true; end if;
  if p_section is null then return false; end if;
  v_alliance := public.census_panel_match_section_alliance(p_section);
  return v_alliance is not null
     and v_alliance in (p_match.alliance_id, p_match.alliance_a_id);
end $$;

-- ---------- leer una partida para editarla ----------
create or replace function public.census_panel_match_get(
  p_section uuid, p_match_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_m public.matches%rowtype; v_creds boolean;
begin
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel.';
  end if;
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'Partida no encontrada.'; end if;
  if not public.census_panel_match_is_mine(p_section, v_m) then
    raise exception 'Esa partida no es de tu alianza.';
  end if;
  v_creds := public.census_panel_can_see_credentials(p_section);
  return jsonb_build_object(
    'id', v_m.id, 'slug', v_m.slug, 'name', v_m.name,
    'description', v_m.description, 'status', v_m.status,
    'match_type', v_m.match_type, 'category', v_m.category,
    'alliance_id', v_m.alliance_id, 'alliance_a_id', v_m.alliance_a_id,
    'alliance_b_id', v_m.alliance_b_id, 'event_id', v_m.event_id,
    'max_players', v_m.max_players, 'starts_at', v_m.starts_at,
    'starts_mode', v_m.starts_mode, 'starts_label', v_m.starts_label,
    'map_name', v_m.map_name, 'game_speed', v_m.game_speed,
    'image_url', v_m.image_url, 'is_private', v_m.is_private,
    'is_official', v_m.is_official, 'requires_approval', v_m.requires_approval,
    'use_global_rules', v_m.use_global_rules,
    'rules_alliance_id', v_m.rules_alliance_id,
    'custom_rules_text', v_m.custom_rules_text,
    'use_teams', v_m.use_teams, 'duo_mode', v_m.duo_mode,
    'duo_closed', v_m.duo_closed,
    'identification_form_enabled', v_m.identification_form_enabled,
    'credentials_visible', v_creds,
    'game_id', case when v_creds then v_m.game_id else null end,
    'password', case when v_creds then v_m.password else null end,
    'share_token', case when v_creds then v_m.share_token else null end,
    'teams', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'max_members', t.max_members,
        'members', (select count(*) from public.match_team_members mm
                     where mm.team_id = t.id))
        order by t.sort_order, t.name)
      from public.match_teams t where t.match_id = v_m.id), '[]'::jsonb)
  );
end $$;

-- ---------- crear / editar ----------
create or replace function public.census_panel_match_upsert(
  p_section uuid, p_match_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_m public.matches%rowtype;
  v_existing public.matches%rowtype;
  v_staff boolean := public.is_staff();
  v_section_alliance uuid := public.census_panel_match_section_alliance(p_section);
  v_creds boolean := public.census_panel_can_see_credentials(p_section);
  v_name text := nullif(trim(coalesce(p_payload->>'name','')), '');
  v_status text := coalesce(nullif(p_payload->>'status',''), 'draft');
  v_mode text := coalesce(nullif(p_payload->>'starts_mode',''), 'tba');
  v_max int := nullif(p_payload->>'max_players','')::int;
  v_duo boolean := coalesce((p_payload->>'duo_mode')::boolean, false);
  v_teams boolean := coalesce((p_payload->>'use_teams')::boolean, false) or v_duo;
  v_host uuid;
  v_team jsonb; v_team_id uuid; v_keep uuid[] := array[]::uuid[];
  v_idx int := 0;
begin
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel (falta matches.manage o vincular tu alianza).';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'Escribe el nombre de la partida (máximo 120 caracteres).';
  end if;
  if v_status not in ('draft','open','closed','in_progress','finished','cancelled') then
    raise exception 'Estado no válido.';
  end if;
  if v_mode not in ('exact','soon','tba') then
    raise exception 'Modo de fecha no válido.';
  end if;
  if v_mode = 'exact' and nullif(p_payload->>'starts_at','') is null then
    raise exception 'Fecha exacta: elige fecha y hora, o cambia el modo a próximamente / por anunciar.';
  end if;
  if v_max is not null and (v_max <= 0 or v_max > 10000) then
    raise exception 'El cupo debe ser un número positivo.';
  end if;
  if v_duo and v_max is not null and v_max % 2 <> 0 then
    raise exception 'En modo dúos el cupo debe ser par (equipos de 2).';
  end if;
  if char_length(coalesce(p_payload->>'description','')) > 4000
     or char_length(coalesce(p_payload->>'custom_rules_text','')) > 20000
     or char_length(coalesce(p_payload->>'starts_label','')) > 80
     or char_length(coalesce(p_payload->>'map_name','')) > 80
     or char_length(coalesce(p_payload->>'game_speed','')) > 40 then
    raise exception 'Algún texto supera el límite permitido.';
  end if;
  if nullif(p_payload->>'image_url','') is not null
     and p_payload->>'image_url' !~ '^https://' then
    raise exception 'La imagen debe ser una URL https.';
  end if;

  if p_match_id is not null then
    select * into v_existing from public.matches where id = p_match_id;
    if not found then raise exception 'Partida no encontrada.'; end if;
    if not public.census_panel_match_is_mine(p_section, v_existing) then
      raise exception 'Esa partida no es de tu alianza.';
    end if;
  end if;

  -- Anfitriona: la de la sección; solo staff puede elegir otra / global.
  v_host := case when v_staff
                 then nullif(p_payload->>'alliance_id','')::uuid
                 else coalesce(v_existing.alliance_id, v_section_alliance) end;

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
      nullif(trim(coalesce(p_payload->>'description','')), ''),
      v_status,
      coalesce(nullif(p_payload->>'match_type',''), 'internal'),
      coalesce(nullif(p_payload->>'category',''), 'alliance_hub'),
      v_host,
      nullif(p_payload->>'alliance_a_id','')::uuid,
      nullif(p_payload->>'alliance_b_id','')::uuid,
      nullif(p_payload->>'event_id','')::uuid,
      v_max,
      nullif(p_payload->>'starts_at','')::timestamptz,
      v_mode,
      nullif(trim(coalesce(p_payload->>'starts_label','')), ''),
      nullif(trim(coalesce(p_payload->>'map_name','')), ''),
      nullif(trim(coalesce(p_payload->>'game_speed','')), ''),
      nullif(p_payload->>'image_url',''),
      coalesce((p_payload->>'is_private')::boolean, false),
      case when v_staff then coalesce((p_payload->>'is_official')::boolean, false) else false end,
      coalesce((p_payload->>'requires_approval')::boolean, false),
      coalesce((p_payload->>'use_global_rules')::boolean, false),
      nullif(p_payload->>'rules_alliance_id','')::uuid,
      nullif(trim(coalesce(p_payload->>'custom_rules_text','')), ''),
      v_teams, v_duo,
      coalesce((p_payload->>'duo_closed')::boolean, false),
      coalesce((p_payload->>'identification_form_enabled')::boolean, false),
      case when v_creds then nullif(trim(coalesce(p_payload->>'game_id','')), '') end,
      case when v_creds then nullif(p_payload->>'password','') end,
      case when coalesce((p_payload->>'is_private')::boolean, false)
           then gen_random_uuid() end,
      auth.uid())
    returning * into v_m;
  else
    update public.matches set
      name = v_name,
      description = nullif(trim(coalesce(p_payload->>'description','')), ''),
      status = v_status,
      match_type = coalesce(nullif(p_payload->>'match_type',''), match_type),
      alliance_id = v_host,
      alliance_a_id = nullif(p_payload->>'alliance_a_id','')::uuid,
      alliance_b_id = nullif(p_payload->>'alliance_b_id','')::uuid,
      event_id = nullif(p_payload->>'event_id','')::uuid,
      max_players = v_max,
      starts_at = nullif(p_payload->>'starts_at','')::timestamptz,
      starts_mode = v_mode,
      starts_label = nullif(trim(coalesce(p_payload->>'starts_label','')), ''),
      map_name = nullif(trim(coalesce(p_payload->>'map_name','')), ''),
      game_speed = nullif(trim(coalesce(p_payload->>'game_speed','')), ''),
      image_url = nullif(p_payload->>'image_url',''),
      is_private = coalesce((p_payload->>'is_private')::boolean, is_private),
      is_official = case when v_staff
        then coalesce((p_payload->>'is_official')::boolean, is_official)
        else is_official end,
      requires_approval = coalesce((p_payload->>'requires_approval')::boolean, requires_approval),
      use_global_rules = coalesce((p_payload->>'use_global_rules')::boolean, use_global_rules),
      rules_alliance_id = nullif(p_payload->>'rules_alliance_id','')::uuid,
      custom_rules_text = nullif(trim(coalesce(p_payload->>'custom_rules_text','')), ''),
      use_teams = v_teams, duo_mode = v_duo,
      duo_closed = coalesce((p_payload->>'duo_closed')::boolean, duo_closed),
      identification_form_enabled =
        coalesce((p_payload->>'identification_form_enabled')::boolean, identification_form_enabled),
      game_id = case when v_creds
        then nullif(trim(coalesce(p_payload->>'game_id','')), '') else game_id end,
      password = case when v_creds
        then nullif(p_payload->>'password','') else password end,
      share_token = case
        when coalesce((p_payload->>'is_private')::boolean, is_private)
             and share_token is null then gen_random_uuid()
        else share_token end
    where id = p_match_id
    returning * into v_m;
  end if;

  -- Equipos / dúos: sincroniza la lista enviada (nombre + cupo por equipo).
  if v_teams and jsonb_typeof(p_payload->'teams') = 'array' then
    for v_team in select * from jsonb_array_elements(p_payload->'teams') loop
      v_idx := v_idx + 1;
      if coalesce(trim(v_team->>'name'), '') = '' then
        raise exception 'Cada equipo necesita un nombre.';
      end if;
      if v_duo and coalesce(nullif(v_team->>'max_members','')::int, 2) <> 2 then
        raise exception 'En modo dúos cada equipo es de 2.';
      end if;
      v_team_id := nullif(v_team->>'id','')::uuid;
      if v_team_id is not null and exists (
           select 1 from public.match_teams
            where id = v_team_id and match_id = v_m.id) then
        update public.match_teams
           set name = trim(v_team->>'name'),
               max_members = case when v_duo then 2
                 else nullif(v_team->>'max_members','')::int end,
               sort_order = v_idx
         where id = v_team_id;
      else
        insert into public.match_teams (match_id, name, max_members, sort_order)
        values (v_m.id, trim(v_team->>'name'),
                case when v_duo then 2
                     else nullif(v_team->>'max_members','')::int end,
                v_idx)
        returning id into v_team_id;
      end if;
      v_keep := v_keep || v_team_id;
    end loop;
    -- Equipos quitados en el formulario: se borran (sus miembros salen
    -- del equipo; la inscripción en la partida se conserva).
    delete from public.match_teams
     where match_id = v_m.id and not (id = any(v_keep));
  end if;

  if p_section is not null then
    perform public.census_audit(p_section,
      case when p_match_id is null then 'ah_match.create' else 'ah_match.update' end,
      jsonb_build_object('match_id', v_m.id, 'name', v_m.name, 'slug', v_m.slug,
                         'status', v_m.status));
  end if;

  return jsonb_build_object('id', v_m.id, 'slug', v_m.slug,
    'status', v_m.status, 'credentials_visible', v_creds);
end $$;

-- ---------- cambiar estado ----------
create or replace function public.census_panel_match_set_status(
  p_section uuid, p_match_id uuid, p_status text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_m public.matches%rowtype;
begin
  if p_status not in ('draft','open','closed','in_progress','finished','cancelled') then
    raise exception 'Estado no válido.';
  end if;
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel.';
  end if;
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'Partida no encontrada.'; end if;
  if not public.census_panel_match_is_mine(p_section, v_m) then
    raise exception 'Esa partida no es de tu alianza.';
  end if;
  update public.matches set status = p_status where id = p_match_id;
  if p_section is not null then
    perform public.census_audit(p_section, 'ah_match.status',
      jsonb_build_object('match_id', p_match_id, 'name', v_m.name,
                         'from', v_m.status, 'to', p_status));
  end if;
  return true;
end $$;

-- ---------- borrar (solo anfitriona o staff) ----------
create or replace function public.census_panel_match_delete(
  p_section uuid, p_match_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_m public.matches%rowtype; v_alliance uuid;
begin
  if not public.census_panel_can_manage_matches(p_section) then
    raise exception 'No tienes permiso para gestionar partidas de AllianceHub desde el Panel.';
  end if;
  select * into v_m from public.matches where id = p_match_id;
  if not found then raise exception 'Partida no encontrada.'; end if;
  v_alliance := public.census_panel_match_section_alliance(p_section);
  if not public.is_staff()
     and (v_alliance is null or v_m.alliance_id is distinct from v_alliance) then
    raise exception 'Solo la alianza anfitriona (o un admin) puede borrar esta partida.';
  end if;
  delete from public.matches where id = p_match_id;
  if p_section is not null then
    perform public.census_audit(p_section, 'ah_match.delete',
      jsonb_build_object('match_id', p_match_id, 'name', v_m.name, 'slug', v_m.slug));
  end if;
  return true;
end $$;

revoke execute on function
  public.census_panel_can_manage_matches(uuid),
  public.census_panel_can_see_credentials(uuid),
  public.census_panel_match_section_alliance(uuid),
  public.census_panel_match_is_mine(uuid, public.matches),
  public.census_can_upload_match_image(text),
  public.census_can_delete_match_image(text)
from public, anon;
grant execute on function
  public.census_panel_match_get(uuid, uuid),
  public.census_panel_match_upsert(uuid, uuid, jsonb),
  public.census_panel_match_set_status(uuid, uuid, text),
  public.census_panel_match_delete(uuid, uuid),
  public.census_link_internal_match(uuid, uuid),
  public.census_can_upload_match_image(text),
  public.census_can_delete_match_image(text)
to authenticated;
revoke execute on function
  public.census_panel_match_get(uuid, uuid),
  public.census_panel_match_upsert(uuid, uuid, jsonb),
  public.census_panel_match_set_status(uuid, uuid, text),
  public.census_panel_match_delete(uuid, uuid),
  public.census_link_internal_match(uuid, uuid)
from public, anon;

commit;
notify pgrst, 'reload schema';
