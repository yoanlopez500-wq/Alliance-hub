// MatchIdentificationRoster.tsx — la lista de identificaciones de una partida.
//
// Se usa en dos sitios:
// - La pagina publica del formulario (showLast4=false): cualquier jugador ve
//   username, para que se apunta y disponibilidad, NUNCA los ultimos 4.
// - El panel de admin/lider (showLast4=true, canDelete=true): la lista
//   completa, con ultimos 4, notas y rendimiento pasado, y borrar filas.
// Los ultimos 4 los oculta la base de datos (RPC get_match_roster), no
// solo la interfaz: sin permisos, el campo llega NULL.

import { useCallback, useEffect, useState } from 'react';
import {
  availabilityLabel,
  deleteMatchIdentification,
  fetchMatchRoster,
  hasHistory,
  kdOf,
  signupLabel,
  type RosterRow,
} from '../../lib/matchIdentification';
import { colors } from '../../theme';
import Button from '../../components/Button';
import DataTable from '../../components/DataTable';

interface Props {
  matchId: string;
  /** Solo staff y managers de la partida ven los ultimos 4 (los trae la RPC). */
  showLast4?: boolean;
  /** Solo staff y managers de la partida pueden borrar filas basura. */
  canDelete?: boolean;
}

export default function MatchIdentificationRoster({ matchId, showLast4 = false, canDelete = false }: Props) {
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRows(await fetchMatchRoster(matchId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la lista.');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onDelete(id: string, username: string) {
    if (!window.confirm(`¿Borrar la identificación de ${username}?`)) return;
    try {
      await deleteMatchIdentification(id);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : 'No se pudo borrar.');
    }
  }

  if (loading) return <p style={{ color: colors.muted, fontSize: 13 }}>Cargando identificaciones…</p>;
  if (error) {
    return (
      <div>
        <p style={{ color: colors.danger, fontSize: 13 }}>{error}</p>
        <Button variant="ghost" onClick={load}>Reintentar</Button>
      </div>
    );
  }
  if (!rows.length) {
    return <p style={{ color: colors.muted, fontSize: 13 }}>Todavía nadie se ha identificado para esta partida.</p>;
  }

  const columns = [
    {
      key: 'jugador',
      header: 'Jugador',
      render: (r: RosterRow) => (
        <span>
          <strong>{r.username}</strong>
          <br />
          <span style={{ color: colors.muted, fontSize: 12 }}>ID {r.player_id}</span>
        </span>
      ),
    },
    {
      key: 'para',
      header: 'Se apunta a',
      render: (r: RosterRow) => (r.signups ?? []).map(signupLabel).join(', ') || '—',
    },
    {
      key: 'activo',
      header: 'Activo',
      render: (r: RosterRow) => availabilityLabel(r.available_until),
    },
    {
      key: 'rendimiento',
      header: 'Rendimiento',
      render: (r: RosterRow) => {
        if (!hasHistory(r)) return 'Sin historial';
        const kd = kdOf(r);
        return (
          <span>
            {r.games_played} partida{r.games_played === 1 ? '' : 's'} · KD {kd !== null ? kd.toFixed(2) : '—'}
            <br />
            <span style={{ color: colors.muted, fontSize: 12 }}>
              {r.total_kills ?? 0} bajas / {r.total_deaths ?? 0} muertes
            </span>
          </span>
        );
      },
    },
    {
      key: 'notas',
      header: 'Notas',
      render: (r: RosterRow) => (r.notes ? r.notes : '—'),
    },
    ...(showLast4
      ? [
          {
            key: 'ultimos4',
            header: 'Últimos 4',
            render: (r: RosterRow) => (
              <span style={{ fontFamily: 'monospace' }}>{r.whatsapp_last4 ? `•••• ${r.whatsapp_last4}` : '—'}</span>
            ),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            key: 'acciones',
            header: '',
            render: (r: RosterRow) => (
              <Button variant="ghost" onClick={() => onDelete(r.id, r.username)}>
                🗑 Borrar
              </Button>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <DataTable rows={rows} columns={columns} empty="Todavía nadie se ha identificado para esta partida." />
      <div style={{ marginTop: 8 }}>
        <Button variant="ghost" onClick={load}>↻ Actualizar lista</Button>
      </div>
    </div>
  );
}
