import { describe, expect, it } from 'vitest';
import { parseIntCell, parseNumberCell } from './text';
import { buildRows, importableRows } from './validate';
import { parseCsvText } from './parse';
import { buildColumns } from './analyze';

describe('importación de resultados', () => {
  it('rechaza identificadores incompletos y celdas numéricas vacías', () => {
    expect(parseIntCell('123abc')).toBeNull();
    expect(parseIntCell('12.5')).toBeNull();
    expect(parseIntCell(' 123 ')).toBe(123);
    expect(parseNumberCell('   ')).toBeNull();
    expect(parseNumberCell('0')).toBe(0);
  });

  it('conserva comas, saltos de línea y comillas dentro de celdas CSV', () => {
    expect(parseCsvText('uid,nación\r\n123,"una, dos\n""tres"""\r\n')).toEqual([
      ['uid', 'nación'], ['123', 'una, dos\n"tres"'],
    ]);
  });

  it('solo importa la primera fila válida y exige ambas estadísticas', () => {
    const rows = buildRows([
      ['uid', 'kills', 'deaths'], ['10', ' ', '2'], ['10', '4', '0'], ['10', '5', '1'],
    ], 0, { player_id: 0, kills: 1, deaths: 2 });
    expect(rows.map((row) => row.status)).toEqual(['invalid_numbers', 'ok', 'duplicate']);
    expect(importableRows(rows)).toHaveLength(1);
  });

  it('admite archivos CSV con retornos de carro y rechaza comillas sin cerrar', () => {
    expect(parseCsvText('uid,kills\r10,2\r11,3')).toEqual([
      ['uid', 'kills'], ['10', '2'], ['11', '3'],
    ]);
    expect(() => parseCsvText('uid,kills\n10,"2')).toThrow('comillas sin cerrar');
  });

  it('calcula las columnas incluso con un archivo de muchas filas', () => {
    expect(buildColumns(Array.from({ length: 150_000 }, () => ['1', '2']), -1))
      .toEqual(['Columna 1', 'Columna 2']);
  });

  it('deduplica por jugador y partida y rechaza cifras negativas', () => {
    const rows = buildRows([
      ['uid', 'kills', 'deaths', 'partida'],
      ['10', '4', '2', 'a'], ['10', '5', '2', 'b'],
      ['10', '6', '2', 'a'], ['11', '-1', '0', 'a'],
    ], 0, { player_id: 0, kills: 1, deaths: 2, match_id: 3 });
    expect(rows.map((r) => r.status)).toEqual(['ok', 'ok', 'duplicate', 'invalid_numbers']);
  });
});
