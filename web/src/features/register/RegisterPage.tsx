import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { publicDb, getSessionToken } from '../../lib/api';
import { usePlayerSession, useAnyPlayerId, getStoredPlayerName } from '../../lib/playerSession';
import { getSanctionSummary, hasRuleConsent, setRuleConsent, type SanctionSummary } from '../../lib/sanctions';
import { colors, styles } from '../../theme';
import Button from '../../components/Button';
import Loader from '../../components/Loader';
import PushToggle from '../../components/PushToggle';
import { isUuid, matchPath } from '../../lib/slugs';

interface MatchInfo {
  id: string;
  slug: string | null;
  name: string;
  status: string;
  match_type: string;
  game_id: string | null;
  password: string | null;
  requires_approval: boolean;
  alliance_id: string | null;
  alliance_name?: string;
  use_global_rules?: boolean;
  rules_alliance_id?: string | null;
  custom_rules_text?: string | null;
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
  const [resolvedMatchId, setResolvedMatchId] = useState<string | null>(
    matchParam && isUuid(matchParam) ? matchParam : null,
  );
  const matchId = resolvedMatchId;
  useEffect(() => {
    if (!matchParam) return;
    let cancelled = false;
    (async () => {
      const { data } = await publicDb.from('matches').select('id, slug')
        .eq(isUuid(matchParam) ? 'id' : 'slug', isUuid(matchParam) ? matchParam : matchParam.toLowerCase())
        .maybeSingle();
      if (cancelled || !data) return;
      const row = data as { id: string; slug: string | null };
      setResolvedMatchId(row.id);
      if (row.slug && matchParam !== row.slug) {
        navigate(`/registro?match=${row.slug}`, { replace: true });
      }
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [matchParam, navigate]);

  const [match, setMatch] = useState<MatchInfo | null>(null);
  const [regStatus, setRegStatus] = useState<RegStatus>(null);
  const [sanction, setSanction] = useState<SanctionSummary | null>(null);
  const [showCredentials, setShowCredentials] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentScrolled, setConsentScrolled] = useState(false);
  const [ruleBlocks, setRuleBlocks] = useState<{ heading: string; content: string }[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);

  const playerId = session?.playerId ?? null;
  const displayName = getStoredPlayerName() || (playerId ? 'Jugador ' + playerId : '');
  // Huella del documento de reglas: misma formula que GamePage, asi el
  // consentimiento dado al inscribirse vale tambien en la pagina de la partida.
  const rulesFingerprint = ruleBlocks.map((b) => `${b.heading}\n${b.content}`).join('\n---\n');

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

        // Registro existente
        const { data: reg } = await publicDb.from('match_registrations')
          .select('status')
          .eq('match_id', matchId)
          .eq('player_id', playerId)
          .maybeSingle();
        const st = (reg as { status: RegStatus } | null)?.status ?? null;
        setRegStatus(st);

        // Datos de la partida
        const { data: m } = await publicDb.from('matches').select('*').eq('id', matchId).maybeSingle();
        if (m) {
          const mi = m as MatchInfo;
          if (mi.alliance_id) {
            const { data: alli } = await publicDb.from('alliances').select('name').eq('id', mi.alliance_id).maybeSingle();
            mi.alliance_name = (alli as { name: string } | null)?.name;
          }
          setMatch(mi);

          // Documento de reglas de la partida (misma composicion que GamePage).
          type Sec = { title: string; content: string };
          const blocks: { heading: string; content: string }[] = [];
          if (mi.use_global_rules) {
            const { data: secs } = await publicDb.from('rule_sections').select('title, content').is('alliance_id', null).eq('is_active', true).order('order_index');
            (secs as Sec[] | null)?.forEach((s) => blocks.push({ heading: `📜 ${s.title}`, content: s.content }));
          }
          if (mi.rules_alliance_id) {
            const { data: secs } = await publicDb.from('rule_sections').select('title, content').eq('alliance_id', mi.rules_alliance_id).eq('is_active', true).order('order_index');
            const list = (secs as Sec[] | null) ?? [];
            if (list.length) {
              blocks.push({ heading: `🛡 Reglamento de ${mi.alliance_name ?? 'la alianza'}`, content: '' });
              list.forEach((s) => blocks.push({ heading: s.title, content: s.content }));
            }
          }
          if (mi.custom_rules_text) {
            blocks.push({ heading: '⚔️ Reglas exclusivas de esta partida', content: mi.custom_rules_text });
          }
          if (!blocks.length) {
            blocks.push({
              heading: '📜 Reglamento de AllianceHub',
              content: 'Al participar en las partidas de AllianceHub aceptas el reglamento completo disponible en la seccion Reglas. Las infracciones son sancionadas con strikes, penalizaciones de kills efectivas o suspensiones segun su gravedad. El uso de multicuentas, exploits o conducta toxica esta prohibido y puede resultar en ban permanente.',
            });
          }
          setRuleBlocks(blocks);
          const fp = blocks.map((b) => `${b.heading}\n${b.content}`).join('\n---\n');

          // Credenciales si ya está aprobado/confirmado
          if (st === 'confirmed' || st === 'approved') {
            if (!mi.requires_approval || st === 'approved' || st === 'confirmed') {
              if (hasRuleConsent(playerId, matchId, fp)) setShowCredentials(true);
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
  }, [loading, playerId, matchId]);

  if (!matchParam) return <Navigate to="/" replace />;
  if (!loading && !session) return <Navigate to="/login" replace />;

  async function doRegister() {
    if (!playerId || !matchId) return;
    setSubmitting(true);
    setError('');
    try {
      const { data: regStatus, error: rpcErr } = await publicDb.rpc('player_register_match', {
        p_match_id: matchId,
        p_player_id: playerId,
        p_token: getSessionToken() || '',
      });
      if (rpcErr) throw rpcErr;
      setRuleConsent(playerId, matchId, rulesFingerprint);
      try { localStorage.setItem('ah2_last_registered_match', matchId); } catch { /* noop */ }

      if (match?.requires_approval) {
        setSuccess('✓ Solicitud enviada. Espera aprobación del admin.');
        setRegStatus('pending');
      } else {
        setSuccess('✓ ¡Registrado! Redirigiendo…');
        setRegStatus('confirmed');
        setTimeout(() => navigate(match ? matchPath(match) : '/partidas'), 1500);
      }
      void regStatus;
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
    if (hasRuleConsent(playerId, matchId)) doRegister();
    else { setConsentChecked(false); setConsentScrolled(false); setConsentOpen(true); }
  }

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
            <strong>{match.name}</strong>
            {match.alliance_name ? ` (${match.alliance_name})` : ''}
            <span style={{ color: colors.muted, marginLeft: 8, fontSize: 12 }}>
              {match.match_type} · {match.status}
            </span>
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
                <p style={{ fontSize: 14, margin: '4px 0' }}><strong>ID de partida:</strong> <code style={{ color: colors.info }}>{match.game_id || '---'}</code></p>
                <p style={{ fontSize: 14, margin: '4px 0' }}><strong>Contraseña:</strong> <code style={{ color: colors.info }}>{match.password || '---'}</code></p>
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
              {ruleBlocks.map((b, i) => (
                <div key={i} style={{ marginBottom: 16 }}>
                  <h4 style={{ color: colors.text, margin: '0 0 6px', fontSize: 14 }}>{b.heading}</h4>
                  {b.content && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{b.content}</p>}
                </div>
              ))}
              <p style={{ marginBottom: 0 }}>Desliza hasta el final y marca la casilla para confirmar que leíste y aceptas el reglamento.</p>
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '12px 0', color: colors.text, fontSize: 14 }}>
              <input type="checkbox" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} />
              He leído y acepto el reglamento
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setConsentOpen(false)}>Cancelar</Button>
              <Button
                disabled={!consentChecked || !consentScrolled}
                onClick={() => {
                  setConsentOpen(false);
                  setRuleConsent(playerId!, matchId!, rulesFingerprint);
                  if (regStatus === 'confirmed' || regStatus === 'approved') setShowCredentials(true);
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
