import { useEffect, useMemo, useState } from 'react';
import { colors, styles } from '../theme';
import Loader from './Loader';
import {
  CHANNEL_LABEL,
  categoryState,
  effectiveEnabled,
  fetchCatalog,
  fetchPreferences,
  groupCatalog,
  setPreference,
  type NotifChannel,
  type NotifEventType,
  type PrefMap,
  type PrefSubject,
} from '../lib/notifications';

/**
 * Interruptor grande para dedo: zona de toque de 56×44 px como mínimo.
 * `mixed` = en la categoría unos avisos están encendidos y otros no.
 */
export function NotifSwitch({
  on, mixed, disabled, label, onToggle,
}: {
  on: boolean;
  mixed?: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={mixed ? 'mixed' : on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      style={{
        minWidth: 56, minHeight: 44, padding: '10px 6px', border: 'none',
        background: 'transparent', cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1, flexShrink: 0,
      }}
    >
      <span style={{
        display: 'block', width: 44, height: 24, borderRadius: 12, position: 'relative',
        background: on ? colors.accent : mixed ? colors.warning : colors.border,
        transition: 'background 0.2s', margin: '0 auto',
      }}>
        <span style={{
          position: 'absolute', top: 3, width: 18, height: 18, borderRadius: '50%',
          background: '#fff', transition: 'left 0.2s',
          left: on ? 23 : mixed ? 13 : 3,
        }} />
      </span>
    </button>
  );
}

/**
 * Preferencias de avisos por tipo × canal, desde el catálogo del servidor.
 * Sirve para la cuenta (auth), el jugador (sesión de jugador) y la alianza
 * (qué sale a su canal de Discord). Cada cambio se guarda al momento;
 * el interruptor de categoría enciende/apaga toda la categoría de una vez
 * y un tipo concreto puede apartarse de su categoría.
 */
export default function NotificationPreferences({
  subject, channels, filter, intro,
}: {
  subject: PrefSubject;
  channels: NotifChannel[];
  filter?: (event: NotifEventType) => boolean;
  intro?: string;
}) {
  const [catalog, setCatalog] = useState<NotifEventType[] | null>(null);
  const [prefs, setPrefs] = useState<PrefMap>({});
  const [unavailable, setUnavailable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const subjectKey = subject.kind === 'auth'
    ? 'auth'
    : subject.kind === 'player'
      ? `player:${subject.playerId}`
      : `alliance:${subject.allianceId}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [cat, pref] = await Promise.all([fetchCatalog(), fetchPreferences(subject)]);
      if (cancelled) return;
      if (cat.missing || pref.missing) {
        setUnavailable(true);
        setCatalog(cat.data ?? []);
        return;
      }
      if (cat.error || pref.error) {
        setLoadError('No se pudieron cargar las preferencias. Revisa tu conexión y recarga la página.');
        setCatalog([]);
        return;
      }
      setCatalog(cat.data ?? []);
      setPrefs(pref.data ?? {});
    })().catch(() => {
      if (!cancelled) {
        setLoadError('No se pudieron cargar las preferencias. Revisa tu conexión y recarga la página.');
        setCatalog([]);
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjectKey]);

  const visible = useMemo(() => {
    if (!catalog) return [];
    const q = query.trim().toLowerCase();
    return catalog.filter((e) => {
      if (!channels.some((c) => e.channels.includes(c))) return false;
      if (filter && !filter(e)) return false;
      if (q && !(e.name + ' ' + (e.description ?? '')).toLowerCase().includes(q)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, query, subjectKey]);

  const groups = useMemo(() => groupCatalog(visible), [visible]);

  async function applyChange(eventKey: string, channel: NotifChannel, next: boolean) {
    const key = `${eventKey}|${channel}`;
    const previous = prefs;
    setPrefs({ ...prefs, [key]: next });
    setBusyKey(key);
    setSaveError(null);
    const res = await setPreference(subject, eventKey, channel, next);
    setBusyKey(null);
    if (res.error || res.missing) {
      setPrefs(previous);
      setSaveError(res.missing
        ? 'El servidor aún no acepta estos ajustes. Inténtalo más tarde.'
        : 'No se pudo guardar el cambio. Revisa tu conexión e inténtalo de nuevo.');
    }
  }

  if (catalog === null) return <Loader label="Cargando preferencias de avisos…" />;

  if (unavailable) {
    return (
      <p style={{ color: colors.muted, fontSize: 13, margin: '8px 0' }}>
        Los ajustes por tipo de aviso estarán disponibles en breve. Mientras tanto,
        el interruptor general de arriba sigue mandando.
      </p>
    );
  }

  if (loadError) {
    return <p style={{ color: colors.warning, fontSize: 13, margin: '8px 0' }}>⚠️ {loadError}</p>;
  }

  if (visible.length === 0 && !query) {
    return (
      <p style={{ color: colors.muted, fontSize: 13, margin: '8px 0' }}>
        Todavía no hay tipos de aviso configurables aquí.
      </p>
    );
  }

  const channelRow = (
    eventKey: string,
    channel: NotifChannel,
    state: 'on' | 'off' | 'mixed',
    label: string,
  ) => (
    <span key={channel} style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', minWidth: 56, maxWidth: '100%' }}>
      <span style={{ fontSize: 11, color: colors.muted, textAlign: 'center', overflowWrap: 'anywhere' }}>{CHANNEL_LABEL[channel]}</span>
      <NotifSwitch
        on={state === 'on'}
        mixed={state === 'mixed'}
        disabled={busyKey === `${eventKey}|${channel}`}
        label={`${label} — ${CHANNEL_LABEL[channel]}`}
        onToggle={() => void applyChange(eventKey, channel, state !== 'on')}
      />
    </span>
  );

  return (
    <div>
      {intro && <p style={{ color: colors.muted, fontSize: 13, marginTop: 0 }}>{intro}</p>}
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="🔍 Buscar un aviso…"
        aria-label="Buscar un tipo de aviso"
        style={{ ...styles.input, minHeight: 44, fontSize: 14 }}
      />
      {saveError && <p style={{ color: colors.warning, fontSize: 13 }}>⚠️ {saveError}</p>}
      {groups.length === 0 && (
        <p style={{ color: colors.muted, fontSize: 13 }}>Ningún aviso coincide con «{query}».</p>
      )}
      {groups.map((group) => (
        <div key={group.category} style={{ marginBottom: 18 }}>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 8, flexWrap: 'wrap', borderBottom: `1px solid ${colors.border}`, paddingBottom: 2,
          }}>
            <strong style={{ color: colors.text, fontSize: 14, minWidth: 0, overflowWrap: 'anywhere' }}>{group.label}</strong>
            <span style={{ display: 'inline-flex', gap: 2, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%' }}>
              {!query && channels.map((channel) => {
                const state = categoryState(group.events, channel, prefs);
                if (state === 'none') return null;
                return channelRow(`cat:${group.category}`, channel, state, `Toda la categoría ${group.label}`);
              })}
            </span>
          </div>
          {group.events.map((event) => (
            <div key={event.key} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              gap: 8, flexWrap: 'wrap', padding: '4px 0',
            }}>
              <span style={{ flex: '1 1 150px', minWidth: 0, overflowWrap: 'anywhere' }}>
                <span style={{ color: colors.text, fontSize: 13, fontWeight: 600, display: 'block' }}>{event.name}</span>
                {event.description && (
                  <span style={{ color: colors.muted, fontSize: 12, display: 'block' }}>{event.description}</span>
                )}
              </span>
              <span style={{ display: 'inline-flex', gap: 2, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%' }}>
                {channels
                  .filter((channel) => event.channels.includes(channel))
                  .map((channel) => channelRow(
                    event.key,
                    channel,
                    effectiveEnabled(event, channel, prefs) ? 'on' : 'off',
                    event.name,
                  ))}
              </span>
            </div>
          ))}
        </div>
      ))}
      <p style={{ color: colors.muted, fontSize: 12, marginBottom: 0 }}>
        El interruptor junto al nombre de la categoría enciende o apaga toda la
        categoría de una vez. Cada aviso concreto puede llevar su propio ajuste.
      </p>
    </div>
  );
}
