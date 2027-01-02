import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Routes, Route, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { colors } from './theme';
import Reveal from './components/Reveal';
import { serverApi, getSessionToken, signOutAll, hasAdminSessionMarker } from './lib/api';
import { PANEL_ALIANZAS_URL } from './lib/publicAlliancePage';
import { panelAreaForOldRoute } from './lib/panelRedirect';
import { useApi } from './hooks/useApi';
import InvitacionesBadge from './features/alliance/InvitacionesBadge';
import InstallPrompt from './components/InstallPrompt';
import ConsentBanner from './components/ConsentBanner';
import PushPromptBanner from './components/PushPromptBanner';
import OfficerInviteBanner from './features/alliance/OfficerInviteBanner';
import NotificationBell from './components/NotificationBell';
const AlianzaPage = lazy(() => import('./features/alliance/AlianzaPage'));
const AlianzasPage = lazy(() => import('./features/alliance/AlianzasPage'));
const AlliancePanelPage = lazy(() => import('./features/alliance/AlliancePanelPage'));
const LoginPage = lazy(() => import('./features/auth/LoginPage'));
const EntryCodePage = lazy(() => import('./features/auth/EntryCodePage'));
const AccountPage = lazy(() => import('./features/account/AccountPage'));
const LandingPage = lazy(() => import('./features/landing/LandingPage'));
const NovedadesPage = lazy(() => import('./features/changelog/NovedadesPage'));
const FuncionesPage = lazy(() => import('./features/guide/FuncionesPage'));
const DashboardPage = lazy(() => import('./features/dashboard/DashboardPage'));
const GamePage = lazy(() => import('./features/game/GamePage'));
const ShortLinkPage = lazy(() => import('./features/shortlink/ShortLinkPage'));
const ReportPage = lazy(() => import('./features/report/ReportPage'));
const RankingsPage = lazy(() => import('./features/rankings/RankingsPage'));
const RulesPage = lazy(() => import('./features/rules/RulesPage'));
const PlayerPage = lazy(() => import('./features/player/PlayerPage'));
const MyProfilePage = lazy(() => import('./features/player/MyProfilePage'));
const ApplyLeaderPage = lazy(() => import('./features/apply-leader/ApplyLeaderPage'));
const ChatPage = lazy(() => import('./features/chat/ChatPage'));
const AvisoLegalPage = lazy(() => import('./features/legal/AvisoLegalPage'));
const NotFoundPage = lazy(() => import('./features/legal/NotFoundPage'));
const ResetPasswordPage = lazy(() => import('./features/auth/ResetPasswordPage'));
const ConfirmEmailPage = lazy(() => import('./features/auth/ConfirmEmailPage'));
const RegisterPage = lazy(() => import('./features/register/RegisterPage'));
const CreateMatchRequestPage = lazy(() => import('./features/match/CreateMatchRequestPage'));
const MatchIdentificationForm = lazy(() => import('./features/match/MatchIdentificationForm'));
const PublicAlliancePage = lazy(() => import('./features/alliance/PublicAlliancePage'));
const IdentificationMovedPage = lazy(() => import('./features/alliance/IdentificationMovedPage'));
const CreatorsPage = lazy(() => import('./features/creators/CreatorsPage'));
const RegisterLeaderPage = lazy(() => import('./features/register/RegisterLeaderPage'));
const RegisterLeaderDirectPage = lazy(() => import('./features/register/RegisterLeaderDirectPage'));
const RegisterOfficerPage = lazy(() => import('./features/register/RegisterOfficerPage'));
const InfoPage = lazy(() => import('./features/info/InfoPage'));
type Me = { kind: 'admin' | 'player'; role?: string; playerId?: number; managedAllianceId?: string | null; officerRole?: string | null };

const navStyle = ({ isActive }: { isActive: boolean }): React.CSSProperties => ({
  color: isActive ? colors.accent : colors.muted,
  textDecoration: 'none',
  fontWeight: isActive ? 700 : 500,
  fontSize: 14,
  flexShrink: 0,
  padding: '6px 8px',
});

type NavEntry = { to: string; label: string; header?: string };

function PanelRedirect() {
  const { pathname } = useLocation();
  const area = panelAreaForOldRoute(pathname);
  useEffect(() => {
    window.location.replace(`${PANEL_ALIANZAS_URL}/?area=${area}`);
  }, [area]);
  return (
    <p style={{ color: colors.muted, textAlign: 'center', padding: '48px 0' }}>
      La administración ahora vive en el{' '}
      <a href={`${PANEL_ALIANZAS_URL}/?area=${area}`}
        style={{ color: colors.accent, fontWeight: 700 }}>
        Panel de Alianzas
      </a>. Redirigiendo…
    </p>
  );
}

/**
 * NavDropdown — boton con menu desplegable pensado para dedo en movil:
 * se abre/cierra al toque, se cierra solo al navegar o tocar fuera,
 * y el menu es desplazable si hay muchos elementos.
 */
function NavDropdown({ icon, label, items, currentPath }: { icon: string; label: string; items: NavEntry[]; currentPath: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const location = useLocation();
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
  const active = items.some((i) => !i.header && i.to.length > 1 && currentPath.startsWith(i.to.split('?')[0]));

  // El menu se renderiza en un PORTAL con posicion fija: la fila del nav tiene
  // overflow-x:auto, que fuerza overflow-y:auto y recorta (invisible) cualquier
  // menu absoluto desplegado dentro — en el PWA ningun dropdown se veia.
  function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    if (open) { setOpen(false); return; }
    const r = btnRef.current?.getBoundingClientRect();
    setPos(r ? { top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 240)) } : null);
    setOpen(true);
  }

  return (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      <button ref={btnRef} onClick={toggle} style={{
        background: open || active ? 'rgba(255,255,255,0.09)' : 'transparent',
        border: `1px solid ${open || active ? colors.border : 'transparent'}`,
        color: open || active ? colors.text : colors.muted,
        borderRadius: 8, padding: '6px 10px', fontSize: 13, fontWeight: active ? 700 : 500,
        cursor: 'pointer', whiteSpace: 'nowrap',
      }}>
        {icon} {label} <span style={{ fontSize: 10, marginLeft: 2 }}>{open ? '▴' : '▾'}</span>
      </button>
      {open && pos && createPortal(
        <div onClick={(e) => e.stopPropagation()} style={{
          position: 'fixed', top: pos.top, left: pos.left, zIndex: 1000,
          background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 12,
          minWidth: 220, maxWidth: 'calc(100vw - 16px)', maxHeight: '65vh', overflowY: 'auto', padding: 6,
          boxShadow: '0 14px 34px rgba(0,0,0,0.55)',
        }}>
          {items.map((it, idx) => it.header ? (
            <div key={'h' + idx} style={{
              fontSize: 11, fontWeight: 700, color: colors.muted, padding: '9px 10px 3px',
              textTransform: 'uppercase', letterSpacing: 0.5,
            }}>{it.header}</div>
          ) : (
            <NavLink key={it.to + idx} to={it.to} onClick={() => setOpen(false)} style={({ isActive }) => ({
              display: 'block', padding: '9px 10px', borderRadius: 8, fontSize: 13,
              textDecoration: 'none',
              color: isActive ? colors.accent : colors.text, fontWeight: isActive ? 700 : 500,
              background: isActive ? 'rgba(255,255,255,0.07)' : 'transparent',
            })}>{it.label}</NavLink>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}

/* ---------------- SEO por ruta (titulo + description + noindex) ---------------- */

const BASE_TITLE = 'AllianceHub — Torneos, rankings y alianzas de Supremacy 1914';
const DEFAULT_DESC = 'Plataforma comunitaria independiente, sin afiliación con Bytro ni Stillfront, para alianzas de Supremacy 1914: torneos y partidas, rankings, sanciones con evidencia, reglamento y gestión de alianzas.';

// Rutas privadas: se sirven (SPA) pero se piden NO indexar.
const NOINDEX_PREFIXES = ['/admin', '/login', '/registro', '/mi-espacio', '/oficial', '/alianza', '/reset-password', '/chat', '/reportar', '/perfil', '/cuenta', '/j'];

const PUBLIC_TITLES: [RegExp, string][] = [
  [/^\/partidas\/.+/, 'Partida · AllianceHub'],
  [/^\/partidas$/, 'Partidas y torneos · AllianceHub'],
  [/^\/rankings$/, 'Rankings por bajas efectivas · AllianceHub'],
  [/^\/alianzas\/.+/, 'Alianza · AllianceHub'],
  [/^\/alianzas$/, 'Alianzas · AllianceHub'],
  [/^\/a\/.+/, 'Página de alianza · AllianceHub'],
  [/^\/jugadores$/, 'Jugadores · AllianceHub'],
  [/^\/jugador\/.+/, 'Jugador · AllianceHub'],
  [/^\/reglas$/, 'Reglamento · AllianceHub'],
  [/^\/info$/, 'Información · AllianceHub'],
  [/^\/funciones$/, 'Funciones · AllianceHub'],
  [/^\/novedades$/, 'Novedades · AllianceHub'],
  [/^\/aviso-legal$/, 'Aviso legal · AllianceHub'],
  [/^\/lider\/solicitud$/, 'Registro de liderazgo de alianza · AllianceHub'],
];

function applySeo(pathname: string) {
  const privateRoute = NOINDEX_PREFIXES.some((p) => pathname.startsWith(p));
  let title = BASE_TITLE;
  let desc = DEFAULT_DESC;
  if (!privateRoute) {
    for (const [re, t] of PUBLIC_TITLES) {
      if (re.test(pathname)) { title = t; break; }
    }
  } else {
    desc = 'Zona de trabajo de AllianceHub. Inicia sesión para continuar.';
  }
  document.title = title;
  let md = document.querySelector('meta[name="description"]');
  if (!md) {
    md = document.createElement('meta');
    md.setAttribute('name', 'description');
    document.head.appendChild(md);
  }
  md.setAttribute('content', desc);
  let robots = document.querySelector('meta[name="robots"]');
  if (!robots) {
    robots = document.createElement('meta');
    robots.setAttribute('name', 'robots');
    document.head.appendChild(robots);
  }
  robots.setAttribute('content', privateRoute ? 'noindex, nofollow' : 'index, follow');
}

export default function App() {
  const { data: me, reload } = useApi<Me>(() => serverApi.get('/me'), []);
  const location = useLocation();
  useEffect(() => {
    applySeo(location.pathname);
    // SPA: el tag de index.html solo captura la carga inicial; cada navegacion
    // interna se reporta como page_view (analytics nunca debe romper la app).
    try {
      const w = window as unknown as { gtag?: (...args: unknown[]) => void };
      if (typeof w.gtag === 'function') {
        w.gtag('event', 'page_view', {
          page_path: location.pathname + location.search,
          page_title: document.title,
        });
      }
    } catch { /* noop */ }
  }, [location.pathname, location.search]);
  const navigate = useNavigate();
  const loggedIn = !!getSessionToken() || hasAdminSessionMarker();
  // Fase 7: AllianceHub es la cara pública; el trabajo interno
  // (líderes, oficiales y staff) vive en el Panel de Alianzas.
  const hasWorkspace = me?.kind === 'admin' || !!me?.officerRole
    || !!me?.managedAllianceId || hasAdminSessionMarker();

  const commonLinks = (
    <>
      <NavLink to="/partidas" style={navStyle}>⚔️ Partidas</NavLink>
      <NavLink to="/rankings" style={navStyle}>🏆 Rankings</NavLink>
      <NavLink to="/alianzas" style={navStyle}>🛡️ Alianzas</NavLink>
      <NavLink to="/creadores" style={navStyle}>Creadores</NavLink>
      <NavDropdown icon="ℹ️" label="Información" currentPath={location.pathname} items={[
        { to: '/info?tab=novedades', label: '🆕 Novedades' },
        { to: '/info?tab=funciones', label: '🧭 Funciones del proyecto' },
        { to: '/info?tab=reglas', label: '📜 Reglamento' },
        { to: '/info?tab=liderazgo', label: '🛡 Cómo ser líder' },
      ]} />
    </>
  );

  const playerLinks = !!getSessionToken() ? (
    <>
      <NavDropdown icon="🚩" label="Mi alianza" currentPath={location.pathname} items={[
        { to: '/alianza', label: 'Panel de mi alianza' },
      ]} />
      <NavLink to="/perfil" style={navStyle}>🎮 Mi perfil</NavLink>
      <NavLink to="/reportar" style={navStyle}>Reportar</NavLink>
    </>
  ) : null;

  const panelLink = hasWorkspace ? (
    <a href={PANEL_ALIANZAS_URL} style={navStyle({ isActive: false })}>
      🦅 Panel de Alianzas
    </a>
  ) : null;

  const pillBase: React.CSSProperties = {
    borderRadius: 20, padding: '7px 14px', fontSize: 13, fontWeight: 700,
    cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
  };

  return (
    <div style={{ fontFamily: 'system-ui', background: colors.bg, color: colors.text, minHeight: '100vh' }}>
      <nav style={{
        borderBottom: `1px solid ${colors.border}`, position: 'sticky', top: 0, zIndex: 10,
        backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', background: 'rgba(13,19,48,0.85)',
      }}>
        {/* Fila 1: identidad + botones de modo permanentes + entrar/salir.
            En movil la fila mide ~427px (logo + 2 pills + Entrar, todos
            flexShrink:0) y sin arreglo ensanchaba el documento entero a 427px
            en TODAS las paginas. El encaje real esta en index.css (<=640px:
            la fila se envuelve a 2 lineas con los tamanos originales, 16/13/
            14px, "Entrar" siempre visible); aqui solo overflow-x:hidden
            para que nada de la fila se salga. */}
        <div className="ah-nav-top" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '10px 16px', overflowX: 'hidden' }}>
          <NavLink to="/" className="ah-nav-logo" style={{ ...navStyle({ isActive: false }), fontWeight: 800, color: colors.accent, fontSize: 16, padding: '6px 0' }}>
            ⚔️ AllianceHub
          </NavLink>
          <button onClick={() => {
            if (getSessionToken()) navigate('/perfil');
            else navigate('/login?mode=player');
          }} className="ah-nav-pill" style={{
            ...pillBase,
            background: colors.success,
            border: `1.5px solid ${colors.success}`,
            color: '#08130a',
          }}>🎮 Jugador</button>
          <a href={PANEL_ALIANZAS_URL} className="ah-nav-pill" style={{
            ...pillBase,
            background: colors.warning,
            border: `1.5px solid ${colors.warning}`,
            color: '#1a1400',
            textDecoration: 'none',
            display: 'inline-flex', alignItems: 'center',
          }}>🛡 Panel</a>
          <span style={{ flex: 1 }} />
          {loggedIn && <NotificationBell />}
          {loggedIn ? (
            <>
              <NavLink to="/cuenta" className="ah-nav-account" style={{ ...navStyle({ isActive: false }), border: `1px solid ${colors.border}`, borderRadius: 20, padding: '6px 14px', flexShrink: 0 }}>👤 Mi cuenta</NavLink>
              <button onClick={() => { signOutAll().finally(() => reload()); }} className="ah-nav-account" style={{
                background: 'transparent', color: colors.muted, border: `1px solid ${colors.border}`,
                padding: '6px 14px', borderRadius: 20, cursor: 'pointer', fontSize: 13, flexShrink: 0,
              }}>Salir</button>
            </>
          ) : (
            <NavLink to="/login" className="ah-nav-account" style={{ ...navStyle({ isActive: false }), border: `1px solid ${colors.border}`, borderRadius: 20, padding: '6px 14px' }}>Entrar</NavLink>
          )}
        </div>
        {/* Fila 2: nav horizontal deslizable con los enlaces del modo activo */}
        <div style={{
          display: 'flex', gap: 2, alignItems: 'center',
          overflowX: 'auto', WebkitOverflowScrolling: 'touch', whiteSpace: 'nowrap',
          padding: '0 12px 8px',
        }}>
          {commonLinks}
          {playerLinks}
          {panelLink}
        </div>
      </nav>
      <main style={{ maxWidth: 1080, margin: '0 auto', padding: '24px 16px' }}>
        <InstallPrompt />
        <PushPromptBanner />
        <ConsentBanner />
        <InvitacionesBadge />
        <OfficerInviteBanner />
        <Reveal key={location.pathname}>
        <Suspense fallback={<p style={{ color: colors.muted, textAlign: 'center', padding: '48px 0' }}>Cargando página…</p>}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/entrar" element={<EntryCodePage />} />
          <Route path="/partidas" element={<DashboardPage />} />
          <Route path="/partidas/nueva" element={<CreateMatchRequestPage />} />
          <Route path="/partidas/:id" element={<GamePage />} />
          <Route path="/partidas/:id/identificacion" element={<MatchIdentificationForm />} />
          <Route path="/j/:code" element={<ShortLinkPage />} />
          <Route path="/novedades" element={<NovedadesPage />} />
          <Route path="/info" element={<InfoPage />} />
          <Route path="/funciones" element={<FuncionesPage />} />
          <Route path="/reportar" element={<ReportPage />} />
          <Route path="/rankings" element={<RankingsPage />} />
          <Route path="/reglas" element={<RulesPage />} />
          <Route path="/jugador/:id" element={<PlayerPage />} />
          <Route path="/perfil" element={<MyProfilePage />} />
          <Route path="/jugadores" element={<Navigate to="/rankings?tab=market" replace />} />
          <Route path="/alianzas" element={<AlianzasPage />} />
          <Route path="/alianzas/:id" element={<AlianzaPage />} />
          <Route path="/a/:slug" element={<PublicAlliancePage />} />
          <Route path="/alianzas/:id/identificacion" element={<IdentificationMovedPage />} />
          <Route path="/alianza" element={<AlliancePanelPage />} />
          <Route path="/oficial/alianza" element={<PanelRedirect />} />
          <Route path="/lider/solicitud" element={<ApplyLeaderPage />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/registro" element={<RegisterPage />} />
          <Route path="/creadores" element={<CreatorsPage />} />
          <Route path="/registro/lider" element={<RegisterLeaderPage />} />
          <Route path="/registro/lider-directo" element={<RegisterLeaderDirectPage />} />
          <Route path="/registro/oficial" element={<RegisterOfficerPage />} />
          <Route path="/aviso-legal" element={<AvisoLegalPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/confirmar-correo" element={<ConfirmEmailPage />} />
          <Route path="/cuenta" element={<AccountPage />} />
          <Route path="/alianza/sanciones" element={<PanelRedirect />} />
          <Route path="/mi-espacio" element={<PanelRedirect />} />
          <Route path="/admin" element={<PanelRedirect />} />
          <Route path="/admin/*" element={<PanelRedirect />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
        </Suspense>
        </Reveal>
        <footer style={{ marginTop: 40, paddingTop: 16, borderTop: `1px solid ${colors.border}`, textAlign: 'center', fontSize: 13, color: colors.muted }}>
          <NavLink to="/aviso-legal" style={{ color: colors.muted, textDecoration: 'underline', textUnderlineOffset: 4 }}>Aviso legal y privacidad</NavLink>
          {' · '}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event('ah-open-privacy'))}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: colors.muted, fontSize: 13, textDecoration: 'underline', textUnderlineOffset: 4, padding: 0 }}
          >
            Privacidad y Analytics
          </button>
          {' · '}
          <a href="mailto:contacto@alliancehub.app" style={{ color: colors.muted, textDecoration: 'underline', textUnderlineOffset: 4 }}>contacto@alliancehub.app</a>
        </footer>
      </main>
    </div>
  );
}
