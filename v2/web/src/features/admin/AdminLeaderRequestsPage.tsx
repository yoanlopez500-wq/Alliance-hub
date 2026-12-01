import { useCallback, useEffect, useState } from 'react';
import { publicDb, edgeCallAuthed } from '../../lib/api';
import { colors } from '../../theme';
import { formatDate } from '../../lib/format';
import AdminGate from '../../components/AdminGate';
import Button from '../../components/Button';
import { Select, TextArea } from '../../components/Field';
import Loader from '../../components/Loader';
import EmptyState from '../../components/EmptyState';
import { VerificationBadge } from '../../components/Badge';
import { useAdmin } from '../../lib/admin';
import { generateInviteCode } from '../../lib/invites';

interface LeaderRequest {
  id: string;
  player_id: number;
  display_name: string;
  supremacy_player_id: number | null;
  alliance_name: string;
  alliance_tag: string;
  alliance_description: string | null;
  discord_handle: string | null;
  member_count: number | null;
  evidence_url: string | null;
  status: string;
  rejection_reason: string | null;
  created_at: string;
}

interface LeaderInvite {
  id: string;
  player_id: number;
  used: boolean;
  expires_at: string | null;
}

// Cola de certificacion + reclamos (auto-registro, 30 nov 2026). Reutiliza
// esta pagina como cola unica del staff: solicitudes clasicas, lideres sin
// certificar y reclamos de usurpacion/duplicado con su evidencia.
interface PendingLeader {
  id: string;
  display_name: string | null;
  supremacy_player_id: number | null;
  alliance_id: string | null;
  verification_status: string | null;
}

interface AllianceClaim {
  id: string;
  claimant_alliance_id: string;
  target_alliance_id: string;
  claimant_user_id: string;
  type: string;
  status: string;
  evidence_urls: string[] | null;
  notes: string | null;
  resolution: string | null;
  created_at: string;
}

interface SimilarityFlag {
  id: string;
  alliance_id: string;
  similar_to_alliance_id: string;
  level: string;
  reason: string | null;
  status: string;
  created_at: string;
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: 'PENDIENTE', color: colors.warning },
  under_review: { label: 'EN REVISIÓN', color: colors.info },
  approved: { label: 'APROBADO', color: colors.success },
  rejected: { label: 'RECHAZADO', color: colors.danger },
};

const INVITE_STATUS_META: Record<string, { label: string; color: string }> = {
  used: { label: 'INVITE USADA', color: colors.success },
  valid: { label: 'INVITE VÁLIDA', color: colors.info },
  expired: { label: 'INVITE EXPIRADA', color: colors.warning },
  missing: { label: 'SIN INVITE', color: colors.danger },
};

const cardStyle: React.CSSProperties = { background: colors.cardAlt, border: `1px solid ${colors.border}`, borderRadius: 12, padding: 16 };
const labelStyle: React.CSSProperties = { display: 'block', fontSize: 13, color: colors.muted, marginBottom: 4 };
const kvStyle: React.CSSProperties = { background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 10px', fontSize: 12 };

function leaderInviteStatus(invites: LeaderInvite[] | undefined): 'used' | 'valid' | 'expired' | 'missing' {
  if (!invites || invites.length === 0) return 'missing';
  const now = new Date();
  if (invites.some((i) => i.used)) return 'used';
  const hasValid = invites.some((i) => !i.used && (!i.expires_at || new Date(i.expires_at) > now));
  return hasValid ? 'valid' : 'expired';
}

/** AdminLeaderRequestsPage — puerto de admin-leader-requests.js. */
function LeaderRequests() {
  const { admin } = useAdmin();
  const [requests, setRequests] = useState<LeaderRequest[] | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [invitesByPlayer, setInvitesByPlayer] = useState<Record<number, LeaderInvite[]>>({});
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [approveTarget, setApproveTarget] = useState<LeaderRequest | null>(null);
  const [rejectTarget, setRejectTarget] = useState<LeaderRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [inviteModal, setInviteModal] = useState<{ alliance: string; player: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Colas de certificacion y reclamos.
  const [queueTab, setQueueTab] = useState<'requests' | 'certification' | 'claims'>('requests');
  const [pendingLeaders, setPendingLeaders] = useState<PendingLeader[] | null>(null);
  const [allianceNames, setAllianceNames] = useState<Record<string, { name: string; tag: string | null; verification_status: string | null }>>({});
  const [claims, setClaims] = useState<AllianceClaim[] | null>(null);
  const [flags, setFlags] = useState<SimilarityFlag[] | null>(null);
  const [resolveTarget, setResolveTarget] = useState<AllianceClaim | null>(null);
  const [resolveDecision, setResolveDecision] = useState<'approved' | 'rejected' | 'under_review'>('approved');
  const [resolveNotes, setResolveNotes] = useState('');

  const loadCertification = useCallback(async () => {
    try {
      const { data: leaders } = await publicDb.from('admin_users')
        .select('id, display_name, supremacy_player_id, alliance_id, verification_status')
        .eq('role', 'alliance_leader')
        .eq('status', 'active')
        .neq('verification_status', 'verified')
        .order('display_name');
      setPendingLeaders((leaders as PendingLeader[]) ?? []);
      const { data: als } = await publicDb.from('alliances').select('id, name, tag, verification_status');
      const map: Record<string, { name: string; tag: string | null; verification_status: string | null }> = {};
      ((als as { id: string; name: string; tag: string | null; verification_status: string | null }[]) || [])
        .forEach((a) => { map[a.id] = { name: a.name, tag: a.tag, verification_status: a.verification_status }; });
      setAllianceNames(map);
    } catch (e: any) {
      setError(e.message || 'Error cargando certificación');
      setPendingLeaders([]);
    }
  }, []);

  const loadClaims = useCallback(async () => {
    try {
      const [c, f] = await Promise.all([
        publicDb.from('alliance_claims').select('*').order('created_at', { ascending: false }),
        publicDb.from('alliance_similarity_flags').select('*').eq('status', 'pending').order('created_at', { ascending: false }),
      ]);
      setClaims((c.data as AllianceClaim[]) ?? []);
      setFlags((f.data as SimilarityFlag[]) ?? []);
      const { data: als } = await publicDb.from('alliances').select('id, name, tag, verification_status');
      setAllianceNames((prev) => {
        const map = { ...prev };
        ((als as { id: string; name: string; tag: string | null; verification_status: string | null }[]) || [])
          .forEach((a) => { map[a.id] = { name: a.name, tag: a.tag, verification_status: a.verification_status }; });
        return map;
      });
    } catch (e: any) {
      setError(e.message || 'Error cargando reclamos');
      setClaims([]);
      setFlags([]);
    }
  }, []);

  useEffect(() => {
    if (queueTab === 'certification') loadCertification();
    if (queueTab === 'claims') loadClaims();
  }, [queueTab, loadCertification, loadClaims]);

  async function certifyLeader(allianceId: string, adminUserId: string, decision: 'verified' | 'rejected') {
    if (!canWrite) { showToast('No tienes permisos para esta acción'); return; }
    if (decision === 'verified' && !window.confirm('¿Certificar a este líder? Se desbloquean sus permisos sensibles.')) return;
    setBusy(true);
    try {
      await edgeCallAuthed('alliance-claims', { action: 'certify_leader', alliance_id: allianceId, admin_user_id: adminUserId, decision });
      showToast(decision === 'verified' ? 'Líder certificado.' : 'Certificación rechazada.');
      await loadCertification();
    } catch (e: any) {
      showToast('Error: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmResolveClaim() {
    if (!canWrite) { showToast('No tienes permisos para esta acción'); return; }
    if (!resolveTarget) return;
    const claim = resolveTarget;
    setResolveTarget(null);
    setBusy(true);
    try {
      await edgeCallAuthed('alliance-claims', {
        action: 'resolve_claim',
        claim_id: claim.id,
        decision: resolveDecision,
        resolution: resolveNotes.trim(),
      });
      showToast('Reclamo resuelto.');
      setResolveNotes('');
      await loadClaims();
    } catch (e: any) {
      showToast('Error: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  async function reviewFlag(flagId: string, decision: 'reviewed' | 'dismissed') {
    if (!canWrite) { showToast('No tienes permisos para esta acción'); return; }
    setBusy(true);
    try {
      await edgeCallAuthed('alliance-claims', { action: 'review_flag', flag_id: flagId, decision });
      showToast(decision === 'dismissed' ? 'Parecido descartado.' : 'Parecido marcado como revisado.');
      await loadClaims();
    } catch (e: any) {
      showToast('Error: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  function allianceLabel(id: string): string {
    const a = allianceNames[id];
    return a ? `${a.name} [${a.tag ?? '-'}]` : id.slice(0, 8);
  }

  const canWrite = admin?.role === 'superadmin' || admin?.role === 'event_admin';

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(''), 4000);
  }

  const load = useCallback(async () => {
    setError('');
    try {
      let q = publicDb.from('alliance_leader_requests').select('*').order('created_at', { ascending: false });
      if (statusFilter !== 'all') q = q.eq('status', statusFilter);
      const { data, error: rErr } = await q;
      if (rErr) throw rErr;
      const list = (data as LeaderRequest[]) || [];
      setRequests(list);

      const approvedPlayerIds = list.filter((r) => r.status === 'approved').map((r) => r.player_id);
      const map: Record<number, LeaderInvite[]> = {};
      if (approvedPlayerIds.length > 0) {
        try {
          const { data: invites } = await publicDb.from('admin_invites')
            .select('id, player_id, used, expires_at')
            .eq('role', 'alliance_leader')
            .in('player_id', approvedPlayerIds);
          ((invites as LeaderInvite[]) || []).forEach((inv) => {
            if (!map[inv.player_id]) map[inv.player_id] = [];
            map[inv.player_id].push(inv);
          });
        } catch (invEx) { console.error('[Requests] Error cargando invites:', invEx); }
      }
      setInvitesByPlayer(map);
    } catch (e: any) {
      setError(e.message || 'Error cargando solicitudes');
      setRequests([]);
    }
  }, [statusFilter]);

  useEffect(() => { load(); }, [load]);

  async function regenerateInvite(r: LeaderRequest) {
    if (!canWrite) { showToast('No tienes permisos para esta acción'); return; }
    setBusy(true);
    try {
      let { data: alliance } = await publicDb.from('alliances').select('id').eq('name', r.alliance_name).maybeSingle();
      if (!alliance && r.alliance_tag) {
        const res = await publicDb.from('alliances').select('id').eq('tag', r.alliance_tag).maybeSingle();
        alliance = res.data;
      }
      if (!alliance) {
        showToast('Error: no existe la alianza "' + r.alliance_name + '" en el sistema.');
        return;
      }
      const inviteCode = generateInviteCode();
      const { error: iErr } = await publicDb.from('admin_invites').insert({
        code: inviteCode,
        role: 'alliance_leader',
        created_by: admin?.id,
        player_id: r.player_id,
        alliance_id: (alliance as { id: string }).id,
        used: false,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      });
      if (iErr) throw iErr;
      showToast('Nuevo código generado: ' + inviteCode + ' (expira en 7 días)');
      await load();
    } catch (e: any) {
      showToast('Error regenerando invite: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmApprove() {
    if (!canWrite) { showToast('No tienes permisos para esta acción'); return; }
    if (!approveTarget) return;
    const r = approveTarget;
    setApproveTarget(null);
    setBusy(true);
    try {
      // La aprobacion es ahora un solo paso: el trigger
      // trg_create_alliance_on_approval (fuente unica de verdad) crea o
      // reutiliza la alianza, vincula al jugador y crea su membresia de
      // lider de forma idempotente. La pagina solo marca la solicitud.
      const { error: re } = await publicDb.from('alliance_leader_requests').update({
        status: 'approved',
        reviewed_by: admin?.id,
        reviewed_at: new Date().toISOString(),
      }).eq('id', r.id);
      if (re) throw re;

      // Recuperar la alianza que el trigger creo/reutilizo (tag primero,
      // nombre como fallback), para asociarla al codigo de invitacion.
      let { data: alliance } = await publicDb.from('alliances')
        .select('id').eq('tag', (r.alliance_tag || '').toUpperCase()).maybeSingle();
      if (!alliance) {
        const res = await publicDb.from('alliances').select('id').eq('name', r.alliance_name).maybeSingle();
        alliance = res.data;
      }
      if (!alliance) {
        showToast('Solicitud aprobada, pero no se encontro la alianza. Revisa el listado de alianzas.');
        await load();
        return;
      }
      const allianceId = (alliance as { id: string }).id;

      const inviteCode = generateInviteCode();
      const { error: ie } = await publicDb.from('admin_invites').insert({
        code: inviteCode,
        role: 'alliance_leader',
        created_by: admin?.id,
        player_id: r.player_id,
        alliance_id: allianceId,
        used: false,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      });
      if (ie) {
        showToast('Alianza creada pero error al generar código de invitación');
        await load();
        return;
      }

      setInviteModal({ alliance: r.alliance_name, player: r.display_name, code: inviteCode });
      showToast('Solicitud aprobada. Alianza creada y código generado.');
      await load();
    } catch (e: any) {
      showToast('Error: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmReject() {
    if (!canWrite) { showToast('No tienes permisos para esta acción'); return; }
    if (!rejectTarget) return;
    const r = rejectTarget;
    setRejectTarget(null);
    setBusy(true);
    try {
      const { error } = await publicDb.from('alliance_leader_requests').update({
        status: 'rejected',
        reviewed_by: admin?.id,
        reviewed_at: new Date().toISOString(),
        rejection_reason: rejectReason.trim() || null,
      }).eq('id', r.id);
      if (error) throw error;
      showToast('Solicitud rechazada.');
      await load();
    } catch (e: any) {
      showToast('Error: ' + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  function copyInviteCode() {
    if (!inviteModal) return;
    navigator.clipboard.writeText(inviteModal.code).then(
      () => showToast('Código copiado al portapapeles'),
      () => showToast('No se pudo copiar: ' + inviteModal.code),
    );
  }

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 28, margin: '0 0 4px' }}>Solicitudes de Liderazgo</h1>
          <p style={{ color: colors.muted, margin: 0 }}>Solicitudes clásicas, certificación de líderes auto-registrados y reclamos de usurpación</p>
        </div>
        {queueTab === 'requests' && (
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ minWidth: 180 }}>
            <option value="all">Todas</option>
            <option value="pending">Pendientes</option>
            <option value="under_review">En revisión</option>
            <option value="approved">Aprobadas</option>
            <option value="rejected">Rechazadas</option>
          </Select>
        )}
      </div>

      <div style={{ display: 'flex', gap: 4, margin: '16px 0', flexWrap: 'wrap', borderBottom: `1px solid ${colors.border}` }}>
        {([
          ['requests', '📨 Solicitudes'],
          ['certification', '✅ Certificación'],
          ['claims', '🚩 Reclamos y parecidos'],
        ] as [typeof queueTab, string][]).map(([t, label]) => (
          <button key={t} onClick={() => setQueueTab(t)} style={{
            background: 'none', border: 'none', cursor: 'pointer', padding: '8px 14px', fontSize: 13, fontWeight: 700,
            color: queueTab === t ? colors.accent : colors.muted,
            borderBottom: `2px solid ${queueTab === t ? colors.accent : 'transparent'}`,
            marginBottom: -1,
          }}>{label}</button>
        ))}
      </div>

      {error && <div style={{ color: colors.danger, margin: '12px 0' }}>{error}</div>}
      {toast && <div style={{ background: colors.success + '20', color: colors.success, padding: '10px 14px', borderRadius: 8, margin: '12px 0' }}>{toast}</div>}
      {busy && <Loader label="Procesando…" />}

      {queueTab === 'certification' && (
        pendingLeaders === null ? <Loader /> : pendingLeaders.length === 0 ? (
          <EmptyState message="No hay líderes pendientes de certificar." />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
            {pendingLeaders.map((l) => (
              <div key={l.id} style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{l.display_name || 'Líder sin nombre'}</h3>
                    <p style={{ fontSize: 13, color: colors.accent, margin: '2px 0 0', fontWeight: 700 }}>
                      {l.alliance_id ? allianceLabel(l.alliance_id) : 'Sin alianza'}
                    </p>
                  </div>
                  <VerificationBadge status={l.verification_status} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div style={kvStyle}><span style={{ color: colors.muted }}>ID Jugador:</span> <span style={{ fontFamily: 'monospace' }}>{l.supremacy_player_id ?? '—'}</span></div>
                  <div style={kvStyle}><span style={{ color: colors.muted }}>Alianza:</span> {l.alliance_id ? (allianceNames[l.alliance_id]?.verification_status === 'verified' ? 'Verificada' : 'Sin verificar') : '—'}</div>
                </div>
                <p style={{ fontSize: 12, color: colors.muted, margin: 0 }}>
                  Certificar desbloquea los permisos sensibles (expulsar, resultados certificados,
                  strikes, reglas, anuncios, códigos, transferencia). Antes de certificar, revisa
                  la evidencia de su solicitud y que no haya reclamos abiertos contra la alianza.
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button onClick={() => l.alliance_id && certifyLeader(l.alliance_id, l.id, 'verified')} disabled={!canWrite || !l.alliance_id} style={{ flex: 1, background: colors.success }}>✓ Certificar</Button>
                  <Button variant="danger" onClick={() => l.alliance_id && certifyLeader(l.alliance_id, l.id, 'rejected')} disabled={!canWrite || !l.alliance_id} style={{ flex: 1 }}>✕ Rechazar</Button>
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {queueTab === 'claims' && (
        <>
          {claims === null ? <Loader /> : claims.length === 0 ? (
            <EmptyState message="No hay reclamos." />
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12, marginBottom: 24 }}>
              {claims.map((c) => {
                const meta = STATUS_META[c.status] || { label: c.status, color: colors.muted };
                const typeLabel = c.type === 'usurpation' ? 'Usurpación' : c.type === 'certification' ? 'Certificación' : 'Duplicado';
                const actionable = c.status === 'open' || c.status === 'under_review';
                return (
                  <div key={c.id} style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div>
                        <h3 style={{ margin: 0, fontSize: 16 }}>{typeLabel}</h3>
                        <p style={{ fontSize: 13, color: colors.accent, margin: '2px 0 0', fontWeight: 700 }}>
                          {allianceLabel(c.claimant_alliance_id)} → {allianceLabel(c.target_alliance_id)}
                        </p>
                      </div>
                      <span style={{ background: meta.color + '20', color: meta.color, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700 }}>{meta.label}</span>
                    </div>
                    {c.notes && <p style={{ fontSize: 13, color: colors.muted, margin: 0 }}>{c.notes}</p>}
                    {c.resolution && <p style={{ fontSize: 13, margin: 0 }}>Resolución: {c.resolution}</p>}
                    {c.evidence_urls && c.evidence_urls.length > 0 && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {c.evidence_urls.map((u, i) => (
                          <a key={i} href={u} target="_blank" rel="noreferrer" style={{ color: colors.info, fontSize: 12 }}>📷 Evidencia {i + 1}</a>
                        ))}
                      </div>
                    )}
                    <div style={{ fontSize: 12, color: colors.muted }}>Creado {formatDate(c.created_at)}</div>
                    {actionable && (
                      <Button onClick={() => { setResolveTarget(c); setResolveDecision('approved'); setResolveNotes(''); }} disabled={!canWrite}>Resolver</Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <h3 style={{ color: colors.text, margin: '0 0 12px' }}>Parecidos sin revisar</h3>
          {flags === null ? <Loader /> : flags.length === 0 ? (
            <EmptyState message="No hay parecidos pendientes." />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {flags.map((f) => (
                <div key={f.id} style={{ ...cardStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <strong style={{ color: colors.text }}>{allianceLabel(f.alliance_id)}</strong>
                    <span style={{ color: colors.muted, fontSize: 13 }}> es {f.level === 'exact' ? 'duplicado exacto' : f.level === 'similar' ? 'muy parecida' : 'parecida'} a </span>
                    <strong style={{ color: colors.text }}>{allianceLabel(f.similar_to_alliance_id)}</strong>
                    {f.reason && <span style={{ color: colors.muted, fontSize: 12 }}> · {f.reason}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button style={{ fontSize: 12 }} onClick={() => reviewFlag(f.id, 'reviewed')} disabled={!canWrite}>Revisado</Button>
                    <Button variant="ghost" style={{ fontSize: 12 }} onClick={() => reviewFlag(f.id, 'dismissed')} disabled={!canWrite}>No es duplicado</Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {queueTab === 'requests' && (
      <>
      {requests === null ? (
        <Loader />
      ) : requests.length === 0 ? (
        <EmptyState message="No hay solicitudes" />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>
          {requests.map((r) => {
            const meta = STATUS_META[r.status] || { label: r.status, color: colors.muted };
            const displayDesc = r.alliance_description
              ? r.alliance_description.length > 160 ? r.alliance_description.substring(0, 160) + '…' : r.alliance_description
              : 'Sin descripción';
            const invSt = leaderInviteStatus(invitesByPlayer[r.player_id]);
            const invMeta = INVITE_STATUS_META[invSt];
            const actionable = r.status === 'pending' || r.status === 'under_review';
            return (
              <div key={r.id} style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{r.display_name || 'Jugador ' + r.player_id}</h3>
                    <p style={{ fontSize: 13, color: colors.accent, margin: '2px 0 0', fontWeight: 700 }}>{r.alliance_name} [{r.alliance_tag}]</p>
                  </div>
                  <span style={{ background: meta.color + '20', color: meta.color, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700 }}>{meta.label}</span>
                </div>

                <p style={{ fontSize: 13, color: colors.muted, margin: 0 }}>{displayDesc}</p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div style={kvStyle}><span style={{ color: colors.muted }}>ID Jugador:</span> <span style={{ fontFamily: 'monospace' }}>{r.player_id}</span></div>
                  <div style={kvStyle}><span style={{ color: colors.muted }}>Miembros:</span> {r.member_count || '?'}</div>
                  <div style={kvStyle}><span style={{ color: colors.muted }}>Discord:</span> {r.discord_handle || '-'}</div>
                  {r.evidence_url && (
                    <div style={kvStyle}><a href={r.evidence_url} target="_blank" rel="noreferrer" style={{ color: colors.info }}>Ver evidencia</a></div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: colors.muted, borderTop: `1px solid ${colors.border}`, paddingTop: 8, marginTop: 'auto' }}>
                  <span>Solicitado {formatDate(r.created_at)}</span>
                  {r.rejection_reason && <span style={{ color: colors.danger }}>Motivo: {r.rejection_reason}</span>}
                </div>

                {actionable ? (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button onClick={() => setApproveTarget(r)} disabled={!canWrite} style={{ flex: 1, background: colors.success }}>✓ Aprobar</Button>
                    <Button variant="danger" onClick={() => { setRejectTarget(r); setRejectReason(''); }} disabled={!canWrite} style={{ flex: 1 }}>✕ Rechazar</Button>
                  </div>
                ) : r.status === 'approved' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span style={{ background: invMeta.color + '20', color: invMeta.color, padding: '2px 8px', borderRadius: 6, fontSize: 11, fontWeight: 700, alignSelf: 'flex-start' }}>{invMeta.label}</span>
                    {(invSt === 'expired' || invSt === 'missing') && (
                      <Button onClick={() => regenerateInvite(r)} disabled={!canWrite} style={{ background: colors.info }}>⟳ Regenerar invite</Button>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      </>
      )}

      {/* Modal resolver reclamo */}
      {resolveTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
          <div style={{ background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 16, padding: 24, maxWidth: 480, width: '100%' }}>
            <h3 style={{ marginTop: 0 }}>Resolver reclamo</h3>
            <p style={{ fontSize: 14 }}>
              {resolveTarget.type === 'certification'
                ? 'Al aprobar una certificación se desbloquean los permisos sensibles de ese líder.'
                : 'Aprobar un reclamo de usurpación NO da permisos ni suspende solo: el admin actúa aparte (suspender cuenta, renombrar, avisar a miembros).'}
            </p>
            <label style={labelStyle}>Decisión</label>
            <Select value={resolveDecision} onChange={(e) => setResolveDecision(e.target.value as 'approved' | 'rejected' | 'under_review')} style={{ width: '100%', marginBottom: 12 }}>
              <option value="approved">✓ Aprobar</option>
              <option value="rejected">✕ Rechazar</option>
              <option value="under_review">Pedir más evidencia (en revisión)</option>
            </Select>
            <label style={labelStyle}>Resolución / motivo</label>
            <TextArea value={resolveNotes} onChange={(e) => setResolveNotes(e.target.value)} rows={3} style={{ width: '100%' }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <Button onClick={confirmResolveClaim} disabled={busy}>Confirmar</Button>
              <Button variant="ghost" onClick={() => setResolveTarget(null)}>Cancelar</Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal aprobar */}
      {approveTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
          <div style={{ background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 16, padding: 24, maxWidth: 480, width: '100%' }}>
            <h3 style={{ marginTop: 0 }}>Aprobar solicitud</h3>
            <p style={{ fontSize: 14 }}>
              ¿Aprobar a <strong style={{ color: colors.accent }}>{approveTarget.display_name}</strong> como líder de{' '}
              <strong style={{ color: colors.accent }}>{approveTarget.alliance_name} [{approveTarget.alliance_tag}]</strong>?
            </p>
            <p style={{ fontSize: 13, color: colors.muted }}>Se creará la alianza, se asignará como líder y se generará un código de invitación.</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <Button onClick={confirmApprove} disabled={busy}>Confirmar</Button>
              <Button variant="ghost" onClick={() => setApproveTarget(null)}>Cancelar</Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal rechazar */}
      {rejectTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
          <div style={{ background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 16, padding: 24, maxWidth: 480, width: '100%' }}>
            <h3 style={{ marginTop: 0 }}>Rechazar solicitud</h3>
            <p style={{ fontSize: 14 }}>
              ¿Rechazar la solicitud de <strong style={{ color: colors.danger }}>{rejectTarget.display_name}</strong> para liderar{' '}
              <strong style={{ color: colors.danger }}>{rejectTarget.alliance_name}</strong>?
            </p>
            <label style={labelStyle}>Motivo (opcional)</label>
            <TextArea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} rows={3} style={{ width: '100%' }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <Button variant="danger" onClick={confirmReject} disabled={busy}>Rechazar</Button>
              <Button variant="ghost" onClick={() => setRejectTarget(null)}>Cancelar</Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal invite generado */}
      {inviteModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1001, padding: 16 }}>
          <div style={{ background: colors.card, border: `1px solid ${colors.accent}`, borderRadius: 16, padding: 24, maxWidth: 440, width: '100%', textAlign: 'center' }}>
            <h3 style={{ marginTop: 0 }}>✓ Código de invitación generado</h3>
            <p style={{ fontSize: 14 }}>{inviteModal.player} — <strong>{inviteModal.alliance}</strong></p>
            <div style={{ background: colors.bg, border: `1px dashed ${colors.accent}`, borderRadius: 10, padding: '14px 20px', margin: '14px 0', fontFamily: 'monospace', fontSize: 22, letterSpacing: 2, color: colors.accent, fontWeight: 700 }}>
              {inviteModal.code}
            </div>
            <p style={{ fontSize: 12, color: colors.muted }}>Válido por 7 días. Compártelo solo con el líder.</p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
              <Button onClick={copyInviteCode}>Copiar código</Button>
              <Button variant="ghost" onClick={() => setInviteModal(null)}>Cerrar</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminLeaderRequestsPage() {
  return (
    <AdminGate staffOnly>
      <LeaderRequests />
    </AdminGate>
  );
}
