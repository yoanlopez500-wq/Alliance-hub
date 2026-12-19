import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { publicDb } from '../../lib/api';
import { colors } from '../../theme';
import { formatDate } from '../../lib/format';
import AdminGate from '../../components/AdminGate';
import Button from '../../components/Button';
import { Input, Select, TextArea } from '../../components/Field';
import Badge, { VerificationBadge } from '../../components/Badge';
import Loader from '../../components/Loader';
import EmptyState from '../../components/EmptyState';
import { useAdmin, isStaffRole, isLeaderBlocked } from '../../lib/admin';
import { VERIFICATION_BLOCKED_MSG } from '../../lib/verification';

interface Officer {
  id: string;
  player_id: number;
  role: string;
  title: string | null;
  display_title: string | null;
  auth_user_id: string | null;
  is_active: boolean;
  permissions: Record<string, boolean> | null;
  appointed_at: string;
}

interface ApprovedMember { player_id: number; username: string }

const PERM_LABELS: Record<string, string> = {
  manage_members: '👥 Miembros',
  create_matches: '🎮 Partidas',
  manage_duels: '⚔️ Duelos',
  view_strikes: '⚡ Strikes',
  view_reports: '🚨 Reportes',
  edit_rules: '📜 Reglas',
  send_notifications: '📣 Notif.',
  manage_officers: '⭐ Equipo',
};

const CO_LEADER_PERMS = {
  manage_members: true, create_matches: true, manage_duels: true,
  view_strikes: true, view_reports: true, edit_rules: true,
  send_notifications: true, manage_officers: false,
};

const OFFICER_PERMS = {
  manage_members: true, create_matches: true, manage_duels: false,
  view_strikes: true, view_reports: true, edit_rules: false,
  send_notifications: false, manage_officers: false,
};

const thStyle: React.CSSProperties = { textAlign: 'left', padding: 12, color: colors.muted, fontSize: 12, background: colors.cardAlt };
const labelStyle: React.CSSProperties = { display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 };
const inputStyle: React.CSSProperties = { width: '100%', marginBottom: 12 };

/** AdminOfficersPage — puerto de admin-officers.js (solo líder de alianza). */
function Officers() {
  const { admin } = useAdmin();
  const navigate = useNavigate();
  const [officers, setOfficers] = useState<Officer[] | null>(null);
  const [stats, setStats] = useState({ total: 0, officers: 0, coleaders: 0, duels: 0 });
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [allianceStatus, setAllianceStatus] = useState<string | null>(null);
  const [claimOpen, setClaimOpen] = useState(false);

  // Nombrar colider/oficial SIN codigo (auto-registro): el lider elige un
  // miembro YA APROBADO de su alianza (no se crean miembros de la nada),
  // le pone un titulo libre y el miembro acepta desde su cuenta.
  const [members, setMembers] = useState<ApprovedMember[]>([]);
  const [offPlayerId, setOffPlayerId] = useState('');
  const [offRole, setOffRole] = useState('officer');
  const [offTitle, setOffTitle] = useState('');
  const [transferPlayerId, setTransferPlayerId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  const isLeader = admin?.role === 'alliance_leader' || (isStaffRole(admin?.role) && !!admin?.alliance_id);
  const myAllianceId = admin?.alliance_id || null;
  // Transferir el liderazgo es permiso sensible: bloqueado hasta certificar.
  const blocked = isLeaderBlocked(admin);

  const loadOfficers = useCallback(async () => {
    if (!myAllianceId) return;
    const { data, error: oErr } = await publicDb.from('alliance_officers')
      .select('*')
      .eq('alliance_id', myAllianceId)
      .order('appointed_at', { ascending: false });
    if (oErr) { setError('Error cargando oficiales'); setOfficers([]); return; }
    setOfficers((data as Officer[]) || []);
  }, [myAllianceId]);

  const loadMembers = useCallback(async () => {
    if (!myAllianceId) return;
    try {
      const { data: memberships } = await publicDb.from('alliance_memberships')
        .select('player_id').eq('alliance_id', myAllianceId).eq('status', 'approved');
      const ids = ((memberships as { player_id: number }[]) || []).map((m) => m.player_id);
      if (ids.length === 0) { setMembers([]); return; }
      const { data: players } = await publicDb.from('players').select('id, current_username').in('id', ids);
      setMembers(((players as { id: number; current_username: string }[]) || [])
        .map((p) => ({ player_id: p.id, username: p.current_username || `#${p.id}` }))
        .sort((a, b) => a.username.localeCompare(b.username)));
    } catch { setMembers([]); }
  }, [myAllianceId]);

  const loadAllianceStatus = useCallback(async () => {
    if (!myAllianceId) return;
    try {
      const { data } = await publicDb.from('alliances').select('verification_status').eq('id', myAllianceId).maybeSingle();
      setAllianceStatus((data as { verification_status: string | null } | null)?.verification_status ?? null);
      const { data: claims } = await publicDb.from('alliance_claims')
        .select('id').eq('target_alliance_id', myAllianceId).in('status', ['open', 'under_review']).limit(1);
      setClaimOpen(((claims as unknown[]) || []).length > 0);
    } catch { /* noop */ }
  }, [myAllianceId]);

  const loadStats = useCallback(async () => {
    if (!myAllianceId) return;
    const { count: total } = await publicDb.from('alliance_memberships').select('*', { count: 'exact', head: true }).eq('alliance_id', myAllianceId).eq('status', 'approved');
    const { count: officersCount } = await publicDb.from('alliance_officers').select('*', { count: 'exact', head: true }).eq('alliance_id', myAllianceId).eq('role', 'officer');
    const { count: coleaders } = await publicDb.from('alliance_officers').select('*', { count: 'exact', head: true }).eq('alliance_id', myAllianceId).eq('role', 'co_leader');
    const { count: duels } = await publicDb.from('matches').select('id', { count: 'exact', head: true }).eq('alliance_id', myAllianceId).eq('match_type', 'duel');
    setStats({ total: total || 0, officers: officersCount || 0, coleaders: coleaders || 0, duels: duels || 0 });
  }, [myAllianceId]);

  useEffect(() => {
    if (!isLeader) return;
    loadOfficers();
    loadStats();
    loadMembers();
    loadAllianceStatus();
  }, [isLeader, loadOfficers, loadStats, loadMembers, loadAllianceStatus]);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(''), 4000);
  }

  // Nombrar sin codigo: inserta la fila pendiente (auth_user_id NULL,
  // is_active=false). El miembro la acepta desde su cuenta y solo entonces
  // se vincula su auth_user_id y tiene permisos.
  async function nominateOfficer() {
    if (!offPlayerId.trim() || !myAllianceId) { setError('Completa los campos'); return; }
    setError('');
    const pid = parseInt(offPlayerId.trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0) { setError('ID de jugador inválido'); return; }
    if (!members.some((m) => m.player_id === pid)) {
      setError('Ese jugador no es miembro aprobado de tu alianza. Para ser colíder tiene que tener cuenta de jugador y estar en tu alianza.');
      return;
    }
    if ((officers ?? []).some((o) => o.player_id === pid)) {
      setError('Ese jugador ya es oficial o tiene un nombramiento pendiente.');
      return;
    }
    try {
      const { data: sessData } = await publicDb.auth.getSession();
      const { error } = await publicDb.from('alliance_officers').insert({
        alliance_id: myAllianceId,
        player_id: pid,
        role: offRole,
        display_title: offTitle.trim() || null,
        appointed_by: sessData.session?.user.id,
        is_active: false,
        auth_user_id: null,
      });
      if (error) { setError(error.message); return; }
      try {
        await publicDb.from('admin_audit_log').insert({
          actor_id: sessData.session?.user.id,
          actor_name: admin?.display_name ?? null,
          action: 'officer_nominated',
          table_name: 'alliance_officers',
          row_id: String(pid),
          new_data: { alliance_id: myAllianceId, player_id: pid, role: offRole, display_title: offTitle.trim() || null },
        });
      } catch { /* la auditoria no tumba el nombramiento */ }
      showToast('Nombramiento creado. El miembro tiene que aceptarlo desde su cuenta para tener permisos.');
      setOffPlayerId('');
      setOffTitle('');
      await loadOfficers();
      await loadStats();
    } catch (e: any) {
      setError(e.message || 'Error');
    }
  }

  async function removeOfficer(o: Officer) {
    // Quitar un oficial ACTIVO es como expulsar: bloqueado hasta certificar.
    // Cancelar un nombramiento pendiente (sin cuenta vinculada) si se permite.
    const isPending = !o.is_active || !o.auth_user_id;
    if (!isPending && blocked) { setError(VERIFICATION_BLOCKED_MSG); return; }
    if (!window.confirm(isPending ? '¿Cancelar este nombramiento pendiente?' : '¿Remover a este oficial?')) return;
    const { error } = await publicDb.from('alliance_officers').delete().eq('id', o.id);
    if (error) { setError(error.message); return; }
    await loadOfficers();
    await loadStats();
  }

  async function transferLeadership() {
    if (!transferPlayerId.trim() || !myAllianceId) { setError('Completa los campos'); return; }
    // Transferir el liderazgo es permiso sensible: bloqueado hasta certificar.
    if (blocked) { setError(VERIFICATION_BLOCKED_MSG); return; }
    // Mientras hay un reclamo abierto contra la alianza, la transferencia
    // queda congelada (solo se congela certificacion y transferencia).
    if (claimOpen) { setError('Hay un reclamo abierto contra tu alianza: la transferencia queda congelada hasta que el admin lo resuelva.'); return; }
    if (!window.confirm('⚠ ¿Estás seguro? Esta acción transfiere el liderazgo PERMANENTEMENTE.')) return;
    try {
      const { data: sessData } = await publicDb.auth.getSession();
      const adminId = sessData.session?.user.id;
      const myPlayerId = (admin as unknown as { supremacy_player_id?: number })?.supremacy_player_id;

      await publicDb.from('leader_transfer_log').insert({
        alliance_id: myAllianceId,
        from_player_id: myPlayerId || null,
        to_player_id: parseInt(transferPlayerId.trim()),
        transferred_by: adminId,
        reason: transferReason.trim() || 'Transferencia de liderazgo',
      });
      await publicDb.from('alliances').update({ leader_id: parseInt(transferPlayerId.trim()) }).eq('id', myAllianceId);
      // El lider saliente pasa a co-lider con su cuenta ya vinculada
      // (auth_user_id puesto: sin el, seria solo un titulo sin permisos).
      await publicDb.from('alliance_officers').insert({
        alliance_id: myAllianceId,
        player_id: myPlayerId || 0,
        role: 'co_leader',
        title: 'Fundador',
        display_title: 'Fundador',
        auth_user_id: adminId,
        is_active: true,
        appointed_by: adminId,
      });
      setTimeout(() => navigate('/admin'), 2000);
    } catch (e: any) {
      setError(e.message || 'Error');
    }
  }

  if (admin && !isLeader) {
    return (
      <AdminGate>
        <div style={{ maxWidth: 600, margin: '60px auto', padding: 24, textAlign: 'center' }}>
          <h2>Solo líderes de alianza</h2>
          <p style={{ color: colors.muted }}>Esta página es exclusiva para líderes de alianza.</p>
        </div>
      </AdminGate>
    );
  }

  return (
    <AdminGate>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px' }}>
        <h1 style={{ fontSize: 28, margin: '0 0 4px' }}>Oficiales y Equipo</h1>
        <p style={{ color: colors.muted, margin: '0 0 8px' }}>Gestión de oficiales, co-líderes y transferencia de liderazgo</p>
        <div style={{ marginBottom: 16 }}>
          <VerificationBadge status={allianceStatus ?? admin?.verification_status} claimOpen={claimOpen} />
        </div>

        {error && <div style={{ color: colors.danger, marginBottom: 12 }}>{error}</div>}
        {toast && <div style={{ background: colors.success + '20', color: colors.success, padding: '10px 14px', borderRadius: 8, marginBottom: 12 }}>{toast}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12, marginBottom: 24 }}>
          {([
            ['Miembros', stats.total],
            ['Oficiales', stats.officers],
            ['Co-líderes', stats.coleaders],
            ['Duelos', stats.duels],
          ] as [string, number][]).map(([label, value]) => (
            <div key={label} style={{ background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 16, textAlign: 'center' }}>
              <div style={{ fontSize: 26, fontWeight: 700, color: colors.accent }}>{value}</div>
              <div style={{ fontSize: 12, color: colors.muted }}>{label}</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16, marginBottom: 24 }}>
          <div style={{ background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 20 }}>
            <h3 style={{ marginTop: 0 }}>Nombrar oficial / co-líder</h3>
            <p style={{ fontSize: 13, color: colors.muted, marginTop: 0 }}>
              Sin código de invitación: elige un miembro ya aprobado de tu alianza, ponle un
              título libre y él lo acepta desde su cuenta. Sin aceptar no tiene permisos:
              nombrar es solo un título hasta que vincule su cuenta. Sin máximo de colíderes.
            </p>
            <label style={labelStyle}>Miembro aprobado de tu alianza</label>
            <Select value={offPlayerId} onChange={(e) => setOffPlayerId(e.target.value)} style={inputStyle}>
              <option value="">— Elige un miembro —</option>
              {members.map((m) => (
                <option key={m.player_id} value={m.player_id}>{m.username} (#{m.player_id})</option>
              ))}
            </Select>
            <label style={labelStyle}>Rol</label>
            <Select value={offRole} onChange={(e) => setOffRole(e.target.value)} style={inputStyle}>
              <option value="officer">⭐ Oficial</option>
              <option value="co_leader">👑 Co-Líder</option>
            </Select>
            <label style={labelStyle}>Título libre (visible)</label>
            <Input value={offTitle} onChange={(e) => setOffTitle(e.target.value)} maxLength={40} style={inputStyle} placeholder="Oficial de reclutamiento, Comandante, Supervisor…" />
            <Button onClick={nominateOfficer}>Nombrar</Button>
          </div>

          <div style={{ background: colors.cardAlt, border: `1px solid ${colors.danger}44`, borderRadius: 12, padding: 20 }}>
            <h3 style={{ marginTop: 0, color: colors.danger }}>⚠ Transferir liderazgo</h3>
            {blocked && (
              <p style={{ fontSize: 13, color: colors.warning, marginTop: 0 }}>
                🔒 Bloqueado hasta que el admin certifique tu cuenta de líder.
              </p>
            )}
            {claimOpen && (
              <p style={{ fontSize: 13, color: colors.warning, marginTop: 0 }}>
                ⏳ Congelado mientras hay un reclamo abierto contra tu alianza.
              </p>
            )}
            <label style={labelStyle}>ID del nuevo líder</label>
            <Input value={transferPlayerId} onChange={(e) => setTransferPlayerId(e.target.value)} style={inputStyle} placeholder="12345" />
            <label style={labelStyle}>Motivo</label>
            <TextArea value={transferReason} onChange={(e) => setTransferReason(e.target.value)} rows={2} style={inputStyle} placeholder="Razón de la transferencia…" />
            <Button variant="danger" onClick={transferLeadership} disabled={blocked || claimOpen}>Transferir</Button>
          </div>
        </div>

        <h3>Equipo actual</h3>
        {officers === null ? (
          <Loader />
        ) : officers.length === 0 ? (
          <EmptyState message="Sin oficiales nombrados" />
        ) : (
          <div style={{ overflowX: 'auto', background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 12 }}>
            <table style={{ width: '100%', fontSize: 14, borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={thStyle}>Jugador</th>
                  <th style={thStyle}>Rol</th>
                  <th style={thStyle}>Título</th>
                  <th style={thStyle}>Permisos</th>
                  <th style={thStyle}>Nombrado</th>
                  <th style={thStyle}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {officers.map((o) => {
                  const permList = Object.entries(o.permissions || {}).filter(([, v]) => v).map(([k]) => PERM_LABELS[k] || k).join(', ');
                  const pending = !o.is_active || !o.auth_user_id;
                  return (
                    <tr key={o.id} style={{ borderBottom: `1px solid ${colors.border}` }}>
                      <td style={{ padding: 12, fontWeight: 600 }}>Jugador #{o.player_id}</td>
                      <td style={{ padding: 12 }}>
                        <Badge label={o.role === 'co_leader' ? '👑 Co-Líder' : '⭐ Oficial'} tone={o.role === 'co_leader' ? 'active' : 'global'} />
                        {pending && <span style={{ marginLeft: 6 }}><Badge label="⏳ Pendiente de aceptación" tone="pending" /></span>}
                      </td>
                      <td style={{ padding: 12 }}>{o.display_title || o.title || '-'}</td>
                      <td style={{ padding: 12, fontSize: 12, color: colors.muted, maxWidth: 260 }}>{pending ? 'Sin permisos hasta aceptar' : (permList || 'Sin permisos')}</td>
                      <td style={{ padding: 12, fontSize: 12, color: colors.muted }}>{formatDate(o.appointed_at)}</td>
                      <td style={{ padding: 12 }}>
                        <Button variant="danger" style={{ fontSize: 11 }} onClick={() => removeOfficer(o)}>{pending ? 'Cancelar' : 'Remover'}</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AdminGate>
  );
}

export default function AdminOfficersPage() {
  return <Officers />;
}
