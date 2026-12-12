import { LearningError } from './learningFollowup.mjs';
import { sealDriveFile, unsealDriveFile } from './learningDriveVerification.mjs';

const app = 'artifacts/default-app-id';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const classPattern = /^artifacts\/default-app-id\/users\/[A-Za-z0-9_-]+\/recurringClasses\/[A-Za-z0-9_-]+$/;
const studentPrefix = `${app}/students/`;
const subjectKey = subject => Buffer.from(String(subject || '').trim().toLowerCase()).toString('base64url');

export function readClassMigration(value) {
  try {
    const config = JSON.parse(value);
    if (!classPattern.test(config?.classPath) || !Array.isArray(config.files) || !config.files.length) return null;
    const files = new Map();
    for (const { id, fileId, mimeType } of config.files) {
      if (typeof id !== 'string' || !idPattern.test(id) || typeof fileId !== 'string' || !idPattern.test(fileId)
        || typeof mimeType !== 'string' || files.has(id)) return null;
      files.set(id, { fileId, resourceType: mimeType });
    }
    return { classPath: config.classPath, files };
  } catch {
    return null;
  }
}

export function readVerifiedDriveVersions(value, folderId, approvedFiles) {
  try {
    const config = JSON.parse(value);
    const validVersion = version => typeof version === 'string' && /^[1-9]\d{0,29}$/.test(version);
    if (!idPattern.test(folderId || '') || config?.folderId !== folderId || !validVersion(config.folderVersion)
      || !config.files || typeof config.files !== 'object' || Array.isArray(config.files)) return null;
    const files = new Map(Object.entries(config.files));
    if (files.size !== approvedFiles.length || approvedFiles.some(id => !validVersion(files.get(id)))) return null;
    return { folderVersion: config.folderVersion, files };
  } catch {
    return null;
  }
}

export function migrationStore(config, fetchDocument, { sealKey, inTransaction, previewFile, previewStudentId, previewVideos } = {}) {
  const cache = new Map();
  const markerPrefix = `${config.classPath}/personalResourceAssignments/`;
  const isMarker = path => path.startsWith(markerPrefix) && idPattern.test(path.slice(markerPrefix.length));
  function read(path) {
    if (!cache.has(path)) cache.set(path, fetchDocument(path));
    return cache.get(path);
  }

  async function entries(path) {
    if (!path.startsWith(studentPrefix)) return [];
    const [studentId, profiles, instrument, collection] = path.slice(studentPrefix.length).split('/');
    if (!idPattern.test(studentId) || profiles !== 'learningProfiles' || collection !== 'learningEntries') return [];
    const student = await read(`${studentPrefix}${studentId}`);
    const items = Array.isArray(student?.learningClassMigration) ? student.learningClassMigration : [];
    const saved = items.filter(item => item.classPath === config.classPath && subjectKey(item.instrument) === instrument)
      .flatMap(item => {
        if (previewFile) return item.source === 'preview' ? [{ ...item, fileId: previewFile, audience: 'class' }] : [];
        const fixed = config.files.get(item.id);
        if (fixed) return [{ ...item, ...fixed, audience: 'class' }];
        if (!sealKey || item.source !== 'portal') return [];
        if (!item.sealedFile) return item.externalUrl ? [{ ...item, audience: 'class' }] : [];
        const proof = unsealDriveFile(sealKey, studentId, item);
        return proof ? [{ ...item, fileId: proof.fileId, driveProof: proof, audience: 'class' }] : [];
      });
    if (previewStudentId === studentId || previewVideos?.studentId === studentId) {
      const ownerClass = await read(config.classPath);
      if (ownerClass?.subject && subjectKey(ownerClass.subject) === instrument) {
        if (previewStudentId === studentId && previewFile) {
          saved.push({
            id: 'pdf-profesorado-preview', title: 'Profesorado · PDF de prueba', fileId: previewFile,
            driveProof: { previewSharedDrive: true },
            resourceType: 'application/pdf', audience: 'class', instrument: ownerClass.subject,
            archivedAt: '', createdAt: '2026-12-12T00:00:00.000Z', author: 'Escuela Los Mitos'
          });
        }
        for (const video of previewVideos?.studentId === studentId ? previewVideos.files : []) {
          saved.push({ ...video, resourceType: 'video/mp4', audience: 'class', instrument: ownerClass.subject,
            archivedAt: '', createdAt: '2026-12-11T00:00:00.000Z', author: 'Escuela Los Mitos' });
        }
      }
    }
    return saved.sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)) || right.id.localeCompare(left.id));
  }

  return {
    async get(path) {
      if (path.includes('/learningEntries/')) {
        const index = path.lastIndexOf('/');
        return (await entries(path.slice(0, index))).find(item => item.id === path.slice(index + 1)) || null;
      }
      if (path.startsWith(`${app}/access/`) || path.startsWith(`${app}/staffAccess/`) || path === config.classPath
        || (inTransaction && isMarker(path))
        || (path.startsWith(studentPrefix) && idPattern.test(path.slice(studentPrefix.length)))) return read(path);
      return null;
    },
    transaction: inTransaction && (operation => inTransaction((get, append, create) => operation({
      get,
      create(path, entry) {
        if (isMarker(path)) {
          create(path, entry);
          return;
        }
        const [studentId, profiles, instrument, collection, entryId] = path.slice(studentPrefix.length).split('/');
        if (!path.startsWith(studentPrefix) || !idPattern.test(studentId) || profiles !== 'learningProfiles'
          || instrument !== subjectKey(entry.instrument) || collection !== 'learningEntries' || entryId !== entry.id
          || entry.classPath !== config.classPath) throw new LearningError(400, 'La asignación no corresponde a la clase piloto.');
        const { fileId, driveProof, ...stored } = entry;
        if (previewFile) {
          if (fileId !== previewFile) throw new LearningError(403, 'Usa el documento de la carpeta Prueba.');
          append(`${studentPrefix}${studentId}`, { ...stored, source: 'preview' });
          return;
        }
        if (fileId && !driveProof) throw new LearningError(503, 'El recurso de Drive no ha sido comprobado.');
        append(`${studentPrefix}${studentId}`, {
          ...stored, source: 'portal', sealedFile: driveProof ? sealDriveFile(sealKey, studentId, entry, driveProof) : ''
        });
      }
    }))),
    async list(path, limit, cursor, archived) {
      const sorted = (await entries(path)).filter(item => Boolean(item.archivedAt) === archived);
      const cursorIndex = cursor ? sorted.findIndex(item => item.id === cursor) : -1;
      if (cursor && cursorIndex < 0) throw new LearningError(400, 'Página no válida.');
      const start = cursorIndex + 1;
      const items = sorted.slice(start, start + limit);
      return { items, cursor: sorted.length > start + limit ? items.at(-1)?.id : '' };
    },
    async classes(studentId) {
      const student = await read(`${studentPrefix}${studentId}`);
      const ids = new Set((student?.classes || []).map(item => String(item?.id || item?.classId || item || '')));
      const paths = new Set([config.classPath]);
      if ([...ids].some(id => id !== config.classPath.split('/').pop())) {
        const catalog = await read(`${app}/roleData/studentClassCatalog`);
        for (const item of catalog?.classes || []) {
          if (ids.has(String(item.id)) && classPattern.test(item.refPath)) paths.add(item.refPath);
        }
      }
      const classes = await Promise.all([...paths].map(async path => {
        const clase = await read(path);
        return clase ? { ...clase, path } : null;
      }));
      return classes.filter(Boolean);
    },
    async cancellations() { return []; }
  };
}
