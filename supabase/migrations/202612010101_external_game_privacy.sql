-- Los datos recibidos del socio no deben estar disponibles en la tabla pública.
-- Conservar el resto del payload histórico para no alterar su uso administrativo.
UPDATE public.external_games SET payload = payload - 'gameId' WHERE payload ? 'gameId';
