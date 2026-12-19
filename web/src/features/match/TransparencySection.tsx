import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { publicDb, getSessionToken } from '../../lib/api';
import { colors, styles } from '../../theme';
import { formatDateTime } from '../../lib/format';
import Button from '../../components/Button';
import { Input, Select, TextArea } from '../../components/Field';
import {
  CASE_STATUS, CASE_TIMELINE, SANCTION_CATEGORIES, categoryLabel,
  sanctionConsequenceText,
} from '../../lib/sanctions';
import { uploadCaseImages, signedEvidenceUrl } from '../../lib/image';
import { playerPath } from '../../lib/slugs';

type AnyObj = Record<string, any>;

const label: React.CSSProperties = { display: 'block', fontSize: 13, color: colors.muted, margin: '10px 0 4px' };
const chip = (color: string): React.CSSProperties => ({
  fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 999,
  background: `${color}22`, color, whiteSpace: 'nowrap',
});

function deadlineText(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return `vencido el ${formatDateTime(iso)}`;
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(h / 24);
  return d > 0 ? `quedan ${d} día(s) ${h % 24} h` : `quedan ${h} h`;
}

function CaseImages({ paths }: { paths: string[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const p of paths || []) {
        const u = await signedEvidenceUrl(p);
        if (alive && u) setUrls((prev) => ({ ...prev, [p]: u }));
      }
    })();
    return () => { alive = false; };
  }, [paths]);
  if (!paths?.length) return null;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
      {paths.map((p) => urls[p] ? (
        <a key={p} href={urls[p]} target="_blank" rel="noreferrer">
          <img src={urls[p]} alt="Captura del caso"
            style={{ width: 104, height: 104, objectFit: 'cover', borderRadius: 8, border: `1px solid ${colors.border}` }} />
        </a>
      ) : (
        <span key={p} style={{ fontSize: 12, color: colors.muted }}>🖼 captura en moderación</span>
      ))}
    </div>
  );
}

function Timeline({ status }: { status: string }) {
  const idx = status === 'archived' ? 1
    : status === 'revoked' || status === 'expired' ? CASE_TIMELINE.length - 1
    : Math.max(0, CASE_TIMELINE.indexOf(status as any));
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', margin: '10px 0' }}>
      {CASE_TIMELINE.map((s, i) => (
        <span key={s} style={{
          fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 999,
          background: i <= idx ? 'rgba(255,143,0,0.18)' : 'rgba(255,255,255,0.05)',
          color: i <= idx ? colors.accent : colors.muted,
        }}>
          {i < idx ? '✓ ' : ''}{CASE_STATUS[s].label.split(' (')[0].split(' ·')[0]}
        </span>
      ))}
      {(status === 'archived' || status === 'revoked' || status === 'expired') && (
        <span style={chip(CASE_STATUS[status].color)}>{CASE_STATUS[status].label}</span>
      )}
    </div>
  );
}

/**
 * Expediente de transparencia de la partida: resumen público neutro y,
 * para inscritos/acusado/denunciante, detalle con defensa, aportes
 * estructurados (máx. 3 capturas, moderación previa), declaraciones
 * firmadas del árbitro, antecedentes firmes y apelación.
 * AllianceHub no expulsa de la partida del juego: las consecuencias son
 * sobre resultados, ranking y participación futura por ID.
 */
export default function TransparencySection({ matchId, myPlayerId, registered }: {
  matchId: string; myPlayerId: number | null; registered: boolean;
}) {
  const [data, setData] = useState<AnyObj | null>(null);
  const [error, setError] = useState('');
  const [openCase, setOpenCase] = useState<string | null>(null);
  const [roster, setRoster] = useState<{ id: number; name: string }[]>([]);
  const [showReport, setShowReport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  // Formulario denuncia
  const [accused, setAccused] = useState('');
  const [conduct, setConduct] = useState('');
  const [category, setCategory] = useState('otro');
  const [ruleRef, setRuleRef] = useState('');
  const [facts, setFacts] = useState('');
  const [confidential, setConfidential] = useState(false);
  const [reportFiles, setReportFiles] = useState<File[]>([]);

  // Aporte / defensa / apelación por caso
  const [contribKind, setContribKind] = useState('evidence');
  const [contribBody, setContribBody] = useState('');
  const [contribFiles, setContribFiles] = useState<File[]>([]);
  const [appealBody, setAppealBody] = useState('');

  const load = useCallback(async () => {
    try {
      const { data: res, error: rpcErr } = await publicDb.rpc('match_cases_public', {
        p_match_id: matchId, p_token: getSessionToken(),
      });
      if (rpcErr) throw rpcErr;
      setData(res as AnyObj);
    } catch (e: any) {
      setError(e.message || 'No se pudo cargar el expediente');
      setData({ cases: [], viewer: {} });
    }
  }, [matchId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!registered) return;
    (async () => {
      const { data: regs } = await publicDb.from('match_registrations')
        .select('player_id').eq('match_id', matchId).in('status', ['confirmed', 'approved']);
      const ids = ((regs as any[]) || []).map((r) => r.player_id).filter((id) => id !== myPlayerId);
      if (!ids.length) return;
      const { data: players } = await publicDb.from('players')
        .select('id, current_username').in('id', ids);
      setRoster(((players as any[]) || []).map((p) => ({ id: p.id, name: p.current_username || `#${p.id}` })));
    })();
  }, [matchId, registered, myPlayerId]);

  async function run(fn: () => Promise<void>, ok: string) {
    setBusy(true); setError(''); setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (e: any) {
      setError(e.message || 'Error');
    } finally { setBusy(false); }
  }

  async function submitReport() {
    if (!accused) { setError('Elige al jugador denunciado'); return; }
    await run(async () => {
      const paths = reportFiles.length
        ? await uploadCaseImages(reportFiles, `denuncia-${myPlayerId ?? 'x'}`) : [];
      const { error: rpcErr } = await publicDb.rpc('player_report_case', {
        p_match_id: matchId, p_token: getSessionToken(),
        p_accused_player_id: Number(accused), p_conduct: conduct,
        p_category: category, p_rule_ref: ruleRef || null, p_facts: facts,
        p_confidential: confidential, p_image_paths: paths,
      });
      if (rpcErr) throw rpcErr;
      setShowReport(false); setFacts(''); setConduct(''); setReportFiles([]);
    }, '✓ Denuncia recibida. El árbitro decide su admisión en 48 h.');
  }

  async function submitContribution(caseId: string, kind: string) {
    await run(async () => {
      const paths = contribFiles.length
        ? await uploadCaseImages(contribFiles, caseId) : [];
      const { error: rpcErr } = await publicDb.rpc('player_case_contribute', {
        p_case_id: caseId, p_token: getSessionToken(), p_kind: kind,
        p_body: contribBody, p_image_paths: paths,
      });
      if (rpcErr) throw rpcErr;
      setContribBody(''); setContribFiles([]);
    }, kind === 'defense'
      ? '✓ Defensa registrada en el expediente.'
      : '✓ Aporte registrado. Las capturas se publican tras moderación.');
  }

  async function submitAppeal(sanctionId: string) {
    await run(async () => {
      const { error: rpcErr } = await publicDb.rpc('player_appeal_sanction', {
        p_sanction_id: sanctionId, p_token: getSessionToken(), p_reason: appealBody,
      });
      if (rpcErr) throw rpcErr;
      setAppealBody('');
    }, '✓ Apelación registrada. Los puntos no se pausan; la suspensión sí si apelaste en 48 h (salvo racismo/multicuenta).');
  }

  const cases: AnyObj[] = data?.cases ?? [];
  const open = cases.filter((c) => !['archived', 'firm', 'revoked', 'expired'].includes(c.status)).length;

  return (
    <div id="transparencia" style={{ ...styles.card, marginTop: 20 }}>
      <h3 style={{ color: colors.text, marginTop: 0 }}>⚖️ Transparencia · Casos de esta partida</h3>
      <p style={{ color: colors.muted, fontSize: 13, lineHeight: 1.55 }}>
        Expediente sobrio: qué se denunció, qué pruebas hay, qué declaró el árbitro,
        qué sanción se aplicó y cómo apelar. AllianceHub no puede expulsar a nadie
        de la partida del juego; las consecuencias son sobre resultados, ranking y
        participación futura por ID. Antes de la resolución nadie es «culpable»:
        es un caso en revisión.
      </p>
      {msg && <p style={{ color: colors.success, fontSize: 13 }}>{msg}</p>}
      {error && <p style={{ color: colors.danger, fontSize: 13 }}>{error}</p>}
      {!data ? <p style={{ color: colors.muted }}>Cargando expediente…</p> : (
        <>
          <p style={{ color: colors.muted, fontSize: 13 }}>
            {cases.length === 0
              ? 'Sin casos en esta partida.'
              : `${cases.length} caso(s) · ${open} abierto(s) · ${cases.filter((c) => c.sanction).length} con sanción`}
          </p>

          {registered && myPlayerId && (
            showReport ? (
              <div style={{ border: `1px solid ${colors.border}`, borderRadius: 10, padding: 12, marginBottom: 14 }}>
                <strong style={{ color: colors.text }}>🚨 Denunciar en esta partida</strong>
                <span style={label}>Jugador denunciado</span>
                <Select value={accused} onChange={(e) => setAccused(e.target.value)}>
                  <option value="">Elige un inscrito…</option>
                  {roster.map((r) => <option key={r.id} value={r.id}>{r.name} (ID {r.id})</option>)}
                </Select>
                <span style={label}>Conducta presunta</span>
                <Input value={conduct} onChange={(e) => setConduct(e.target.value)}
                  placeholder="Ej.: colusión con otro imperio" />
                <span style={label}>Categoría</span>
                <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                  {SANCTION_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </Select>
                <span style={label}>Regla citada (opcional)</span>
                <Input value={ruleRef} onChange={(e) => setRuleRef(e.target.value)}
                  placeholder="Ej.: Art. 2.2.3 del reglamento general" />
                <span style={label}>Hechos (qué pasó, cuándo, en qué provincias)</span>
                <TextArea rows={4} value={facts} onChange={(e) => setFacts(e.target.value)} />
                <span style={label}>Capturas (máx. 3, moderación previa antes de publicarse)</span>
                <input type="file" accept="image/*" multiple
                  onChange={(e) => setReportFiles(Array.from(e.target.files || []).slice(0, 3))}
                  style={{ color: colors.muted, fontSize: 13 }} />
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: colors.text, fontSize: 13, margin: '12px 0' }}>
                  <input type="checkbox" checked={confidential}
                    onChange={(e) => setConfidential(e.target.checked)} />
                  Denunciante confidencial ante el acusado (riesgo de represalia); el árbitro sí sabrá quién soy
                </label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button disabled={busy} onClick={submitReport}>Enviar denuncia</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setShowReport(false)}>Cancelar</Button>
                </div>
              </div>
            ) : (
              <Button variant="ghost" onClick={() => setShowReport(true)} style={{ marginBottom: 14 }}>
                🚨 Denunciar un caso
              </Button>
            )
          )}

          {cases.map((c) => {
            const st = CASE_STATUS[c.status] ?? { label: c.status, color: colors.muted };
            const expanded = openCase === c.id;
            const detail = c.detail as AnyObj | null;
            const sanction = c.sanction as AnyObj | null;
            const canAppeal = sanction && c.viewer?.is_accused
              && sanction.status === 'active'
              && (!sanction.appeal_deadline || new Date(sanction.appeal_deadline) > new Date());
            return (
              <div key={c.id} style={{
                border: `1px solid ${colors.border}`, borderRadius: 10,
                padding: 12, marginBottom: 12, background: colors.bg,
              }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <strong style={{ color: colors.accent }}>{c.code}</strong>
                  <span style={chip(st.color)}>{st.label}</span>
                  <span style={chip(colors.muted)}>{categoryLabel(c.category)}</span>
                </div>
                <p style={{ color: colors.text, margin: '8px 0 4px', fontSize: 14 }}>
                  {c.status === 'resolved' || c.status === 'firm' || c.status === 'appeal'
                    ? c.conduct : `Conducta presunta: ${c.conduct}`}
                  {' · '}
                  <Link to={playerPath({ id: c.accused_player_id })}
                    style={{ color: colors.accent, fontWeight: 700 }}>
                    {c.accused_name || `Jugador ${c.accused_player_id}`}
                  </Link>
                  <span style={{ color: colors.muted }}> (ID {c.accused_player_id})</span>
                </p>
                <p style={{ color: colors.muted, fontSize: 12, margin: 0 }}>
                  {c.rule_ref ? `Regla: ${c.rule_ref} · ` : ''}
                  {formatDateTime(c.created_at)}
                  {c.referee_name ? ` · Árbitro: ${c.referee_name}` : ''}
                  {c.status === 'admission' && deadlineText(c.admission_deadline)
                    ? ` · Admisión: ${deadlineText(c.admission_deadline)}` : ''}
                  {c.status === 'open_defense' && deadlineText(c.defense_deadline)
                    ? ` · Defensa: ${deadlineText(c.defense_deadline)}` : ''}
                  {(c.status === 'resolved') && deadlineText(c.appeal_deadline)
                    ? ` · Apelación: ${deadlineText(c.appeal_deadline)}` : ''}
                </p>
                {sanction && (
                  <p style={{ color: sanction.status === 'revoked' ? colors.success : colors.danger, fontSize: 13, margin: '8px 0 0' }}>
                    ⚡ {sanctionConsequenceText(sanction)}
                    {sanction.signed_by?.length ? ` · Firmado: ${sanction.signed_by.join(' + ')}` : ''}
                    {sanction.suspension_paused ? ' · Suspensión pausada por apelación' : ''}
                  </p>
                )}
                <Timeline status={c.status} />
                <Button variant="ghost" onClick={() => setOpenCase(expanded ? null : c.id)}
                  style={{ padding: '6px 12px', fontSize: 12 }}>
                  {expanded ? 'Cerrar expediente' : detail ? 'Ver expediente completo' : 'Ver resumen'}
                </Button>

                {expanded && !detail && (
                  <p style={{ color: colors.muted, fontSize: 13 }}>
                    {c.public_summary || 'Resumen público: el detalle del proceso es para los inscritos en la partida. La resolución firme será pública.'}
                  </p>
                )}

                {expanded && detail && (
                  <div style={{ marginTop: 12 }}>
                    <p style={{ color: colors.muted, fontSize: 13, margin: '0 0 8px' }}>
                      Denunciante: {detail.reporter_name
                        ? detail.reporter_name
                        : detail.reporter_confidential ? 'confidencial (el árbitro conoce su identidad)' : 'organización'}
                    </p>
                    <h4 style={{ color: colors.text, margin: '12px 0 6px', fontSize: 14 }}>Hechos alegados</h4>
                    <p style={{ color: colors.muted, fontSize: 14, whiteSpace: 'pre-wrap', margin: 0 }}>{detail.facts}</p>

                    {(detail.statements || []).length > 0 && (
                      <>
                        <h4 style={{ color: colors.text, margin: '16px 0 6px', fontSize: 14 }}>Declaraciones del árbitro (firmadas, no editables)</h4>
                        {detail.statements.map((s: AnyObj) => (
                          <div key={s.id} style={{ borderLeft: `3px solid ${colors.accent}`, padding: '6px 10px', marginBottom: 8 }}>
                            <p style={{ margin: 0, fontSize: 12, color: colors.muted }}>
                              {s.author_name} · {s.author_role} · {formatDateTime(s.created_at)}
                              {s.signed_by?.length ? ` · Firmado: ${s.signed_by.join(' + ')}` : ''}
                            </p>
                            <p style={{ margin: '4px 0 0', color: colors.text, fontSize: 14, whiteSpace: 'pre-wrap' }}>{s.body}</p>
                          </div>
                        ))}
                      </>
                    )}

                    {(detail.contributions || []).length > 0 && (
                      <>
                        <h4 style={{ color: colors.text, margin: '16px 0 6px', fontSize: 14 }}>Defensa, pruebas y aportes de inscritos</h4>
                        {detail.contributions.map((ct: AnyObj) => (
                          <div key={ct.id} style={{
                            border: `1px solid ${ct.kind === 'defense' ? colors.info : colors.border}`,
                            borderRadius: 8, padding: 10, marginBottom: 8,
                          }}>
                            <p style={{ margin: 0, fontSize: 12, color: colors.muted }}>
                              {ct.kind === 'defense' ? '🛡 Defensa' : ct.kind} · {ct.author_name} (ID {ct.author_player_id})
                              {' · '}{formatDateTime(ct.created_at)}
                              {ct.status !== 'approved' ? ` · ${ct.status === 'pending_moderation' ? 'capturas en moderación' : ct.status}` : ''}
                            </p>
                            <p style={{ margin: '4px 0 0', color: colors.text, fontSize: 14, whiteSpace: 'pre-wrap' }}>{ct.body}</p>
                            <CaseImages paths={ct.image_paths || []} />
                          </div>
                        ))}
                      </>
                    )}

                    {(detail.beneficiary_adjustments || []).length > 0 && (
                      <p style={{ color: colors.warning, fontSize: 13 }}>
                        Beneficiario inocente: {detail.beneficiary_adjustments.map((b: AnyObj) =>
                          `${b.player_name} pierde la ventaja (${sanctionConsequenceText(b)}) sin castigo`).join('; ')}
                      </p>
                    )}

                    {(detail.antecedentes || []).length > 0 && (
                      <>
                        <h4 style={{ color: colors.text, margin: '16px 0 6px', fontSize: 14 }}>Antecedentes firmes (24 meses; graves siempre)</h4>
                        {detail.antecedentes.map((a: AnyObj) => (
                          <p key={a.id} style={{ color: colors.muted, fontSize: 13, margin: '0 0 4px' }}>
                            · Nivel {a.level} · {categoryLabel(a.category)} · {formatDateTime(a.created_at)}
                            {a.case_code ? ` · ${a.case_code}` : ''}{a.match_name ? ` · ${a.match_name}` : ''}
                          </p>
                        ))}
                      </>
                    )}

                    {(detail.appeals || []).length > 0 && (
                      <>
                        <h4 style={{ color: colors.text, margin: '16px 0 6px', fontSize: 14 }}>Apelaciones</h4>
                        {detail.appeals.map((a: AnyObj) => (
                          <p key={a.id} style={{ color: colors.muted, fontSize: 13, margin: '0 0 4px' }}>
                            · {a.status === 'pending' ? 'Pendiente' : a.status === 'accepted' ? 'Aceptada' : 'Rechazada'}
                            {' · '}{formatDateTime(a.filed_at)}
                            {a.pauses_suspension ? ' · suspensión pausada' : ''}
                            {a.resolution ? ` · ${a.resolution}` : ''}
                          </p>
                        ))}
                      </>
                    )}

                    {c.viewer?.is_accused && ['open_defense', 'deliberation'].includes(c.status) && (
                      <div style={{ border: `1px solid ${colors.info}`, borderRadius: 10, padding: 12, marginTop: 14 }}>
                        <strong style={{ color: colors.text }}>🛡 Tu defensa</strong>
                        <p style={{ color: colors.muted, fontSize: 13 }}>
                          Mismo nivel visual que la acusación. Máx. 2.000 caracteres y 3 capturas
                          (moderación previa). Plazo: {deadlineText(c.defense_deadline) || '72 h'}.
                        </p>
                        <TextArea rows={4} value={contribBody} maxLength={2000}
                          onChange={(e) => setContribBody(e.target.value)} />
                        <input type="file" accept="image/*" multiple
                          onChange={(e) => setContribFiles(Array.from(e.target.files || []).slice(0, 3))}
                          style={{ color: colors.muted, fontSize: 13, margin: '8px 0' }} />
                        <Button disabled={busy || !contribBody.trim()}
                          onClick={() => submitContribution(c.id, 'defense')}>
                          Presentar defensa
                        </Button>
                      </div>
                    )}

                    {registered && !c.viewer?.is_accused && c.status === 'open_defense' && (
                      <div style={{ border: `1px solid ${colors.border}`, borderRadius: 10, padding: 12, marginTop: 14 }}>
                        <strong style={{ color: colors.text }}>📎 Aportar prueba</strong>
                        <p style={{ color: colors.muted, fontSize: 13 }}>
                          Un aporte por inscrito, estructurado (sin foro ni votos). Máx. 800
                          caracteres y 3 capturas de esta partida, sin editar para engañar.
                          Las capturas se publican tras moderación previa.
                        </p>
                        <Select value={contribKind} onChange={(e) => setContribKind(e.target.value)}>
                          <option value="evidence">Prueba</option>
                          <option value="witness">Testigo</option>
                          <option value="context">Contexto</option>
                          <option value="correction">Corrección</option>
                        </Select>
                        <TextArea rows={3} value={contribBody} maxLength={800}
                          onChange={(e) => setContribBody(e.target.value)} />
                        <input type="file" accept="image/*" multiple
                          onChange={(e) => setContribFiles(Array.from(e.target.files || []).slice(0, 3))}
                          style={{ color: colors.muted, fontSize: 13, margin: '8px 0' }} />
                        <Button disabled={busy || !contribBody.trim()}
                          onClick={() => submitContribution(c.id, contribKind)}>
                          Enviar aporte
                        </Button>
                      </div>
                    )}

                    {canAppeal && (
                      <div style={{ border: `1px solid ${colors.purple}`, borderRadius: 10, padding: 12, marginTop: 14 }}>
                        <strong style={{ color: colors.text }}>↩️ Apelar esta sanción</strong>
                        <p style={{ color: colors.muted, fontSize: 13 }}>
                          Plazo 7 días ({deadlineText(sanction.appeal_deadline)}). Apelar no pausa
                          los puntos descontados; la suspensión se pausa solo si apelas en 48 h
                          y no es racismo/multicuenta.
                        </p>
                        <TextArea rows={3} value={appealBody} maxLength={2000}
                          onChange={(e) => setAppealBody(e.target.value)} />
                        <Button disabled={busy || appealBody.trim().length < 10}
                          onClick={() => submitAppeal(sanction.id)}>
                          Presentar apelación
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
