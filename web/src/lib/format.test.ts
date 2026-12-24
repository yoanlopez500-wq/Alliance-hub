import { describe, expect, it } from 'vitest';
import { matchDateLabel, STATUS_LABELS } from './format';

describe('matchDateLabel', () => {
  it('la etiqueta editable manda sobre la fecha real', () => {
    expect(matchDateLabel({
      starts_at: '2027-01-10T20:00:00Z', starts_mode: 'exact',
      starts_label: 'Viernes por la noche',
    })).toBe('Viernes por la noche');
  });
  it('próximamente y por anunciar sin fecha', () => {
    expect(matchDateLabel({ starts_mode: 'soon' })).toBe('Próximamente');
    expect(matchDateLabel({ starts_mode: 'tba' })).toBe('Fecha por anunciar');
    expect(matchDateLabel({})).toBe('Fecha por anunciar');
  });
  it('fecha exacta se formatea con hora', () => {
    const label = matchDateLabel({
      starts_at: '2027-01-10T01:00:00Z', starts_mode: 'exact',
    });
    expect(label).toContain('enero');
  });
  it('estados en español incluyen cerrada y cancelada', () => {
    expect(STATUS_LABELS.closed).toBe('CERRADA');
    expect(STATUS_LABELS.cancelled).toBe('CANCELADA');
  });
});
