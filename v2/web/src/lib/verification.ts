/**
 * lib/verification.ts — verificacion/certificacion de lideres y alianzas
 * (auto-registro de lideres, 30 nov 2026).
 *
 * Reglas de Yoan: crear es libre; parecerse a una alianza verificada se
 * avisa; duplicar a una verificada se impide; los permisos sensibles solo
 * los da el admin al certificar. Este modulo es la parte compartida entre
 * la pagina de registro directo, los badges y las colas del staff.
 *
 * OJO: todo lo de aqui es presentacion/deteccion en cliente. El bloqueo
 * real vive en RLS y en las Edge Functions (service_role); nunca confies
 * solo en esconder un boton.
 */

export type VerificationStatus = 'verified' | 'unverified' | 'rejected';

export type SimilarLevel = 'exact' | 'similar' | 'weak';

export interface SimilarHit {
  allianceId: string;
  name: string;
  tag: string | null;
  verificationStatus: VerificationStatus | string | null;
  level: SimilarLevel;
  reason: string;
}

/** Minisculas, sin tildes, sin emojis/puntuacion, espacios colapsados. */
export function normalizeAllianceName(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Slug de URL/busqueda a partir del nombre. */
export function slugifyAllianceName(name: string): string {
  return normalizeAllianceName(name).replace(/ /g, '-');
}

/** Coeficiente de Dice sobre bigramas (0..1), sin dependencias. */
export function nameSimilarity(a: string, b: string): number {
  const na = normalizeAllianceName(a);
  const nb = normalizeAllianceName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const bigrams = (s: string) => {
    const out = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const ba = bigrams(na);
  const bb = bigrams(nb);
  if (ba.size === 0 || bb.size === 0) return 0;
  let inter = 0;
  ba.forEach((g) => { if (bb.has(g)) inter += 1; });
  return (2 * inter) / (ba.size + bb.size);
}

export const SIMILAR_THRESHOLD = 0.85;
export const WEAK_THRESHOLD = 0.7;

/**
 * Compara un nombre/tag candidato con las alianzas existentes y devuelve
 * los parecidos, del mas grave al mas leve. No bloquea nada por si mismo:
 * el unico bloqueo duro (duplicado exacto de verificada) lo decide la
 * Edge Function complete-leader-self-signup.
 */
export function findSimilarAlliances(
  name: string,
  tag: string,
  alliances: { id: string; name: string; tag: string | null; slug?: string | null; verification_status?: string | null }[],
  excludeId?: string | null,
): SimilarHit[] {
  const normName = normalizeAllianceName(name);
  const slug = slugifyAllianceName(name);
  const normTag = (tag || '').trim().toUpperCase();
  if (!normName && !normTag) return [];
  const hits: SimilarHit[] = [];
  for (const a of alliances) {
    if (excludeId && a.id === excludeId) continue;
    const aNorm = normalizeAllianceName(a.name);
    const aSlug = (a.slug || slugifyAllianceName(a.name)).toLowerCase();
    const aTag = (a.tag || '').trim().toUpperCase();
    const vs = (a.verification_status ?? 'unverified') as VerificationStatus;
    if (normName && (aNorm === normName || aSlug === slug)) {
      hits.push({ allianceId: a.id, name: a.name, tag: a.tag, verificationStatus: vs, level: 'exact', reason: 'Mismo nombre' });
      continue;
    }
    if (normTag && aTag && aTag === normTag) {
      hits.push({ allianceId: a.id, name: a.name, tag: a.tag, verificationStatus: vs, level: 'exact', reason: 'Mismo tag' });
      continue;
    }
    if (normName && aNorm) {
      const sim = nameSimilarity(normName, aNorm);
      const contains = aNorm.includes(normName) || normName.includes(aNorm);
      if (sim >= SIMILAR_THRESHOLD || contains) {
        hits.push({ allianceId: a.id, name: a.name, tag: a.tag, verificationStatus: vs, level: 'similar', reason: 'Nombre muy parecido' });
      } else if (sim >= WEAK_THRESHOLD) {
        hits.push({ allianceId: a.id, name: a.name, tag: a.tag, verificationStatus: vs, level: 'weak', reason: 'Nombre parecido' });
      }
    }
  }
  const order: Record<SimilarLevel, number> = { exact: 0, similar: 1, weak: 2 };
  return hits.sort((x, y) => order[x.level] - order[y.level]);
}

/** ¿Este admin es lider de alianza con permisos sensibles certificados? */
export function isVerifiedLeader(admin: { role?: string | null; verification_status?: string | null } | null | undefined): boolean {
  return !!admin && admin.role === 'alliance_leader' && admin.verification_status === 'verified';
}

/** Staff (superadmin/event_admin/moderator) nunca se bloquea por verificacion. */
export function isStaffAdmin(admin: { role?: string | null } | null | undefined): boolean {
  return !!admin && (admin.role === 'superadmin' || admin.role === 'event_admin' || admin.role === 'moderator');
}

/**
 * ¿Esta cuenta de lider tiene lo sensible bloqueado?
 * Solo aplica a alliance_leader; staff y oficiales no pasan por aqui.
 */
export function isLeaderBlocked(admin: { role?: string | null; verification_status?: string | null } | null | undefined): boolean {
  return !!admin && admin.role === 'alliance_leader' && admin.verification_status !== 'verified';
}

export const VERIFICATION_BLOCKED_MSG =
  'Tu cuenta de líder aún no está certificada. Puedes usar casi todo, pero los permisos sensibles (expulsar, editar/importar resultados certificados, strikes, reglas, anuncios oficiales, generar códigos, transferir el liderazgo o cambiar nombre/tag de la alianza) están bloqueados hasta que el admin te certifique.';

export const BLOCKED_ACTIONS_TEXT =
  'Hasta la certificación quedan bloqueados: expulsar miembros, transferir el liderazgo, editar o importar resultados certificados, aplicar strikes, cambiar reglas, publicar anuncios oficiales, generar códigos de invitación y borrar la alianza o cambiar su tag/nombre.';

/** Texto del aviso en vivo de la pagina de registro directo. */
export function similarWarningText(hit: SimilarHit): string {
  const verified = hit.verificationStatus === 'verified' ? ' (verificada)' : '';
  if (hit.level === 'exact') {
    return hit.verificationStatus === 'verified'
      ? `Ya existe una alianza verificada con ese nombre/tag: ${hit.name}${verified}. No puedes crear un duplicado exacto. Si eres su líder, reclama la alianza o contacta a un admin.`
      : `Ya existe una alianza con ese nombre/tag: ${hit.name}. Se creará como duplicado y quedará marcada para revisión del admin.`;
  }
  return `Nombre ${hit.level === 'similar' ? 'muy parecido' : 'parecido'} a: ${hit.name}${verified}. Revisa que sea la alianza que buscas.`;
}
