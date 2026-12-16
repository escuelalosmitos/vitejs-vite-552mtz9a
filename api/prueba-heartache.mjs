import { createHash } from 'node:crypto';
import { createLearningGoogleClient, firebaseTokenVerifier } from '../server/learningFollowupGoogle.mjs';

const size = 12688146;
const chunkSize = 4000000;
const fileIdHash = 'c69c520825ed1864e3bfa59542b18a35aadd52003b7e9cf15e5ca69708ba415c';
const contentHash = 'e6d1e2a23c6fa0e48453050de3145d6a5aa7f348bdda324e580655e5581a57f2';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const error = (status, message) => Response.json({ error: message }, { status, headers });

export function createHeartachePreview({ preview, verify, google }) {
  return async request => {
    if (!preview) return error(404, 'Esta prueba está disponible en el entorno de vista previa.');

    const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9._-]+)$/)?.[1];
    if (!token) return error(401, 'Inicia sesión en la plataforma para abrir la prueba.');
    let identity;
    try { identity = await verify(token); }
    catch { return error(401, 'La sesión de la plataforma no es válida.'); }
    if (identity?.email?.toLowerCase() !== 'paco@escuelalosmitos.com') {
      return error(403, 'La prueba está reservada a Administración.');
    }

    const query = new URL(request.url).searchParams;
    const id = query.get('file') || '';
    const part = query.get('part') || '';
    if (!/^[\w-]{25,100}$/.test(id) || createHash('sha256').update(id).digest('hex') !== fileIdHash || !/^[0-3]$/.test(part)) {
      return error(404, 'No se encontró la ficha de prueba.');
    }
    if (!google) return error(503, 'La conexión privada con Drive aún no está configurada en esta vista previa.');

    try {
      const source = `https://www.googleapis.com/drive/v3/files/${id}`;
      const metadata = new URLSearchParams({
        supportsAllDrives: 'true', fields: 'mimeType,trashed,size,sha256Checksum,capabilities(canDownload)'
      });
      const response = await google(`${source}?${metadata}`);
      if (!response.ok) {
        console.warn('Prueba MitosChords: metadatos de Drive', response.status);
        return error(502, 'La plataforma aún no puede leer esta ficha privada de Drive.');
      }
      const file = await response.json();
      if (file.trashed || file.mimeType !== 'text/html' || file.sha256Checksum !== contentHash ||
          Number(file.size) !== size || file.capabilities?.canDownload !== true) {
        return error(409, 'El archivo de Drive no coincide con la versión preparada para la prueba.');
      }
      const start = Number(part) * chunkSize;
      const end = Math.min(start + chunkSize, size) - 1;
      const media = await google(`${source}?alt=media&supportsAllDrives=true`, { range: `bytes=${start}-${end}` });
      if (media.status !== 206 || media.headers.get('content-range') !== `bytes ${start}-${end}/${size}`) {
        await media.body?.cancel();
        return error(502, 'Drive no pudo servir esta parte de la canción.');
      }
      return new Response(media.body, {
        headers: { ...headers, 'Content-Type': 'application/octet-stream',
          'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Length': String(end - start + 1) }
      });
    } catch (problem) {
      console.warn('Prueba MitosChords: conexión con Drive', problem?.name || 'Error');
      return error(502, 'La plataforma no pudo conectarse con Drive.');
    }
  };
}

const driveScope = 'https://www.googleapis.com/auth/drive.readonly';
export const GET = createHeartachePreview({
  preview: process.env.VERCEL_ENV === 'preview',
  verify: firebaseTokenVerifier(process.env.LEARNING_GCP_PROJECT_ID || 'escuela-musica-app'),
  google: createLearningGoogleClient(process.env, [driveScope])
});
