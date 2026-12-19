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

import {
  isGraveSanction, requiredSignatures, sanctionConsequenceText,
  effectiveKillsFromDeduction,
} from './sanctions';

describe('motor único de sanciones', () => {
  it('grave exige Yoan+Sergio; leve solo Yoan', () => {
    expect(requiredSignatures({ level: 1, penalty_pct: 10 })).toEqual(['Yoan']);
    expect(requiredSignatures({ level: 4 })).toEqual(['Yoan', 'Sergio']);
    expect(isGraveSanction({ level: 2, category: 'racismo' })).toBe(true);
    expect(isGraveSanction({ level: 3, penalty_pct: 100 })).toBe(true);
  });
  it('descuento solo del evento y beneficiario sin castigo', () => {
    expect(sanctionConsequenceText({ penalty_pct: 30 })).toContain('solo de este evento');
    expect(sanctionConsequenceText({ penalty_pct: 30, is_beneficiary_adjustment: true }))
      .toContain('sin castigo');
    expect(sanctionConsequenceText({ penalty_pct: 30, status: 'revoked' })).toContain('Revocada');
  });
  it('bajas efectivas restan solo la deducción del evento', () => {
    expect(effectiveKillsFromDeduction(836, 74)).toBe(762);
    expect(effectiveKillsFromDeduction(10, 50)).toBe(0);
  });
});
