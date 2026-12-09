// allianceIdentification.ts — formulario de identificacion por alianza.
//
// Cada miembro se identifica UNA VEZ para su alianza: username, ID de juego,
// ultimos 4 de su WhatsApp, para que se apunta (casillas), cuanto tiempo
// planea estar activo y notas. Sin aprobacion: es puramente informativo
// para armar equipos, y llenarlo NO es obligatorio para ser miembro.
//
// A diferencia del formulario por partida (matchIdentification.ts), este NO
// se liga a ninguna partida: un registro por jugador y alianza, que dura en
// el tiempo. Los campos, la validacion y el guardado son los mismos que los
// de partidas (se reutilizan, no se duplican).
//
// Mapa a la base de datos (proyecto Supabase `Supremacy_proyect`):
//   alliance_identifications -> un registro por jugador y alianza.
//     Los ultimos 4 SOLO los leen staff y managers de la alianza (lider
//     y co-lideres; los oficiales basicos NO); la lectura publica pasa
//     por get_alliance_roster, que los oculta.
//   El formulario siempre esta activo (sin interruptor, decision de
//   Yoan, 9 dic 2026): la RPC ya no comprueba ninguna casilla.
//   El rendimiento pasado sale de la tabla players, ya guardada
//   (partidas, bajas, muertes). Sin historial = NULLs.

import { publicDb } from './api';

// Campos, validacion y ayudas compartidas con el formulario por partida.
export {
  IDENTIFICATION_SIGNUPS,
  IDENTIFICATION_AVAILABILITY,
  IDENTIFICATION_SIGNUP_VALUES,
  IDENTIFICATION_AVAILABILITY_VALUES,
  signupLabel,
  availabilityLabel,
  validateIdentificationForm,
  EMPTY_IDENTIFICATION_FORM,
  rosterRowToFormInput,
  hasHistory,
  kdOf,
  type IdentificationFormInput,
  type IdentificationSignup,
  type IdentificationAvailability,
  type IdentificationValidation,
} from './matchIdentification';
import type { IdentificationFormInput, RosterRow } from './matchIdentification';

/** Una fila de la lista de la alianza (lo que devuelve get_alliance_roster).
 *  Igual que RosterRow de partidas, pero con alliance_id en vez de match_id. */
export interface AllianceRosterRow extends Omit<RosterRow, 'match_id'> {
  alliance_id: string;
}

/** Enlace del formulario de una alianza (el que se acorta con /j/). */
export function allianceIdentificationFormUrl(allianceId: string): string {
  return `${window.location.origin}/alianzas/${allianceId}/identificacion`;
}

/** Lista de la alianza: la RPC oculta los ultimos 4 a quien no puede verlos. */
export async function fetchAllianceRoster(allianceId: string): Promise<AllianceRosterRow[]> {
  const { data, error } = await publicDb.rpc('get_alliance_roster', { p_alliance_id: allianceId });
  if (error) throw error;
  return (data as AllianceRosterRow[]) ?? [];
}

/** Envia (o actualiza) la identificacion del jugador para la alianza. */
export async function submitAllianceIdentification(
  allianceId: string,
  input: IdentificationFormInput,
): Promise<void> {
  const { error } = await publicDb.rpc('submit_alliance_identification', {
    p_alliance_id: allianceId,
    p_player_id: input.playerId,
    p_username: input.username,
    p_whatsapp_last4: input.whatsappLast4,
    p_signups: input.signups,
    p_available_until: input.availableUntil,
    p_notes: input.notes,
  });
  if (error) throw error;
}

/** Borra una fila basura. El RLS solo deja borrar a staff o managers de la alianza. */
export async function deleteAllianceIdentification(id: string): Promise<void> {
  const { error } = await publicDb.from('alliance_identifications').delete().eq('id', id);
  if (error) throw error;
}
