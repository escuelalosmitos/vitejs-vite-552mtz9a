import { LearningError } from './learningFollowup.mjs';
import { sealDriveFile, unsealDriveFile } from './learningDriveVerification.mjs';
import { learningPilotClassPaths } from '../src/components/learningPilotScope.js';

const app = 'artifacts/default-app-id';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const classPattern = /^artifacts\/default-app-id\/users\/[A-Za-z0-9_-]+\/recurringClasses\/[A-Za-z0-9_-]+$/;
const studentPrefix = `${app}/students/`;
const subjectKey = subject => Buffer.from(String(subject || '').trim().toLowerCase()).toString('base64url');

function readFiles(items) {
  if (!Array.isArray(items) || !items.length) return null;
  const files = new Map();
  for (const { id, fileId, mimeType } of items) {
    if (typeof id !== 'string' || !idPattern.test(id) || typeof fileId !== 'string' || !idPattern.test(fileId)
      || typeof mimeType !== 'string' || files.has(id)) return null;
    files.set(id, { fileId, resourceType: mimeType });
  }
  return files;
}

export function readClassMigration(value) {
  try {
    const config = JSON.parse(value);
    if (!classPattern.test(config?.classPath)) return null;
    const files = readFiles(config.files);
    return files && { classPath: config.classPath, files };
  } catch {
    return null;
  }
}

export function readSchoolImport(value) {
  try {
    return readFiles(JSON.parse(value));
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

export function migrationStore(config, fetchDocument, { sealKey, inTransaction, legacyImport, schoolFollowup, schoolImport } = {}) {
  const cache = new Map();
  const pilotPaths = learningPilotClassPaths(config.classPath);
  const isLearningClass = path => pilotPaths.has(path) || (schoolFollowup && classPattern.test(path));
  const isMarker = path => {
    const parts = path.split('/personalResourceAssignments/');
    return parts.length === 2 && pilotPaths.has(parts[0]) && idPattern.test(parts[1]);
  };
  function read(path) {
    if (!cache.has(path)) cache.set(path, fetchDocument(path));
    return cache.get(path);
  }

  function resolveEntry(studentId, item) {
    const fixed = item.classPath === config.classPath ? config.files.get(item.id) : null;
    if (fixed) return { ...item, ...fixed, audience: 'class' };
    if (item.source === 'legacy-import' && item.legacyId === item.id && item.classPath === legacyImport?.classPath) {
      const imported = legacyImport.files.get(item.id);
      return imported ? { ...item, ...imported, audience: 'class' } : null;
    }
    if (item.source === 'school-import') {
      const imported = schoolImport?.get(item.copyRef);
      return imported ? { ...item, ...imported, audience: 'class' } : null;
    }
    if (!sealKey || item.source !== 'portal') return null;
    if (!item.sealedFile) return item.externalUrl ? { ...item, audience: 'class' } : null;
    const proof = unsealDriveFile(sealKey, studentId, item);
    return proof ? { ...item, fileId: proof.fileId, driveProof: proof, audience: 'class' } : null;
  }

  async function entries(path, classPath) {
    if (!path.startsWith(studentPrefix)) return [];
    const [studentId, profiles, instrument, collection] = path.slice(studentPrefix.length).split('/');
    if (!idPattern.test(studentId) || profiles !== 'learningProfiles' || collection !== 'learningEntries') return [];
    const student = await read(`${studentPrefix}${studentId}`);
    const items = Array.isArray(student?.learningClassMigration) ? student.learningClassMigration : [];
    return items.filter(item => isLearningClass(item.classPath) && (!classPath || item.classPath === classPath)
      && subjectKey(item.instrument) === instrument)
      .map(item => resolveEntry(studentId, item)).filter(Boolean)
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)) || right.id.localeCompare(left.id));
  }

  return {
    async get(path, classPath) {
      if (path.includes('/learningEntries/')) {
        const index = path.lastIndexOf('/');
        return (await entries(path.slice(0, index), classPath)).find(item => item.id === path.slice(index + 1)) || null;
      }
      if (path.startsWith(`${app}/access/`) || path.startsWith(`${app}/staffAccess/`) || isLearningClass(path)
        || (inTransaction && isMarker(path))
        || (path.startsWith(studentPrefix) && idPattern.test(path.slice(studentPrefix.length)))) return read(path);
      return null;
    },
    transaction: inTransaction && (operation => inTransaction((get, append, create, setArchiveDate) => operation({
      get,
      setArchived(studentId, student, instrument, entryId, requestedDate, classPath) {
        const items = Array.isArray(student.learningClassMigration) ? student.learningClassMigration : [];
        const index = items.findIndex(item => item.id === entryId && item.classPath === classPath
          && subjectKey(item.instrument) === subjectKey(instrument));
        const entry = index < 0 ? null : resolveEntry(studentId, items[index]);
        if (!entry) throw new LearningError(404, 'No se encuentra la entrada.');
        const currentDate = entry.archivedAt || '';
        const archivedAt = requestedDate ? currentDate || requestedDate : '';
        if (currentDate !== archivedAt) setArchiveDate(`${studentPrefix}${studentId}`, index, archivedAt);
        return { ...entry, archivedAt };
      },
      create(path, entry) {
        if (isMarker(path)) {
          create(path, entry);
          return;
        }
        const [studentId, profiles, instrument, collection, entryId] = path.slice(studentPrefix.length).split('/');
        if (!path.startsWith(studentPrefix) || !idPattern.test(studentId) || profiles !== 'learningProfiles'
          || instrument !== subjectKey(entry.instrument) || collection !== 'learningEntries' || entryId !== entry.id
          || !pilotPaths.has(entry.classPath)) throw new LearningError(400, 'La asignación no corresponde a una clase piloto.');
        const { fileId, driveProof, ...stored } = entry;
        if (fileId && !driveProof) throw new LearningError(503, 'El recurso de Drive no ha sido comprobado.');
        append(`${studentPrefix}${studentId}`, {
          ...stored, source: 'portal', sealedFile: driveProof ? sealDriveFile(sealKey, studentId, entry, driveProof) : ''
        });
      }
    }))),
    async list(path, limit, cursor, archived, classPath) {
      const sorted = (await entries(path, classPath)).filter(item => Boolean(item.archivedAt) === archived);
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
      const pilotIds = new Set();
      for (const path of pilotPaths) {
        const id = path.split('/').pop();
        pilotIds.add(id);
        if (ids.has(id)) paths.add(path);
      }
      if ([...ids].some(id => !pilotIds.has(id))) {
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
