import { beforeEach, describe, expect, it, vi } from 'vitest';

// allianceIdentification importa publicDb de ./api, y api.ts crea el cliente
// Supabase al importar: en tests se mockea (mismo patron que apiImport.test.ts).
const rpcMock = vi.hoisted(() => vi.fn(async () => ({ data: [], error: null })));
const eqMock = vi.hoisted(() => vi.fn(async () => ({ error: null })));
const fromMock = vi.hoisted(() => vi.fn(() => ({ delete: () => ({ eq: eqMock }) })));

vi.mock('./api', () => ({
  publicDb: { rpc: rpcMock, from: fromMock },
}));

import {
  fetchAllianceRoster,
  submitAllianceIdentification,
  deleteAllianceIdentification,
} from './allianceIdentification';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('RPC de la alianza', () => {
  it('la lista llama a get_alliance_roster', async () => {
    const rows = await fetchAllianceRoster('al-1');
    expect(rpcMock).toHaveBeenCalledWith('get_alliance_roster', { p_alliance_id: 'al-1' });
    expect(rows).toEqual([]);
  });

  it('el envio llama a submit_alliance_identification con los campos mapeados', async () => {
    await submitAllianceIdentification('al-1', {
      username: 'Nanix500', playerId: 56020966, whatsappLast4: '1234',
      signups: ['vs'], availableUntil: 'esta_semana', notes: '',
    });
    expect(rpcMock).toHaveBeenCalledWith('submit_alliance_identification', {
      p_alliance_id: 'al-1', p_player_id: 56020966, p_username: 'Nanix500',
      p_whatsapp_last4: '1234', p_signups: ['vs'], p_available_until: 'esta_semana', p_notes: '',
    });
  });

  it('el borrado va contra alliance_identifications', async () => {
    await deleteAllianceIdentification('row-1');
    expect(fromMock).toHaveBeenCalledWith('alliance_identifications');
    expect(eqMock).toHaveBeenCalledWith('id', 'row-1');
  });
});
