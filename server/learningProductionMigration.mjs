import { LearningError } from './learningFollowup.mjs';
import { sealDriveFile, unsealDriveFile } from './learningDriveVerification.mjs';
import { learningPilotClassPaths } from '../src/components/learningPilotScope.js';

const app = 'artifacts/default-app-id';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const classPattern = /^artifacts\/default-app-id\/users\/[A-Za-z0-9_-]+\/recurringClasses\/[A-Za-z0-9_-]+$/;
const studentPrefix = `${app}/students/`;
const subjectKey = subject => Buffer.from(String(subject || '').trim().toLowerCase()).toString('base64url');
function classScope(path) {
  const [, , , owner, , classId] = path.split('/');
  return `${owner}~${classId}`;
}
const taskCollection = studentId => `${studentPrefix}${studentId}/learningTasks`;
const scopedClass = scope => {
  const [owner, classId, extra] = scope.split('~');
  return extra === undefined && idPattern.test(owner) && idPattern.test(classId || '')
    ? `${app}/users/${owner}/recurringClasses/${classId}` : '';
};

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

export function migrationStore(config, fetchDocument, {
  sealKey, inTransaction, legacyImport, schoolFollowup, schoolImport, queryTasks, listStudentTasks, schoolAssignments
} = {}) {
  const cache = new Map();
  const pilotPaths = learningPilotClassPaths(config.classPath);
  const isLearningClass = path => pilotPaths.has(path) || (schoolFollowup && classPattern.test(path));
  const isMarker = path => {
    const parts = path.split('/personalResourceAssignments/');
    return parts.length === 2 && (schoolAssignments ? classPattern.test(parts[0]) : pilotPaths.has(parts[0]))
      && idPattern.test(parts[1]);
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

  function parseEntriesPath(path) {
    if (!path.startsWith(studentPrefix)) return [];
    const [studentId, profiles, instrument, collection, extra] = path.slice(studentPrefix.length).split('/');
    return idPattern.test(studentId) && profiles === 'learningProfiles' && collection === 'learningEntries' && !extra
      ? [studentId, instrument] : [];
  }

  function legacyEntries(studentId, student, instrument, classPath) {
    const items = Array.isArray(student?.learningClassMigration) ? student.learningClassMigration : [];
    return items.filter(item => isLearningClass(item.classPath) && (!classPath || item.classPath === classPath)
      && subjectKey(item.instrument) === instrument)
      .map(item => resolveEntry(studentId, item)).filter(Boolean);
  }

  function resolveTask(studentId, task, instrument, classPath, includeWithdrawn = false) {
    if (task?.kind !== 'task' || typeof task.scope !== 'string' || typeof task.id !== 'string'
      || (task.withdrawnAt && !includeWithdrawn) || subjectKey(task.instrument) !== instrument
      || !Number.isFinite(Date.parse(task.createdAt))) return null;
    const origin = scopedClass(task.scope);
    if (!origin || (classPath && classPath !== origin) || !idPattern.test(task.id)) return null;
    const id = `${task.scope}~${task.id}`;
    const entry = { ...task, id, classPath: origin, audience: 'class' };
    if (task.sealedFile) {
      const proof = sealKey && unsealDriveFile(sealKey, studentId, entry);
      return proof ? { ...entry, fileId: proof.fileId, resourceType: proof.mimeType, driveProof: proof } : null;
    }
    if (task.externalUrl) {
      try {
        const url = new URL(task.externalUrl);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
          || /^(?:drive|docs|drive\.usercontent)\.google\.com\.?$/i.test(url.hostname)) return null;
      } catch {
        return null;
      }
    }
    return { ...entry, resourceType: '' };
  }

  async function entries(path, classPath, crm = false) {
    const [studentId, instrument] = parseEntriesPath(path);
    if (!studentId) return [];
    const student = await read(`${studentPrefix}${studentId}`);
    const legacy = legacyEntries(studentId, student, instrument, classPath);
    if (!(crm ? listStudentTasks : queryTasks)) return legacy;
    const tasks = crm
      ? (await listStudentTasks(studentId)).filter(task => task.subjectKey === instrument)
      : await queryTasks(studentId, classPath ? 'scope' : 'subjectKey', classPath ? classScope(classPath) : instrument);
    const statuses = new Map(tasks.filter(item => item.kind === 'archive')
      .map(item => [`${item.scope}~${item.id}`, item.archivedAt]));
    return [
      ...legacy.map(item => {
        const key = `${classScope(item.classPath)}~${item.id}`;
        return statuses.has(key) ? { ...item, archivedAt: statuses.get(key) } : item;
      }),
      ...tasks.map(task => resolveTask(studentId, task, instrument, classPath)).filter(Boolean)
    ];
  }

  return {
    async get(path, classPath) {
      if (path.includes('/learningEntries/')) {
        const index = path.lastIndexOf('/');
        const [studentId, instrument] = parseEntriesPath(path.slice(0, index));
        if (!studentId) return null;
        const id = path.slice(index + 1);
        if (id.includes('~')) {
          if (!queryTasks || (classPath && !id.startsWith(`${classScope(classPath)}~`))) return null;
          const task = resolveTask(studentId, await read(`${taskCollection(studentId)}/${id}`), instrument, classPath);
          return task?.id === id ? task : null;
        }
        return legacyEntries(studentId, await read(`${studentPrefix}${studentId}`), instrument, classPath)
          .find(item => item.id === id) || null;
      }
      if (path.startsWith(`${app}/access/`) || path.startsWith(`${app}/staffAccess/`) || isLearningClass(path)
        || (inTransaction && isMarker(path))
        || (path.startsWith(studentPrefix) && idPattern.test(path.slice(studentPrefix.length)))) return read(path);
      return null;
    },
    transaction: inTransaction && (operation => inTransaction((get, append, create, setArchiveDate, update) => operation({
      get,
      async readAssignment(studentId, instrument, entryId, classPath) {
        if (!schoolAssignments || !classPattern.test(classPath) || !entryId.startsWith(`${classScope(classPath)}~`)) {
          throw new LearningError(404, 'No se encuentra la asignación.');
        }
        const task = await get(`${taskCollection(studentId)}/${entryId}`);
        if (!task) return null;
        const entry = resolveTask(studentId, task, subjectKey(instrument), classPath, true);
        if (entry?.id !== entryId) throw new LearningError(409, 'No se pudo comprobar el estado de la asignación.');
        return entry;
      },
      saveAssignment(studentId, instrument, origin, { driveProof, ...fields }, previous) {
        const path = `${taskCollection(studentId)}/${origin.id}`;
        if (fields.resourceType && !driveProof) throw new LearningError(503, 'El recurso de Drive no ha sido comprobado.');
        const changes = {
          ...fields, withdrawnAt: '',
          sealedFile: driveProof ? sealDriveFile(sealKey, studentId, origin, driveProof) : '',
          ...(!previous || previous.withdrawnAt ? { archivedAt: '' } : {})
        };
        if (previous) update(path, changes);
        else create(path, {
          ...changes, id: origin.id.split('~').at(-1), scope: origin.scope, kind: 'task',
          subjectKey: subjectKey(instrument), instrument: origin.instrument, type: origin.type || 'link',
          author: origin.author || '', authorUid: origin.authorUid || '', createdAt: origin.createdAt
        });
      },
      withdrawAssignment(studentId, task, withdrawnAt) {
        update(`${taskCollection(studentId)}/${task.id}`, { withdrawnAt });
      },
      async setArchived(studentId, student, instrument, entryId, requestedDate, classPath) {
        const items = Array.isArray(student.learningClassMigration) ? student.learningClassMigration : [];
        const scope = classScope(classPath);
        const personal = entryId.includes('~');
        if (personal && (!schoolAssignments || !entryId.startsWith(`${scope}~`))) {
          throw new LearningError(404, 'No se encuentra la entrada.');
        }
        const index = items.findIndex(item => item.id === entryId && item.classPath === classPath
          && subjectKey(item.instrument) === subjectKey(instrument));
        const taskPath = `${taskCollection(studentId)}/${personal ? entryId : `${scope}~${entryId}`}`;
        const task = schoolAssignments ? await get(taskPath) : null;
        const entry = personal ? resolveTask(studentId, task, subjectKey(instrument), classPath)
          : index < 0 ? null : resolveEntry(studentId, items[index]);
        if (!entry) throw new LearningError(404, 'No se encuentra la entrada.');
        const currentDate = task?.archivedAt ?? (entry.archivedAt || '');
        const archivedAt = requestedDate ? currentDate || requestedDate : '';
        if (currentDate !== archivedAt) {
          if (!schoolAssignments) setArchiveDate(`${studentPrefix}${studentId}`, index, archivedAt);
          else if (task) update(taskPath, { archivedAt });
          else create(taskPath, { id: entryId, kind: 'archive', scope, subjectKey: subjectKey(instrument), archivedAt });
        }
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
          || !(schoolAssignments ? classPattern.test(entry.classPath) : pilotPaths.has(entry.classPath))) {
          throw new LearningError(400, 'La asignación no corresponde a una clase habilitada.');
        }
        const { fileId, driveProof, ...stored } = entry;
        if (fileId && !driveProof) throw new LearningError(503, 'El recurso de Drive no ha sido comprobado.');
        if (schoolAssignments) {
          const scope = classScope(entry.classPath);
          const id = `${scope}~${entry.id}`;
          const { classPath, audience, ...task } = stored;
          create(`${taskCollection(studentId)}/${id}`, {
            ...task, scope, kind: 'task', subjectKey: instrument,
            sealedFile: driveProof ? sealDriveFile(sealKey, studentId, { ...entry, id }, driveProof) : ''
          });
          return;
        }
        append(`${studentPrefix}${studentId}`, {
          ...stored, source: 'portal', sealedFile: driveProof ? sealDriveFile(sealKey, studentId, entry, driveProof) : ''
        });
      }
    }))),
    classEntries: entries,
    async listSubjects(studentId) {
      const student = await read(`${studentPrefix}${studentId}`);
      const legacy = Array.isArray(student?.learningClassMigration) ? student.learningClassMigration : [];
      const subjects = legacy.filter(item => isLearningClass(item.classPath) && resolveEntry(studentId, item))
        .map(item => item.instrument);
      if (!listStudentTasks) return subjects;
      const tasks = await listStudentTasks(studentId);
      return [...subjects, ...tasks.filter(task => task.kind === 'task' && !task.withdrawnAt).map(task => task.instrument)];
    },
    async list(path, limit, cursor, archived, classPath, crm = false) {
      const sorted = (await entries(path, classPath, crm)).filter(item => Boolean(item.archivedAt) === archived)
        .map(item => crm && !item.id.includes('~') ? { ...item, id: `${classScope(item.classPath)}~${item.id}` } : item)
        .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)) || right.id.localeCompare(left.id));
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
