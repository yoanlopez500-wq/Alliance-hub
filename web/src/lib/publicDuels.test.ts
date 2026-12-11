import { describe, expect, it, vi } from 'vitest';

// publicDuels importa publicDb de ./api, que crea el cliente Supabase al
// cargar: en tests no hay VITE_SUPABASE_URL, se mockea.
vi.mock('./api', () => ({ publicDb: { rpc: vi.fn() } }));
import { safePublicDuels, PUBLIC_DUEL_STATUS_LABEL } from './publicDuels';

const base = {
  id: 'd1', challenger_name: 'Águila', challenger_slug: 'aguila',
  opponent_name: 'Mort', opponent_slug: 'mort', format: '5v5',
  proposed_date: null, status: 'pending', winner_name: null,
  winner_slug: null, score_challenger: null, score_opponent: null,
  result_confirmed: false, result_disputed: false,
  created_at: '2026-12-11T00:00:00Z',
};

describe('safePublicDuels', () => {
  it('acepta duelos públicos pendientes/aceptados/jugados', () => {
    expect(safePublicDuels([base])).toEqual([base]);
    expect(safePublicDuels([{ ...base, status: 'played' }])).toHaveLength(1);
  });
  it('descarta rechazados/cancelados y formas inválidas', () => {
    expect(safePublicDuels([{ ...base, status: 'rejected' }])).toEqual([]);
    expect(safePublicDuels([{ ...base, status: 'cancelled' }])).toEqual([]);
    expect(safePublicDuels([{ ...base, challenger_name: 42 }])).toEqual([]);
    expect(safePublicDuels(null)).toEqual([]);
    expect(safePublicDuels('x')).toEqual([]);
  });
});

describe('PUBLIC_DUEL_STATUS_LABEL', () => {
  it('etiqueta los tres estados públicos', () => {
    expect(Object.keys(PUBLIC_DUEL_STATUS_LABEL).sort())
      .toEqual(['accepted', 'pending', 'played']);
  });
});
