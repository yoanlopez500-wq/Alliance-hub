import { useCallback, useEffect, useState } from 'react';
import { publicDb } from '../../lib/api';
import { colors, styles } from '../../theme';
import { formatDateTime } from '../../lib/format';
import Button from '../../components/Button';
import { Input, Select, TextArea } from '../../components/Field';
import Loader from '../../components/Loader';
import {
  CASE_STATUS, SANCTION_CATEGORIES, SANCTION_LEVELS, categoryLabel,
  isGraveSanction, requiredSignatures, sanctionConsequenceText,
} from '../../lib/sanctions';
import { signedEvidenceUrl } from '../../lib/image';

type AnyObj = Record<string, any>;
const label: React.CSSProperties = { display: 'block', fontSize: 13, color: colors.muted, margin: '10px 0 4px' };
const chip = (color: string): React.CSSProperties => ({
  fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 999,
  background: `${color}22`, color,
});

/**
 * AdminCasos — expediente de transparencia: crear casos, admitir (48 h),
 * abrir defensa (72 h), deliberar, resolver con sanción transaccional,
 * moderar capturas, resolver apelaciones y revocar limpiando ranking.
 * Firmas: Yoan en leves; Yoan + Sergio en graves (la BD lo exige).
 */
export default function AdminCasesPage() {
  const [cases, setCases] = useState<AnyObj[] | null>(null);
  const [sanctions, setSanctions] = useState<AnyObj[]>([]);
  const [appeals, setAppeals] = useState<AnyObj[]>([]);
  const [pendingContribs, setPendingContribs] = useState<AnyObj[]>([]);
  const [matches, setMatches] = useState<AnyObj[]>([]);
  const [selected, setSelected] = useState<AnyObj | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Crear caso
  const [newMatch, setNewMatch] = useState('');
  const [newAccused, setNewAccused] = useState('');
  const [newConduct, setNewConduct] = useState('');
  const [newCategory, setNewCategory] = useState('otro');
  const [newRule, setNewRule] = useState('');
  const [newFacts, setNewFacts] = useState('');
  const [newReferee, setNewReferee] = useState('');
  const [newOpen, setNewOpen] = useState(true);

  // Transición / declaración
  const [statement, setStatement] = useState('');
  const [signYoan, setSignYoan] = useState(true);
  const [signSergio, setSignSergio] = useState(false);
  const signatures = [...(signYoan ? ['Yoan'] : []), ...(signSergio ? ['Sergio'] : [])];

  // Sanción
  const [level, setLevel] = useState(1);
  const [penalty, setPenalty] = useState('10');
  const [nullified, setNullified] = useState('0');
  const [suspDays, setSuspDays] = useState('7');
  const [permanent, setPermanent] = useState(false);
  const [sanctionReason, setSanctionReason] = useState('');
  const [beneficiary, setBeneficiary] = useState('');
  const [beneficiaryPenalty, setBeneficiaryPenalty] = useState('0');
  const [beneficiaryNullified, setBeneficiaryNullified] = useState('0');

  const load = useCallback(async () => {
    try {
      const [c, s, a, pc, m] = await Promise.all([
        publicDb.from('match_cases').select('*').order('created_at', { ascending: false }).limit(100),
        publicDb.from('sanctions').select('*').order('created_at', { ascending: false }).limit(100),
        publicDb.from('sanction_appeals').select('*').eq('status', 'pending').order('filed_at'),
        publicDb.from('case_contributions').select('*').eq('status', 'pending_moderation').order('created_at'),
        publicDb.from('matches').select('id, name, status').order('created_at', { ascending: false }).limit(50),
      ]);
      if (c.error) throw c.error;
      setCases((c.data as AnyObj[]) || []);
      setSanctions((s.data as AnyObj[]) || []);
      setAppeals((a.data as AnyObj[]) || []);
      setPendingContribs((pc.data as AnyObj[]) || []);
      setMatches((m.data as AnyObj[]) || []);
      setSelected((prev) => prev
        ? ((c.data as AnyObj[]) || []).find((x) => x.id === prev.id) ?? prev : prev);
    } catch (e: any) {
      setError(e.message || 'Error cargando casos');
      setCases([]);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function run(fn: () => Promise<void>, ok: string) {
    setBusy(true); setError(''); setMsg('');
    try { await fn(); setMsg(ok); await load(); }
    catch (e: any) { setError(e.message || 'Error'); }
    finally { setBusy(false); }
  }

  const grave = isGraveSanction({
    level, penalty_pct: Number(penalty) || 0, permanent,
    category: selected?.category,
  });

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px' }}>
      <h1 style={{ fontSize: 28, margin: '0 0 4px', color: colors.text }}>⚖️ Casos y expediente</h1>
      <p style={{ color: colors.muted, marginTop: 0 }}>
        Transparencia por partida: admisión 48 h, defensa 72 h, apelación 7 días.
        Descuento solo del evento; suspensión 7/30/90; permanente solo grave reincidente.
      </p>
      {msg && <p style={{ color: colors.success }}>{msg}</p>}
      {error && <p style={{ color: colors.danger }}>{error}</p>}

      <div style={{ ...styles.card, marginBottom: 16 }}>
        <strong style={{ color: colors.text }}>Firmas para resoluciones y sanciones</strong>
        <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
          <label style={{ color: colors.text, fontSize: 14 }}>
            <input type="checkbox" checked={signYoan} onChange={(e) => setSignYoan(e.target.checked)} /> Yoan
          </label>
          <label style={{ color: colors.text, fontSize: 14 }}>
            <input type="checkbox" checked={signSergio} onChange={(e) => setSignSergio(e.target.checked)} /> Sergio
            <span style={{ color: colors.muted }}> (obligatorio en graves)</span>
          </label>
        </div>
      </div>

      {appeals.length > 0 && (
        <div style={{ ...styles.card, marginBottom: 16, borderColor: colors.purple }}>
          <h3 style={{ color: colors.text, marginTop: 0 }}>↩️ Apelaciones pendientes ({appeals.length})</h3>
          {appeals.map((a) => {
            const s = sanctions.find((x) => x.id === a.sanction_id);
            return (
              <div key={a.id} style={{ borderTop: `1px solid ${colors.border}`, paddingTop: 10, marginTop: 10 }}>
                <p style={{ color: colors.text, margin: '0 0 4px', fontSize: 14 }}>
                  Jugador {a.player_id} · {formatDateTime(a.filed_at)}
                  {a.pauses_suspension ? ' · suspensión pausada' : ' · sin pausa'}
                  {s ? ` · ${sanctionConsequenceText(s)}` : ''}
                </p>
                <p style={{ color: colors.muted, fontSize: 14, whiteSpace: 'pre-wrap' }}>{a.reason}</p>
                <TextArea rows={2} placeholder="Resolución escrita de la apelación"
                  value={statement} onChange={(e) => setStatement(e.target.value)} />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  <Button disabled={busy || !statement.trim()} onClick={() => run(async () => {
                    const { error: e } = await publicDb.rpc('admin_resolve_appeal', {
                      p_appeal_id: a.id, p_accepted: true,
                      p_resolution: statement, p_signed_by: signatures,
                    });
                    if (e) throw e; setStatement('');
                  }, '✓ Apelación aceptada: sanción revocada y ranking limpio.')}>
                    Aceptar y revocar
                  </Button>
                  <Button variant="ghost" disabled={busy || !statement.trim()} onClick={() => run(async () => {
                    const { error: e } = await publicDb.rpc('admin_resolve_appeal', {
                      p_appeal_id: a.id, p_accepted: false,
                      p_resolution: statement, p_signed_by: signatures,
                    });
                    if (e) throw e; setStatement('');
                  }, '✓ Apelación rechazada: sanción firme.')}>
                    Rechazar (firme)
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pendingContribs.length > 0 && (
        <div style={{ ...styles.card, marginBottom: 16, borderColor: colors.warning }}>
          <h3 style={{ color: colors.text, marginTop: 0 }}>🖼 Capturas en moderación previa ({pendingContribs.length})</h3>
          {pendingContribs.map((ct) => (
            <ModerationRow key={ct.id} ct={ct} busy={busy} run={run} />
          ))}
        </div>
      )}

      <div style={{ ...styles.card, marginBottom: 16 }}>
        <h3 style={{ color: colors.text, marginTop: 0 }}>Crear caso</h3>
        <span style={label}>Partida</span>
        <Select value={newMatch} onChange={(e) => setNewMatch(e.target.value)}>
          <option value="">Elige partida…</option>
          {matches.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.status})</option>)}
        </Select>
        <span style={label}>ID de juego del acusado</span>
        <Input value={newAccused} onChange={(e) => setNewAccused(e.target.value)} inputMode="numeric" />
        <span style={label}>Conducta presunta</span>
        <Input value={newConduct} onChange={(e) => setNewConduct(e.target.value)} />
        <span style={label}>Categoría</span>
        <Select value={newCategory} onChange={(e) => setNewCategory(e.target.value)}>
          {SANCTION_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select>
        <span style={label}>Regla citada</span>
        <Input value={newRule} onChange={(e) => setNewRule(e.target.value)} />
        <span style={label}>Hechos alegados (lenguaje neutro)</span>
        <TextArea rows={3} value={newFacts} onChange={(e) => setNewFacts(e.target.value)} />
        <span style={label}>Árbitro asignado</span>
        <Input value={newReferee} onChange={(e) => setNewReferee(e.target.value)} placeholder="Nombre" />
        <label style={{ display: 'flex', gap: 8, color: colors.text, fontSize: 14, margin: '10px 0' }}>
          <input type="checkbox" checked={newOpen} onChange={(e) => setNewOpen(e.target.checked)} />
          Abrir directamente a defensa y pruebas (72 h)
        </label>
        <Button disabled={busy || !newMatch || !newAccused || !newFacts.trim()}
          onClick={() => run(async () => {
            const { error: e } = await publicDb.rpc('admin_create_case', {
              p_match_id: newMatch, p_accused_player_id: Number(newAccused),
              p_conduct: newConduct, p_category: newCategory,
              p_rule_ref: newRule || null, p_facts: newFacts,
              p_referee_name: newReferee || null, p_reporter_name: null,
              p_confidential: false, p_open_defense: newOpen,
            });
            if (e) throw e;
            setNewFacts(''); setNewConduct('');
          }, '✓ Caso creado en el expediente de la partida.')}>
          Crear caso
        </Button>
      </div>

      <h3 style={{ color: colors.text }}>Casos</h3>
      {cases === null ? <Loader /> : cases.length === 0
        ? <p style={{ color: colors.muted }}>Sin casos todavía.</p>
        : cases.map((c) => {
          const st = CASE_STATUS[c.status] ?? { label: c.status, color: colors.muted };
          const isSel = selected?.id === c.id;
          return (
            <div key={c.id} style={{ ...styles.card, marginBottom: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <strong style={{ color: colors.accent }}>{c.code}</strong>
                <span style={chip(st.color)}>{st.label}</span>
                <span style={chip(colors.muted)}>{categoryLabel(c.category)}</span>
                <span style={{ color: colors.text, fontSize: 14 }}>
                  {c.accused_name} (ID {c.accused_player_id}) · {c.conduct}
                </span>
                <Button variant="ghost" style={{ marginLeft: 'auto', padding: '6px 12px', fontSize: 12 }}
                  onClick={() => setSelected(isSel ? null : c)}>
                  {isSel ? 'Cerrar' : 'Gestionar'}
                </Button>
              </div>
              <p style={{ color: colors.muted, fontSize: 12, margin: '6px 0 0' }}>
                {matches.find((m) => m.id === c.match_id)?.name || c.match_id}
                {' · '}{formatDateTime(c.created_at)}
                {c.referee_name ? ` · Árbitro: ${c.referee_name}` : ''}
                {c.reporter_confidential ? ' · denunciante confidencial' : ''}
              </p>
              {isSel && (
                <div style={{ marginTop: 12 }}>
                  <p style={{ color: colors.muted, fontSize: 14, whiteSpace: 'pre-wrap' }}>{c.facts}</p>
                  <span style={label}>Declaración del árbitro (firmada, no editable; correcciones = nueva declaración)</span>
                  <TextArea rows={3} value={statement} onChange={(e) => setStatement(e.target.value)}
                    placeholder="Admisión, medida cautelar, archivo, absolución…" />
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0' }}>
                    {([
                      ['admission', 'Admitir a revisión'],
                      ['open_defense', 'Abrir defensa 72 h'],
                      ['deliberation', 'Deliberación'],
                      ['resolved', 'Resolver sin sanción'],
                      ['archived', 'Archivar sin sanción'],
                      ['firm', 'Marcar firme'],
                    ] as [string, string][]).map(([status, text]) => (
                      <Button key={status} variant="ghost" disabled={busy}
                        onClick={() => run(async () => {
                          const { error: e } = await publicDb.rpc('admin_case_transition', {
                            p_case_id: c.id, p_status: status,
                            p_statement: statement || null, p_signed_by: signatures,
                            p_referee_name: newReferee || null,
                          });
                          if (e) throw e; setStatement('');
                        }, `✓ Caso ${c.code}: ${text}.`)}>
                        {text}
                      </Button>
                    ))}
                  </div>

                  <div style={{ border: `1px solid ${colors.danger}`, borderRadius: 10, padding: 12 }}>
                    <strong style={{ color: colors.text }}>Aplicar sanción de este caso</strong>
                    <span style={label}>Nivel</span>
                    <Select value={level} onChange={(e) => {
                      const lv = Number(e.target.value); setLevel(lv);
                      setPenalty(lv === 1 ? '10' : lv === 2 ? '30' : lv === 3 ? '100' : '0');
                      setPermanent(lv === 5);
                    }}>
                      {SANCTION_LEVELS.map((l) => (
                        <option key={l.level} value={l.level}>{l.level} · {l.label}</option>
                      ))}
                    </Select>
                    <p style={{ color: colors.muted, fontSize: 12 }}>
                      {SANCTION_LEVELS.find((l) => l.level === level)?.hint}
                      {' · Firmas exigidas: '}{requiredSignatures({
                        level, penalty_pct: Number(penalty) || 0, permanent, category: c.category,
                      }).join(' + ')}{grave && !signSergio ? ' ⚠️ falta Sergio' : ''}
                    </p>
                    <span style={label}>Descuento % solo de este evento</span>
                    <Input value={penalty} onChange={(e) => setPenalty(e.target.value)} inputMode="decimal" />
                    <span style={label}>Bajas anuladas del evento</span>
                    <Input value={nullified} onChange={(e) => setNullified(e.target.value)} inputMode="numeric" />
                    {level === 4 && (
                      <>
                        <span style={label}>Suspensión</span>
                        <Select value={suspDays} onChange={(e) => setSuspDays(e.target.value)}>
                          <option value="7">7 días</option>
                          <option value="30">30 días</option>
                          <option value="90">90 días</option>
                        </Select>
                      </>
                    )}
                    <span style={label}>Motivo / hechos probados</span>
                    <TextArea rows={3} value={sanctionReason}
                      onChange={(e) => setSanctionReason(e.target.value)} />
                    <span style={label}>Beneficiario inocente (ID, opcional): pierde la ventaja sin castigo</span>
                    <Input value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} inputMode="numeric" />
                    {beneficiary && (
                      <div style={{ display: 'flex', gap: 8 }}>
                        <div style={{ flex: 1 }}>
                          <span style={label}>% ventaja anulada</span>
                          <Input value={beneficiaryPenalty} onChange={(e) => setBeneficiaryPenalty(e.target.value)} />
                        </div>
                        <div style={{ flex: 1 }}>
                          <span style={label}>Bajas anuladas</span>
                          <Input value={beneficiaryNullified} onChange={(e) => setBeneficiaryNullified(e.target.value)} />
                        </div>
                      </div>
                    )}
                    <Button disabled={busy || !sanctionReason.trim()}
                      onClick={() => run(async () => {
                        const { error: e } = await publicDb.rpc('admin_apply_sanction', {
                          p_player_id: c.accused_player_id,
                          p_scope: level >= 4 ? 'global' : 'event',
                          p_match_id: c.match_id, p_alliance_id: null, p_case_id: c.id,
                          p_level: level, p_category: c.category, p_conduct: c.conduct,
                          p_rule_ref: c.rule_ref, p_reason: sanctionReason,
                          p_penalty_pct: Number(penalty) || 0,
                          p_kills_nullified: Number(nullified) || 0,
                          p_suspension_days: level === 4 ? Number(suspDays) : null,
                          p_permanent: level === 5,
                          p_signed_by: signatures, p_evidence_urls: [],
                          p_strike_type_id: null,
                          p_beneficiary_player_id: beneficiary ? Number(beneficiary) : null,
                          p_beneficiary_penalty_pct: Number(beneficiaryPenalty) || 0,
                          p_beneficiary_kills_nullified: Number(beneficiaryNullified) || 0,
                        });
                        if (e) throw e; setSanctionReason('');
                      }, '✓ Sanción aplicada en una transacción: expediente, ranking y bloqueo por ID actualizados.')}>
                      Aplicar sanción firmada
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}

      <h3 style={{ color: colors.text, marginTop: 24 }}>Sanciones recientes</h3>
      {sanctions.length === 0
        ? <p style={{ color: colors.muted }}>Sin sanciones.</p>
        : sanctions.map((s) => (
          <div key={s.id} style={{ ...styles.card, marginBottom: 10 }}>
            <p style={{ margin: 0, color: colors.text, fontSize: 14 }}>
              <strong>{s.player_name || s.player_id}</strong> (ID {s.player_id}) · Nivel {s.level}
              {' · '}{categoryLabel(s.category)} · {s.scope}
              {' · '}<span style={{ color: s.status === 'revoked' ? colors.success : colors.danger }}>{s.status}</span>
            </p>
            <p style={{ margin: '4px 0', color: colors.muted, fontSize: 13 }}>
              {sanctionConsequenceText(s)} · {formatDateTime(s.created_at)}
              {s.signed_by?.length ? ` · Firmado: ${s.signed_by.join(' + ')}` : ''}
              {s.ends_at ? ` · Vence: ${formatDateTime(s.ends_at)}` : ''}
              {s.suspension_paused ? ' · Pausada por apelación' : ''}
            </p>
            <p style={{ margin: '0 0 8px', color: colors.muted, fontSize: 13 }}>{s.reason}</p>
            {s.status === 'active' && (
              <Button variant="ghost" disabled={busy} style={{ padding: '6px 12px', fontSize: 12 }}
                onClick={() => {
                  const reason = window.prompt('Motivo de la revocación') || '';
                  if (!reason) return;
                  run(async () => {
                    const { error: e } = await publicDb.rpc('admin_revoke_sanction', {
                      p_sanction_id: s.id, p_reason: reason, p_signed_by: signatures,
                    });
                    if (e) throw e;
                  }, '✓ Sanción revocada: ranking, snapshot y bloqueo limpios en el acto.');
                }}>
                Revocar
              </Button>
            )}
          </div>
        ))}
    </div>
  );
}

function ModerationRow({ ct, busy, run }: {
  ct: AnyObj; busy: boolean;
  run: (fn: () => Promise<void>, ok: string) => Promise<void>;
}) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    (async () => {
      const out: string[] = [];
      for (const p of ct.image_paths || []) {
        const u = await signedEvidenceUrl(p);
        if (u) out.push(u);
      }
      setUrls(out);
    })();
  }, [ct]);
  return (
    <div style={{ borderTop: `1px solid ${colors.border}`, paddingTop: 10, marginTop: 10 }}>
      <p style={{ color: colors.text, fontSize: 14, margin: '0 0 4px' }}>
        {ct.kind} · {ct.author_name} (ID {ct.author_player_id}) · {formatDateTime(ct.created_at)}
      </p>
      <p style={{ color: colors.muted, fontSize: 14, whiteSpace: 'pre-wrap' }}>{ct.body}</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {urls.map((u) => (
          <a key={u} href={u} target="_blank" rel="noreferrer">
            <img src={u} alt="Captura en moderación"
              style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8 }} />
          </a>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <Button disabled={busy} onClick={() => run(async () => {
          const { error: e } = await publicDb.rpc('admin_moderate_contribution', {
            p_contribution_id: ct.id, p_approve: true, p_reason: null,
          });
          if (e) throw e;
        }, '✓ Capturas aprobadas y visibles en el expediente.')}>Aprobar capturas</Button>
        <Button variant="ghost" disabled={busy} onClick={() => run(async () => {
          const { error: e } = await publicDb.rpc('admin_moderate_contribution', {
            p_contribution_id: ct.id, p_approve: false,
            p_reason: window.prompt('Motivo del rechazo') || 'No apta para publicación',
          });
          if (e) throw e;
        }, '✓ Aporte rechazado en moderación.')}>Rechazar</Button>
      </div>
    </div>
  );
}
