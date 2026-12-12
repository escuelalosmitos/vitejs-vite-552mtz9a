import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { LearningError } from './learningFollowup.mjs';

const identifier = /^[\w-]{1,128}$/;
const version = /^[1-9]\d{0,29}$/;
const validKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const validFile = data => identifier.test(data?.fileId || '') && version.test(data?.fileVersion || '')
  && typeof data?.mimeType === 'string'
  && (data.sharedDriveId === undefined ? version.test(data.folderVersion || '') : identifier.test(data.sharedDriveId));

export function driveVerificationSettings(env) {
  const { LEARNING_DRIVE_VERIFIER_URL: url, LEARNING_DRIVE_VERIFIER_SECRET: secret,
    LEARNING_DRIVE_SEAL_KEY: sealKey } = env;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url || '')
    || !validKey(secret) || !validKey(sealKey) || secret === sealKey) return null;
  return { url, secret, sealKey };
}

export async function verifyDriveSharing(settings, fileId, fetchVerifier = fetch, sharedDriveId) {
  if (!identifier.test(fileId)) throw new LearningError(400, 'Indica el enlace de un archivo de Google Drive.');
  const issuedAt = Date.now();
  const signature = createHmac('sha256', settings.secret).update(`${issuedAt}.${fileId}`).digest('hex');
  let data;
  try {
    const response = await fetchVerifier(settings.url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, issuedAt, signature }), signal: AbortSignal.timeout(15000)
    });
    if (response.ok) data = await response.json();
  } catch { /* Treat an unavailable verifier as a retryable failure. */ }
  if (data?.status === 'folder') throw new LearningError(422, 'El archivo debe estar en la carpeta privada de Recursos.');
  if (data?.status === 'sharing') throw new LearningError(422, 'El archivo debe estar restringido y compartido con las cuentas autorizadas de la escuela.');
  if (data?.status !== 'ok' || data.fileId !== fileId || data.sharedDriveId !== sharedDriveId || !validFile(data)) {
    throw new LearningError(503, 'No se ha podido comprobar el acceso de Drive. Vuelve a intentarlo.');
  }
  const proof = { fileId, fileVersion: data.fileVersion, mimeType: data.mimeType };
  return sharedDriveId ? { ...proof, sharedDriveId } : { ...proof, folderVersion: data.folderVersion };
}

const sealContext = (studentId, entry) => Buffer.from(JSON.stringify([studentId, entry.classPath, entry.id, entry.instrument]));

export function sealDriveFile(key, studentId, entry, proof) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  cipher.setAAD(sealContext(studentId, entry));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(proof), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function unsealDriveFile(key, studentId, entry) {
  try {
    if (!key || !/^[\w-]{39,1200}$/.test(entry.sealedFile || '')) return null;
    const buffer = Buffer.from(entry.sealedFile, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), buffer.subarray(0, 12));
    decipher.setAAD(sealContext(studentId, entry));
    decipher.setAuthTag(buffer.subarray(12, 28));
    const proof = JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8'));
    return validFile(proof) ? proof : null;
  } catch {
    return null;
  }
}
