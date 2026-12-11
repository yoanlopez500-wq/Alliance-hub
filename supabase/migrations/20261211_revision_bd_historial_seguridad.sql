-- ============================================================
-- AllianceHub — revisión BD 11 dic 2026 (parte AllianceHub)
-- Autorizado por Yoan 11 dic 2026. Informe:
--   ~/workspace/censo-aguila/revision-bd-2026-12-11.md
-- La parte Panel (tablas census_*) va en el repo
-- panel-de-alianzas: supabase/migrations/0012_*.sql y 0013_*.sql
-- Paso 1 (respaldos expuestos) ya lo cerró el coordinador:
-- external_game_data_backup_20261206 (9 filas),
-- external_games_backup_20261206 (14) y
-- map_plan_objects_backup_20261204 (34) quedan con RLS sin
-- políticas y sin grants a anon/authenticated. NO se borran:
-- no son copias idénticas de las vivas (10/7/164).
--
-- 2. Historial disciplinario/resultados: SET NULL + foto del
--    nombre. Borrar jugador/alianza/partida ya no borra ni
--    bloquea (NO ACTION) strikes, sanciones, reportes,
--    resultados, ganadores, kills anuladas, revisiones ni
--    el log de traspaso de líder. Operativo sigue cascada:
--    tokens, push_subscriptions, membresías, oficiales,
--    registros, equipos (match_team_members), short_links,
--    canal de chat de la alianza, alineaciones del Panel.
--    NO ACTION que se queda a propósito:
--    match_requests.match_type (catálogo en uso: no borrar un
--    tipo con solicitudes) — es la única que queda.
-- 3. FKs faltantes (0 huérfanos verificados 11 dic 2026).
--    match_identifications.player_id y
--    alliance_identifications.player_id son ID DEL JUEGO
--    declarado en el formulario: puede no existir en players
--    (get_match_roster hace LEFT JOIN, "sin historial"), así
--    que NO llevan FK; llevan índice y comentario.
--    matches.league_id: no existe tabla de ligas y la columna
--    está toda en NULL y sin uso en código; sin FK posible,
--    queda índice + comentario. matches.referee_id (bigint,
--    todo NULL, sin uso en código) sí referencia players.
-- 4. search_path fijo en las 22 funciones SECURITY DEFINER
--    viejas sin fijar. Revoke de grants anon/authenticated en
--    tablas que solo se tocan por RPC definer o service_role
--    (verificado en web/src, supabase/functions y Tactics:
--    ningún .from() directo desde el navegador; las edge
--    functions usan SUPABASE_SERVICE_ROLE_KEY).
--    discord_installations conserva SELECT anon/authenticated
--    (política pública intencional, sin columnas secretas);
--    solo se le revoca la escritura.
--    api_import_guard: RLS activado (ya no tenía grants).
--    Vistas public_*: auditadas columna a columna 11 dic 2026,
--    ninguna expone últimos 4, teléfonos ni tokens; se dejan
--    sin security_invoker (diseño público intencional).
-- 5. Índices FK que faltaban + 2 duplicados exactos fuera:
--    idx_player_tokens_token (= player_tokens_token_key,
--    constraint UNIQUE) e idx_chat_messages_channel_created
--    (= chat_messages_channel_created_at_idx). Ningún nombre
--    se referencia en código/migraciones.
--    NO se tocan: live_game_syncs_gid_idx (game_id,
--    sync_date DESC: no es duplicado exacto de la PK ASC) ni
--    las dos UNIQUE de match_registrations (ambas son
--    constraints, no índices sueltos; borrar una constraint
--    queda como decisión aparte).
-- ============================================================

begin;

-- ---------- 2a. player_strikes ----------
alter table public.player_strikes
  add column if not exists player_name text,
  add column if not exists alliance_name text,
  add column if not exists strike_type_name text,
  add column if not exists rule_section_name text;
update public.player_strikes x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id)),
  alliance_name = coalesce(x.alliance_name,
    (select name from public.alliances where id = x.alliance_id)),
  strike_type_name = coalesce(x.strike_type_name,
    (select name from public.strike_types where id = x.strike_type_id)),
  rule_section_name = coalesce(x.rule_section_name,
    (select title from public.rule_sections where id = x.rule_section_id));
alter table public.player_strikes alter column player_id drop not null;
alter table public.player_strikes
  drop constraint player_strikes_player_id_fkey,
  add constraint player_strikes_player_id_fkey
    foreign key (player_id) references public.players(id)
    on update cascade on delete set null;
alter table public.player_strikes
  drop constraint player_strikes_alliance_id_fkey,
  add constraint player_strikes_alliance_id_fkey
    foreign key (alliance_id) references public.alliances(id)
    on delete set null;
alter table public.player_strikes
  drop constraint player_strikes_report_id_fkey,
  add constraint player_strikes_report_id_fkey
    foreign key (report_id) references public.player_reports(id)
    on delete set null;
alter table public.player_strikes
  drop constraint player_strikes_rule_section_id_fkey,
  add constraint player_strikes_rule_section_id_fkey
    foreign key (rule_section_id) references public.rule_sections(id)
    on delete set null;
-- strike_type_id no tenía FK (0 huérfanos):
alter table public.player_strikes
  add constraint player_strikes_strike_type_id_fkey
    foreign key (strike_type_id) references public.strike_types(id)
    on delete set null;

-- ---------- 2b. player_sanctions ----------
alter table public.player_sanctions
  add column if not exists player_name text,
  add column if not exists alliance_name text,
  add column if not exists strike_type_name text;
update public.player_sanctions x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id)),
  alliance_name = coalesce(x.alliance_name,
    (select name from public.alliances where id = x.alliance_id)),
  strike_type_name = coalesce(x.strike_type_name,
    (select name from public.strike_types where id = x.strike_type_id));
alter table public.player_sanctions alter column player_id drop not null;
alter table public.player_sanctions
  drop constraint player_sanctions_player_id_fkey,
  add constraint player_sanctions_player_id_fkey
    foreign key (player_id) references public.players(id)
    on update cascade on delete set null;
alter table public.player_sanctions
  drop constraint player_sanctions_alliance_id_fkey,
  add constraint player_sanctions_alliance_id_fkey
    foreign key (alliance_id) references public.alliances(id)
    on delete set null;
alter table public.player_sanctions
  drop constraint player_sanctions_strike_id_fkey,
  add constraint player_sanctions_strike_id_fkey
    foreign key (strike_id) references public.player_strikes(id)
    on delete set null;
alter table public.player_sanctions
  drop constraint player_sanctions_strike_type_id_fkey,
  add constraint player_sanctions_strike_type_id_fkey
    foreign key (strike_type_id) references public.strike_types(id)
    on delete set null;
-- formula_id: sin tabla destino en el esquema y todo NULL;
-- se deja como está (documentado en el informe de cierre).

-- ---------- 2c. player_reports ----------
alter table public.player_reports
  add column if not exists alliance_name text,
  add column if not exists match_name text,
  add column if not exists resolved_by_name text,
  add column if not exists rule_section_name text;
update public.player_reports x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id)),
  reported_player_name = coalesce(x.reported_player_name,
    (select current_username from public.players where id = x.reported_player_id)),
  alliance_name = coalesce(x.alliance_name,
    (select name from public.alliances where id = x.alliance_id)),
  match_name = coalesce(x.match_name,
    (select name from public.matches where id = x.match_id)),
  resolved_by_name = coalesce(x.resolved_by_name,
    (select display_name from public.admin_users where id = x.resolved_by)),
  rule_section_name = coalesce(x.rule_section_name,
    (select title from public.rule_sections where id = x.rule_section_id));
alter table public.player_reports
  drop constraint player_reports_match_id_fkey,
  add constraint player_reports_match_id_fkey
    foreign key (match_id) references public.matches(id)
    on delete set null;
alter table public.player_reports
  drop constraint player_reports_player_id_fkey,
  add constraint player_reports_player_id_fkey
    foreign key (player_id) references public.players(id)
    on update cascade on delete set null;
alter table public.player_reports
  drop constraint player_reports_reported_player_id_fkey,
  add constraint player_reports_reported_player_id_fkey
    foreign key (reported_player_id) references public.players(id)
    on update cascade on delete set null;
alter table public.player_reports
  drop constraint player_reports_resolved_by_fkey,
  add constraint player_reports_resolved_by_fkey
    foreign key (resolved_by) references public.admin_users(id)
    on delete set null;
alter table public.player_reports
  drop constraint player_reports_rule_section_id_fkey,
  add constraint player_reports_rule_section_id_fkey
    foreign key (rule_section_id) references public.rule_sections(id)
    on delete set null;
alter table public.player_reports
  drop constraint player_reports_strike_id_fkey,
  add constraint player_reports_strike_id_fkey
    foreign key (strike_id) references public.player_strikes(id)
    on delete set null;

-- ---------- 2d. resultados / ganadores / kills anuladas ----------
alter table public.match_results
  add column if not exists player_name text;
update public.match_results x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id));
alter table public.match_results
  drop constraint match_results_player_id_fkey,
  add constraint match_results_player_id_fkey
    foreign key (player_id) references public.players(id)
    on update cascade on delete set null;
-- match_results.match_id sigue CASCADE: el resultado es de la
-- partida; borrar la partida es limpieza admin consciente.

alter table public.match_result_units
  add column if not exists id uuid not null default gen_random_uuid(),
  add column if not exists player_name text;
update public.match_result_units x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id));
alter table public.match_result_units
  drop constraint match_result_units_pkey;
alter table public.match_result_units
  add constraint match_result_units_pkey primary key (id),
  add constraint match_result_units_match_player_unit_key
    unique (match_id, player_id, unit_key);
alter table public.match_result_units alter column player_id drop not null;
alter table public.match_result_units
  drop constraint match_result_units_player_id_fkey,
  add constraint match_result_units_player_id_fkey
    foreign key (player_id) references public.players(id)
    on delete set null;

alter table public.match_winners
  add column if not exists player_name text;
update public.match_winners x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id));

alter table public.match_nullified_kills
  add column if not exists player_name text,
  add column if not exists match_name text;
update public.match_nullified_kills x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id)),
  match_name = coalesce(x.match_name,
    (select name from public.matches where id = x.match_id));
alter table public.match_nullified_kills
  alter column player_id drop not null,
  alter column match_id drop not null;

-- ---------- 2e. revisiones, traspaso de líder, ganador ----------
update public.strike_review_requests x set
  player_name = coalesce(x.player_name,
    (select current_username from public.players where id = x.player_id));
alter table public.strike_review_requests alter column player_id drop not null;
alter table public.strike_review_requests
  drop constraint strike_review_requests_player_id_fkey,
  add constraint strike_review_requests_player_id_fkey
    foreign key (player_id) references public.players(id)
    on delete set null;

alter table public.leader_transfer_log
  add column if not exists alliance_name text,
  add column if not exists from_player_name text,
  add column if not exists to_player_name text;
update public.leader_transfer_log x set
  alliance_name = coalesce(x.alliance_name,
    (select name from public.alliances where id = x.alliance_id)),
  from_player_name = coalesce(x.from_player_name,
    (select current_username from public.players where id = x.from_player_id)),
  to_player_name = coalesce(x.to_player_name,
    (select current_username from public.players where id = x.to_player_id));
alter table public.leader_transfer_log
  alter column alliance_id drop not null,
  alter column to_player_id drop not null;
alter table public.leader_transfer_log
  drop constraint leader_transfer_log_alliance_id_fkey,
  add constraint leader_transfer_log_alliance_id_fkey
    foreign key (alliance_id) references public.alliances(id)
    on delete set null;
alter table public.leader_transfer_log
  drop constraint leader_transfer_log_to_player_id_fkey,
  add constraint leader_transfer_log_to_player_id_fkey
    foreign key (to_player_id) references public.players(id)
    on update cascade on delete set null;

alter table public.matches
  add column if not exists winner_alliance_name text;
update public.matches x set
  winner_alliance_name = coalesce(x.winner_alliance_name,
    (select name from public.alliances where id = x.winner_alliance_id));
alter table public.matches
  drop constraint matches_winner_alliance_id_fkey,
  add constraint matches_winner_alliance_id_fkey
    foreign key (winner_alliance_id) references public.alliances(id)
    on delete set null;

-- Operativo: el canal de chat de una alianza muere con ella
-- (hoy 0 canales con alianza; antes bloqueaba el borrado).
alter table public.chat_channels
  drop constraint chat_channels_alliance_id_fkey,
  add constraint chat_channels_alliance_id_fkey
    foreign key (alliance_id) references public.alliances(id)
    on delete cascade;
alter table public.strike_types
  drop constraint strike_types_rule_section_id_fkey,
  add constraint strike_types_rule_section_id_fkey
    foreign key (rule_section_id) references public.rule_sections(id)
    on delete set null;

-- ---------- 3. FKs faltantes ----------
alter table public.matches
  add constraint matches_alliance_a_id_fkey
    foreign key (alliance_a_id) references public.alliances(id)
    on delete set null,
  add constraint matches_alliance_b_id_fkey
    foreign key (alliance_b_id) references public.alliances(id)
    on delete set null,
  add constraint matches_referee_id_fkey
    foreign key (referee_id) references public.players(id)
    on delete set null;
comment on column public.matches.league_id is
  'Sin FK: no existe tabla de ligas (revisión BD 11 dic 2026). Columna sin uso en código y toda en NULL; si se crea la tabla de ligas, añadir FK SET NULL.';
comment on column public.matches.referee_id is
  'FK a players(id) SET NULL (revisión BD 11 dic 2026). Sin uso en código todavía.';

alter table public.match_team_members
  add constraint match_team_members_player_id_fkey
    foreign key (player_id) references public.players(id)
    on delete cascade;
alter table public.match_winners
  add constraint match_winners_match_id_fkey
    foreign key (match_id) references public.matches(id)
    on delete cascade,
  add constraint match_winners_player_id_fkey
    foreign key (player_id) references public.players(id)
    on delete set null;
alter table public.match_nullified_kills
  add constraint match_nullified_kills_match_id_fkey
    foreign key (match_id) references public.matches(id)
    on delete set null,
  add constraint match_nullified_kills_player_id_fkey
    foreign key (player_id) references public.players(id)
    on delete set null;

alter table public.alliances
  add constraint alliances_leader_id_fkey
    foreign key (leader_id) references public.players(id)
    on delete set null;
alter table public.admin_users
  add constraint admin_users_alliance_id_fkey
    foreign key (alliance_id) references public.alliances(id)
    on delete set null,
  add constraint admin_users_supremacy_player_id_fkey
    foreign key (supremacy_player_id) references public.players(id)
    on delete set null,
  add constraint admin_users_approved_by_fkey
    foreign key (approved_by) references auth.users(id)
    on delete set null,
  add constraint admin_users_verified_by_fkey
    foreign key (verified_by) references auth.users(id)
    on delete set null;

alter table public.push_subscriptions
  add constraint push_subscriptions_player_id_fkey
    foreign key (player_id) references public.players(id)
    on delete cascade,
  add constraint push_subscriptions_alliance_id_fkey
    foreign key (alliance_id) references public.alliances(id)
    on delete cascade;

comment on column public.match_identifications.player_id is
  'ID del juego declarado en el formulario, NO FK a players: puede no existir en AllianceHub (sin historial). Revisión BD 11 dic 2026.';
comment on column public.alliance_identifications.player_id is
  'ID del juego declarado en el formulario, NO FK a players: puede no existir en AllianceHub (sin historial). Revisión BD 11 dic 2026.';

-- ---------- 4a. search_path fijo (22 funciones viejas) ----------
alter function public.approve_match_request(uuid) set search_path = public;
alter function public.claim_transfer_code(text) set search_path = public;
alter function public.complete_setup() set search_path = public;
alter function public.create_invite_code() set search_path = public;
alter function public.is_admin() set search_path = public;
alter function public.is_authenticated() set search_path = public;
alter function public.is_setup_complete() set search_path = public;
alter function public.is_superadmin() set search_path = public;
alter function public.is_valid_player(bigint) set search_path = public;
alter function public.log_officer_change() set search_path = public;
alter function public.my_officer_nominations(bigint) set search_path = public;
alter function public.player_create_creator_request(text, text, text, text, text[]) set search_path = public;
alter function public.player_create_match_request(text, text, text, text, integer) set search_path = public;
alter function public.player_create_match_request(text, text, text, text, integer, text) set search_path = public;
alter function public.player_join_team(uuid, uuid, text) set search_path = public;
alter function public.player_leave_team(uuid, text) set search_path = public;
alter function public.player_my_creator_requests(text) set search_path = public;
alter function public.player_my_match_requests(text) set search_path = public;
alter function public.purge_expired_match_requests() set search_path = public;
alter function public.reject_creator_request(uuid, text) set search_path = public;
alter function public.reject_match_request(uuid, text) set search_path = public;
alter function public.verify_player_token(bigint, text) set search_path = public;

-- ---------- 4b. grants: solo RPC definer / service_role ----------
revoke all on public.push_config,
              public.external_game_fetches,
              public.live_game_admin,
              public.live_game_syncs,
              public.live_game_recommendations,
              public.live_sync_locks,
              public.player_tokens,
              public.public_rate_limits,
              public.discord_config,
              public.discord_link_codes,
              public.discord_notification_log
  from anon, authenticated;
-- discord_installations: SELECT público intencional se queda;
-- fuera la escritura directa.
revoke insert, update, delete, truncate, references, trigger
  on public.discord_installations from anon, authenticated;
alter table public.api_import_guard enable row level security;

-- ---------- 5. índices ----------
create index if not exists alliance_announcements_alliance_idx
  on public.alliance_announcements (alliance_id);
create index if not exists match_teams_match_idx
  on public.match_teams (match_id);
create index if not exists short_links_match_idx
  on public.short_links (match_id);
create index if not exists short_links_alliance_idx
  on public.short_links (alliance_id);
create index if not exists player_reports_reported_idx
  on public.player_reports (reported_player_id);
create index if not exists player_reports_strike_idx
  on public.player_reports (strike_id);
create index if not exists player_reports_rule_section_idx
  on public.player_reports (rule_section_id);
create index if not exists strike_review_requests_player_idx
  on public.strike_review_requests (player_id);
create index if not exists matches_league_id_idx
  on public.matches (league_id);
create index if not exists match_team_members_player_idx
  on public.match_team_members (player_id);
create index if not exists match_identifications_player_idx
  on public.match_identifications (player_id);
create index if not exists alliance_identifications_player_idx
  on public.alliance_identifications (player_id);
create index if not exists player_strikes_strike_type_idx
  on public.player_strikes (strike_type_id);
create index if not exists player_strikes_report_idx
  on public.player_strikes (report_id);
create index if not exists player_strikes_rule_section_idx
  on public.player_strikes (rule_section_id);
create index if not exists player_sanctions_strike_idx
  on public.player_sanctions (strike_id);
create index if not exists player_sanctions_strike_type_idx
  on public.player_sanctions (strike_type_id);
create index if not exists player_sanctions_alliance_idx
  on public.player_sanctions (alliance_id);
create index if not exists player_strikes_alliance_idx
  on public.player_strikes (alliance_id);
create index if not exists match_results_player_idx
  on public.match_results (player_id);
create index if not exists leader_transfer_log_alliance_idx
  on public.leader_transfer_log (alliance_id);
create index if not exists leader_transfer_log_to_player_idx
  on public.leader_transfer_log (to_player_id);
create index if not exists chat_channels_alliance_idx
  on public.chat_channels (alliance_id);
create index if not exists strike_types_rule_section_idx
  on public.strike_types (rule_section_id);

-- Duplicados exactos (ver cabecera):
drop index if exists public.idx_player_tokens_token;
drop index if exists public.idx_chat_messages_channel_created;

commit;

notify pgrst, 'reload schema';
