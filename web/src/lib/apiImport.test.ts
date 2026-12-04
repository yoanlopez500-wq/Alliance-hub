import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({
  SUPABASE_URL: 'https://ejemplo.test',
  publicDb: { auth: { getSession: async () => ({ data: { session: null } }) } },
  getSessionToken: () => null,
  getStoredPlayerId: () => null,
}));
vi.mock('xlsx', () => ({
  read: () => ({ SheetNames: ['Hoja'], Sheets: { Hoja: {} } }),
  utils: { sheet_to_json: () => [['UID', 'Infantería', 'Total'], [123, '4/2', '4/2']] },
}));
import { fetchKdRows } from './apiImport';

afterEach(() => vi.unstubAllGlobals());

describe('importación externa', () => {
  it('no vuelve a sumar la columna total', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }));
    const rows = await fetchKdRows('123');
    expect(rows[0]).toMatchObject({ player_id: 123, kills: 4, deaths: 2 });
  });
});
