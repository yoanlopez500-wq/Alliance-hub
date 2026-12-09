import { describe, expect, it, vi } from 'vitest';

// matchIdentification importa publicDb de ./api, y api.ts crea el cliente
// Supabase al importar: en tests se mockea (mismo patron que apiImport.test.ts).
vi.mock('./api', () => ({
  publicDb: {
    rpc: async () => ({ data: null, error: null }),
    from: () => ({ delete: () => ({ eq: async () => ({ error: null }) }) }),
  },
}));

import {
  validateIdentificationForm,
  rosterRowToFormInput,
  signupLabel,
  availabilityLabel,
  hasHistory,
  kdOf,
  type IdentificationFormInput,
  type RosterRow,
} from './matchIdentification';

const BASE: IdentificationFormInput = {
  username: 'Nanix500',
  playerId: 56020966,
  whatsappLast4: '1234',
  signups: ['vs'],
  availableUntil: 'esta_semana',
  notes: '',
};

describe('validateIdentificationForm', () => {
  it('acepta un formulario completo y lo normaliza', () => {
    const r = validateIdentificationForm({ ...BASE, username: '  Nanix500  ', notes: '  juego de noche ' });
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.value?.username).toBe('Nanix500');
    expect(r.value?.playerId).toBe(56020966);
    expect(r.value?.signups).toEqual(['vs']);
  });

  it('rechaza username vacio o de mas de 60 caracteres', () => {
    expect(validateIdentificationForm({ ...BASE, username: '   ' }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, username: 'x'.repeat(61) }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, username: 'x'.repeat(60) }).ok).toBe(true);
  });

  it('rechaza ID de jugador no numerico, cero o negativo', () => {
    expect(validateIdentificationForm({ ...BASE, playerId: 0 }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, playerId: -5 }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, playerId: 1.5 }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, playerId: 123 }).ok).toBe(true);
  });

  it('rechaza ultimos 4 que no sean exactamente 4 digitos', () => {
    for (const bad of ['', '123', '12345', '12a4', ' 1234 ']) {
      // ' 1234 ' se normaliza con trim y SI vale: 4 digitos tras recortar.
      const ok = bad === ' 1234 ';
      expect(validateIdentificationForm({ ...BASE, whatsappLast4: bad }).ok).toBe(ok);
    }
    expect(validateIdentificationForm({ ...BASE, whatsappLast4: '0000' }).ok).toBe(true);
  });

  it('exige al menos una casilla de para que se apunta y rechaza valores raros', () => {
    expect(validateIdentificationForm({ ...BASE, signups: [] }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, signups: ['vs', 'oro'] }).ok).toBe(true);
    expect(validateIdentificationForm({ ...BASE, signups: ['vs', 'otro'] }).ok).toBe(false);
  });

  it('exige una disponibilidad de la lista', () => {
    expect(validateIdentificationForm({ ...BASE, availableUntil: '' }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, availableUntil: 'siempre' }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, availableUntil: 'indefinido' }).ok).toBe(true);
  });

  it('rechaza notas de mas de 500 caracteres', () => {
    expect(validateIdentificationForm({ ...BASE, notes: 'x'.repeat(501) }).ok).toBe(false);
    expect(validateIdentificationForm({ ...BASE, notes: 'x'.repeat(500) }).ok).toBe(true);
  });

  it('dedupica casillas repetidas', () => {
    const r = validateIdentificationForm({ ...BASE, signups: ['vs', 'vs', 'solo'] });
    expect(r.ok).toBe(true);
    expect(r.value?.signups).toEqual(['vs', 'solo']);
  });
});

describe('etiquetas', () => {
  it('resuelve las etiquetas de casillas y disponibilidad', () => {
    expect(signupLabel('vs')).toBe('Vs de alianzas');
    expect(signupLabel('oro')).toBe('Eventos para farmear oro');
    expect(availabilityLabel('todo_el_mes')).toBe('Todo el mes');
    expect(signupLabel('raro')).toBe('raro');
  });
});

function row(over: Partial<RosterRow>): RosterRow {
  return {
    id: 'x', match_id: 'm', player_id: 1, username: 'A', whatsapp_last4: null,
    signups: ['vs'], available_until: 'indefinido', notes: '', created_at: '',
    games_played: null, total_kills: null, total_deaths: null, ...over,
  };
}

describe('rosterRowToFormInput', () => {
  it('convierte una fila en formulario editable', () => {
    const f = rosterRowToFormInput(row({
      username: 'Nanix500', player_id: 56020966, whatsapp_last4: '1234',
      signups: ['vs', 'oro'], available_until: 'esta_semana', notes: 'noche',
    }));
    expect(f).toEqual({
      username: 'Nanix500', playerId: 56020966, whatsappLast4: '1234',
      signups: ['vs', 'oro'], availableUntil: 'esta_semana', notes: 'noche',
    });
  });

  it('sin ultimos 4 deja el campo vacio (la validacion lo pide al guardar)', () => {
    expect(rosterRowToFormInput(row({})).whatsappLast4).toBe('');
  });
});

describe('rendimiento pasado', () => {
  it('sin historial cuando no hay partidas guardadas', () => {
    expect(hasHistory(row({}))).toBe(false);
    expect(hasHistory(row({ games_played: 0 }))).toBe(false);
    expect(kdOf(row({}))).toBe(null);
  });

  it('calcula el KD desde los datos guardados', () => {
    expect(hasHistory(row({ games_played: 3, total_kills: 10, total_deaths: 5 }))).toBe(true);
    expect(kdOf(row({ games_played: 3, total_kills: 10, total_deaths: 5 }))).toBe(2);
    expect(kdOf(row({ games_played: 1, total_kills: 7, total_deaths: 0 }))).toBe(7);
  });
});
