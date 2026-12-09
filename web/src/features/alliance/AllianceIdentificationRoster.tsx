// AllianceIdentificationRoster.tsx — la lista de identificaciones de una alianza.
//
// Se usa en dos sitios:
// - La pagina publica del formulario (showLast4=false): cualquier jugador ve
//   username, para que se apunta y disponibilidad, NUNCA los ultimos 4.
// - El panel de la alianza (showLast4=true, canDelete=true, canManage=true):
//   la lista completa, con ultimos 4, notas y rendimiento pasado, borrar
//   filas, y añadir y editar identificaciones a mano (mismo formulario y
//   mismo guardado que el publico: la RPC actualiza por alianza + jugador).
// Los ultimos 4 los oculta la base de datos (RPC get_alliance_roster), no
// solo la interfaz: sin permisos, el campo llega NULL.

import { useCallback, useEffect, useState } from 'react';
import {
  EMPTY_IDENTIFICATION_FORM,
  availabilityLabel,
  deleteAllianceIdentification,
  fetchAllianceRoster,
  hasHistory,
  kdOf,
  rosterRowToFormInput,
  signupLabel,
  submitAllianceIdentification,
  validateIdentificationForm,
  type AllianceRosterRow,
  type IdentificationFormInput,
} from '../../lib/allianceIdentification';
import { colors } from '../../theme';
import Button from '../../components/Button';
import DataTable from '../../components/DataTable';
import IdentificationFormFields from '../match/IdentificationFormFields';

interface Props {
  allianceId: string;
  /** Solo staff y managers de la alianza ven los ultimos 4 (los trae la RPC). */
  showLast4?: boolean;
  /** Solo staff y managers de la alianza pueden borrar filas basura. */
  canDelete?: boolean;
  /** Solo staff y managers de la alianza pueden añadir a mano y editar. */
  canManage?: boolean;
}

type Editing = { mode: 'add' } | { mode: 'edit'; row: AllianceRosterRow };

export default function AllianceIdentificationRoster({ allianceId, showLast4 = false, canDelete = false, canManage = false }: Props) {
  const [rows, setRows] = useState<AllianceRosterRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editForm, setEditForm] = useState<IdentificationFormInput>(EMPTY_IDENTIFICATION_FORM);
  const [editErrors, setEditErrors] = useState<string[]>([]);
  const [editSaving, setEditSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRows(await fetchAllianceRoster(allianceId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la lista.');
    } finally {
      setLoading(false);
    }
  }, [allianceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onDelete(id: string, username: string) {
    if (!window.confirm(`¿Borrar la identificación de ${username}?`)) return;
    try {
      await deleteAllianceIdentification(id);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : 'No se pudo borrar.');
    }
  }

  function startAdd() {
    setEditForm(EMPTY_IDENTIFICATION_FORM);
    setEditErrors([]);
    setEditing({ mode: 'add' });
  }

  function startEdit(row: AllianceRosterRow) {
    setEditForm(rosterRowToFormInput(row));
    setEditErrors([]);
    setEditing({ mode: 'edit', row });
  }

  async function onSaveEdit() {
    const checked = validateIdentificationForm(editForm);
    if (!checked.ok || !checked.value) {
      setEditErrors(checked.errors);
      return;
    }
    setEditErrors([]);
    setEditSaving(true);
    try {
      await submitAllianceIdentification(allianceId, checked.value);
      setEditing(null);
      await load();
    } catch (e) {
      setEditErrors([e instanceof Error ? e.message : 'No se pudo guardar. Inténtalo de nuevo.']);
    } finally {
      setEditSaving(false);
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

  const columns = [
    {
      key: 'jugador',
      header: 'Jugador',
      render: (r: AllianceRosterRow) => (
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
      render: (r: AllianceRosterRow) => (r.signups ?? []).map(signupLabel).join(', ') || '—',
    },
    {
      key: 'activo',
      header: 'Activo',
      render: (r: AllianceRosterRow) => availabilityLabel(r.available_until),
    },
    {
      key: 'rendimiento',
      header: 'Rendimiento',
      render: (r: AllianceRosterRow) => {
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
      render: (r: AllianceRosterRow) => (r.notes ? r.notes : '—'),
    },
    ...(showLast4
      ? [
          {
            key: 'ultimos4',
            header: 'Últimos 4',
            render: (r: AllianceRosterRow) => (
              <span style={{ fontFamily: 'monospace' }}>{r.whatsapp_last4 ? `•••• ${r.whatsapp_last4}` : '—'}</span>
            ),
          },
        ]
      : []),
    ...(canDelete || canManage
      ? [
          {
            key: 'acciones',
            header: '',
            render: (r: AllianceRosterRow) => (
              <span style={{ display: 'flex', gap: 6 }}>
                {canManage && (
                  <Button variant="ghost" onClick={() => startEdit(r)}>
                    ✎ Editar
                  </Button>
                )}
                {canDelete && (
                  <Button variant="ghost" onClick={() => onDelete(r.id, r.username)}>
                    🗑 Borrar
                  </Button>
                )}
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      {canManage && (
        <div style={{ marginBottom: 10 }}>
          <Button onClick={startAdd}>+ Añadir manualmente</Button>
        </div>
      )}
      {editing && (
        <div style={{ border: `1px solid ${colors.border}`, borderRadius: 8, padding: 12, marginBottom: 12, display: 'grid', gap: 10 }}>
          <h4 style={{ color: colors.text, margin: 0 }}>
            {editing.mode === 'add'
              ? 'Añadir identificación manualmente'
              : `Editar identificación de ${editing.row.username}`}
          </h4>
          <IdentificationFormFields
            form={editForm}
            onChange={setEditForm}
            lockPlayerId={editing.mode === 'edit'}
          />
          {editErrors.length > 0 && (
            <div style={{ color: colors.danger, fontSize: 13 }}>
              {editErrors.map((err) => (
                <p key={err} style={{ margin: '2px 0' }}>
                  {err}
                </p>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button onClick={onSaveEdit} disabled={editSaving}>
              {editSaving ? 'Guardando…' : 'Guardar'}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancelar
            </Button>
          </div>
        </div>
      )}
      {rows.length ? (
        <DataTable rows={rows} columns={columns} empty="Todavía nadie se ha identificado para esta alianza." />
      ) : (
        <p style={{ color: colors.muted, fontSize: 13 }}>Todavía nadie se ha identificado para esta alianza.</p>
      )}
      <div style={{ marginTop: 8 }}>
        <Button variant="ghost" onClick={load}>↻ Actualizar lista</Button>
      </div>
    </div>
  );
}
