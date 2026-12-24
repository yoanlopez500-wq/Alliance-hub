/** lib/shortLinks.ts — enlaces propios con nombre (alliancehub.app/j/<slug>).
 *
 * Pedido de Yoan (11 dic 2026): nada de hashes feos al compartir.
 * El enlace /j/ lleva el nombre de la partida:
 *   /j/torneo-de-las-aguilas
 *   /j/torneo-de-las-aguilas-identificacion  (formulario)
 * Sin acortador externo y sin dominio nuevo: el slug se guarda en la
 * tabla short_links de Supabase y la ruta /j/:code lo resuelve y
 * redirige al enlace con nombre de la partida. Los códigos viejos de
 * 6 caracteres siguen resolviendo (alias), igual que los uuid.
 *
 * Excepción de seguridad: una partida PRIVADA no puede llevar solo
 * el nombre (sería adivinable y el token dejaría de proteger), así
 * que su /j/ es <slug>-<código corto>: lleva el nombre primero y el
 * código es la llave. Lo mismo aplica a invitaciones con código.
 */

import { publicDb } from './api';
import { slugify } from './slugs';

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

/** Enlace completo para un slug/código, en este mismo dominio. */
export function shortLinkUrl(code: string): string {
  return `${typeof window !== 'undefined' ? window.location.origin : 'https://alliancehub.app'}/j/${code}`;
}

async function currentUserId(): Promise<string | null> {
  const { data } = await publicDb.auth.getSession();
  return data.session?.user.id ?? null;
}

/**
 * Devuelve el enlace /j/<nombre> de un destino, reutilizando el que
 * ya exista con ese nombre para ese mismo destino (si no está
 * revocado) o creando uno nuevo. Si el nombre ya lo usa otro destino,
 * se prueba con sufijo numérico (-2, -3, ...). SIN CADUCIDAD
 * (decisión de Yoan, 3 dic 2026): el enlace solo desaparece cuando
 * su dueño desaparece (match_id o alliance_id con ON DELETE CASCADE).
 *
 * Con `secretSuffix` (partida privada o invitación con código) el
 * nombre lleva además un código corto aleatorio: <nombre>-<código>.
 * Se reutiliza el existente para ese destino en vez de crear otro.
 */
export async function getOrCreateNamedShortLink(
  targetUrl: string,
  desiredName: string,
  matchId?: string,
  allianceId?: string,
  opts?: { secretSuffix?: boolean },
): Promise<string> {
  const uid = await currentUserId();
  if (!uid) throw new Error('Inicia sesión para crear el enlace con nombre.');
  // El servidor solo acepta destinos internos de alliancehub.app y
  // comprueba propiedad de la partida/alianza (anti-squatting y
  // anti-open-redirect). Reutiliza el existente correcto entre líderes.
  const target = targetUrl.replace(
    /^https?:\/\/[^/]+/, 'https://alliancehub.app');
  const parsedMatchId = matchId ?? target.match(/\/partidas\/([0-9a-f-]{36})/i)?.[1] ?? null;
  const parsedAllianceId = allianceId ?? target.match(/\/alianzas\/([0-9a-f-]{36})/i)?.[1] ?? null;
  const { data, error } = await publicDb.rpc('short_link_create', {
    p_target_url: target,
    p_desired_name: desiredName,
    p_match_id: parsedMatchId,
    p_alliance_id: parsedAllianceId,
    p_secret_suffix: Boolean(opts?.secretSuffix),
  });
  if (error) throw error;
  return data as string;
}

/**
 * Compatibilidad: antes creaba un código aleatorio de 6. Ahora el
 * nombre sale del destino si se puede; si no, código como antes.
 * Preferir getOrCreateNamedShortLink con el nombre explícito.
 */
export async function getOrCreateShortLink(targetUrl: string, matchId?: string, allianceId?: string): Promise<string> {
  const slug = targetUrl.match(/\/partidas\/([a-z0-9]+(?:-[a-z0-9]+)*)/i)?.[1];
  if (slug && !/^[0-9a-f-]{36}$/i.test(slug)) {
    const isForm = targetUrl.includes('/identificacion');
    return getOrCreateNamedShortLink(
      targetUrl,
      isForm ? `${slug}-identificacion` : slug,
      matchId,
      allianceId,
    );
  }
  return getOrCreateNamedShortLink(targetUrl, generateShortCode().toLowerCase(), matchId, allianceId);
}

/** Resuelve un enlace /j/: devuelve el destino o null si no vale (no existe, revocado, o su dueño ya no existe). Sin caducidad. Acepta slug con nombre y código viejo de 6. */
export async function resolveShortLink(code: string): Promise<string | null> {
  const { data, error } = await publicDb.rpc('resolve_short_link', { p_code: code });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : null;
  return row?.target_url ?? null;
}

/** Revoca un enlace (creador, gestor de la partida o staff, en servidor). */
export async function revokeShortLink(code: string): Promise<void> {
  const uid = await currentUserId();
  if (!uid) throw new Error('Inicia sesión para revocar el enlace.');
  const { error } = await publicDb.rpc('short_link_revoke', { p_code: code });
  if (error) throw error;
}
