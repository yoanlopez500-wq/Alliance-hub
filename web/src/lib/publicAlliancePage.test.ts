import { describe, expect, it, vi } from 'vitest';

// publicAlliancePage importa publicDb de ./api, que crea el cliente
// Supabase al cargar: en tests no hay VITE_SUPABASE_URL, se mockea.
vi.mock('./api', () => ({ publicDb: { rpc: vi.fn() } }));
import { isValidSlug, safePageLinks } from './publicAlliancePage';

describe('isValidSlug', () => {
  it('acepta minúsculas, números y guiones', () => {
    expect(isValidSlug('los-guerreros-aguila')).toBe(true);
    expect(isValidSlug('aguila2')).toBe(true);
  });
  it('rechaza mayúsculas, espacios, guiones extremos y longitudes fuera de rango', () => {
    expect(isValidSlug('Los-Guerreros')).toBe(false);
    expect(isValidSlug('los guerreros')).toBe(false);
    expect(isValidSlug('-aguila')).toBe(false);
    expect(isValidSlug('aguila-')).toBe(false);
    expect(isValidSlug('ab')).toBe(false);
    expect(isValidSlug('a'.repeat(41))).toBe(false);
  });
});

describe('safePageLinks', () => {
  it('deja solo enlaces https con etiqueta, máximo 8', () => {
    const links = [
      { label: 'Discord', url: 'https://discord.gg/ejemplo' },
      { label: 'Malo', url: 'http://ejemplo.com' },
      { label: 'Peor', url: 'javascript:alert(1)' },
      { label: 42, url: 'https://ejemplo.com' },
      'no-es-objeto',
    ];
    expect(safePageLinks(links)).toEqual([
      { label: 'Discord', url: 'https://discord.gg/ejemplo' },
    ]);
    expect(safePageLinks(null)).toEqual([]);
    expect(safePageLinks('x')).toEqual([]);
  });
});
