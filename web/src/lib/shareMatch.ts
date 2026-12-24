// shareMatch.ts — texto y enlace para compartir una partida.
//
// Por qué existe (23 dic 2026): copiar el enlace pelado no ponía nombre
// ni descripción, y la ficha /partidas/<slug> vive en una SPA en GitHub
// Pages: WhatsApp/Discord no ejecutan JavaScript y solo veían el Open
// Graph genérico del 404.html. El enlace para compartir apunta a la ruta
// share de Supabase (Edge Function partida-share), que sirve HTML con
// og:title/description/image de ESA partida y redirige a la persona a la
// ficha. La URL canónica sigue siendo alliancehub.app/partidas/<slug>.
//
// Privacidad: nombre/descripción/portada de una partida privada SÍ van
// en la copia y en la preview cuando el enlace lleva la invitación
// (token). Lo único que nunca va es el ID de juego ni la contraseña:
// solo los ven confirmados que aceptaron el reglamento. Por eso la
// descripción se sanea (fuera líneas de contraseña) antes de copiar.

import { matchDateLabel } from './format';

export interface ShareMatchInfo {
  name: string;
  description?: string | null;
  starts_at?: string | null;
  starts_mode?: string | null;
  starts_label?: string | null;
  map_name?: string | null;
  game_speed?: string | null;
  is_private?: boolean | null;
}

/** Descripción breve y segura: sin líneas de contraseña/ID, en una
 *  sola línea y recortada. Nunca devuelve credenciales. */
export function briefShareDescription(
  description: string | null | undefined,
  max = 280,
): string {
  if (!description?.trim()) return '';
  const clean = description
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => !/(contrase[ñn]a|password|passwd|clave\s*(de\s*)?(la\s*)?partida|id\s*(de\s*)?(la\s*)?partida|game[_\s-]?id)\s*[:=]/i.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** Fecha solo si existe de verdad (etiqueta, próximamente o fecha
 *  exacta); «fecha por anunciar» no se anuncia como si fuera un dato. */
export function shareDateLabel(m: ShareMatchInfo): string | null {
  if (m.starts_label?.trim()) return m.starts_label.trim();
  if (m.starts_mode === 'soon') return 'Próximamente';
  if (m.starts_at && m.starts_mode !== 'tba') return matchDateLabel(m);
  return null;
}

/**
 * Enlace para compartir con preview (ruta share en Supabase).
 * Privada: lleva el token de invitación, igual que el enlace largo;
 * sin token la preview sale genérica y la ficha pide invitación.
 * Sin slug o sin URL de Supabase cae al enlace canónico.
 */
export function matchShareUrl(
  supabaseUrl: string | null | undefined,
  slug: string | null | undefined,
  token?: string | null,
): string {
  const seg = (slug ?? '').trim();
  const canonical = `https://alliancehub.app/partidas/${seg}`;
  const base = (supabaseUrl ?? '').replace(/\/+$/, '');
  if (!base || !seg) return token ? `${canonical}?token=${encodeURIComponent(token)}` : canonical;
  const url = `${base}/functions/v1/partida-share/${encodeURIComponent(seg)}`;
  return token ? `${url}?token=${encodeURIComponent(token)}` : url;
}

/** Texto listo para pegar en WhatsApp/Discord: nombre, descripción
 *  breve, fecha/mapa/velocidad si existen y el enlace. Sin ID,
 *  sin contraseña, sin teléfonos. */
export function buildMatchShareText(m: ShareMatchInfo, url: string): string {
  const name = m.name.replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
  const date = shareDateLabel(m);
  const meta = [
    date ? `📅 ${date}` : '',
    m.map_name?.trim() ? `🗺️ ${m.map_name.trim()}` : '',
    m.game_speed?.trim() ? `⏩ ${m.game_speed.trim()}` : '',
  ].filter(Boolean).join(' · ');
  const desc = briefShareDescription(m.description);
  const lines = [
    `⚔️ *${name}*`,
    ...(meta ? [meta] : []),
    ...(desc ? ['', desc] : []),
    '',
    ...(m.is_private
      ? ['🔒 Partida privada: entra con este enlace de invitación:', url]
      : ['👉 Entra aquí:', url]),
  ];
  return lines.join('\n');
}
