import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { colors } from '../theme';
import {
  fetchInbox,
  fetchUnreadCount,
  formatRelativeTime,
  getNotifIdentity,
  markInboxRead,
  safeDeepLink,
  type InboxItem,
  type InboxSource,
  type NotifIdentity,
} from '../lib/notifications';

/**
 * Campana de avisos in-app. Funciona con sesión de jugador (ID + nombre),
 * con cuenta de correo (admin/líder/oficial) o con las dos a la vez: en
 * ese caso junta ambas bandejas y suma los no leídos.
 *
 * Si el servidor aún no tiene las RPC de notificaciones, la campana no se
 * muestra: nada de botones rotos mientras llega la migración.
 */
export default function NotificationBell() {
  const [identity, setIdentity] = useState<NotifIdentity | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  const sources = useCallback((id: NotifIdentity): InboxSource[] => {
    const list: InboxSource[] = [];
    if (id.playerId) list.push('player');
    if (id.hasAuth) list.push('auth');
    return list;
  }, []);

  const refreshCount = useCallback(async (id: NotifIdentity) => {
    const srcs = sources(id);
    if (srcs.length === 0) {
      setAvailable(false);
      setUnread(0);
      return;
    }
    let total = 0;
    let anyOk = false;
    let allMissing = true;
    for (const source of srcs) {
      const res = await fetchUnreadCount(source, id.playerId);
      if (!res.missing) allMissing = false;
      if (res.data !== null && !res.error) {
        total += res.data;
        anyOk = true;
        continue;
      }
      // Sin RPC de conteo: se deriva de la lista (límite 50).
      const list = await fetchInbox(source, id.playerId, 50);
      if (!list.missing) allMissing = false;
      if (list.data && !list.error) {
        total += list.data.unread ?? list.data.items.filter((i) => !i.readAt).length;
        anyOk = true;
      }
    }
    if (allMissing && !anyOk) {
      setAvailable(false);
      return;
    }
    setAvailable(true);
    setUnread(total);
  }, [sources]);

  // Identidad + contador al montar, al navegar y al volver a la pestaña.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const id = await getNotifIdentity();
      if (cancelled) return;
      setIdentity(id);
      await refreshCount(id);
    })().catch(() => { /* la campana nunca rompe la página */ });
    return () => { cancelled = true; };
  }, [location.pathname, refreshCount]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !identity) return;
      void refreshCount(identity);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'ah2_token' || e.key === 'ah2_player_id' || e.key === null) {
        void getNotifIdentity().then((id) => {
          setIdentity(id);
          return refreshCount(id);
        }).catch(() => { /* noop */ });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('storage', onStorage);
    const timer = window.setInterval(onVisible, 120000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('storage', onStorage);
      window.clearInterval(timer);
    };
  }, [identity, refreshCount]);

  useEffect(() => { setOpen(false); }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const loadList = useCallback(async () => {
    if (!identity) return;
    setListError(null);
    const merged: InboxItem[] = [];
    let failed = false;
    for (const source of sources(identity)) {
      const res = await fetchInbox(source, identity.playerId, 50);
      if (res.data && !res.error) merged.push(...res.data.items);
      else if (!res.missing) failed = true;
    }
    merged.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    setItems(merged);
    if (failed && merged.length === 0) {
      setListError('No se pudieron cargar tus avisos. Revisa tu conexión e inténtalo de nuevo.');
    }
  }, [identity, sources]);

  function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      // En móvil la campana puede quedar a la izquierda (la fila del nav se
      // envuelve a dos líneas): anclar el panel al borde derecho del botón
      // lo sacaba fuera de pantalla por la izquierda. Se calcula el ancho
      // y se encaja el panel entero dentro de la ventana, con 8px de aire.
      const vw = window.innerWidth;
      const width = Math.min(380, vw - 16);
      const left = Math.min(Math.max(8, r.right - width), Math.max(8, vw - width - 8));
      setPos({ top: r.bottom + 6, left, width });
    } else {
      setPos(null);
    }
    setOpen(true);
    setItems(null);
    void loadList();
  }

  async function markRead(targets: InboxItem[]) {
    if (!identity || targets.length === 0) return;
    const unreadTargets = targets.filter((i) => !i.readAt);
    if (unreadTargets.length === 0) return;
    // Optimista: se marca en pantalla y luego se confirma con el servidor.
    setItems((prev) => prev?.map((i) => (
      unreadTargets.some((t) => t.id === i.id && t.source === i.source)
        ? { ...i, readAt: new Date().toISOString() }
        : i
    )) ?? prev);
    setUnread((n) => Math.max(0, n - unreadTargets.length));
    for (const source of sources(identity)) {
      const ids = unreadTargets.filter((i) => i.source === source).map((i) => i.id);
      if (ids.length > 0) await markInboxRead(source, identity.playerId, ids);
    }
  }

  async function onItemClick(item: InboxItem) {
    const link = safeDeepLink(item.url);
    await markRead([item]);
    setOpen(false);
    if (!link) return;
    if (link.external) window.open(link.href, '_blank', 'noopener,noreferrer');
    else navigate(link.href);
  }

  async function markAllRead() {
    if (!items) return;
    setBusy(true);
    try {
      await markRead(items);
      if (identity) await refreshCount(identity);
    } finally {
      setBusy(false);
    }
  }

  if (!identity || available !== true) return null;
  if (!identity.playerId && !identity.hasAuth) return null;

  const prefsPath = identity.hasAuth ? '/cuenta' : '/perfil';

  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-label={unread > 0 ? `Avisos, ${unread} sin leer` : 'Avisos'}
        aria-expanded={open}
        style={{
          minWidth: 44, minHeight: 44, borderRadius: 20, cursor: 'pointer',
          background: open ? 'rgba(255,255,255,0.09)' : 'transparent',
          border: `1px solid ${colors.border}`, color: colors.text,
          fontSize: 17, position: 'relative', padding: '6px 10px',
        }}
      >
        🔔
        {unread > 0 && (
          <span style={{
            position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20,
            borderRadius: 10, background: colors.danger, color: '#fff',
            fontSize: 11, fontWeight: 800, lineHeight: '20px', textAlign: 'center',
            padding: '0 5px', boxSizing: 'border-box',
          }}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && pos && createPortal(
        <div
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-label="Tus avisos"
          style={{
            position: 'fixed', top: pos.top, left: pos.left, zIndex: 1000,
            width: pos.width, maxWidth: 'calc(100vw - 16px)', maxHeight: '72vh',
            boxSizing: 'border-box',
            display: 'flex', flexDirection: 'column',
            background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 12,
            boxShadow: '0 14px 34px rgba(0,0,0,0.55)', overflow: 'hidden',
          }}
        >
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 8, padding: '6px 8px 6px 14px', borderBottom: `1px solid ${colors.border}`,
          }}>
            <strong style={{ color: colors.text, fontSize: 14, minWidth: 0, overflowWrap: 'anywhere' }}>
              Avisos{unread > 0 ? ` · ${unread} sin leer` : ''}
            </strong>
            <button
              type="button"
              onClick={() => void markAllRead()}
              disabled={busy || unread === 0}
              style={{
                minHeight: 44, padding: '8px 10px', background: 'transparent', border: 'none', flexShrink: 0,
                color: unread === 0 ? colors.muted : colors.accent, fontSize: 13,
                fontWeight: 700, cursor: busy || unread === 0 ? 'default' : 'pointer',
              }}
            >
              Marcar todas leídas
            </button>
          </div>
          <div style={{ overflowY: 'auto' }}>
            {items === null && (
              <p style={{ color: colors.muted, fontSize: 13, padding: '16px 14px', margin: 0 }}>
                Cargando tus avisos…
              </p>
            )}
            {listError && (
              <div style={{ padding: '14px' }}>
                <p style={{ color: colors.warning, fontSize: 13, marginTop: 0 }}>⚠️ {listError}</p>
                <button
                  type="button"
                  onClick={() => { setItems(null); void loadList(); }}
                  style={{
                    minHeight: 44, padding: '10px 16px', borderRadius: 8, border: 'none',
                    background: colors.accent, color: '#fff', fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  Reintentar
                </button>
              </div>
            )}
            {items !== null && !listError && items.length === 0 && (
              <p style={{ color: colors.muted, fontSize: 13, padding: '16px 14px', margin: 0 }}>
                No tienes avisos todavía. Cuando pase algo que te importe, aparecerá aquí.
              </p>
            )}
            {items?.map((item) => {
              const isUnread = !item.readAt;
              const link = safeDeepLink(item.url);
              return (
                <button
                  key={`${item.source}:${item.id}`}
                  type="button"
                  onClick={() => void onItemClick(item)}
                  style={{
                    display: 'flex', gap: 10, width: '100%', textAlign: 'left',
                    minHeight: 44, padding: '12px 14px', border: 'none',
                    borderBottom: `1px solid ${colors.border}`,
                    background: isUnread ? 'rgba(255,143,0,0.08)' : 'transparent',
                    cursor: 'pointer', boxSizing: 'border-box',
                  }}
                >
                  <span style={{
                    width: 9, height: 9, borderRadius: '50%', marginTop: 5, flexShrink: 0,
                    background: isUnread ? colors.accent : 'transparent',
                    border: isUnread ? 'none' : `1px solid ${colors.border}`,
                  }} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{
                      color: colors.text, fontSize: 13, display: 'block',
                      fontWeight: isUnread ? 700 : 500, overflowWrap: 'anywhere',
                    }}>
                      {item.title}
                    </span>
                    {item.body && (
                      <span style={{ color: colors.muted, fontSize: 12, display: 'block', marginTop: 2, overflowWrap: 'anywhere' }}>
                        {item.body}
                      </span>
                    )}
                    <span style={{ color: colors.muted, fontSize: 11, display: 'block', marginTop: 3 }}>
                      {formatRelativeTime(item.createdAt)}
                      {link ? ' · Toca para abrir' : ''}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <div style={{ borderTop: `1px solid ${colors.border}`, padding: '4px 8px' }}>
            <Link
              to={prefsPath}
              onClick={() => setOpen(false)}
              style={{
                display: 'flex', alignItems: 'center', minHeight: 44, padding: '0 6px',
                color: colors.accent, fontSize: 13, fontWeight: 700, textDecoration: 'none',
              }}
            >
              ⚙️ Elegir qué avisos quiero recibir
            </Link>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
