/**
 * prerender-shells.mjs — GitHub Pages es estatico: sin esto, cada ruta SPA
 * del sitemap responde 404 + noindex (404.html) y Search Console advierte
 * URLs enviadas no encontradas / excluidas por noindex.
 * Tras el build, copia dist/index.html como <ruta>/index.html para cada URL
 * del sitemap, con canonical y og:url propios. La SPA arranca igual y
 * React Router lee la ruta real. Solo URLs del sitemap (publicas).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const shell = readFileSync(join(dist, 'index.html'), 'utf8');
const sitemap = readFileSync(join(dist, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
let made = 0;
for (const loc of locs) {
  const path = new URL(loc).pathname.replace(/^\/+|\/+$/g, '');
  if (!path || path.includes('..')) continue;
  const html = shell
    .replace('<link rel="canonical" href="https://alliancehub.app/" />', `<link rel="canonical" href="${loc}" />`)
    .replace('<meta property="og:url" content="https://alliancehub.app/" />', `<meta property="og:url" content="${loc}" />`);
  mkdirSync(join(dist, path), { recursive: true });
  writeFileSync(join(dist, path, 'index.html'), html);
  made++;
}
console.log(`[shells] ${made} rutas del sitemap con respuesta 200`);
