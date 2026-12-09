/** lib/shortLinks.ts — enlaces cortos propios (alliancehub.app/j/<código>).
 *
 * Sin acortador externo y sin dominio nuevo: el código se guarda en la
 * tabla short_links de Supabase y la ruta /j/:code lo resuelve y redirige
 * al enlace largo (de una partida o de una alianza). El enlace largo sigue funcionando.
 */

import { publicDb } from './api';

const SHORT_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const SHORT_CODE_LENGTH = 6;

/** Código aleatorio de 6 caracteres (base62). No es secuencial: nadie puede adivinar el siguiente. */
export function generateShortCode(): string {
  const arr = new Uint8Array(SHORT_CODE_LENGTH);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < SHORT_CODE_LENGTH; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  let code = '';
  for (let i = 0; i < SHORT_CODE_LENGTH; i++) code += SHORT_CODE_ALPHABET[arr[i] % SHORT_CODE_ALPHABET.length];
  return code;
}

/** Enlace corto completo para un código, en este mismo dominio. */
export function shortLinkUrl(code: string): string {
  return `${window.location.origin}/j/${code}`;
}

async function currentUserId(): Promise<string | null> {
  const { data } = await publicDb.auth.getSession();
  return data.session?.user.id ?? null;
}

/**
 * Devuelve el código corto de un enlace largo, reutilizando el que ya
 * exista para ese mismo destino (si no está revocado) o creando uno nuevo.
 * SIN CADUCIDAD (decisión de Yoan, 3 dic 2026): el enlace solo desaparece
 * cuando su dueño desaparece (match_id o alliance_id con ON DELETE CASCADE).
 * Si dos personas crean a la vez y el código choca, se reintenta con otro.
 */
export async function getOrCreateShortLink(targetUrl: string, matchId?: string, allianceId?: string): Promise<string> {
  const uid = await currentUserId();
  if (!uid) throw new Error('Inicia sesión para crear el enlace corto.');

  const { data: existing } = await publicDb
    .from('short_links')
    .select('code')
    .eq('target_url', targetUrl)
    .eq('created_by', uid)
    .eq('revoked', false)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing?.code) return existing.code as string;

  // El dueño de este enlace: una partida (/partidas/<uuid>) o una alianza
  // (/alianzas/<uuid>). Sin caducidad: el enlace muere con su dueño
  // (match_id / alliance_id ON DELETE CASCADE en la base).
  const parsedMatchId = matchId ?? targetUrl.match(/\/partidas\/([0-9a-f-]{36})/i)?.[1] ?? null;
  const parsedAllianceId = allianceId ?? targetUrl.match(/\/alianzas\/([0-9a-f-]{36})/i)?.[1] ?? null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateShortCode();
    const { error } = await publicDb.from('short_links').insert({
      code,
      target_url: targetUrl,
      match_id: parsedMatchId,
      alliance_id: parsedAllianceId,
      created_by: uid,
    });
    if (!error) return code;
    // 23505 = el código ya existe (choque aleatorio): probar con otro.
    if ((error as { code?: string }).code !== '23505') throw error;
  }
  throw new Error('No se pudo crear el enlace corto, inténtalo de nuevo.');
}

/** Resuelve un código corto: devuelve el enlace largo o null si no vale (no existe, revocado, o su partida o alianza ya no existe). Sin caducidad. */
export async function resolveShortLink(code: string): Promise<string | null> {
  const { data, error } = await publicDb.rpc('resolve_short_link', { p_code: code });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : null;
  return row?.target_url ?? null;
}

/** Revoca un enlace corto propio. El enlace largo de la partida sigue funcionando. */
export async function revokeShortLink(code: string): Promise<void> {
  const uid = await currentUserId();
  if (!uid) throw new Error('Inicia sesión para revocar el enlace corto.');
  const { error } = await publicDb
    .from('short_links')
    .update({ revoked: true })
    .eq('code', code)
    .eq('created_by', uid);
  if (error) throw error;
}
