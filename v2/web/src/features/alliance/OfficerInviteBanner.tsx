import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { edgeCall, getSessionToken, getStoredPlayerId, publicDb } from '../../lib/api';
import { colors } from '../../theme';

type OfficerInvite = {
  code: string;
  role: string;
  alliances: { name: string; tag: string } | null;
};

type PendingNomination = {
  id: string;
  role: string;
  display_title: string | null;
  alliance_id: string;
  allianceName: string;
  allianceTag: string | null;
};

/**
 * Banner de invitacion a oficial/co-lider para la sesion de JUGADOR.
 * El lider genero un codigo (admin_invites) para este player_id; aqui se
 * consulta con el token sellado y se ofrece el registro con el codigo ya
 * llenado, igual que el flujo de cuenta de lider.
 * Ademas muestra los nombramientos directos sin codigo (auto-registro):
 * el lider te nombro y tienes que aceptar desde tu cuenta para crear tu
 * cuenta de oficial y tener permisos.
 */
export default function OfficerInviteBanner() {
  const [invite, setInvite] = useState<OfficerInvite | null>(null);
  const [nomination, setNomination] = useState<PendingNomination | null>(null);
  const active = !!getStoredPlayerId() && !!getSessionToken();

  useEffect(() => {
    if (!active) return;
    let alive = true;
    edgeCall('my-officer-invite', {})
      .then((r) => { if (alive) setInvite((r?.data as OfficerInvite) ?? null); })
      .catch(() => { /* sin banner si falla */ });
    // Nombramiento directo pendiente para este jugador (sin codigo).
    const pid = getStoredPlayerId();
    if (pid) {
      (async () => {
        try {
          const { data } = await publicDb.from('alliance_officers')
            .select('id, role, display_title, alliance_id')
            .eq('player_id', pid)
            .eq('is_active', false)
            .is('auth_user_id', null)
            .order('appointed_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (!alive || !data) return;
          const row = data as { id: string; role: string; display_title: string | null; alliance_id: string };
          const { data: al } = await publicDb.from('alliances')
            .select('name, tag').eq('id', row.alliance_id).maybeSingle();
          if (!alive) return;
          setNomination({
            id: row.id,
            role: row.role,
            display_title: row.display_title,
            alliance_id: row.alliance_id,
            allianceName: (al as { name: string } | null)?.name ?? 'Tu alianza',
            allianceTag: (al as { tag: string | null } | null)?.tag ?? null,
          });
        } catch { /* sin banner si falla */ }
      })();
    }
    return () => { alive = false; };
  }, [active]);

  if (!invite && !nomination) return null;

  const tag = invite?.alliances?.tag ? `[${invite.alliances.tag}] ` : '';
  const roleLabel = invite?.role === 'co_leader' ? '⭐ co-líder' : '🎖 oficial';
  const nomTag = nomination?.allianceTag ? `[${nomination.allianceTag}] ` : '';
  const nomRoleLabel = nomination?.role === 'co_leader' ? '⭐ co-líder' : '🎖 oficial';

  return (
    <>
      {invite && (
        <div style={{
          marginBottom: 20, border: `2px solid ${colors.purple}`, borderRadius: 14, padding: 16,
          background: 'rgba(168,85,247,0.08)',
        }}>
          <h3 style={{ margin: 0, color: colors.text }}>
            🎖 {tag}{invite.alliances?.name ?? 'Tu alianza'} te invitó a ser {roleLabel}
          </h3>
          <p style={{ color: colors.muted, fontSize: 13, margin: '6px 0 10px' }}>
            Completa tu registro — el código de invitación ya está puesto. Al terminar, tu botón 🛡 Admin
            abrirá las herramientas de {invite.role === 'co_leader' ? 'co-líder' : 'oficial'} de tu alianza.
          </p>
          <Link to={`/registro/oficial?code=${invite.code}`} style={{
            display: 'inline-block', background: colors.purple, color: '#fff', fontWeight: 700,
            padding: '9px 16px', borderRadius: 9, textDecoration: 'none', fontSize: 14,
          }}>
            Completar registro →
          </Link>
        </div>
      )}
      {nomination && (
        <div style={{
          marginBottom: 20, border: `2px solid ${colors.purple}`, borderRadius: 14, padding: 16,
          background: 'rgba(168,85,247,0.08)',
        }}>
          <h3 style={{ margin: 0, color: colors.text }}>
            🎖 {nomTag}{nomination.allianceName} te nombró {nomRoleLabel}
            {nomination.display_title ? ` (${nomination.display_title})` : ''}
          </h3>
          <p style={{ color: colors.muted, fontSize: 13, margin: '6px 0 10px' }}>
            Tu líder te nombró sin código de invitación. Acepta para crear tu cuenta de oficial:
            hasta que aceptes, es solo un título sin permisos.
          </p>
          <Link to={`/registro/oficial?nomination=${nomination.id}`} style={{
            display: 'inline-block', background: colors.purple, color: '#fff', fontWeight: 700,
            padding: '9px 16px', borderRadius: 9, textDecoration: 'none', fontSize: 14,
          }}>
            Aceptar y crear mi cuenta →
          </Link>
        </div>
      )}
    </>
  );
}
