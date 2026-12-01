import { describe, expect, it } from 'vitest';
import { getSanctionSummary, isPlayerSanctioned } from './sanctions';

describe('sanciones de jugador', () => {
  it('coincide en que un veto vencido no está activo', () => {
    const player = { status: 'banned', banned_until: '2020-01-01T00:00:00Z' };
    expect(isPlayerSanctioned(player)).toBe(false);
    expect(getSanctionSummary(player).isSanctioned).toBe(false);
  });

  it('conserva los vetos permanentes', () => {
    const player = { status: 'banned', banned_until: null };
    expect(isPlayerSanctioned(player)).toBe(true);
    expect(getSanctionSummary(player).isSanctioned).toBe(true);
  });
});
