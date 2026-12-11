// matchIdentification.ts — formulario de identificacion por partida.
//
// Cada jugador se identifica solo para una partida: username, ID de juego,
// ultimos 4 de su WhatsApp, para que se apunta (casillas), cuanto tiempo
// planea estar activo y notas. Sin aprobacion: es puramente informativo
// para elegir el equipo, y llenarlo NO es obligatorio para ser titular.
//
// La MISMA validacion se aplica en el navegador (aqui) y en el servidor
// (RPC submit_match_identification): el navegador nunca es de fiar.
//
// Mapa a la base de datos (proyecto Supabase `Supremacy_proyect`):
//   matches.identification_form_enabled -> interruptor por partida.
//   match_identifications -> un registro por jugador y partida.
//     Los ultimos 4 SOLO los leen staff y managers de la partida (RLS);
//     la lectura publica pasa por get_match_roster, que los oculta.
//   El rendimiento pasado sale de la tabla players, ya guardada
//   (partidas, bajas, muertes). Sin historial = NULLs.

import { publicDb } from './api';
import { matchIdentificationPath, type Sluggable } from './slugs';

/** Para que se apunta el jugador (casillas del formulario). */
export const IDENTIFICATION_SIGNUPS = [
  { value: 'vs', label: 'Vs de alianzas' },
  { value: 'entrenamiento', label: 'Partidas internas de entrenamiento' },
  { value: 'oro', label: 'Eventos para farmear oro' },
  { value: 'solo', label: 'Jugar solo' },
] as const;

export type IdentificationSignup = (typeof IDENTIFICATION_SIGNUPS)[number]['value'];

export const IDENTIFICATION_SIGNUP_VALUES: readonly string[] =
  IDENTIFICATION_SIGNUPS.map((o) => o.value);

/** Cuanto tiempo planea estar activo (una opcion, no texto libre: asi se puede ordenar y comparar). */
export const IDENTIFICATION_AVAILABILITY = [
  { value: 'solo_este_duelo', label: 'Solo este duelo' },
  { value: 'esta_semana', label: 'Esta semana' },
  { value: 'todo_el_mes', label: 'Todo el mes' },
  { value: 'indefinido', label: 'Indefinido' },
] as const;

export type IdentificationAvailability = (typeof IDENTIFICATION_AVAILABILITY)[number]['value'];

export const IDENTIFICATION_AVAILABILITY_VALUES: readonly string[] =
  IDENTIFICATION_AVAILABILITY.map((o) => o.value);

export function signupLabel(value: string): string {
  return IDENTIFICATION_SIGNUPS.find((o) => o.value === value)?.label ?? value;
}

export function availabilityLabel(value: string): string {
  return IDENTIFICATION_AVAILABILITY.find((o) => o.value === value)?.label ?? value;
}

/** Lo que el jugador escribe en el formulario. */
export interface IdentificationFormInput {
  username: string;
  playerId: number;
  whatsappLast4: string;
  signups: string[];
  availableUntil: string;
  notes: string;
}

/** Lo que devuelve la validacion: los datos normalizados o la lista de errores. */
export interface IdentificationValidation {
  ok: boolean;
  errors: string[];
  value: IdentificationFormInput | null;
}

export const EMPTY_IDENTIFICATION_FORM: IdentificationFormInput = {
  username: '',
  playerId: 0,
  whatsappLast4: '',
  signups: [],
  availableUntil: 'indefinido',
  notes: '',
};

/** Convierte una fila de la lista en el formulario para editarla (el lider).
 *  Acepta filas de partida y de alianza: solo usa los campos del formulario. */
export function rosterRowToFormInput(row: Pick<RosterRow, 'username' | 'player_id' | 'whatsapp_last4' | 'signups' | 'available_until' | 'notes'>): IdentificationFormInput {
  return {
    username: row.username,
    playerId: row.player_id,
    whatsappLast4: row.whatsapp_last4 ?? '',
    signups: [...(row.signups ?? [])],
    availableUntil: row.available_until,
    notes: row.notes ?? '',
  };
}

/** Valida (y normaliza) lo que el jugador escribe. Misma reglas que la RPC. */
export function validateIdentificationForm(input: IdentificationFormInput): IdentificationValidation {
  const errors: string[] = [];
  const username = (input.username ?? '').trim();
  if (username.length < 1 || username.length > 60) {
    errors.push('El nombre de usuario debe tener entre 1 y 60 caracteres.');
  }
  const playerId = Number(input.playerId);
  if (!Number.isInteger(playerId) || playerId <= 0) {
    errors.push('El ID de jugador debe ser un número entero positivo.');
  }
  const whatsappLast4 = (input.whatsappLast4 ?? '').trim();
  if (!/^[0-9]{4}$/.test(whatsappLast4)) {
    errors.push('Los últimos 4 de WhatsApp deben ser exactamente 4 dígitos.');
  }
  const signups = Array.isArray(input.signups) ? input.signups : [];
  if (signups.length < 1) {
    errors.push('Marca al menos una opción de para qué te apuntas.');
  } else if (signups.some((s) => !IDENTIFICATION_SIGNUP_VALUES.includes(s))) {
    errors.push('Hay una opción marcada que no es válida.');
  }
  if (!IDENTIFICATION_AVAILABILITY_VALUES.includes(input.availableUntil)) {
    errors.push('Elige cuánto tiempo planeas estar activo.');
  }
  const notes = input.notes ?? '';
  if (notes.length > 500) {
    errors.push('Las notas no pueden pasar de 500 caracteres.');
  }
  if (errors.length) return { ok: false, errors, value: null };
  return {
    ok: true,
    errors: [],
    value: {
      username,
      playerId,
      whatsappLast4,
      signups: [...new Set(signups)],
      availableUntil: input.availableUntil,
      notes,
    },
  };
}

/** Una fila de la lista de la partida (lo que devuelve get_match_roster). */
export interface RosterRow {
  id: string;
  match_id: string;
  player_id: number;
  username: string;
  /** Solo viene con valor para staff y managers de la partida; NULL para el resto. */
  whatsapp_last4: string | null;
  signups: string[];
  available_until: string;
  notes: string;
  created_at: string;
  /** Rendimiento pasado desde players. NULL = sin historial. */
  games_played: number | null;
  total_kills: number | null;
  total_deaths: number | null;
}

/** true cuando el jugador tiene historial guardado en AllianceHub.
 *  Acepta filas de partida y de alianza. */
export function hasHistory(row: Pick<RosterRow, 'games_played'>): boolean {
  return (row.games_played ?? 0) > 0;
}

/** KD a partir de bajas y muertes guardadas. null cuando no hay datos.
 *  Acepta filas de partida y de alianza. */
export function kdOf(row: Pick<RosterRow, 'games_played' | 'total_kills' | 'total_deaths'>): number | null {
  if (!hasHistory(row)) return null;
  const deaths = row.total_deaths ?? 0;
  if (deaths <= 0) return row.total_kills ?? 0;
  return (row.total_kills ?? 0) / deaths;
}

/** Enlace del formulario de una partida, con nombre: /partidas/<slug>/identificacion. */
export function identificationFormUrl(match: string | Sluggable): string {
  const path = typeof match === 'string'
    ? `/partidas/${match}/identificacion`
    : matchIdentificationPath(match);
  return `${typeof window !== 'undefined' ? window.location.origin : 'https://alliancehub.app'}${path}`;
}

/** Lista de la partida: la RPC oculta los ultimos 4 a quien no puede verlos. */
export async function fetchMatchRoster(matchId: string): Promise<RosterRow[]> {
  const { data, error } = await publicDb.rpc('get_match_roster', { p_match_id: matchId });
  if (error) throw error;
  return (data as RosterRow[]) ?? [];
}

/** Envia (o actualiza) la identificacion del jugador para la partida. */
export async function submitMatchIdentification(
  matchId: string,
  input: IdentificationFormInput,
): Promise<void> {
  const { error } = await publicDb.rpc('submit_match_identification', {
    p_match_id: matchId,
    p_player_id: input.playerId,
    p_username: input.username,
    p_whatsapp_last4: input.whatsappLast4,
    p_signups: input.signups,
    p_available_until: input.availableUntil,
    p_notes: input.notes,
  });
  if (error) throw error;
}

/** Borra una fila basura. El RLS solo deja borrar a staff o managers de la partida. */
export async function deleteMatchIdentification(id: string): Promise<void> {
  const { error } = await publicDb.from('match_identifications').delete().eq('id', id);
  if (error) throw error;
}
