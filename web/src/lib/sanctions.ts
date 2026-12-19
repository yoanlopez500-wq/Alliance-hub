/**
 * sanctions.ts — Puente de sanciones/strikes del v1 (puerto TS de base.js + modules/sanctions.js).
 * Misma logica: kills efectivas con penalizacion por strikes, nullificacion,
 * resumen de bans/suspensiones y consentimiento de reglas (localStorage + djb2).
 */

export interface StrikeTypeInfo {
  id: string; name: string; legend: string | null; severity: string | null;
  nullifies_kills: boolean | null; is_ban: boolean | null; ban_duration_hours: number | null;
}

export interface StrikeRow {
  player_id: number;
  strike_type_id: string | null;
  status?: string;
  is_active?: boolean;
  expires_at?: string | null;
  legend?: string | null;
  strike_types?: StrikeTypeInfo | null;
}

export interface StrikeFormula {
  penalty_pct: number;
  nullifies_kills: boolean;
  is_ban: boolean;
  ban_duration_hours: number | null;
  rule_section_id: string | null;
}

export function parseStrikeFormulaLegend(legend: string | null | undefined): StrikeFormula {
  if (!legend) return { penalty_pct: 0, nullifies_kills: false, is_ban: false, ban_duration_hours: null, rule_section_id: null };
  try {
    const parsed = JSON.parse(legend);
    return {
      penalty_pct: parseFloat(parsed.penalty_pct) || 0,
      nullifies_kills: !!parsed.nullifies_kills,
      is_ban: !!parsed.is_ban,
      ban_duration_hours: parsed.ban_duration_hours || null,
      rule_section_id: parsed.rule_section_id || null,
    };
  } catch {
    const penaltyMatch = legend.match(/(\d+)%/);
    return {
      penalty_pct: penaltyMatch ? parseInt(penaltyMatch[1]) : 0,
      nullifies_kills: /nullif/i.test(legend),
      is_ban: /ban/i.test(legend),
      ban_duration_hours: null,
      rule_section_id: null,
    };
  }
}

export function computeEffectiveKills(totalKills: number, strikes: StrikeRow[] | null | undefined, nullifiedKills: number) {
  totalKills = totalKills || 0;
  nullifiedKills = nullifiedKills || 0;
  const killsWN = Math.max(0, totalKills - nullifiedKills);
  if (!strikes || strikes.length === 0) return { effKills: killsWN, penaltyPct: 0, nullified: nullifiedKills };

  let maxPenalty = 0;
  let hasNullifier = false;
  strikes.forEach((s) => {
    const formula = parseStrikeFormulaLegend(s.legend ?? s.strike_types?.legend);
    if (formula.nullifies_kills) hasNullifier = true;
    if (formula.penalty_pct > maxPenalty) maxPenalty = formula.penalty_pct;
  });

  if (hasNullifier) return { effKills: 0, penaltyPct: 100, nullified: nullifiedKills };
  return { effKills: Math.round(killsWN * (1 - maxPenalty / 100)), penaltyPct: maxPenalty, nullified: nullifiedKills };
}

// ---- Jugador: ban/suspension (players.status) ----

export interface PlayerSanctionState {
  status?: string | null;
  banned_until?: string | null;
  suspended_until?: string | null;
  suspension_reason?: string | null;
}

function parseDate(value: unknown): Date | null {
  if (!value) return null;
  const d = new Date(String(value));
  return isNaN(d.getTime()) ? null : d;
}

export function isPlayerSanctioned(player: PlayerSanctionState | null | undefined): boolean {
  if (!player) return false;
  const now = new Date();
  if (player.status === 'banned') {
    if (!player.banned_until) return true;
    const until = parseDate(player.banned_until);
    return until ? until > now : true;
  }
  if (player.status === 'suspended') {
    if (!player.suspended_until) return true;
    const until = parseDate(player.suspended_until);
    return until ? until > now : true;
  }
  return false;
}

export function getRemainingText(untilIso: string | null | undefined): string {
  if (!untilIso) return 'permanente';
  const d = parseDate(untilIso);
  if (!d) return 'desconocido';
  const diff = d.getTime() - Date.now();
  if (diff <= 0) return 'expirado';
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const minutes = Math.floor((diff % 3600000) / 60000);
  if (days > 0) return `${days} dia(s) y ${hours} hora(s)`;
  if (hours > 0) return `${hours} hora(s) y ${minutes} minuto(s)`;
  return `${minutes} minuto(s)`;
}

export interface SanctionSummary {
  isSanctioned: boolean;
  type: 'banned' | 'suspended' | null;
  remainingText: string;
  reason: string;
}

export function getSanctionSummary(player: PlayerSanctionState | null | undefined): SanctionSummary {
  if (!player) return { isSanctioned: false, type: null, remainingText: '', reason: '' };
  if (player.status === 'banned') {
    const until = parseDate(player.banned_until);
    if (until && until <= new Date()) return { isSanctioned: false, type: null, remainingText: '', reason: '' };
    return {
      isSanctioned: true, type: 'banned',
      remainingText: getRemainingText(player.banned_until),
      reason: player.suspension_reason || 'Cuenta baneada',
    };
  }
  if (player.status === 'suspended') {
    if (!player.suspended_until) {
      return { isSanctioned: true, type: 'suspended', remainingText: 'permanente', reason: player.suspension_reason || 'Cuenta suspendida' };
    }
    const until = parseDate(player.suspended_until);
    if (!until || until > new Date()) {
      return {
        isSanctioned: true, type: 'suspended',
        remainingText: until ? getRemainingText(player.suspended_until) : 'permanente',
        reason: player.suspension_reason || 'Cuenta suspendida',
      };
    }
  }
  return { isSanctioned: false, type: null, remainingText: '', reason: '' };
}

// ---- Consentimiento de reglas (mismo formato que rule-gate.js) ----

const STORAGE_KEY_PREFIX = 'ah_rule_consent_';
const CONSENT_SALT = 'AH_RULES_2026';

function consentKey(playerId: number | string, matchId: string) {
  return `${STORAGE_KEY_PREFIX}${playerId}_${matchId}`;
}

export function consentHash(playerId: number | string, matchId: string, rulesDoc = ''): string {
  // rulesDoc: contenido del documento de reglas aceptado. Si el staff cambia las
  // reglas de la partida, el hash cambia y el consentimiento previo queda invalidado.
  const str = `${CONSENT_SALT}|${playerId}|${matchId}|${rulesDoc}`;
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return (hash >>> 0).toString(36);
}

export function hasRuleConsent(playerId: number | string, matchId: string, rulesDoc = ''): boolean {
  try {
    return localStorage.getItem(consentKey(playerId, matchId)) === `accepted:${consentHash(playerId, matchId, rulesDoc)}`;
  } catch { return false; }
}

export function setRuleConsent(playerId: number | string, matchId: string, rulesDoc = '') {
  try {
    localStorage.setItem(consentKey(playerId, matchId), `accepted:${consentHash(playerId, matchId, rulesDoc)}`);
  } catch { /* noop */ }
}

// ---- Join cliente strikes -> strike_types (la BD no tiene FK, PGRST200) ----

let strikeTypesCache: Map<number, any> | null = null;

/** Devuelve la lista de strikes con su tipo adjunto como `strike_types`. */
export async function attachStrikeTypes<T extends { strike_type_id?: number | null }>(
  rows: T[],
  fetchTypes: () => PromiseLike<any[]>
): Promise<(T & { strike_types?: any })[]> {
  if (!strikeTypesCache) {
    strikeTypesCache = new Map();
    try {
      (await fetchTypes()).forEach((t: any) => strikeTypesCache!.set(t.id, t));
    } catch { /* sin tipos, formulas vacias */ }
  }
  return rows.map((r) => ({ ...r, strike_types: r.strike_type_id ? strikeTypesCache!.get(r.strike_type_id) : undefined }));
}

// ---- Motor único de sanciones + expediente (19 dic 2026) ----
// Decisiones Yoan: descuento SOLO del evento; suspensiones 7/30/90,
// permanente solo grave reincidente; apelar no pausa puntos, sí la
// suspensión si apela en 48 h salvo racismo/multicuenta; firmas Yoan
// (leves) y Yoan+Sergio (graves). La BD manda; esto es solo presentación.

export const SANCTION_LEVELS = [
  { level: 0, label: 'Aviso / ventaja anulada', hint: 'Registro sin castigo o ventaja retirada al beneficiario inocente' },
  { level: 1, label: 'Descuento del evento −10%', hint: '−10% de bajas solo de ese evento' },
  { level: 2, label: 'Descuento fuerte −30%', hint: '−30% del evento y/o bajas contra el beneficiado anuladas' },
  { level: 3, label: 'Resultado anulado', hint: '0 bajas en el evento; el dúo/equipo pierde lo ganado con la falta' },
  { level: 4, label: 'Suspensión 7/30/90 días', hint: 'No puede inscribirse por ID durante la suspensión' },
  { level: 5, label: 'Ban permanente AllianceHub', hint: 'Solo grave reincidente; ID bloqueado' },
] as const;

export const SANCTION_CATEGORIES = [
  { id: 'colusion', label: 'Colusión' },
  { id: 'multicuenta', label: 'Multicuenta' },
  { id: 'racismo', label: 'Racismo / odio' },
  { id: 'potenciacion', label: 'Potenciación / ventaja indebida' },
  { id: 'insulto', label: 'Insultos / conducta' },
  { id: 'suplantacion', label: 'Suplantación' },
  { id: 'evasion', label: 'Evadir sanción' },
  { id: 'regla_evento', label: 'Regla del evento' },
  { id: 'otro', label: 'Otro' },
] as const;

export function categoryLabel(id: string | null | undefined): string {
  return SANCTION_CATEGORIES.find((c) => c.id === id)?.label ?? (id || 'Otro');
}

export const CASE_STATUS: Record<string, { label: string; color: string }> = {
  received: { label: 'Recibido', color: '#9fa8da' },
  admission: { label: 'En revisión de admisión (48 h)', color: '#4fc3f7' },
  archived: { label: 'Archivado sin sanción', color: '#9fa8da' },
  open_defense: { label: 'Abierto a defensa y pruebas (72 h)', color: '#ffd54f' },
  deliberation: { label: 'En deliberación', color: '#ce93d8' },
  resolved: { label: 'Resuelto · apelación 7 días', color: '#ff8f00' },
  appeal: { label: 'En apelación', color: '#ce93d8' },
  firm: { label: 'Firme', color: '#ef5350' },
  revoked: { label: 'Revocado', color: '#81c784' },
  expired: { label: 'Vencido', color: '#9fa8da' },
};

export const CASE_TIMELINE = [
  'received', 'admission', 'open_defense', 'deliberation', 'resolved', 'appeal', 'firm',
] as const;

export function isGraveSanction(s: {
  level?: number | null; penalty_pct?: number | null;
  permanent?: boolean | null; category?: string | null;
}): boolean {
  return (s.level ?? 0) >= 4 || !!s.permanent || (s.penalty_pct ?? 0) >= 50
    || ['racismo', 'multicuenta'].includes((s.category || '').toLowerCase());
}

/** Firmas exigidas: Yoan siempre (global/evento); +Sergio si es grave. */
export function requiredSignatures(s: Parameters<typeof isGraveSanction>[0]): string[] {
  return isGraveSanction(s) ? ['Yoan', 'Sergio'] : ['Yoan'];
}

export function sanctionConsequenceText(s: {
  level?: number | null; penalty_pct?: number | null; kills_nullified?: number | null;
  suspension_days?: number | null; permanent?: boolean | null;
  is_beneficiary_adjustment?: boolean | null; status?: string | null;
}): string {
  if (s.status === 'revoked') return 'Revocada: sin efecto en ranking ni participación';
  const parts: string[] = [];
  if (s.is_beneficiary_adjustment) parts.push('Ventaja anulada sin castigo');
  if ((s.penalty_pct ?? 0) > 0) parts.push(`−${s.penalty_pct}% de bajas solo de este evento`);
  if ((s.kills_nullified ?? 0) > 0) parts.push(`${s.kills_nullified} bajas anuladas`);
  if (s.permanent) parts.push('Suspensión permanente de AllianceHub');
  else if (s.suspension_days) parts.push(`Suspensión de ${s.suspension_days} días`);
  if (parts.length === 0) parts.push('Aviso registrado');
  return parts.join(' · ');
}

/** Bajas efectivas ya ajustadas por evento en servidor (vista de ranking). */
export function effectiveKillsFromDeduction(
  totalKills: number, deductedKills: number | null | undefined,
): number {
  return Math.max(0, (totalKills || 0) - (deductedKills || 0));
}
