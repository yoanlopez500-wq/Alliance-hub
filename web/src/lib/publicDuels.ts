// publicDuels.ts — estado público de duelos entre alianzas (Fase C).
//
// Los duelos se gestionan en el Panel de Alianzas (retar, responder,
// alineación, resultado y strikes privados). AllianceHub solo muestra el
// estado público vía census_public_duels: quién reta a quién, formato,
// fecha propuesta, estado y resultado si ya se jugó. La RPC no devuelve
// mensaje del reto, alineaciones, enlace de partida, strikes ni teléfonos;
// rechazados y cancelados no se publican.

import { publicDb } from './api';
import { isValidSlug } from './publicAlliancePage';

export type PublicDuelStatus = 'pending' | 'accepted' | 'played';

export interface PublicDuel {
  id: string;
  /** Slug del duelo: <retador>-vs-<oponente> (contrato census). */
  slug?: string | null;
  /** Enlace para compartir: alliancehub.app/partidas/<slug>. */
  share_url?: string | null;
  challenger_name: string;
  challenger_slug: string | null;
  opponent_name: string;
  opponent_slug: string | null;
  format: string;
  proposed_date: string | null;
  status: PublicDuelStatus;
  winner_name: string | null;
  winner_slug: string | null;
  score_challenger: number | null;
  score_opponent: number | null;
  result_confirmed: boolean;
  result_disputed: boolean;
  created_at: string;
}

export const PUBLIC_DUEL_STATUS_LABEL: Record<PublicDuelStatus, string> = {
  pending: '⏳ Reto pendiente',
  accepted: '✅ Duelo aceptado',
  played: '🏁 Jugado',
};

/** Cinturón: solo duelos con la forma pública esperada llegan a la UI. */
export function safePublicDuels(data: unknown): PublicDuel[] {
  if (!Array.isArray(data)) return [];
  return data.filter((d): d is PublicDuel => {
    if (!d || typeof d !== 'object') return false;
    const duel = d as PublicDuel;
    return typeof duel.id === 'string'
      && typeof duel.challenger_name === 'string'
      && typeof duel.opponent_name === 'string'
      && typeof duel.format === 'string'
      && (duel.status === 'pending' || duel.status === 'accepted'
        || duel.status === 'played');
  }).slice(0, 50);
}

/**
 * Duelos públicos; con slug, solo los de esa alianza (/a/:slug).
 * Devuelve [] si no hay o si la consulta falla (la sección se oculta).
 */
export async function fetchPublicDuels(slug?: string): Promise<PublicDuel[]> {
  const clean = slug?.trim().toLowerCase();
  if (clean && !isValidSlug(clean)) return [];
  const { data, error } = await publicDb.rpc('census_public_duels', {
    p_slug: clean ?? null,
    p_limit: 50,
  });
  if (error) return [];
  return safePublicDuels(data);
}

/**
 * Enlace para compartir un duelo, siempre con nombre:
 * alliancehub.app/partidas/<retador>-vs-<oponente>.
 * Se usa share_url de la RPC tal cual si viene; si el despliegue
 * census aún no lo trae, se arma desde slug o desde los slugs de
 * las dos alianzas. Nunca un id/hash.
 */
export function duelShareUrl(duel: PublicDuel): string | null {
  if (typeof duel.share_url === 'string'
    && /^https:\/\/alliancehub\.app\/partidas\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(duel.share_url)) {
    return duel.share_url;
  }
  const slug = duel.slug
    || (duel.challenger_slug && duel.opponent_slug
      ? `${duel.challenger_slug}-vs-${duel.opponent_slug}` : null);
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return `${typeof window !== 'undefined' ? window.location.origin : 'https://alliancehub.app'}/partidas/${slug}`;
}

/** Slug de un duelo (de la RPC o armado con las dos alianzas). */
export function duelSlug(duel: PublicDuel): string | null {
  if (duel.slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(duel.slug)) return duel.slug;
  if (duel.challenger_slug && duel.opponent_slug) {
    return `${duel.challenger_slug}-vs-${duel.opponent_slug}`;
  }
  return null;
}
