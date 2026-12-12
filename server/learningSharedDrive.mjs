import { LearningError } from './learningFollowup.mjs';

export const driveFileFields = 'parents,trashed,mimeType,version,driveId,shortcutDetails(targetId),capabilities(canDownload)';

export async function inspectSharedDriveFile({ fileId, data, driveId, readMetadata, readPermissions }) {
  const validSource = item => item && !item.trashed && item.driveId === driveId;
  const wrongOrigin = () => new LearningError(422, 'El archivo debe estar en la unidad Profesorado o en una de sus subcarpetas.');
  if (!driveId || !validSource(data)) throw wrongOrigin();
  if (data.mimeType === 'application/vnd.google-apps.shortcut') {
    const target = data.shortcutDetails?.targetId;
    if (typeof target !== 'string' || !/^[\w-]{1,128}$/.test(target) || target === fileId) throw wrongOrigin();
    fileId = target;
    data = await readMetadata(fileId);
    if (!validSource(data) || data.mimeType === 'application/vnd.google-apps.shortcut') throw wrongOrigin();
  }
  if (!data.capabilities?.canDownload) {
    throw new LearningError(422, 'La cuenta técnica necesita permiso para leer y descargar este archivo.');
  }
  if (data.mimeType === 'application/vnd.google-apps.folder') {
    throw new LearningError(422, 'Pega el enlace de un archivo de Profesorado.');
  }

  let restricted = false;
  let pageToken;
  do {
    const page = await readPermissions(fileId, pageToken);
    if (!Array.isArray(page?.permissions)) {
      throw new LearningError(422, 'Drive no ha permitido comprobar los permisos del archivo de Profesorado.');
    }
    for (const permission of page.permissions) {
      if (permission.deleted) continue;
      if (permission.view || !['user', 'group'].includes(permission.type)) {
        throw new LearningError(422, 'El archivo de Profesorado debe tener acceso restringido en Drive.');
      }
      restricted = true;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  if (!restricted) throw new LearningError(422, 'Drive no ha permitido comprobar los permisos del archivo de Profesorado.');
  return { fileId, data };
}
