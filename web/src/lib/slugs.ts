// slugs.ts — enlaces con nombre, sin hashes visibles.
//
// Pedido de Yoan (11 dic 2026): nada de hashes feos en lo que se
// comparte; cada enlace lleva el nombre de la alianza/evento/cosa.
//   /partidas/<slug-de-la-partida>   (antes /partidas/<uuid>)
//   /alianzas/<slug-de-la-alianza>   (antes /alianzas/<uuid>)
//   /jugador/<slug-del-username>     (antes /jugador/<id>)
//   /j/<slug-de-la-partida>          (antes /j/<código de 6>)
// Los enlaces viejos siguen resolviendo: cada página acepta slug
// O id y redirige (replace) a la forma con nombre.
//
// El slug canónico vive en la BD (matches.slug, players.slug,
// alliances.slug, external_games.slug; migración
// 20261211_enlaces_con_nombre). slugify() de aquí solo sirve para
// proponer el nombre del enlace /j/ y como respaldo visual: si la
// BD no trae slug se usa el id (que redirige al slug al abrir),
// nunca un slug inventado que pudiera apuntar a otra cosa.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): boolean {
  return !!value && UUID_RE.test(value.trim());
}

export function isNumericId(value: string | null | undefined): boolean {
  return !!value && /^[0-9]+$/.test(value.trim());
}

/** Nombre -> slug (acentos fuera, guiones), igual que ah_slugify en BD. */
export function slugify(name: string | null | undefined, fallback = ''): string {
  const slug = (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || fallback;
}

export interface Sluggable {
  id?: string | number | null;
  slug?: string | null;
  name?: string | null;
  title?: string | null;
  current_username?: string | null;
  username?: string | null;
}

/** Segmento de URL: slug de BD si existe; si no, el id (redirige al abrir). */
export function slugSegment(item: Sluggable): string {
  if (item.slug) return item.slug;
  return String(item.id ?? slugify(item.name ?? item.title ?? item.current_username ?? item.username, 'sin-nombre'));
}

export function matchPath(match: Sluggable): string {
  return `/partidas/${slugSegment(match)}`;
}

export function matchIdentificationPath(match: Sluggable): string {
  return `${matchPath(match)}/identificacion`;
}

export function alliancePath(alliance: Sluggable): string {
  return `/alianzas/${slugSegment(alliance)}`;
}

export function playerPath(player: Sluggable): string {
  return `/jugador/${slugSegment(player)}`;
}

/** URL absoluta para compartir (copiar/pegar en WhatsApp). */
export function absoluteUrl(path: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://alliancehub.app';
  return `${origin}${path}`;
}

/**
 * Nombre deseado para el enlace /j/ de una partida: su slug.
 * Formulario de identificación: <slug>-identificacion.
 */
export function matchShortLinkName(match: Sluggable, kind: 'match' | 'identification'): string {
  const base = match.slug || slugify(match.name, 'partida');
  return kind === 'identification' ? `${base}-identificacion` : base;
}
