import { getVercelOidcToken } from '@vercel/oidc';
import { ExternalAccountClient, OAuth2Client } from 'google-auth-library';
import { createLearningHandler, LearningError } from './learningFollowup.mjs';
import { migrationStore, readClassMigration, readSchoolImport, readVerifiedDriveVersions } from './learningProductionMigration.mjs';
import { driveVerificationSettings, verifyDriveSharing } from './learningDriveVerification.mjs';
import { driveFileFields, inspectSharedDriveFile } from './learningSharedDrive.mjs';
import { learningPilotClassPaths } from '../src/components/learningPilotScope.js';

const appPath = 'artifacts/default-app-id';
const scopes = ['https://www.googleapis.com/auth/datastore', 'https://www.googleapis.com/auth/drive.readonly'];
const identifier = /^[A-Za-z0-9_-]+$/;
const allowedTypes = new Set([
  'application/pdf', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/x-wav',
  'video/mp4', 'video/webm', 'image/jpeg', 'image/png', 'image/webp'
]);
const exportAsPdf = new Set([
  'application/vnd.google-apps.document', 'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation'
]);
const driveError = (reason, status) => {
  console.warn('Comprobación de recurso protegido', reason, status ?? '');
  return new LearningError(422, 'No se ha podido abrir la copia protegida. Si sigue disponible, puedes abrir el recurso desde los materiales de tu clase.');
};

const decode = field => {
  if ('mapValue' in field) return Object.fromEntries(Object.entries(field.mapValue.fields || {}).map(([key, value]) => [key, decode(value)]));
  if ('arrayValue' in field) return (field.arrayValue.values || []).map(decode);
  if ('integerValue' in field) return Number(field.integerValue);
  return Object.values(field)[0];
};
const inflate = document => Object.fromEntries(Object.entries(document.fields || {}).map(([key, value]) => [key, decode(value)]));
// New entries contain scalar strings only. Keep the Drive reference in the server-only document.
const serialize = data => ({ fields: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, { stringValue: value }])) });
const eq = (fieldPath, value, op = 'EQUAL') => ({ fieldFilter: { field: { fieldPath }, op, value: { stringValue: value } } });

export async function readLearningTasks(userFetch, studentDocumentUrl, field, value) {
  const response = await userFetch(`${studentDocumentUrl}:runQuery`, {
    method: 'POST',
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: 'learningTasks' }], where: eq(field, value)
    } })
  });
  if (!response.ok) throw Object.assign(new Error('Firestore task query failed'), {
    code: response.status, phase: 'firestore-task-query'
  });
  return (await response.json()).filter(row => row.document).map(row => inflate(row.document));
}

export async function listStudentLearningTasks(userFetch, studentDocumentUrl) {
  const tasks = [];
  let pageToken;
  do {
    const params = new URLSearchParams({ pageSize: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const response = await userFetch(`${studentDocumentUrl}/learningTasks?${params}`);
    if (!response.ok) throw Object.assign(new Error('Firestore student tasks list failed'), {
      code: response.status, phase: 'firestore-student-tasks-list'
    });
    const page = await response.json();
    for (const document of page.documents || []) tasks.push(inflate(document));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return tasks;
}

export function assignmentWriter({ documents, readDocument, commit }) {
  return async operation => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const versions = new Map();
      const snapshots = new Map();
      const modified = new Set();
      const writes = [];
      const get = async path => {
        const document = await readDocument(path, true);
        if (document && typeof document.updateTime !== 'string') throw new Error('Firestore omitted the document version');
        versions.set(path, document ? { updateTime: document.updateTime } : { exists: false });
        snapshots.set(path, document);
        return document ? inflate(document) : null;
      };
      const append = (path, entry) => {
        const currentDocument = versions.get(path);
        if (!currentDocument?.updateTime) throw new Error('Firestore assignment requires a previously read student');
        modified.add(path);
        writes.push({
          transform: { document: `${documents}/${path}`, fieldTransforms: [{ fieldPath: 'learningClassMigration',
            appendMissingElements: { values: [{ mapValue: serialize(entry) }] } }] }, currentDocument
        });
      };
      const create = (path, entry) => {
        modified.add(path);
        writes.push({ update: { name: `${documents}/${path}`, ...serialize(entry) }, currentDocument: { exists: false } });
      };
      const update = (path, fields) => {
        const currentDocument = versions.get(path);
        if (!currentDocument?.updateTime) throw new Error('Firestore update requires a previously read task');
        modified.add(path);
        writes.push({
          update: { name: `${documents}/${path}`, ...serialize(fields) },
          updateMask: { fieldPaths: Object.keys(fields) }, currentDocument
        });
      };

      const setArchiveDate = (path, index, archivedAt) => {
        const currentDocument = versions.get(path);
        const entries = snapshots.get(path)?.fields?.learningClassMigration?.arrayValue?.values;
        const original = entries?.[index]?.mapValue?.fields;
        if (!currentDocument?.updateTime || !original) throw new Error('Firestore archive requires a previously read entry');
        const next = entries.slice();
        next[index] = { mapValue: { fields: { ...original, archivedAt: { stringValue: archivedAt } } } };
        modified.add(path);
        writes.push({
          update: { name: `${documents}/${path}`, fields: { learningClassMigration: { arrayValue: { values: next } } } },
          updateMask: { fieldPaths: ['learningClassMigration'] }, currentDocument
        });
      };

      const result = await operation(get, append, create, setArchiveDate, update);
      if (!writes.length) return result;
      // Like the web SDK, verify the versions of documents that were read but not modified.
      for (const [path, currentDocument] of versions) {
        if (!modified.has(path)) writes.push({ verify: `${documents}/${path}`, currentDocument });
      }
      try {
        await commit({ writes });
        return result;
      } catch (error) {
        if (!['ABORTED', 'ALREADY_EXISTS', 'FAILED_PRECONDITION'].includes(error?.reason)) throw error;
      }
    }
    throw new LearningError(409, 'El grupo o una ficha cambió durante el guardado. Vuelve a intentarlo.');
  };
}

export function firebaseTokenVerifier(project, fetchCertificates = fetch) {
  const client = new OAuth2Client();
  const issuer = `https://securetoken.google.com/${project}`;
  let certs;
  let certsExpireAt = 0;
  return async token => {
    const header = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) throw new Error('Invalid Firebase token header');
    if (Date.now() >= certsExpireAt) {
      const response = await fetchCertificates(
        'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
        { signal: AbortSignal.timeout(10000) }
      );
      if (!response.ok) throw new Error('Could not load Firebase public keys');
      certs = await response.json();
      const maxAge = Number(response.headers.get('cache-control')?.match(/\bmax-age=(\d+)/i)?.[1] || 0);
      certsExpireAt = Date.now() + maxAge * 1000;
    }
    if (!Object.hasOwn(certs, header.kid)) throw new Error('Unrecognized Firebase key');
    const ticket = await client.verifySignedJwtWithCertsAsync(token, certs, project, [issuer]);
    const claims = ticket.getPayload();
    const now = Math.floor(Date.now() / 1000);
    if (!claims || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128
      || !Number.isInteger(claims.exp) || claims.exp <= now
      || !Number.isInteger(claims.iat) || claims.iat > now
      || !Number.isInteger(claims.auth_time) || claims.auth_time > now || claims.auth_time < 0
      || claims.aud !== project || claims.iss !== issuer) throw new Error('Invalid Firebase token claims');
    return { ...claims, uid: claims.sub };
  };
}

export function createLearningGoogleClient(env, requestedScopes) {
  const projectNumber = env.LEARNING_GCP_PROJECT_NUMBER;
  const pool = env.LEARNING_GCP_POOL;
  const provider = env.LEARNING_GCP_PROVIDER;
  const identity = env.LEARNING_SERVICE_ACCOUNT;
  if (![projectNumber, pool, provider].every(value => value && identifier.test(value))
    || !/^[\w-]+@[\w.-]+\.iam\.gserviceaccount\.com$/.test(identity || '')) return null;

  const audience = `//iam.googleapis.com/projects/${projectNumber}/locations/global/workloadIdentityPools/${pool}/providers/${provider}`;
  const authClient = ExternalAccountClient.fromJSON({
    type: 'external_account', audience,
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    token_url: 'https://sts.googleapis.com/v1/token',
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${identity}:generateAccessToken`,
    subject_token_supplier: { getSubjectToken: () => getVercelOidcToken() },
    scopes: requestedScopes
  });

  return async (url, { method = 'GET', body, range, signal, ...options } = {}) => {
    const { token } = await authClient.getAccessToken();
    if (!token) throw new Error('Missing service access token');
    return fetch(url, {
      ...options, method, signal: signal || AbortSignal.timeout(15000),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(range ? { Range: range } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  };
}

export function googleLearningHandler(env, { checkCopies = false } = {}) {
  const project = env.LEARNING_GCP_PROJECT_ID;
  const identity = env.LEARNING_SERVICE_ACCOUNT;
  const pilotStudentId = env.LEARNING_PILOT_STUDENT_ID;
  const pilotClassPath = env.LEARNING_PILOT_CLASS_PATH;
  const pilotFileId = env.LEARNING_PILOT_FILE_ID;
  const previewOnly = pilotClassPath !== undefined || pilotFileId !== undefined;
  const migration = env.LEARNING_CLASS_MIGRATION === undefined ? undefined : readClassMigration(env.LEARNING_CLASS_MIGRATION);
  if (!project || !identifier.test(project) || (pilotStudentId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(pilotStudentId))) return null;
  if (previewOnly && (env.VERCEL_ENV !== 'preview' || !pilotStudentId || !identifier.test(pilotFileId || '')
    || !/^artifacts\/default-app-id\/users\/[\w-]+\/recurringClasses\/[\w-]+$/.test(pilotClassPath || ''))) return null;
  if (migration === null || (migration && (previewOnly || env.VERCEL_ENV !== 'production'))) return null;

  const google = createLearningGoogleClient(env, previewOnly || migration ? ['https://www.googleapis.com/auth/drive.readonly'] : scopes);
  if (!google) return null;

  const documents = `projects/${project}/databases/(default)/documents`;
  const database = `https://firestore.googleapis.com/v1/${documents}`;
  const documentUrl = path => `${database}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const json = async (url, opts, allowMissing = false) => {
    const response = await google(url, opts);
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      const error = new Error(`Firestore request: ${response.status}`);
      error.code = response.status;
      throw error;
    }
    return response.json();
  };
  const query = async (parent, structuredQuery) => {
    const queryParent = parent ? documentUrl(parent) : database;
    const rows = await json(`${queryParent}:runQuery`, { method: 'POST', body: { structuredQuery } });
    const prefix = '/documents/';
    return rows.filter(row => row.document).map(({ document }) => ({
      ...inflate(document), path: document.name.slice(document.name.indexOf(prefix) + prefix.length)
    }));
  };

  const store = {
    async get(path) {
      const document = await json(documentUrl(path), undefined, true);
      return document ? inflate(document) : null;
    },
    async transaction(operation) {
      const { transaction } = await json(`${database}:beginTransaction`, { method: 'POST', body: {} });
      const writes = [];
      try {
        const result = await operation({
          async get(path) {
            const params = new URLSearchParams({ transaction });
            const document = await json(`${documentUrl(path)}?${params}`, undefined, true);
            return document ? inflate(document) : null;
          },
          create(path, entry) {
            writes.push({
              update: { name: `${documents}/${path}`, ...serialize(entry) },
              currentDocument: { exists: false }
            });
          }
        });
        await json(`${database}:commit`, { method: 'POST', body: { transaction, writes } });
        return result;
      } catch (error) {
        await google(`${database}:rollback`, { method: 'POST', body: { transaction } }).catch(() => {});
        throw error;
      }
    },
    async listSubjects(studentId) {
      // The profile can be an implicit parent of learningEntries.
      const path = `${appPath}/students/${studentId}/learningProfiles`;
      const params = new URLSearchParams({ showMissing: 'true', 'mask.fieldPaths': 'instrument', pageSize: '100' });
      const subjects = [];
      do {
        const page = await json(`${documentUrl(path)}?${params}`);
        for (const document of page.documents || []) {
          const key = document.name.split('/').at(-1);
          const subject = Buffer.from(key, 'base64url').toString('utf8');
          if (Buffer.from(subject).toString('base64url') === key) {
            const label = document.fields?.instrument?.stringValue;
            subjects.push(label?.trim().toLowerCase() === subject ? label : subject);
          }
        }
        params.delete('pageToken');
        if (page.nextPageToken) params.set('pageToken', page.nextPageToken);
      } while (params.has('pageToken'));
      return subjects;
    },
    async list(path, limit, cursor, archived) {
      const sortField = archived ? 'archivedAt' : 'createdAt';
      const structuredQuery = {
        from: [{ collectionId: 'learningEntries' }],
        where: eq('archivedAt', '', archived ? 'GREATER_THAN' : 'EQUAL'),
        orderBy: [sortField, '__name__'].map(fieldPath => ({ field: { fieldPath }, direction: 'DESCENDING' })),
        limit: limit + 1
      };
      if (cursor) {
        if (typeof cursor !== 'string' || cursor.length > 300) throw new LearningError(400, 'Página no válida.');
        const [date, id] = cursor.split('|');
        if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(date) || !identifier.test(id || '')) {
          throw new LearningError(400, 'Página no válida.');
        }
        structuredQuery.startAt = { before: false, values: [
          { stringValue: date },
          { referenceValue: `projects/${project}/databases/(default)/documents/${path}/${id}` }
        ] };
      }
      const rows = await query(path.slice(0, -'/learningEntries'.length), structuredQuery);
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return { items, cursor: last && rows.length > limit ? `${last[sortField]}|${last.id}` : '' };
    },
    classes: studentId => query('', {
      from: [{ collectionId: 'recurringClasses', allDescendants: true }],
      where: eq('studentIds', studentId, 'ARRAY_CONTAINS')
    }),
    cancellations: studentId => query(appPath, {
      from: [{ collectionId: 'gestiones' }], where: eq('studentId', studentId)
    }).then(items => items.filter(item => ['baja', 'baja_servicios'].includes(item.type))),
    create: (path, entry) => json(`${documentUrl(path)}?documentId=${encodeURIComponent(entry.id)}`, { method: 'POST', body: serialize(entry) }),
    update: (path, patch) => {
      const params = new URLSearchParams(Object.keys(patch).map(key => ['updateMask.fieldPaths', key]));
      params.set('currentDocument.exists', 'true');
      return json(`${documentUrl(path)}?${params}`, { method: 'PATCH', body: serialize(patch) });
    }
  };

  const folder = env.LEARNING_DRIVE_FOLDER;
  const sharedDriveId = env.LEARNING_DRIVE_SHARED_DRIVE_ID;
  if (sharedDriveId !== undefined && !/^[\w-]{1,128}$/.test(sharedDriveId)) return null;
  const verification = migration ? driveVerificationSettings(env) : null;
  const schoolFollowup = Boolean(migration && env.VITE_LEARNING_SCHOOL_FOLLOWUP === 'true');
  const schoolImport = schoolFollowup && verification ? readSchoolImport(env.LEARNING_SCHOOL_IMPORT) : null;
  const legacyImportConfig = migration && verification && readClassMigration(env.LEARNING_LEGACY_IMPORT);
  const legacyImport = legacyImportConfig && legacyImportConfig.classPath !== migration.classPath
    && learningPilotClassPaths(migration.classPath).has(legacyImportConfig.classPath) ? legacyImportConfig : undefined;
  const configuredVersions = env.LEARNING_DRIVE_VERIFIED_VERSIONS;
  const verifiedVersions = migration && configuredVersions !== undefined
    ? readVerifiedDriveVersions(configuredVersions, folder, [...migration.files.values()].map(item => item.fileId)) : null;
  if (migration && configuredVersions !== undefined && !verifiedVersions) return null;
  const driveReaders = new Set([identity, ...(env.LEARNING_DRIVE_ALLOWED_READERS || '').split(',')]
    .map(email => email.trim().toLowerCase()).filter(Boolean));
  const driveBase = 'https://www.googleapis.com/drive/v3/files';
  async function driveMetadata(id, fields) {
    const params = new URLSearchParams({ fields, supportsAllDrives: 'true' });
    const response = await google(`${driveBase}/${encodeURIComponent(id)}?${params}`);
    if (!response.ok) throw driveError('metadata', response.status);
    return response.json();
  }
  const fileFields = driveFileFields;
  const folderFields = 'mimeType,trashed,version';
  const checkedVersions = new Map();
  function readableFile(data) {
    if (data.trashed || !data.parents?.includes(folder)) {
      throw new LearningError(422, 'El archivo debe estar en la carpeta privada de Recursos.');
    }
    return readableContent(data);
  }
  function readableContent(data) {
    const needsExport = exportAsPdf.has(data.mimeType);
    if (!data.capabilities?.canDownload) throw new LearningError(422, 'La cuenta técnica necesita permiso de lectura y descarga en Drive.');
    if (!needsExport && !allowedTypes.has(data.mimeType)) throw new LearningError(422, 'Este tipo de archivo todavía no es compatible.');
    return { mimeType: needsExport ? 'application/pdf' : data.mimeType, needsExport };
  }
  async function checkSharedFile(fileId, data, driveId) {
    const source = await inspectSharedDriveFile({
      fileId, data, driveId,
      readMetadata: id => driveMetadata(id, fileFields)
    });
    if (!verification) throw driveError('shared-verifier-unavailable');
    const proof = await verifyDriveSharing(verification, source.fileId, fetch, driveId);
    if (proof.fileVersion !== source.data.version || proof.mimeType !== source.data.mimeType) {
      throw new LearningError(409, 'El archivo de Profesorado cambió durante la comprobación. Vuelve a intentarlo.');
    }
    return { ...readableContent(source.data), fileId: source.fileId, proof };
  }
  async function checkCurrentSharing(id, data, parent) {
    const previous = checkedVersions.get(id);
    if (previous?.fileVersion === data.version && previous.folderVersion === parent.version) return previous;
    const proof = await verifyDriveSharing(verification, id);
    if (proof.fileVersion !== data.version || proof.folderVersion !== parent.version || proof.mimeType !== data.mimeType) {
      throw new LearningError(409, 'El archivo o la carpeta cambió durante la comprobación. Vuelve a intentarlo.');
    }
    if (checkedVersions.size >= 100) checkedVersions.delete(checkedVersions.keys().next().value);
    checkedVersions.set(id, proof);
    return proof;
  }
  const drive = {
    async verifyNew(fileId) {
      // Check reader access before recording any assignment.
      const data = await driveMetadata(fileId, fileFields).catch(error => {
        if (error.status === 422) throw new LearningError(422, 'La cuenta técnica no puede abrir este archivo en Drive. Comprueba su ubicación y acceso.');
        throw error;
      });
      let file;
      if (sharedDriveId && data.driveId === sharedDriveId) {
        file = await checkSharedFile(fileId, data, sharedDriveId);
      } else {
        file = readableFile(data);
        const parent = await driveMetadata(folder, folderFields);
        file.proof = await checkCurrentSharing(fileId, data, parent);
      }
      const sample = await this.open(file.fileId || fileId, 'bytes=0-31', undefined, file);
      if (!sample.ok) {
        await sample.body?.cancel();
        throw new LearningError(422, 'Drive no ha podido entregar el archivo en un formato que el portal pueda abrir.');
      }
      const reader = sample.body?.getReader();
      try {
        const first = await reader?.read();
        if (!first?.value?.length) throw new LearningError(422, 'El archivo no contiene datos que el portal pueda abrir.');
      } finally {
        await reader?.cancel();
      }
      return file;
    },
    async check(fileId, proof) {
      if (!folder || !identifier.test(folder)) throw new LearningError(503, 'El acceso a Drive todavía no está activado.');
      const data = await driveMetadata(fileId, fileFields);
      if (proof?.sharedDriveId) {
        if (!sharedDriveId || proof.sharedDriveId !== sharedDriveId || fileId !== proof.fileId) throw driveError('shared-drive-changed');
        const file = await checkSharedFile(fileId, data, sharedDriveId);
        if (file.fileId !== fileId) throw driveError('shared-file-changed');
        return file;
      }
      const file = readableFile(data);

      if (verifiedVersions || proof) {
        const parent = await driveMetadata(folder, folderFields);
        if (parent.trashed || parent.mimeType !== 'application/vnd.google-apps.folder') throw driveError('verified-folder-changed');
        const fileVersion = proof?.fileVersion || verifiedVersions?.files.get(fileId);
        const folderVersion = proof?.folderVersion || verifiedVersions?.folderVersion;
        if (data.version && data.version === fileVersion && parent.version === folderVersion) return file;
        if (!verification) throw driveError('verified-versions-changed');
        await checkCurrentSharing(fileId, data, parent);
        return file;
      }

      // Check both the assigned file and its configured parent, including inherited sharing reported by Drive.
      for (const id of [fileId, folder]) {
        const params = new URLSearchParams({
          fields: 'nextPageToken,permissions(type,emailAddress,deleted,view)',
          supportsAllDrives: 'true',
          includePermissionsForView: 'published'
        });
        do {
          const permissionsResponse = await google(`${driveBase}/${encodeURIComponent(id)}/permissions?${params}`);
          const target = id === folder ? 'folder' : 'file';
          if (!permissionsResponse.ok) throw driveError(`${target}-permissions`, permissionsResponse.status);
          const result = await permissionsResponse.json();
          if (!Array.isArray(result.permissions)) throw driveError(`${target}-permissions-missing`);
          for (const permission of result.permissions) {
            if (permission.deleted) continue;
            if (permission.view === 'published' || permission.type !== 'user') throw driveError(`${target}-public-permission`);
            if (!permission.emailAddress) throw driveError(`${target}-reader-email-missing`);
            if (!driveReaders.has(permission.emailAddress.toLowerCase())) throw driveError(`${target}-unexpected-reader`);
          }
          if (!result.nextPageToken) break;
          params.set('pageToken', result.nextPageToken);
        } while (true);
      }
      return file;
    },
    open(id, range, signal, file) {
      const path = `${driveBase}/${encodeURIComponent(id)}`;
      if (file.needsExport) return google(`${path}/export?mimeType=application%2Fpdf`, { signal });
      return google(`${path}?alt=media&supportsAllDrives=true`, { range, signal });
    }
  };

  if (checkCopies) {
    if (!migration) return null;
    const copies = [...migration.files.values(), ...(legacyImport?.files.values() || [])];
    return async () => Promise.allSettled(copies.map(async ({ fileId, resourceType }, index) => {
      if (!verifiedVersions && index < migration.files.size) {
        const [file, parent] = await Promise.all([fileId, folder].map(id => driveMetadata(id, 'version')));
        if (!file.version || !parent.version) throw driveError('versions-missing');
        return { version: file.version, folderVersion: parent.version };
      }
      const file = index < migration.files.size ? await drive.check(fileId) : await drive.verifyNew(fileId);
      const response = await drive.open(fileId, null, null, file);
      const reader = response.body?.getReader();
      try {
        const { value = [] } = await reader?.read() || {};
        const signature = file.mimeType === 'application/pdf' ? [37, 80, 68, 70, 45] : [137, 80, 78, 71, 13, 10, 26, 10];
        if (!response.ok || file.mimeType !== resourceType || !signature.every((byte, position) => byte === value[position])) {
          throw driveError('read-copy', response.status);
        }
        return { verified: file.mimeType };
      } finally {
        await reader?.cancel();
      }
    }));
  }

  const verifyToken = firebaseTokenVerifier(project);
  if (!previewOnly && !migration) return createLearningHandler({ store, drive, pilotStudentId, verifyToken });

  const example = {
    id: 'documento-piloto', title: 'Documento de prueba de Drive', notes: '',
    author: 'Escuela Los Mitos', createdAt: '2026-12-10T00:00:00.000Z',
    archivedAt: '', resourceType: 'application/pdf', audience: 'class', fileId: pilotFileId
  };
  return request => {
    const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9._-]+)$/)?.[1]
      || request.headers.get('cookie')?.match(/(?:^|;\s*)los_mitos_recursos=([A-Za-z0-9._-]+)(?:;|$)/)?.[1];
    let subject = '';
    const userFetch = (url, options = {}) => fetch(url, {
      ...options, headers: { Authorization: `Bearer ${token}`, ...(options.body && { 'Content-Type': 'application/json' }) },
      signal: AbortSignal.timeout(10000)
    });
    async function readUserDocument(path, strict = false) {
      const response = await userFetch(documentUrl(path));
      if (response.status === 404 || (!strict && [401, 403].includes(response.status))) return null;
      if (!response.ok) throw Object.assign(new Error('Firestore document read failed'), { code: response.status, phase: 'firestore-read' });
      return response.json();
    }
    async function readAsStudent(path) {
      const document = await readUserDocument(path);
      return document ? inflate(document) : null;
    }
    if (migration) {
      const migrationAssignments = Boolean(verification && env.VITE_LEARNING_PILOT_ASSIGNMENTS === 'true');
      const schoolAssignments = Boolean(schoolFollowup && migrationAssignments);
      const queryTasks = (studentId, field, value) =>
        readLearningTasks(userFetch, documentUrl(`${appPath}/students/${studentId}`), field, value);

      async function commit(body) {
        const response = await userFetch(`${database}:commit`, { method: 'POST', body: JSON.stringify(body) });
        if (!response.ok) {
          const error = await response.json().catch(() => null);
          throw Object.assign(new Error('Firestore assignment commit failed'), {
            code: response.status, phase: 'firestore-save', reason: error?.error?.status
          });
        }
      }
      return createLearningHandler({
        store: migrationStore(migration, readAsStudent, {
          sealKey: verification?.sealKey,
          legacyImport,
          schoolFollowup,
          schoolImport,
          schoolAssignments,
          queryTasks: schoolFollowup ? queryTasks : undefined,
          listStudentTasks: schoolFollowup ? studentId =>
            listStudentLearningTasks(userFetch, documentUrl(`${appPath}/students/${studentId}`)) : undefined,
          inTransaction: migrationAssignments ? assignmentWriter({ documents, readDocument: readUserDocument, commit }) : undefined
        }), drive, migrationClassPath: migration.classPath, migrationAssignments, schoolFollowup, schoolAssignments, verifyToken
      })(request);
    }

    const ownStudent = `${appPath}/students/${pilotStudentId}`;
    const personalPrefix = `${ownStudent}/learningProfiles/`;
    const pilotStore = {
      async get(path) {
        if (path === ownStudent || path.startsWith(`${appPath}/access/`)) return readAsStudent(path);
        if (path.startsWith(personalPrefix) && path.endsWith(`/learningEntries/${example.id}`) && subject) {
          return { ...example, instrument: subject };
        }
        return null;
      },
      async classes(studentId) {
        if (studentId !== pilotStudentId) return [];
        const clase = await readAsStudent(pilotClassPath);
        subject = clase?.subject || '';
        return clase ? [{ ...clase, path: pilotClassPath }] : [];
      },
      async list(path, limit, cursor, archived) {
        return { items: subject && !archived && !cursor ? [{ ...example, instrument: subject }] : [], cursor: '' };
      },
      async cancellations() { return []; }
    };
    return createLearningHandler({ store: pilotStore, drive, pilotStudentId, pilotReadOnly: true, verifyToken })(request);
  };
}
