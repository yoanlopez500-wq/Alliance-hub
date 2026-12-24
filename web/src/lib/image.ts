/**
 * Compresion de imagenes en el navegador (canvas -> WebP).
 * Misma tuberia que storage-utils.js del v1: el cliente comprime y el
 * server v2 solo sube el base64 al bucket (public-assets).
 */
import { publicDb } from './api';

export async function compressImage(file: File, maxWidth: number, quality = 0.75): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxWidth / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', quality));
  if (!blob) throw new Error('No se pudo comprimir la imagen');
  const buf = await blob.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export const IMAGE_KINDS = {
  logo: 512,
  banner: 1600,
  announcement: 1200,
} as const;

/**
 * Subida de evidencia/capturas reutilizable (misma tuberia que los strikes
 * y los reportes: comprimir a WebP + bucket 'evidence'). Devuelve las URLs
 * publicas. El llamante decide donde guardarlas (evidence_urls de un strike,
 * de un reclamo o de una certificacion).
 */
export const EVIDENCE_BUCKET = 'evidence';

function b64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}

export async function uploadEvidenceFiles(files: File[], folder: string): Promise<string[]> {
  const urls: string[] = [];
  const targetId = folder + '_' + Date.now();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const isImage = f.type.startsWith('image/');
    const payload = isImage ? b64ToBlob(await compressImage(f, 1200, 0.7), 'image/webp') : f;
    const filePath = `${folder}/${targetId}/${i}_${isImage ? 'evidence.webp' : f.name}`;
    const { error: upErr } = await publicDb.storage.from(EVIDENCE_BUCKET).upload(filePath, payload, { upsert: true });
    if (upErr) throw new Error('Error subiendo evidencia: ' + upErr.message);
    const { data: pub } = publicDb.storage.from(EVIDENCE_BUCKET).getPublicUrl(filePath);
    urls.push(pub.publicUrl);
  }
  return urls;
}

/**
 * Capturas de un caso de transparencia: bucket privado 'evidence', ruta
 * cases/<carpeta>/... Devuelve RUTAS (no URLs públicas): solo se ven tras
 * moderación previa, con URL firmada (política evidence_select_approved_case).
 */
export async function uploadCaseImages(files: File[], folder: string): Promise<string[]> {
  const paths: string[] = [];
  const safe = folder.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || 'caso';
  for (let i = 0; i < Math.min(files.length, 3); i++) {
    const f = files[i];
    const payload = b64ToBlob(await compressImage(f, 1200, 0.7), 'image/webp');
    const filePath = `cases/${safe}/${Date.now()}_${i}.webp`;
    const { error } = await publicDb.storage.from(EVIDENCE_BUCKET)
      .upload(filePath, payload, { upsert: false });
    if (error) throw new Error('Error subiendo captura: ' + error.message);
    paths.push(filePath);
  }
  return paths;
}

export async function signedEvidenceUrl(path: string): Promise<string | null> {
  const { data, error } = await publicDb.storage.from(EVIDENCE_BUCKET)
    .createSignedUrl(path, 3600);
  return error ? null : data.signedUrl;
}

/** Portada de partida: comprime iterativamente a WebP (máx. 1600px,
 *  ≤600 KB) y sube a public-assets/match-images/<uid>/. Solo líderes/
 *  staff pueden subir (política en servidor). Devuelve URL pública. */
export async function uploadMatchCover(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Elige una imagen (JPG, PNG o WebP).');
  if (file.size > 15 * 1024 * 1024) throw new Error('Imagen demasiado grande (máx. 15 MB antes de comprimir).');
  const { data: sess } = await publicDb.auth.getSession();
  const uid = sess.session?.user.id;
  if (!uid) throw new Error('Inicia sesión para subir la portada.');
  let payload: Blob | null = null;
  for (const [width, quality] of [[1600, 0.78], [1400, 0.7], [1200, 0.62], [1000, 0.55], [800, 0.5]] as const) {
    payload = b64ToBlob(await compressImage(file, width, quality), 'image/webp');
    if (payload.size <= 600 * 1024) break;
  }
  if (!payload || payload.size > 600 * 1024) {
    throw new Error('La portada no baja de 600 KB; usa una imagen más ligera.');
  }
  const path = `match-images/${uid}/${crypto.randomUUID()}.webp`;
  const { error } = await publicDb.storage.from('public-assets')
    .upload(path, payload, { contentType: 'image/webp', upsert: false });
  if (error) throw new Error('Error subiendo la portada: ' + error.message);
  return publicDb.storage.from('public-assets').getPublicUrl(path).data.publicUrl;
}

/** Limpia el objeto de portada anterior (match-images) tras cambiar/
 *  quitar/borrar. Silencioso si no es nuestro o ya no existe. */
export async function deleteMatchCover(imageUrl: string | null | undefined): Promise<void> {
  if (!imageUrl) return;
  const marker = '/public-assets/';
  const i = imageUrl.indexOf(marker);
  if (i < 0) return;
  const path = decodeURIComponent(imageUrl.slice(i + marker.length).split('?')[0]);
  if (!path.startsWith('match-images/')) return;
  await publicDb.storage.from('public-assets').remove([path]);
}
