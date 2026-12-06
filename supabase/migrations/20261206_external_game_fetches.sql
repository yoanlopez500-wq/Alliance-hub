-- 20261206_external_game_fetches.sql
--
-- Control de obtenciones de registros deportivos por GID (freno en BD).
--
-- Contexto (Yoan, 6 dic 2026): Manolo dijo que entre peticiones al
-- proxy/endpoint hay que dejar 10 segundos. Yoan decide ser MÁS estricto
-- para cuidar la infraestructura de Manolo:
--   (a) UNA sola obtención de registros por partida (por GID) al día;
--   (b) entre partidas distintas, UNA petición cada 1 minuto y medio (90 s).
-- La cola del importador usa los 90 s y el 1/día por GID, NO los 10 s.
-- Los 10 s quedan documentados como el mínimo que puso Manolo.
--
-- Por qué en la base de datos y no solo en el frontend: el JS del panel se
-- puede saltar o reiniciar (recargar la página, llamar al proxy directo).
-- El freno vive aquí + en la edge function `admin-external-games`
-- (acciones `check_fetch` / `record_fetch`, que llaman a
-- `check_external_game_fetch`). El frontend solo muestra la cola, la
-- última obtención y la cuenta atrás que dice el servidor.
--
-- El "día" se cuenta en hora de Nueva York (America/New_York), la zona de
-- Yoan: fetch_date es la fecha de Nueva York del momento de la obtención,
-- calculada por la propia BD en el DEFAULT, no por el cliente.
--
-- Solo las obtenciones con éxito (status = 'hecho') consumen el día: un
-- fallo (429 del proxy, caída de red) NO gasta el turno, para poder
-- reintentarlo a mano el mismo día. El índice único parcial es el que
-- impone el 1/día aunque dos procesos intenten registrar a la vez: la
-- segunda inserción falla con violación de unique (23505).

create table if not exists public.external_game_fetches (
  id uuid primary key default gen_random_uuid(),
  -- Evento al que pertenece el GID, si se conoce (puede ser null cuando la
  -- obtención se pide solo por GID, sin evento registrado).
  external_game_id uuid references public.external_games(id) on delete cascade,
  game_id text not null check (game_id ~ '^[0-9]{1,20}$'),
  fetched_at timestamptz not null default now(),
  fetch_date date not null default ((now() at time zone 'America/New_York')::date),
  status text not null default 'hecho' check (status in ('hecho', 'fallido')),
  rows integer not null default 0 check (rows >= 0),
  error text,
  created_at timestamptz not null default now()
);

-- 1 obtención con éxito por GID al día, impuesta por la BD.
create unique index if not exists external_game_fetches_one_per_day_idx
  on public.external_game_fetches (game_id, fetch_date)
  where status = 'hecho';

-- Para el chequeo de los 90 s (última obtención de cualquier GID) y para
-- listar la última obtención por GID en el panel admin.
create index if not exists external_game_fetches_fetched_at_idx
  on public.external_game_fetches (fetched_at desc);
create index if not exists external_game_fetches_game_id_fetched_at_idx
  on public.external_game_fetches (game_id, fetched_at desc);

-- Sin políticas para anon/authenticated: solo service_role (las edge
-- functions) lee y escribe aquí, igual que external_game_data.
alter table public.external_game_fetches enable row level security;

-- Decisión del freno, en la BD y en un solo sitio: ¿se puede pedir este
-- GID ahora mismo? La edge function la llama por rpc y el frontend (y el
-- futuro endpoint de importación) obedecen lo que devuelve.
--   allowed: se puede pedir.
--   reason: 'ok' | 'ya_obtenido_hoy' | 'espera'.
--   retry_after_seconds: segundos que faltan cuando reason = 'espera'.
--   next_allowed_at: próxima hora permitida para este GID (mañana 00:00 de
--     Nueva York si ya se obtuvo hoy; última + 90 s si hay que esperar).
--   last_fetched_at: última obtención con éxito de este GID (o null).
create or replace function public.check_external_game_fetch(p_game_id text)
returns table (
  allowed boolean,
  reason text,
  retry_after_seconds integer,
  next_allowed_at timestamptz,
  last_fetched_at timestamptz
)
language sql
stable
as $$
  with last_all as (
    select max(f.fetched_at) as last_at
    from public.external_game_fetches f
    where f.status = 'hecho'
  ),
  last_gid as (
    select max(f.fetched_at) as last_at
    from public.external_game_fetches f
    where f.status = 'hecho'
      and f.game_id = p_game_id
      and f.fetch_date = ((now() at time zone 'America/New_York')::date)
  )
  select
    case
      when lg.last_at is not null then false
      when la.last_at is not null and now() < la.last_at + interval '90 seconds' then false
      else true
    end,
    case
      when lg.last_at is not null then 'ya_obtenido_hoy'
      when la.last_at is not null and now() < la.last_at + interval '90 seconds' then 'espera'
      else 'ok'
    end,
    case
      when lg.last_at is not null then 0
      when la.last_at is not null and now() < la.last_at + interval '90 seconds'
        then ceil(extract(epoch from (la.last_at + interval '90 seconds' - now())))::int
      else 0
    end,
    case
      when lg.last_at is not null
        then ((date_trunc('day', (now() at time zone 'America/New_York') + interval '1 day')) at time zone 'America/New_York')
      when la.last_at is not null and now() < la.last_at + interval '90 seconds'
        then la.last_at + interval '90 seconds'
      else null
    end,
    lg.last_at
  from last_all la
  cross join last_gid lg
$$;

-- La función solo LEE metadatos de obtenciones (última fecha por GID): no
-- revela nada sensible, así que puede llamarla cualquiera (también el
-- usuario de solo lectura del panel de Supabase, que si no daría 42501).
-- Lo que de verdad protege el freno NO es quién puede preguntar, sino
-- quién puede REGISTRAR: solo service_role escribe en la tabla (RLS sin
-- políticas) y el índice único (game_id, fetch_date) es el candado del
-- 1/día. Por eso aquí NO se revoca EXECUTE a PUBLIC.
grant execute on function public.check_external_game_fetch(text) to public;
