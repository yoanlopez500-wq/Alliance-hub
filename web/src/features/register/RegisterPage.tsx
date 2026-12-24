import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { publicAnonDb as publicDb, getSessionToken } from '../../lib/api';
import { usePlayerSession, useAnyPlayerId, getStoredPlayerName } from '../../lib/playerSession';
import { consentHash, getSanctionSummary, hasRuleConsent, setRuleConsent, type SanctionSummary } from '../../lib/sanctions';
import { colors, styles } from '../../theme';
import Button from '../../components/Button';
import RulesBlocksView from '../../components/RulesBlocksView';
import Loader from '../../components/Loader';
import PushToggle from '../../components/PushToggle';
import { isUuid, matchPath } from '../../lib/slugs';
import { buildRuleBlocks, rulesFingerprint as makeRulesFingerprint } from '../../lib/rulesAcceptance';
import { matchDateLabel, STATUS_LABELS } from '../../lib/format';

interface MatchInfo {
  id: string;
  slug: string | null;
  name: string;
  status: string;
  match_type: string;
  requires_approval: boolean;
  alliance_id: string | null;
  alliance_name?: string;
  use_global_rules?: boolean;
  rules_alliance_id?: string | null;
  custom_rules_text?: string | null;
  is_private?: boolean;
  starts_at?: string | null; starts_mode?: string | null;
  starts_label?: string | null; map_name?: string | null;
  game_speed?: string | null; image_url?: string | null;
}

type RegStatus = 'confirmed' | 'approved' | 'pending' | 'rejected' | null;

/** RegisterPage — puerto de register/index.js (registro de jugador a partida). */
export default function RegisterPage() {
  const { session, loading } = usePlayerSession();
  const anyPlayerId = useAnyPlayerId();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // ?match=<slug-con-nombre> (antes uuid; el uuid viejo sigue valiendo
  // y se canonicaliza al slug).
  const matchParam = params.get('match');
  const shareToken = params.get('token')
    || (matchParam && typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem(`ah_token_${matchParam}`) : null);
  const [resolvedMatchId, setResolvedMatchId] = useState<string | null>(
    matchParam && isUuid(matchParam) ? matchParam : null,
  );
  const matchId = resolvedMatchId;
  const [privateGate, setPrivateGate] = useState(false);
  useEffect(() => {
    if (!matchParam) return;
    let cancelled = false;
    (async () => {
      const { data } = await publicDb.rpc('public_match_get', {
        p_ref: matchParam, p_share_token: shareToken,
        p_player_token: getSessionToken(),
      });
      if (cancelled) return;
      const payload = data as {
        found: boolean; private?: boolean;
        match?: { id: string; slug: string | null };
      } | null;
      if (!payload?.found) { setMatchNotFound(true); setPageLoading(false); return; }
      if (payload.private || !payload.match) {
        setPrivateGate(true); setPageLoading(false); return;
      }
      setResolvedMatchId(payload.match.id);
      if (payload.match.slug && matchParam !== payload.match.slug) {
        navigate(`/registro?match=${payload.match.slug}`, { replace: true });
      }
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [matchParam, shareToken, navigate]);

  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [regStatus, setRegStatus] = useState<RegStatus>(null);
  const [sanction, setSanction] = useState<SanctionSummary | null>(null);
  const [showCredentials, setShowCredentials] = useState(false);
  const [creds, setCreds] = useState<{ game_id: string | null; password: string | null } | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentScrolled, setConsentScrolled] = useState(false);
  const [ruleBlocks, setRuleBlocks] = useState<{ heading: string; content: string }[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [matchNotFound, setMatchNotFound] = useState(false);

  const playerId = session?.playerId ?? null;
  const displayName = getStoredPlayerName() || (playerId ? 'Jugador ' + playerId : '');
  // Huella del documento de reglas: misma formula que GamePage, asi el
  // consentimiento dado al inscribirse vale tambien en la pagina de la partida.
  const rulesFingerprint = makeRulesFingerprint(ruleBlocks);

  useEffect(() => {
    if (loading || !playerId || !matchId) return;
    (async () => {
      try {
        // Chequeo de sanción
        const { data: player } = await publicDb.from('players')
          .select('status, banned_until, suspended_until, suspension_reason')
          .eq('id', playerId).maybeSingle();
        const summary = getSanctionSummary(player);
        setSanction(summary);

        if (summary.isSanctioned) { setPageLoading(false); return; }

        // Ficha + mi inscripción por RPC (privada exige token).
        const { data: got } = await publicDb.rpc('public_match_get', {
          p_ref: matchId, p_share_token: shareToken,
          p_player_token: getSessionToken(),
        });
        const payload = got as {
          found: boolean; private?: boolean;
          my_reg_status?: RegStatus; match?: MatchInfo;
        } | null;
        if (payload?.private) { setPrivateGate(true); return; }
        const st = payload?.my_reg_status ?? null;
        setRegStatus(st);
        const m = payload?.match ?? null;
        if (m) {
          const mi = m as MatchInfo;
          if (mi.alliance_id) {
            const { data: alli } = await publicDb.from('alliances').select('name').eq('id', mi.alliance_id).maybeSingle();
            mi.alliance_name = (alli as { name: string } | null)?.name;
          }
          setMatch(mi);

          const blocks = buildRuleBlocks({
            useGlobalRules: mi.use_global_rules,
            allianceName: mi.alliance_name,
            rulesAllianceId: mi.rules_alliance_id,
            customRulesText: mi.custom_rules_text,
          });
          setRuleBlocks(blocks);
          const fp = makeRulesFingerprint(blocks);

          // Credenciales si ya está aprobado/confirmado
          if (st === 'confirmed' || st === 'approved') {
            if (!mi.requires_approval || st === 'approved' || st === 'confirmed') {
              if (hasRuleConsent(playerId, matchId, fp)) {
                setShowCredentials(true);
                const { data: credData } = await publicDb.rpc('match_credentials', {
                  p_match_id: matchId, p_token: getSessionToken(), p_share_token: shareToken,
                });
                setCreds((credData as typeof creds) ?? null);
              }
              else setConsentOpen(true);
            }
          }
        }
      } catch (e) {
        console.error('[Register]', e);
        setError('Error cargando la información de la partida.');
      } finally {
        setPageLoading(false);
      }
    })();
  }, [loading, playerId, matchId, shareToken]);

  if (!matchParam) return <Navigate to="/" replace />;
  if (!loading && !session) return <Navigate to={`/login?redirect=${encodeURIComponent(`/registro?match=${matchParam}`)}`} replace />;

  async function doRegister() {
    if (!playerId || !matchId || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const { data: regStatus, error: rpcErr } = await publicDb.rpc('player_register_match', {
        p_match_id: matchId,
        p_player_id: playerId,
        p_token: getSessionToken() || '',
        p_rules_fingerprint: consentHash(playerId, matchId, rulesFingerprint),
        p_share_token: shareToken,
      });
      if (rpcErr) throw rpcErr;
      setRuleConsent(playerId, matchId, rulesFingerprint);
      try { localStorage.setItem('ah2_last_registered_match', matchId); } catch { /* noop */ }

      if (regStatus === 'pending' || match?.requires_approval) {
        // Vs de alianzas: externo a ambas queda aplicado, pendiente de
        // confirmación; no entra en plantilla hasta que un admin lo apruebe.
        setSuccess('⏳ Solicitud enviada. Quedas pendiente de confirmación: un admin debe aprobarte y asignarte equipo antes de entrar en la plantilla.');
        setRegStatus('pending');
      } else {
        setSuccess('✓ ¡Registrado! Redirigiendo…');
        setRegStatus('confirmed');
        setTimeout(() => navigate(match ? matchPath(match) : '/partidas'), 1500);
      }
    } catch (e: any) {
      setError('✖ Error: ' + (e.message || 'desconocido'));
    } finally {
      setSubmitting(false);
    }
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (sanction?.isSanctioned) { setError('✖ ' + sanction.reason); return; }
    if (!match) { setError('✖ La información de la partida no está lista.'); return; }
    if (!playerId || !matchId) { setError('✖ Sesión o partida no encontrada.'); return; }
    if (hasRuleConsent(playerId, matchId, rulesFingerprint)) doRegister();
    else { setConsentChecked(false); setConsentScrolled(false); setConsentOpen(true); }
  }

  if (privateGate) return (
    <div style={{ textAlign: 'center', padding: 48 }}>
      <div style={{ fontSize: 32, marginBottom: 12 }}>🔒</div>
      <p style={{ color: colors.danger, fontWeight: 700 }}>Partida privada</p>
      <p style={{ color: colors.muted }}>Necesitas el enlace de invitación completo para inscribirte.</p>
    </div>
  );
  if (matchNotFound) return <div style={{ textAlign: 'center', padding: 48 }}><p style={{ color: colors.danger }}>Partida no encontrada</p></div>;
  if (loading || pageLoading) return <Loader />;

  const banned = sanction?.isSanctioned;

  return (
    <div style={{ maxWidth: 640, margin: '40px auto', padding: '0 16px' }}>
      <div style={{ ...styles.card, padding: 32 }}>
        {/* Banner de baneo */}
        {banned && (
          <div style={{ textAlign: 'center', padding: '20px 0' }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>🚫</div>
            <h2 style={{ color: colors.danger, margin: 0 }}>Cuenta restringida</h2>
            <p style={{ color: colors.muted, marginTop: 8 }}>{sanction?.reason || 'Has recibido una sanción.'}</p>
            <p style={{ color: colors.warning, fontSize: 14 }}>Tiempo restante: {sanction?.remainingText}</p>
          </div>
        )}

        {/* Info del jugador */}
        {!banned && (regStatus === null || regStatus === 'rejected') && (
          <div style={{ marginBottom: 20, textAlign: 'center' }}>
            <p style={{ fontWeight: 700, fontSize: 18, margin: 0 }}>{displayName}</p>
            <p style={{ color: colors.muted, fontSize: 13, margin: '4px 0 0' }}>ID: {playerId}</p>
          </div>
        )}

        {/* Info de la partida */}
        {!banned && match && (regStatus === null || regStatus === 'rejected') && (
          <div style={{ background: colors.cardAlt, borderRadius: 10, padding: '12px 16px', marginBottom: 20, fontSize: 14 }}>
            {match.image_url && (
              <img src={match.image_url} alt="" style={{ width: '100%', borderRadius: 8, marginBottom: 8, display: 'block' }} />
            )}
            <strong>{match.name}</strong>
            {match.alliance_name ? ` (${match.alliance_name})` : ''}
            <span style={{ color: colors.muted, marginLeft: 8, fontSize: 12 }}>
              {match.match_type} · {STATUS_LABELS[match.status] ?? match.status}
              {match.is_private ? ' · 🔒 Privada' : ''}
            </span>
            <div style={{ color: colors.muted, fontSize: 13, marginTop: 4 }}>
              📅 {matchDateLabel(match)}
              {match.map_name ? ` · 🗺️ ${match.map_name}` : ''}
              {match.game_speed ? ` · ⏩ ${match.game_speed}` : ''}
            </div>
          </div>
        )}

        {error && <div style={{ color: colors.danger, marginBottom: 12 }}>{error}</div>}
        {success && <div style={{ color: colors.success, marginBottom: 12 }}>{success}</div>}

        {/* Ya registrado */}
        {!banned && (regStatus === 'confirmed' || regStatus === 'approved') && (
          <div style={{ textAlign: 'center' }}>
            <p style={{ color: colors.success, fontWeight: 700 }}>✓ Ya estás registrado en esta partida.</p>
            {showCredentials && match && (
              <div style={{ background: colors.cardAlt, borderRadius: 10, padding: 16, marginTop: 16, textAlign: 'left' }}>
                <h4 style={{ margin: '0 0 10px', color: colors.accent }}>Credenciales de la partida</h4>
                <p style={{ fontSize: 14, margin: '4px 0' }}><strong>ID de partida:</strong> <code style={{ color: colors.info }}>{creds?.game_id || '---'}</code></p>
                <p style={{ fontSize: 14, margin: '4px 0' }}><strong>Contraseña:</strong> <code style={{ color: colors.info }}>{creds?.password || '---'}</code></p>
              </div>
            )}
            {anyPlayerId && <div style={{ marginTop: 16 }}><PushToggle playerId={anyPlayerId} /></div>}
          </div>
        )}

        {/* Esperando aprobación */}
        {!banned && regStatus === 'pending' && (
          <div style={{ textAlign: 'center', color: colors.warning }}>
            <p style={{ fontWeight: 700 }}>⏳ Tu solicitud está pendiente de aprobación.</p>
          </div>
        )}

        {/* Rechazado */}
        {!banned && regStatus === 'rejected' && (
          <div style={{ textAlign: 'center' }}>
            <p style={{ color: colors.danger }}>✖ Tu solicitud fue rechazada.</p>
          </div>
        )}

        {/* Formulario de registro */}
        {!banned && regStatus === null && match && (
          <>
            {match.status !== 'open' ? (
              <p style={{ color: colors.danger, textAlign: 'center' }}>✖ Esta partida no está abierta para registro.</p>
            ) : (
              <form onSubmit={onSubmit} style={{ textAlign: 'center' }}>
                <Button type="submit" disabled={submitting}>{submitting ? 'Registrando…' : 'Registrarme en la partida'}</Button>
              </form>
            )}
          </>
        )}

        {!banned && !match && !error && <Loader />}
      </div>

      {/* Modal consentimiento */}
      {consentOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }} onClick={() => setConsentOpen(false)}>
          <div style={{ ...styles.card, maxWidth: 560, width: '100%', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ color: colors.text, marginTop: 0 }}>📜 Reglamento de la partida</h3>
            <div
              ref={(el) => {
                // Fix: documento corto = sin overflow = el evento scroll jamas
                // dispara y el boton quedaba bloqueado. Sin overflow => leido.
                if (el && el.scrollHeight <= el.clientHeight + 20) setConsentScrolled(true);
              }}
              onScroll={(e) => {
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 20) setConsentScrolled(true);
              }}
              style={{ overflowY: 'auto', flex: 1, minHeight: 200, color: colors.muted, fontSize: 14, lineHeight: 1.6, paddingRight: 6 }}
            >
              <RulesBlocksView blocks={ruleBlocks} />
              <p style={{ marginBottom: 0 }}>Marca la casilla para aceptar las reglas generales de AllianceHub y, si las hay, las de la alianza y las exclusivas de este evento.</p>
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '12px 0', color: colors.text, fontSize: 14 }}>
              <input type="checkbox" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} />
              Acepto las reglas generales y las de este evento
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setConsentOpen(false)}>Cancelar</Button>
              <Button
                disabled={!consentChecked}
                onClick={() => {
                  setConsentOpen(false);
                  setRuleConsent(playerId!, matchId!, rulesFingerprint);
                  if (regStatus === 'confirmed' || regStatus === 'approved') {
                    setShowCredentials(true);
                    publicDb.rpc('match_credentials', {
                      p_match_id: matchId, p_token: getSessionToken(), p_share_token: shareToken,
                    }).then(({ data: credData }) => setCreds((credData as typeof creds) ?? null));
                  }
                  else doRegister();
                }}
              >
                Aceptar y continuar
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
