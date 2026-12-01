// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useApi } from './useApi';

describe('useApi', () => {
  it('mantiene el resultado de la última recarga aunque la primera termine después', async () => {
    const pending: Array<(value: string) => void> = [];
    const fetchData = () => new Promise<string>((resolve) => pending.push(resolve));
    const { result } = renderHook(() => useApi(fetchData));
    act(() => result.current.reload());
    await act(async () => pending[1]('nuevo'));
    await waitFor(() => expect(result.current.data).toBe('nuevo'));
    await act(async () => pending[0]('antiguo'));
    expect(result.current.data).toBe('nuevo');
    expect(result.current.loading).toBe(false);
  });
});
