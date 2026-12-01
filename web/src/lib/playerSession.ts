import { useEffect, useState } from 'react';
import { serverApi, getSessionToken } from './api';

/**
 * Sesion de jugador v2: el token del server (Player id:token) es la fuente.
 * /api/me verifica el token y devuelve kind + playerId. Sin sesion -> null.
 */
export type PlayerSession = { playerId: number } | null;

export function usePlayerSession(): { session: PlayerSession; loading: boolean } {
  const [session, setSession] = useState<PlayerSession>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let requestId = 0;
    async function resolve() {
      const current = ++requestId;
      const playerId = localStorage.getItem('ah2_player_id');
      if (!getSessionToken() || !playerId) {
        if (!cancelled && current === requestId) { setSession(null); setLoading(false); }
        return;
      }
      try {
        const me = await serverApi.get('/me');
        // Cualquier identidad con playerId vale (admin/oficial que tambien es
        // jugador): la sesion Auth nunca debe sombrear la sesion de jugador.
        if (!cancelled && current === requestId) setSession(me.playerId ? { playerId: me.playerId } : null);
      } catch {
        if (!cancelled && current === requestId) setSession(null);
      } finally {
        if (!cancelled && current === requestId) setLoading(false);
      }
    }
    resolve();
    // Re-validar si el token cambia en OTRA pestana (logout/login ahi) o al
    // volver de bfcache: evita el render viejo con la identidad anterior.
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'ah2_token' || e.key === 'ah2_player_id' || e.key === null) resolve();
    };
    const onPageshow = () => resolve();
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageshow);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageshow);
    };
  }, []);

  return { session, loading };
}

export function getStoredPlayerName(): string | null {
  return localStorage.getItem('ah2_player_name');
}

/**
 * playerId efectivo de CUALQUIER identidad logueada: la sesion de jugador
 * si existe; si no, la cuenta staff/admin vinculada a un jugador (via /api/me).
 * Asi el toggle de push (y cualquier cosa ligada al jugador) es visible
 * tambien entrando como admin, no solo con la sesion de jugador.
 */
export function useAnyPlayerId(): number | null {
  const { session } = usePlayerSession();
  const [fallback, setFallback] = useState<number | null>(null);
  useEffect(() => {
    if (session?.playerId) return;
    let cancelled = false;
    serverApi.get('/me')
      .then((me: { playerId?: number }) => {
        if (!cancelled && me?.playerId) setFallback(Number(me.playerId));
      })
      .catch(() => { /* sin sesion: null */ });
    return () => { cancelled = true; };
  }, [session]);
  return session?.playerId ?? fallback;
}

/**
 * Rol de visibilidad para reglas (public/player/official/leader/admin/superadmin).
 * Derivado de /api/me: staff por rol, lider/oficial por managedAllianceId.
 */
export function useVisibilityRole(): string {
  const [role, setRole] = useState('public');
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!getSessionToken()) return;
      try {
        const me = await serverApi.get('/me');
        if (cancelled) return;
        if (me.kind === 'admin') {
          if (me.role === 'superadmin') setRole('superadmin');
          else if (me.role === 'event_admin' || me.role === 'moderator') setRole('admin');
          else setRole('leader'); // alliance_leader
        } else if (me.managedAllianceId) {
          setRole('leader');
        } else {
          setRole('player');
        }
      } catch { /* public */ }
    })();
    return () => { cancelled = true; };
  }, []);
  return role;
}

const VISIBILITY_ORDER: Record<string, number> = { public: 0, player: 1, official: 2, leader: 3, admin: 4, superadmin: 5 };

export function canSeeRuleSection(userRole: string, sectionVisibility: string | null | undefined): boolean {
  const userLevel = VISIBILITY_ORDER[userRole] ?? 0;
  const sectionLevel = VISIBILITY_ORDER[sectionVisibility || 'public'] ?? 0;
  return userLevel >= sectionLevel;
}
