-- Integración con plataformas aliadas (empieza por el Batallón):
-- partidas/EVENTOS ajenos republicados en AllianceHub.
--
-- Dos tablas, separación por sensibilidad:
--   external_games       → datos públicos (titulo, descripcion, imagen...).
--                          Lectura anon SOLO de filas published = true.
--                          NO contiene el game_id.
--   external_game_data   → datos internos (game_id de Supremacy 1914).
--                          Sin acceso para anon/authenticated: solo service
--                          role (RLS sin politicas + sin grants). Leccion del
--                          PR del Batallon: las politicas filtran filas, no
--                          columnas; el game_id no puede vivir en la tabla
--                          publica aunque la web no lo pinte.
--
-- Escritura: exclusiva de la edge function partner-game-sync (service role),
-- que autentica al admin del Batallon verificando su ID token de Firebase.

create table if not exists public.external_games (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source ~ '^[a-z0-9_-]{2,40}$'),
  external_id text not null,
  title text not null check (char_length(title) between 1 and 160),
  subtitle text not null default '' check (char_length(subtitle) <= 220),
  description text not null default '' check (char_length(description) <= 800),
  rules jsonb not null default '[]'::jsonb,
  image_url text not null default '' check (char_length(image_url) <= 600),
  contact_url text not null default '' check (char_length(contact_url) <= 400),
  start_date timestamptz,
  end_date timestamptz,
  published boolean not null default false,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_id)
);

create table if not exists public.external_game_data (
  external_game_id uuid primary key references public.external_games(id) on delete cascade,
  game_id text not null check (game_id ~ '^[0-9]{1,20}$'),
  updated_at timestamptz not null default now()
);

create index if not exists external_games_public_idx
  on public.external_games (source, start_date desc) where published = true;

-- RLS: ambas tablas con RLS activa.
alter table public.external_games enable row level security;
alter table public.external_game_data enable row level security;

-- Lectura publica: solo filas publicadas. Escritura: ninguna para
-- anon/authenticated (la edge function entra con service role, que pasa
-- por encima de RLS).
create policy external_games_public_read
  on public.external_games for select to anon, authenticated
  using (published = true);

-- Sin politicas para insert/update/delete: denegado por omision.
-- external_game_data: SIN politicas y SIN grants a anon/authenticated.
revoke all on public.external_game_data from anon, authenticated;
revoke insert, update, delete on public.external_games from anon, authenticated;
grant select on public.external_games to anon, authenticated;
