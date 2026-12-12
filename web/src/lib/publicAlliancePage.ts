// publicAlliancePage.ts — página pública de alianza (Fase B).
//
// La página se edita en el Panel de Alianzas (panel.alliancehub.app;
// panel-de-alianzas.web.app sigue funcionando como enlace alternativo)
// y se muestra aquí, en la cara pública/competición: alliancehub.app/a/<slug>.
// La RPC census_public_alliance_page solo devuelve campos públicos
// (nombre, slug, descripción, imagen, mensaje, enlaces y la URL del
// formulario del Panel). Banner de portada + logo de perfil dan
// personalidad (11 dic 2026). AllianceHub no recopila números:
// el formulario de identificación por alianza vive en el Panel.

import { publicDb } from './api';

export const PANEL_ALIANZAS_URL = 'https://panel.alliancehub.app';

export interface PublicPageLink {
  label: string;
  url: string;
}

export type PublicAlliancePage =
  | { status: 'ok'; name: string; slug: string; description: string | null;
      image_url: string | null; logo_url?: string | null;
      banner_url?: string | null; recruit_message: string | null;
      recruiting?: boolean;
      links: PublicPageLink[]; form_url: string }
  | { status: 'unpublished'; name: string; slug: string }
  | { status: 'redirect'; slug: string };

/** Slug válido para consultar: minúsculas, números y guiones, 3–40. */
export function isValidSlug(slug: string): boolean {
  return slug.length >= 3 && slug.length <= 40
    && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
}

/** Solo enlaces https se muestran (la BD ya lo valida; esto es el cinturón). */
export function safePageLinks(links: unknown): PublicPageLink[] {
  if (!Array.isArray(links)) return [];
  return links
    .filter((l): l is PublicPageLink =>
      !!l && typeof l === 'object'
      && typeof (l as PublicPageLink).label === 'string'
      && typeof (l as PublicPageLink).url === 'string'
      && /^https:\/\/\S+$/.test((l as PublicPageLink).url))
    .slice(0, 8);
}

export async function fetchPublicAlliancePage(
  slug: string,
): Promise<PublicAlliancePage | null> {
  const clean = slug.trim().toLowerCase();
  if (!isValidSlug(clean)) return null;
  const { data, error } = await publicDb.rpc('census_public_alliance_page', {
    p_slug: clean,
  });
  if (error || !data) return null;
  const page = data as PublicAlliancePage;
  if (page.status === 'ok') page.links = safePageLinks(page.links);
  return page;
}

/** Slug de la página pública de una alianza de AllianceHub, si la tiene. */
export async function fetchPublicSlugForAlliance(
  allianceId: string,
): Promise<string | null> {
  const { data, error } = await publicDb.rpc('census_public_slug_for_alliance', {
    p_alliance: allianceId,
  });
  if (error || typeof data !== 'string' || !isValidSlug(data)) return null;
  return data;
}
