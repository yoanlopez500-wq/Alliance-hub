import { useCallback, useEffect, useRef, useState } from 'react';
import AdminGate from '../../components/AdminGate';
import { edgeCallAuthed } from '../../lib/api';
import { fetchKdRows } from '../../lib/apiImport';
import { colors, styles } from '../../theme';
import {
  EMPTY_FORM,
  REY_DE_LOS_PRO_JSON,
  eventToForm,
  formToInput,
  parseExternalGameJson,
  validateExternalGame,
  type ExternalGameForm,
  type ExternalGamePayload,
  type ExternalRoom,
} from './externalGames';
import {
  DEFAULT_QUEUE_INTERVAL_SECONDS,
  MIN_QUEUE_INTERVAL_SECONDS,
  buildQueue,
  nextAllowedAtFor,
  retryFailed,
  runQueue,
  type PrecheckResult,
  type QueueItem,
} from './externalGamesQueue';

/**
 * AdminExternalGamesPage — panel de eventos externos (/admin/eventos-externos).
 *
 * Dos vías de entrada con la MISMA validación y el MISMO guardado
 * (web/src/features/admin/externalGames.ts):
 *   - JSON: pegar el texto o subir un .json.
 *   - Manual: formulario con los mismos campos.
 * Guardado: edge function `admin-external-games` (service role), porque RLS
 * niega la escritura directa desde el navegador en external_games y en
 * external_game_data. Upsert por (source, external_id); los GIDs van aparte,
 * en salas (varias por evento), y NUNCA se muestran en listados ni en público.
 *
 * Registros deportivos: la cola pide los datos de uno en uno por el proxy
 * (fetchKdRows → kd-excel-proxy). No dispara peticiones en paralelo. El
 * freno NO vive aquí: vive en la BD (tabla external_game_fetches + función
 * check_external_game_fetch) y en la edge function (check_fetch /
 * record_fetch). El panel solo muestra la cola, la última obtención y la
 * cuenta atrás que dice el servidor. Límites (Yoan, 6 dic 2026): 90 s
 * entre partidas distintas y 1 obtención por GID al día (día de Nueva
 * York). Manolo pidió 10 s como mínimo (MANOLO_MIN_INTERVAL_SECONDS, solo
 * documentado); la cola usa los 90 s, no los 10 s.
 */

interface ListedEvent {
  id: string;
  source: string;
  external_id: string;
  title: string;
  subtitle: string;
  description: string;
  rules: string[];
  image_url: string;
  contact_url: string;
  start_date: string | null;
  end_date: string | null;
  published: boolean;
  payload: ExternalGamePayload;
  has_game_id: boolean;
  room_count?: number;
}

type Tab = 'lista' | 'json' | 'manual' | 'registros';

const isoToLocal = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return iso.slice(0, 16);
};
const localToIso = (v: string): string | null => {
  if (!v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label style={{ display: 'block', marginBottom: 12, fontSize: 13, fontWeight: 700, color: colors.text }}>
      {label}
      <div style={{ marginTop: 4 }}>{children}</div>
      {hint ? <div style={{ fontSize: 11, fontWeight: 400, color: colors.muted, marginTop: 4 }}>{hint}</div> : null}
    </label>
  );
}

function AdminExternalGames() {
  const [tab, setTab] = useState<Tab>('lista');
  const [events, setEvents] = useState<ListedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [jsonText, setJsonText] = useState('');
  const [jsonErrors, setJsonErrors] = useState<string[]>([]);
  const [jsonWarnings, setJsonWarnings] = useState<string[]>([]);
  const [form, setForm] = useState<ExternalGameForm>(EMPTY_FORM);
  const [rulesText, setRulesText] = useState('');
  const [extraPayloadText, setExtraPayloadText] = useState('');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [gameIdTouched, setGameIdTouched] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  // ---- Cola de registros ----
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueRunning, setQueueRunning] = useState(false);
  const [queueInterval, setQueueInterval] = useState(DEFAULT_QUEUE_INTERVAL_SECONDS);
  // Última obtención por GID según el servidor (list → fetch_state). El
  // panel la muestra; no decide con ella: la decisión es de check_fetch.
  const [fetchState, setFetchState] = useState<Record<string, { last_fetched_at: string; fetched_today: boolean }>>({});
  const queueStop = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await edgeCallAuthed('admin-external-games', { action: 'list' });
      setEvents((res.events ?? []) as ListedEvent[]);
      setFetchState((res.fetch_state ?? {}) as Record<string, { last_fetched_at: string; fetched_today: boolean }>);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar los eventos');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const showSaved = (ev: ExternalGameForm, hasGid: boolean | undefined) => {
    setNotice(
      `Guardado: ${ev.title} (${ev.source}/${ev.external_id}) · ${ev.published ? 'publicado' : 'sin publicar'} · ` +
      `inscritos: ${ev.payload.registered_players ?? '—'} · GID: ${hasGid === undefined ? 'sin cambios' : hasGid ? 'guardado' : 'sin GID'}`,
    );
    setEditingKey(null);
    load();
  };

  const saveEvent = async (ev: ExternalGameForm, touched: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = { ...ev };
      if (!touched) delete body.game_id;
      if (ev.rooms === null || ev.rooms === undefined) delete body.rooms;
      const res = await edgeCallAuthed('admin-external-games', { action: 'save', event: body });
      showSaved(ev, res.has_game_id as boolean | undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar');
    } finally {
      setBusy(false);
    }
  };

  // ---- JSON ----
  const handleJsonSave = () => {
    const r = parseExternalGameJson(jsonText);
    setJsonErrors(r.errors);
    setJsonWarnings(r.warnings);
    if (!r.ok || !r.event) return;
    saveEvent(r.event, r.gameIdTouched);
  };

  const handleJsonFile = async (file: File | undefined) => {
    if (!file) return;
    setJsonText(await file.text());
    setJsonErrors([]);
    setJsonWarnings([]);
  };

  // ---- Manual ----
  const startManual = async (ev: ListedEvent | null) => {
    setError(null);
    setNotice(null);
    if (!ev) {
      setForm(EMPTY_FORM);
      setRulesText('');
      setExtraPayloadText('');
      setEditingKey(null);
      setGameIdTouched(false);
      setTab('manual');
      return;
    }
    setBusy(true);
    try {
      const res = await edgeCallAuthed('admin-external-games', { action: 'get', source: ev.source, external_id: ev.external_id });
      const f = eventToForm(res.event, (res.game_id as string | null) ?? null, (res.rooms as ExternalRoom[] | null) ?? null);
      setForm(f);
      setRulesText((f.rules ?? []).join('\n'));
      setExtraPayloadText('');
      setEditingKey(`${ev.source}/${ev.external_id}`);
      setGameIdTouched(false);
      setTab('manual');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar el evento');
    } finally {
      setBusy(false);
    }
  };

  const handleManualSave = () => {
    let extra: Record<string, unknown> = {};
    if (extraPayloadText.trim()) {
      try {
        const parsed = JSON.parse(extraPayloadText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setError('Payload extra debe ser un objeto JSON');
          return;
        }
        extra = parsed;
      } catch {
        setError('Payload extra: JSON inválido');
        return;
      }
    }
    const rooms = (form.rooms ?? []).map((r, i) => ({ ...r, sort_order: typeof r.sort_order === 'number' ? r.sort_order : i }));
    const candidate = formToInput({
      ...form,
      rules: rulesText.split(/\r?\n/).map((r) => r.trim()).filter(Boolean),
      payload: { ...form.payload, ...extra },
      game_id: rooms[0]?.game_id ?? null,
      rooms,
    });
    const r = validateExternalGame(candidate);
    if (!r.ok || !r.event) {
      setError(r.errors.join(' · '));
      return;
    }
    setError(null);
    saveEvent(r.event, gameIdTouched);
  };

  const togglePublished = async (ev: ListedEvent) => {
    setBusy(true);
    try {
      const res = await edgeCallAuthed('admin-external-games', { action: 'get', source: ev.source, external_id: ev.external_id });
      const f = eventToForm(res.event, (res.game_id as string | null) ?? null, (res.rooms as ExternalRoom[] | null) ?? null);
      const body: Record<string, unknown> = { ...f, published: !ev.published };
      delete body.game_id; // no tocar el GID al publicar/despublicar
      delete body.rooms; // ni las salas
      await edgeCallAuthed('admin-external-games', { action: 'save', event: body });
      setNotice(`${f.title}: ahora está ${!ev.published ? 'publicado' : 'sin publicar'}`);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cambiar la publicación');
    } finally {
      setBusy(false);
    }
  };

  const deleteEvent = async (ev: ListedEvent) => {
    setBusy(true);
    try {
      await edgeCallAuthed('admin-external-games', { action: 'delete', source: ev.source, external_id: ev.external_id });
      setNotice(`Borrado: ${ev.title} (su GID también se borró por la cascada)`);
      setDeleteConfirm(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo borrar');
    } finally {
      setBusy(false);
    }
  };

  // ---- Cola de registros ----
  // El listado solo trae has_game_id (sí/no): el GID real se resuelve aquí,
  // en el detalle admin, antes de encolar. En la cola ya viaja el GID, con
  // su última obtención según el servidor (fetch_state) para mostrarla.
  const enqueueAll = async () => {
    const withGid = events.filter((e) => e.has_game_id);
    if (withGid.length === 0) {
      setError('Ningún evento tiene GID guardado todavía: guarda primero el GID en la pestaña JSON o Manual.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const items: { gameId: string; label: string; lastFetchedAt?: string | null }[] = [];
      for (const ev of withGid) {
        const res = await edgeCallAuthed('admin-external-games', { action: 'get', source: ev.source, external_id: ev.external_id });
        const rooms = Array.isArray(res.rooms) ? (res.rooms as ExternalRoom[]) : [];
        const gids = rooms.length > 0
          ? rooms.map((r) => r.game_id).filter(Boolean)
          : (typeof res.game_id === 'string' && res.game_id ? [res.game_id] : []);
        for (const gid of gids) {
          const room = rooms.find((r) => r.game_id === gid);
          items.push({
            gameId: gid,
            label: `${ev.title} (${ev.external_id})${room?.label ? ` · ${room.label}` : ''} · GID ${gid}`,
            lastFetchedAt: fetchState[gid]?.last_fetched_at ?? null,
          });
        }
      }
      if (items.length === 0) {
        setError('No se pudo resolver ningún GID para encolar.');
        return;
      }
      setQueue(buildQueue(items));
      setNotice(`Cola armada con ${items.length} GID(s) de ${withGid.length} evento(s). Pulsa Iniciar: se pedirá de uno en uno.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo armar la cola');
    } finally {
      setBusy(false);
    }
  };

  const runQueueNow = async () => {
    if (queue.length === 0 || queueRunning) return;
    setQueueRunning(true);
    queueStop.current = false;
    // Chequeo en el servidor antes de cada petición: la DB manda. Si el
    // servidor dice que faltan segundos o que ya se obtuvo hoy, la cola
    // lo refleja sin disparar la petición (ver externalGamesQueue.ts).
    const precheck = async (gid: string): Promise<PrecheckResult> => {
      const r = await edgeCallAuthed('admin-external-games', { action: 'check_fetch', game_id: gid });
      return {
        allowed: r.allowed === true,
        reason: r.reason ?? 'ok',
        retryAfterSeconds: typeof r.retry_after_seconds === 'number' ? r.retry_after_seconds : 0,
        nextAllowedAt: r.next_allowed_at ?? null,
        lastFetchedAt: r.last_fetched_at ?? null,
      };
    };
    // Después de pedir con éxito se registra la obtención en el servidor
    // (record_fetch): ahí es donde el día queda reclamado en la BD. Si el
    // registro falla, los datos ya llegaron igual; se avisa por consola y
    // el freno seguirá permitiendo pedirlo (no quedó registrado).
    const fetcher = async (gid: string): Promise<number> => {
      const rows = await fetchKdRows(gid);
      try {
        await edgeCallAuthed('admin-external-games', { action: 'record_fetch', game_id: gid, status: 'hecho', rows: rows.length });
      } catch (e) {
        console.warn('No se pudo registrar la obtención en el servidor:', e);
      }
      return rows.length;
    };
    const result = await runQueue(queue, fetcher, queueInterval, {
      onUpdate: (items) => setQueue(items),
      shouldContinue: () => !queueStop.current,
    }, undefined, { precheck });
    setQueue(result);
    setQueueRunning(false);
    const done = result.filter((i) => i.status === 'hecho').length;
    const failed = result.filter((i) => i.status === 'fallido').length;
    const already = result.filter((i) => i.status === 'ya obtenido hoy').length;
    setNotice(
      `Cola terminada: ${done} hecho(s), ${failed} fallido(s)` +
      (already > 0 ? `, ${already} ya obtenido(s) hoy (se pueden pedir mañana)` : '') +
      `. Los fallidos se reintentan a mano.`,
    );
    load();
  };

  const retryQueueFailed = () => {
    setQueue((q) => [...q.filter((i) => i.status !== 'fallido'), ...retryFailed(q)]);
  };

  const setFormField = <K extends keyof ExternalGameForm>(k: K, v: ExternalGameForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));
  const setPayloadField = (k: string, v: string | number | boolean | undefined) =>
    setForm((f) => ({ ...f, payload: { ...f.payload, [k]: v } }));

  const tabBtn = (t: Tab, label: string) => (
    <button
      key={t}
      type="button"
      onClick={() => setTab(t)}
      style={{
        ...styles.btnGhost,
        background: tab === t ? colors.accent : colors.border,
        color: tab === t ? '#fff' : colors.text,
      }}
    >
      {label}
    </button>
  );

  return (
    <div style={{ maxWidth: 960, margin: '0 auto', padding: '24px 16px' }}>
      <h1 style={{ fontSize: 28, margin: '0 0 4px' }}>🤝 Eventos externos</h1>
      <p style={{ color: colors.muted, margin: '0 0 16px', fontSize: 13, lineHeight: 1.6 }}>
        Torneos de plataformas aliadas (Batallón Supremacy) republicados en AllianceHub.
        Se crean por JSON o a mano, con la misma validación. Los GIDs son privados: se guardan
        aparte (unas salas por evento), nunca se muestran en listados ni en público.
      </p>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {tabBtn('lista', '📋 Lista')}
        {tabBtn('json', '📄 JSON')}
        {tabBtn('manual', '✏️ Manual')}
        {tabBtn('registros', '📊 Registros')}
      </div>

      {error ? <p style={{ background: 'rgba(239,83,80,0.15)', border: `1px solid ${colors.danger}`, borderRadius: 8, padding: 10, color: colors.danger, fontSize: 13 }}>{error}</p> : null}
      {notice ? <p style={{ background: 'rgba(129,199,132,0.15)', border: `1px solid ${colors.success}`, borderRadius: 8, padding: 10, color: colors.success, fontSize: 13 }}>{notice}</p> : null}

      {tab === 'lista' && (
        <div style={styles.card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>Eventos guardados ({events.length})</h2>
            <button type="button" style={styles.btnPrimary} disabled={busy} onClick={() => startManual(null)}>+ Nuevo evento</button>
          </div>
          {loading ? <p style={{ color: colors.muted }}>Cargando…</p> : events.length === 0 ? (
            <p style={{ color: colors.muted }}>Aún no hay eventos externos. Crea el primero en la pestaña JSON o Manual.</p>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              {events.map((ev) => (
                <div key={ev.id} style={{ background: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 10, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div>
                      <strong style={{ color: colors.text }}>{ev.title}</strong>{' '}
                      <span style={{ fontSize: 11, color: colors.muted }}>{ev.source}/{ev.external_id}</span>
                      <div style={{ fontSize: 12, color: colors.muted, marginTop: 4 }}>
                        {ev.published ? '✅ Publicado' : '🚫 Sin publicar'} ·{' '}
                        {typeof ev.room_count === 'number' ? `${ev.room_count} ${ev.room_count === 1 ? 'sala' : 'salas'}` : `GID: ${ev.has_game_id ? 'sí' : 'no'}`} ·{' '}
                        Inscritos: {ev.payload?.registered_players ?? '—'}/{ev.payload?.max_players ?? '—'}
                        {ev.start_date ? ` · 📅 ${new Date(ev.start_date).toLocaleDateString('es-ES')}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                      <button type="button" style={styles.btnGhost} disabled={busy} onClick={() => startManual(ev)}>Editar</button>
                      <button type="button" style={styles.btnGhost} disabled={busy} onClick={() => togglePublished(ev)}>
                        {ev.published ? 'Despublicar' : 'Publicar'}
                      </button>
                      {deleteConfirm === ev.id ? (
                        <>
                          <button type="button" style={{ ...styles.btnGhost, background: colors.danger, color: '#fff' }} disabled={busy} onClick={() => deleteEvent(ev)}>Confirmar borrado</button>
                          <button type="button" style={styles.btnGhost} onClick={() => setDeleteConfirm(null)}>Cancelar</button>
                        </>
                      ) : (
                        <button type="button" style={{ ...styles.btnGhost, background: colors.danger, color: '#fff' }} disabled={busy} onClick={() => setDeleteConfirm(ev.id)}>Borrar</button>
                      )}
                    </div>
                  </div>
                  {deleteConfirm === ev.id ? (
                    <p style={{ color: colors.danger, fontSize: 12, margin: '8px 0 0' }}>
                      ¿Seguro? Se borra el evento y su GID (cascada). Esta acción no se puede deshacer.
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          <p style={{ color: colors.muted, fontSize: 12, margin: '12px 0 0' }}>
            Los GIDs nunca se muestran en este listado (solo cuántas salas tiene cada evento). Para verlos o cambiarlos, edita el evento: vienen en el detalle admin.
          </p>
        </div>
      )}

      {tab === 'json' && (
        <div style={styles.card}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>Crear / actualizar por JSON</h2>
          <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 12px', lineHeight: 1.6 }}>
            Pega el JSON o sube un archivo .json. Si el external_id ya existe, se ACTUALIZA esa fila en vez de duplicarla.
            La lista de jugadores está prohibida: solo el conteo en payload.registered_players. Guía completa en{' '}
            <code>docs/GUIA-EVENTOS-EXTERNOS-JSON.md</code>.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <button type="button" style={styles.btnGhost} onClick={() => { setJsonText(REY_DE_LOS_PRO_JSON); setJsonErrors([]); setJsonWarnings([]); }}>
              Cargar ejemplo: Rey de los Pro
            </button>
            <label style={{ ...styles.btnGhost, cursor: 'pointer' }}>
              Subir .json
              <input
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => handleJsonFile(e.target.files?.[0])}
              />
            </label>
          </div>
          <textarea
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            rows={18}
            placeholder='{"source": "batallon", "external_id": "...", ...}'
            style={{ ...styles.input, fontFamily: 'monospace', fontSize: 12, minHeight: 320 }}
          />
          {jsonErrors.length > 0 ? (
            <ul style={{ color: colors.danger, fontSize: 13 }}>
              {jsonErrors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          ) : null}
          {jsonWarnings.length > 0 ? (
            <ul style={{ color: colors.warning, fontSize: 13 }}>
              {jsonWarnings.map((w) => <li key={w}>⚠️ {w}</li>)}
            </ul>
          ) : null}
          <button type="button" style={styles.btnPrimary} disabled={busy || !jsonText.trim()} onClick={handleJsonSave}>
            {busy ? 'Guardando…' : 'Validar y guardar'}
          </button>
        </div>
      )}

      {tab === 'manual' && (
        <div style={styles.card}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>
            {editingKey ? `Editar: ${editingKey}` : 'Nuevo evento (manual)'}
          </h2>
          <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 12px' }}>
            Los mismos campos y la misma validación que el JSON. Al guardar, si el slug ya existe se actualiza esa fila.
          </p>
          <Field label="Source *">
            <input style={styles.input} value={form.source} onChange={(e) => setFormField('source', e.target.value.toLowerCase())} placeholder="batallon" />
          </Field>
          <Field label="Slug (external_id) *" hint="Sin espacios ni mayúsculas. Si ya existe, se actualiza en vez de duplicar.">
            <input style={styles.input} value={form.external_id} onChange={(e) => setFormField('external_id', e.target.value)} placeholder="rey-de-los-pro-2026-12-11" />
          </Field>
          <Field label="Título *">
            <input style={styles.input} value={form.title} onChange={(e) => setFormField('title', e.target.value)} placeholder="REY DE LOS PRO" />
          </Field>
          <Field label="Subtítulo" hint="Resumen corto, p. ej. «Inscripciones · 100 jugadores · Velocidad x4 · Individual». Máx. 220 caracteres.">
            <input style={styles.input} value={form.subtitle} onChange={(e) => setFormField('subtitle', e.target.value)} />
          </Field>
          <Field label="Descripción" hint="Máx. 800 caracteres.">
            <textarea style={styles.input} rows={3} value={form.description} onChange={(e) => setFormField('description', e.target.value)} />
          </Field>
          <Field label="Reglas (una por línea)" hint="Frases cortas, no texto largo. Se guardan como array.">
            <textarea style={{ ...styles.input, fontFamily: 'monospace', fontSize: 12 }} rows={6} value={rulesText} onChange={(e) => setRulesText(e.target.value)} placeholder={'Sin Goldmark\nSin cartas\nSin pushing'} />
          </Field>
          <Field label="Imagen (URL)">
            <input style={styles.input} value={form.image_url} onChange={(e) => setFormField('image_url', e.target.value)} placeholder="https://…" />
          </Field>
          <Field label="Contacto / inscripción (URL única)" hint="Un solo enlace: WhatsApp o Discord de inscripción. Los demás enlaces van en el payload.">
            <input style={styles.input} value={form.contact_url} onChange={(e) => setFormField('contact_url', e.target.value)} placeholder="https://chat.whatsapp.com/…" />
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Inicio (opcional)" hint="Vacío si el anuncio no da fecha/hora.">
              <input type="datetime-local" style={styles.input} value={isoToLocal(form.start_date)} onChange={(e) => setFormField('start_date', localToIso(e.target.value))} />
            </Field>
            <Field label="Fin (opcional)">
              <input type="datetime-local" style={styles.input} value={isoToLocal(form.end_date)} onChange={(e) => setFormField('end_date', localToIso(e.target.value))} />
            </Field>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16, fontSize: 13, fontWeight: 700 }}>
            <input type="checkbox" checked={form.published} onChange={(e) => setFormField('published', e.target.checked)} />
            Publicado (visible en la web)
          </label>
          <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Datos del torneo (payload)</h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Modo">
              <input style={styles.input} value={typeof form.payload.mode === 'string' ? form.payload.mode : ''} onChange={(e) => setPayloadField('mode', e.target.value || undefined)} placeholder="Individual" />
            </Field>
            <Field label="Velocidad">
              <input style={styles.input} value={typeof form.payload.speed === 'string' ? form.payload.speed : ''} onChange={(e) => setPayloadField('speed', e.target.value || undefined)} placeholder="x4" />
            </Field>
            <Field label="Máx. jugadores">
              <input type="number" min={1} style={styles.input} value={form.payload.max_players ?? ''} onChange={(e) => setPayloadField('max_players', e.target.value ? Number(e.target.value) : undefined)} />
            </Field>
            <Field label="Inscritos (solo conteo) *" hint="Solo el número, p. ej. 64. Nunca la lista de jugadores.">
              <input type="number" min={0} style={styles.input} value={form.payload.registered_players ?? ''} onChange={(e) => setPayloadField('registered_players', e.target.value ? Number(e.target.value) : undefined)} />
            </Field>
            <Field label="Estado (badge)">
              <input style={styles.input} value={typeof form.payload.badge === 'string' ? form.payload.badge : ''} onChange={(e) => setPayloadField('badge', e.target.value || undefined)} placeholder="INSCRIPCIONES" />
            </Field>
            <Field label="Premio">
              <input style={styles.input} value={typeof form.payload.prize === 'string' ? form.payload.prize : ''} onChange={(e) => setPayloadField('prize', e.target.value || undefined)} placeholder="15,000 Goldmark + 15 días Premium" />
            </Field>
            <Field label="Unidades iniciales">
              <input style={styles.input} value={typeof form.payload.starting_units === 'string' ? form.payload.starting_units : ''} onChange={(e) => setPayloadField('starting_units', e.target.value || undefined)} placeholder="5 caballería, 5 blindados, 3 asalto" />
            </Field>
            <Field label="Mapa">
              <input style={styles.input} value={typeof form.payload.map === 'string' ? form.payload.map : ''} onChange={(e) => setPayloadField('map', e.target.value || undefined)} placeholder="100x4" />
            </Field>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, fontSize: 13, fontWeight: 700 }}>
            <input type="checkbox" checked={form.payload.featured === true} onChange={(e) => setPayloadField('featured', e.target.checked || undefined)} />
            Destacado
          </label>
          <Field label="Payload extra (JSON opcional)" hint="Otras claves del payload como objeto JSON. Sin listas de jugadores ni GIDs.">
            <textarea style={{ ...styles.input, fontFamily: 'monospace', fontSize: 12 }} rows={3} value={extraPayloadText} onChange={(e) => setExtraPayloadText(e.target.value)} placeholder='{"discord_announcements_url": "https://discord.gg/…"}' />
          </Field>
          <Field label="Salas (GIDs privados, opcional)" hint="Un evento puede tener varias salas (uno por mapa): un GID por sala, solo dígitos 1-20. Los GIDs nunca se muestran en público; se usan para pedir los registros después. Guardar REEMPLAZA el conjunto de salas: deja la lista vacía para borrarlas todas.">
            <div style={{ display: 'grid', gap: 8 }}>
              {(form.rooms ?? []).map((room, idx) => (
                <div key={idx} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', padding: 8, borderRadius: 8, background: colors.bg, border: `1px solid ${colors.border}` }}>
                  <input
                    style={{ ...styles.input, width: 130, marginBottom: 0 }}
                    value={room.game_id}
                    inputMode="numeric"
                    placeholder="GID (10894382)"
                    onChange={(e) => {
                      const next = [...(form.rooms ?? [])];
                      next[idx] = { ...room, game_id: e.target.value.trim() };
                      setFormField('rooms', next);
                    }}
                  />
                  <input
                    style={{ ...styles.input, flex: 1, minWidth: 110, marginBottom: 0 }}
                    value={room.label}
                    placeholder={`Sala ${idx + 1} (etiqueta)`}
                    onChange={(e) => {
                      const next = [...(form.rooms ?? [])];
                      next[idx] = { ...room, label: e.target.value };
                      setFormField('rooms', next);
                    }}
                  />
                  <select
                    style={{ ...styles.input, width: 'auto', marginBottom: 0 }}
                    value={room.status || 'upcoming'}
                    onChange={(e) => {
                      const next = [...(form.rooms ?? [])];
                      next[idx] = { ...room, status: e.target.value };
                      setFormField('rooms', next);
                    }}
                  >
                    <option value="upcoming">Próxima</option>
                    <option value="open">Inscripciones</option>
                    <option value="in_progress">En curso</option>
                    <option value="finished">Finalizada</option>
                  </select>
                  <input
                    style={{ ...styles.input, width: 80, marginBottom: 0 }}
                    value={room.max_players ?? ''}
                    type="number"
                    min={1}
                    placeholder="Máx"
                    onChange={(e) => {
                      const next = [...(form.rooms ?? [])];
                      next[idx] = { ...room, max_players: parseInt(e.target.value) || null };
                      setFormField('rooms', next);
                    }}
                  />
                  <input
                    style={{ ...styles.input, width: 80, marginBottom: 0 }}
                    value={room.registered_players ?? 0}
                    type="number"
                    min={0}
                    placeholder="Inscritos"
                    onChange={(e) => {
                      const next = [...(form.rooms ?? [])];
                      next[idx] = { ...room, registered_players: parseInt(e.target.value) || 0 };
                      setFormField('rooms', next);
                    }}
                  />
                  <button
                    type="button"
                    style={{ ...styles.btnGhost, color: colors.danger }}
                    onClick={() => setFormField('rooms', (form.rooms ?? []).filter((_, i) => i !== idx))}
                  >
                    Quitar
                  </button>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  style={styles.btnGhost}
                  onClick={() => setFormField('rooms', [...(form.rooms ?? []), { game_id: '', label: `Sala ${(form.rooms ?? []).length + 1}`, status: 'upcoming', max_players: null, registered_players: 0, sort_order: (form.rooms ?? []).length }])}
                >
                  + Añadir sala
                </button>
              </div>
            </div>
          </Field>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" style={styles.btnPrimary} disabled={busy} onClick={handleManualSave}>
              {busy ? 'Guardando…' : editingKey ? 'Guardar cambios' : 'Crear evento'}
            </button>
            <button type="button" style={styles.btnGhost} onClick={() => setTab('lista')}>Volver a la lista</button>
          </div>
        </div>
      )}

      {tab === 'registros' && (
        <div style={styles.card}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>📊 Registros deportivos (cola)</h2>
          <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 12px', lineHeight: 1.6 }}>
            Pide los registros de cada GID <strong>de uno en uno, en orden</strong>, nunca en paralelo, para no saturar el proxy de Manolo.
            Cada GID muestra su estado: pendiente / en curso / hecho / fallido (con reintento manual) / ya obtenido hoy.
          </p>
          <p style={{ color: colors.warning, fontSize: 12, margin: '0 0 12px', lineHeight: 1.6 }}>
            ⛔ FRENO EN LA BASE DE DATOS (Yoan, 6 dic 2026): Manolo pide 10 s entre peticiones, pero Yoan es más estricto para cuidar su
            infraestructura: <strong>90 s entre partidas distintas y 1 sola obtención por partida al día</strong> (día de Nueva York).
            El freno lo impone la base de datos (tabla external_game_fetches) y la edge function: este panel solo muestra la cola, la última
            obtención y la cuenta atrás que dice el servidor. Aunque se recargue la página, la DB no deja pedir dos veces el mismo GID en un día.
          </p>
          <p style={{ color: colors.muted, fontSize: 12, margin: '0 0 12px', lineHeight: 1.6 }}>
            Por ahora la cola descarga los registros por GID y muestra cuántas filas llegaron. Guardar esos registros como
            clasificación del evento es el siguiente paso (aún no está en este panel).
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
            <label style={{ fontSize: 13, fontWeight: 700 }}>
              Espera entre peticiones (s, mín. {MIN_QUEUE_INTERVAL_SECONDS})
              <input
                type="number"
                min={MIN_QUEUE_INTERVAL_SECONDS}
                style={{ ...styles.input, width: 90, marginBottom: 0, marginLeft: 8 }}
                value={queueInterval}
                onChange={(e) => setQueueInterval(Math.max(MIN_QUEUE_INTERVAL_SECONDS, Number(e.target.value) || MIN_QUEUE_INTERVAL_SECONDS))}
              />
            </label>
            <button type="button" style={styles.btnGhost} disabled={queueRunning} onClick={enqueueAll}>
              Encolar GIDs con registros pendientes
            </button>
            <button type="button" style={styles.btnPrimary} disabled={queueRunning || queue.length === 0} onClick={runQueueNow}>
              {queueRunning ? 'Procesando…' : '▶ Iniciar cola'}
            </button>
            {queueRunning ? (
              <button type="button" style={styles.btnGhost} onClick={() => { queueStop.current = true; }}>■ Detener</button>
            ) : null}
            <button type="button" style={styles.btnGhost} disabled={queueRunning || !queue.some((i) => i.status === 'fallido')} onClick={retryQueueFailed}>
              ↻ Reintentar fallidos
            </button>
          </div>
          {queue.length === 0 ? (
            <p style={{ color: colors.muted, fontSize: 13 }}>Cola vacía. Encola primero los eventos que ya tienen GID guardado.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: colors.muted }}>
                  <th style={{ padding: '6px 8px' }}>Evento / GID</th>
                  <th style={{ padding: '6px 8px' }}>Estado</th>
                  <th style={{ padding: '6px 8px' }}>Filas</th>
                  <th style={{ padding: '6px 8px' }}>Última obtención</th>
                  <th style={{ padding: '6px 8px' }}>Próxima permitida</th>
                  <th style={{ padding: '6px 8px' }}>Error / nota</th>
                </tr>
              </thead>
              <tbody>
                {queue.map((item) => (
                  <tr key={item.gameId} style={{ borderTop: `1px solid ${colors.border}` }}>
                    <td style={{ padding: '6px 8px' }}>{item.label}</td>
                    <td style={{ padding: '6px 8px' }}>
                      {item.status === 'hecho' ? '✅ hecho' : item.status === 'fallido' ? '❌ fallido' : item.status === 'en curso' ? '⏳ en curso' : item.status === 'ya obtenido hoy' ? '📅 ya obtenido hoy' : '🕐 pendiente'}
                    </td>
                    <td style={{ padding: '6px 8px' }}>{item.status === 'hecho' ? item.rows : '—'}</td>
                    <td style={{ padding: '6px 8px' }}>{item.lastFetchedAt ? new Date(item.lastFetchedAt).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                    <td style={{ padding: '6px 8px' }}>{(item.nextAllowedAt ?? nextAllowedAtFor(item.lastFetchedAt)) ? new Date((item.nextAllowedAt ?? nextAllowedAtFor(item.lastFetchedAt)) as string).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                    <td style={{ padding: '6px 8px', color: item.note ? colors.muted : colors.danger }}>{item.note ?? item.error ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

export default function AdminExternalGamesPage() {
  return (
    <AdminGate staffOnly>
      <AdminExternalGames />
    </AdminGate>
  );
}
