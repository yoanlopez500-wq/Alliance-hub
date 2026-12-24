// partida-share — preview (Open Graph / Twitter) por partida.
//
// AllianceHub es una SPA en GitHub Pages: /partidas/<slug> sirve el
// 404.html genérico y los rastreadores de WhatsApp/Discord/Telegram no
// ejecutan JavaScript, así que toda partida compartida salía con el
// título e imagen genéricos. Esta función es la ruta share:
//   GET /functions/v1/partida-share/<slug>[?token=<invitación>]
// Sirve HTML con og:title/description/image de ESA partida y redirige
// a la persona a la ficha canónica alliancehub.app/partidas/<slug>.
//
// Reglas de preview (Yoan, 23 dic 2026):
// - Pública (abierta/cerrada/en curso/finalizada): preview rica.
// - Privada CON token de invitación válido: preview rica también.
//   Nombre/descripción/portada no son secretos; lo único sensible es
//   el ID de juego y la contraseña, que nunca van aquí (solo los ven
//   confirmados que aceptaron el reglamento).
// - Privada sin token o con token inválido, interna sin invitación,
//   borrador, cancelada, archivada o inexistente: preview genérica
//   segura, sin filtrar nombre/descripción/imagen.
// La visibilidad la decide el RPC public_match_get (anon), la misma
// puerta que la ficha: aquí no se lee la tabla matches ni se toca
// ninguna credencial. La descripción además se sanea (fuera líneas
// de contraseña/ID) antes de ir al meta.
//
// Despliegue: verify_jwt=false (los rastreadores no llevan auth).

const SUPA_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

const SITE = 'https://alliancehub.app';
const FALLBACK_IMAGE = `${SITE}/icons/og-image.png`;
const GENERIC_TITLE = 'AllianceHub — Torneos, rankings y alianzas de Supremacy 1914';
const GENERIC_DESC =
  'Compite con tu alianza: partidas y torneos con resultados verificados, rankings por bajas efectivas y disciplina con evidencia.';

interface Match {
  slug: string | null;
  name: string;
  description: string | null;
  status: string;
  match_type: string | null;
  is_private: boolean;
  starts_at: string | null;
  starts_mode: string | null;
  starts_label: string | null;
  map_name: string | null;
  game_speed: string | null;
  image_url: string | null;
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function briefDescription(description: string | null, max = 180): string {
  if (!description?.trim()) return '';
  const clean = description
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) =>
      !/(contrase[ñn]a|password|passwd|clave\s*(de\s*)?(la\s*)?partida|id\s*(de\s*)?(la\s*)?partida|game[_\s-]?id)\s*[:=]/i
        .test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function dateLabel(m: Match): string | null {
  if (m.starts_label?.trim()) return m.starts_label.trim();
  if (m.starts_mode === 'soon') return 'Próximamente';
  if (m.starts_at && m.starts_mode !== 'tba') {
    const d = new Date(m.starts_at);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString('es-ES', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        hour: 'numeric', minute: '2-digit',
        timeZone: 'America/New_York', timeZoneName: 'short',
      });
    }
  }
  return null;
}

function safeImage(imageUrl: string | null): string {
  if (!imageUrl) return FALLBACK_IMAGE;
  try {
    const u = new URL(imageUrl);
    return u.protocol === 'https:' ? u.toString() : FALLBACK_IMAGE;
  } catch {
    return FALLBACK_IMAGE;
  }
}

function htmlPage(opts: {
  title: string;
  description: string;
  image: string;
  ogUrl: string;
  canonical: string;
  redirect: string;
  robots: string;
}): string {
  const t = esc(opts.title);
  const d = esc(opts.description);
  const img = esc(opts.image);
  const ogUrl = esc(opts.ogUrl);
  const canonical = esc(opts.canonical);
  const redirect = esc(opts.redirect);
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${t}</title>
<meta name="description" content="${d}" />
<meta name="robots" content="${opts.robots}" />
<link rel="canonical" href="${canonical}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="AllianceHub" />
<meta property="og:url" content="${ogUrl}" />
<meta property="og:title" content="${t}" />
<meta property="og:description" content="${d}" />
<meta property="og:image" content="${img}" />
<meta property="og:image:alt" content="${t}" />
<meta property="og:locale" content="es_ES" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${t}" />
<meta name="twitter:description" content="${d}" />
<meta name="twitter:image" content="${img}" />
<meta http-equiv="refresh" content="0; url=${redirect}" />
<script>location.replace(${JSON.stringify(opts.redirect)});</script>
</head>
<body>
<p>Abriendo la partida en AllianceHub… <a href="${redirect}">Entrar</a></p>
</body>
</html>`;
}

async function fetchMatch(
  slug: string,
  token: string | null,
): Promise<{ match: Match | null; privateGate: boolean }> {
  if (!SUPA_URL || !ANON_KEY) return { match: null, privateGate: false };
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/rpc/public_match_get`, {
      method: 'POST',
      headers: {
        apikey: ANON_KEY,
        Authorization: `Bearer ${ANON_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_ref: slug, p_share_token: token }),
    });
    if (!res.ok) return { match: null, privateGate: false };
    const payload = await res.json() as {
      found?: boolean;
      private?: boolean;
      match?: Match;
    } | null;
    if (!payload?.found) return { match: null, privateGate: false };
    if (payload.private || !payload.match) {
      return { match: null, privateGate: true };
    }
    return { match: payload.match, privateGate: false };
  } catch {
    return { match: null, privateGate: false };
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('method not allowed', { status: 405 });
  }
  const url = new URL(req.url);
  // /functions/v1/partida-share/<slug> (también ?slug= como respaldo)
  const parts = url.pathname.split('/').filter(Boolean);
  const slug = decodeURIComponent(parts[parts.length - 1] ?? '')
    .toLowerCase();
  const token = url.searchParams.get('token');
  const validSlug = /^[a-z0-9][a-z0-9-]{0,119}$/.test(slug)
    && slug !== 'partida-share';

  const canonical = validSlug ? `${SITE}/partidas/${slug}` : `${SITE}/partidas`;
  const shareUrl = validSlug
    ? `${SUPA_URL}/functions/v1/partida-share/${slug}`
    : `${SITE}/partidas`;

  let page: string;
  let cache = 'public, max-age=60';

  const { match } = validSlug
    ? await fetchMatch(slug, token)
    : { match: null };

  // Rica solo si la ficha es visible con este enlace y no es interna
  // sin invitación. public_match_get ya oculta borrador/cancelada/
  // archivada y exige token en privada; aquí se refuerza el estado y
  // se deja genérica la interna que no lleva invitación.
  const rich = !!match
    && !['draft', 'cancelled', 'archived'].includes(match.status)
    && (match.is_private || match.match_type !== 'internal');

  if (rich && match) {
    const name = match.name.replace(/\s+/g, ' ').trim().slice(0, 110);
    const meta = [
      dateLabel(match) ? `📅 ${dateLabel(match)}` : '',
      match.map_name?.trim() ? `🗺️ ${match.map_name.trim()}` : '',
      match.game_speed?.trim() ? `⏩ ${match.game_speed.trim()}` : '',
    ].filter(Boolean).join(' · ');
    const desc = briefDescription(match.description);
    const description = [meta, desc].filter(Boolean).join(' — ')
      || 'Partida en AllianceHub: inscripción, reglas y resultados.';
    const redirect = match.is_private && token
      ? `${canonical}?token=${encodeURIComponent(token)}`
      : canonical;
    page = htmlPage({
      title: `${name} · AllianceHub`,
      description: description.slice(0, 220),
      image: safeImage(match.image_url),
      ogUrl: shareUrl,
      canonical,
      redirect,
      robots: match.is_private ? 'noindex, nofollow' : 'index, follow',
    });
    // Con token no se cachea en compartido: el enlace es la invitación.
    cache = match.is_private
      ? 'private, no-store'
      : 'public, max-age=300';
  } else {
    page = htmlPage({
      title: GENERIC_TITLE,
      description: GENERIC_DESC,
      image: FALLBACK_IMAGE,
      ogUrl: shareUrl,
      canonical,
      redirect: canonical,
      robots: 'noindex, follow',
    });
  }

  return new Response(req.method === 'HEAD' ? null : page, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
    },
  });
});
