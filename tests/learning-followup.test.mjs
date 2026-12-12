import test from 'node:test';
import { inspectSharedDriveFile } from '../server/learningSharedDrive.mjs';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createLearningHandler, LearningError } from '../server/learningFollowup.mjs';
import { firebaseTokenVerifier } from '../server/learningFollowupGoogle.mjs';
import { migrationStore, readClassMigration, readVerifiedDriveVersions } from '../server/learningProductionMigration.mjs';
import { verifyDriveSharing } from '../server/learningDriveVerification.mjs';

test('el piloto verifica firma, proyecto, emisor y vigencia de los tokens de Firebase', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const project = 'demo-escuela';
  const now = Math.floor(Date.now() / 1000);
  let certRequests = 0;
  const verify = firebaseTokenVerifier(project, async () => {
    certRequests++;
    return Response.json({ 'test-key': publicKey.export({ type: 'spki', format: 'pem' }) }, {
      headers: { 'cache-control': 'public, max-age=600' }
    });
  });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (overrides = {}, header = {}) => {
    const data = `${encode({ alg: 'RS256', kid: 'test-key', ...header })}.${encode({
      iss: `https://securetoken.google.com/${project}`, aud: project, sub: 'demo-uid', email: 'demo@example.com',
      iat: now - 60, auth_time: now - 60, exp: now + 60, ...overrides
    })}`;
    return `${data}.${sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  assert.equal((await verify(token())).uid, 'demo-uid');
  await assert.rejects(verify(token({ aud: 'otro-proyecto' })));
  await assert.rejects(verify(token({ iss: 'https://otro.emisor.test' })));
  await assert.rejects(verify(token({ exp: now - 1 })));
  await assert.rejects(verify(token({}, { alg: 'none' })));
  const original = token().split('.');
  original[1] = encode({ sub: 'identidad-alterada' });
  await assert.rejects(verify(original.join('.')));
  assert.equal(certRequests, 1);
});

const root = 'artifacts/default-app-id';
const before = `${root}/users/ana/recurringClasses/reus`;
const after = `${root}/users/luis/recurringClasses/tarragona`;
const personPath = `${root}/students/alumno`;
const entries = `${personPath}/learningProfiles/Z3VpdGFycmE/learningEntries`;

function fixture(pilotStudentId, pilotReadOnly = false) {
  const rows = new Map([
    [personPath, { globalStatus: 'activo', classes: ['reus'] }],
    [`${root}/students/hermana`, { globalStatus: 'activo', classes: ['reus'] }],
    [`${root}/access/school-pupil`, { role: 'student', studentId: 'alumno', email: 'familia@example.com' }],
    [`${root}/access/school-sister`, { role: 'student', studentId: 'hermana', email: 'familia@example.com' }],
    [`${root}/staffAccess/ana@example.com`, { role: 'teacher', email: 'ana@example.com', teacherName: 'Ana' }],
    [`${root}/staffAccess/luis@example.com`, { role: 'teacher', email: 'luis@example.com', teacherName: 'Luis' }],
    [before, { teacherEmail: 'ana@example.com', subject: 'Guitarra', studentIds: ['alumno', 'hermana'],
      students: [{ id: 'alumno' }, { id: 'hermana' }], resources: [] }],
    [after, { teacherEmail: 'luis@example.com', subject: 'Guitarra', studentIds: [], students: [], resources: [] }]
  ]);
  const cancellations = [];
  const driveRequests = [];
  const viewerRequests = [];
  const handler = createLearningHandler({
    pilotStudentId, pilotReadOnly,
    store: {
      get: async path => rows.get(path),
      transaction: async operation => {
        const writes = new Map();
        const result = await operation({
          get: async path => rows.get(path),
          create: (path, entry) => writes.set(path, entry)
        });
        for (const key of writes.keys()) assert.ok(!rows.has(key));
        for (const [key, entry] of writes) rows.set(key, entry);
        return result;
      },
      list: async (path, limit, cursor, archived) => {
        viewerRequests.push({ path, limit, cursor, archived });
        return { items: [...rows].filter(([key, row]) => key.startsWith(`${path}/`) && Boolean(row.archivedAt) === archived)
          .map(([, row]) => row), cursor: '' };
      },
      classes: async studentId => [before, after].map(path => ({ ...rows.get(path), path }))
        .filter(clase => clase.studentIds.includes(studentId)),
      cancellations: async () => cancellations,
      create: async (path, entry) => {
        const key = `${path}/${entry.id}`;
        if (rows.has(key)) throw Object.assign(new Error('Ya existe'), { code: 409 });
        rows.set(key, entry);
      },
      update: async (path, patch) => rows.set(path, { ...rows.get(path), ...patch })
    },
    drive: {
      async check(id) {
        if (id === 'publico') throw new LearningError(422, 'El archivo no está restringido.');
        return { mimeType: 'application/pdf' };
      },
      async open(id, range) {
        driveRequests.push({ id, range });
        return new Response('PDF', { status: range ? 206 : 200,
          headers: { 'Content-Range': 'bytes 0-2/3', Location: 'https://drive.google.com/archivo-privado' } });
      }
    },
    verifyToken: async name => {
      const email = ['school-pupil', 'school-sister'].includes(name) ? 'familia@example.com' : `${name}@example.com`;
      return { uid: name, email };
    },
    date: () => '2026-12-09', now: () => new Date('2026-12-09T12:00:00Z')
  });
  const base = 'https://example.com/api/seguimiento';
  const post = (who, action, params = {}) => handler(new Request(base, {
    method: 'POST', headers: { Authorization: `Bearer ${who}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, studentId: 'alumno', subject: 'Guitarra', ...params })
  }));
  const view = (who, entryId, params = {}, headers = {}) => handler(new Request(`${base}?${new URLSearchParams({
    studentId: 'alumno', subject: 'Guitarra', entryId, ...params
  })}`, { headers: who ? { ...headers, Cookie: `los_mitos_recursos=${who}`, Range: 'bytes=0-2' } : headers }));
  return { post, view, rows, cancellations, driveRequests, viewerRequests };
}

test('el progreso manual y su archivo siguen al alumno al cambiar de clase y profesor', async () => {
  const { post, view, rows, viewerRequests } = fixture();
  const note = { classPath: before, title: 'Cambios de acorde', notes: 'Practicar el paso por Re.',
    requestId: 'primera-nota', driveUrl: 'https://docs.google.com/document/d/archivo-privado/edit' };
  const add = await post('ana', 'add', note);
  assert.equal(add.status, 201);
  const { entry } = await add.json();
  assert.equal(entry.author, 'Ana');
  assert.equal(entry.fileId, undefined);
  assert.equal(entry.classPath, undefined);
  assert.equal((await post('ana', 'add', note)).status, 200);
  assert.equal((await post('ana', 'add', { ...note, title: 'Nota distinta' })).status, 409);
  assert.equal((await post('school-pupil', 'add', { title: 'Falso' })).status, 403);
  assert.equal((await post('school-sister', 'list')).status, 403);
  assert.equal((await post('luis', 'list', { classPath: before })).status, 403);

  rows.get(before).students[0].classEndDate = '2026-12-08';
  rows.get(after).studentIds = ['alumno'];
  rows.get(after).students = [{ id: 'alumno', classStartDate: '2026-12-09' }];
  assert.equal((await post('ana', 'list', { classPath: before })).status, 403);
  const migrated = await (await post('luis', 'list', { classPath: after })).json();
  assert.deepEqual(migrated.entries.map(item => item.id), [entry.id]);
  assert.equal((await view('school-pupil', entry.id)).status, 206);

  await post('luis', 'archive', { classPath: after, entryId: entry.id, archived: true });
  assert.deepEqual((await (await post('school-pupil', 'list')).json()).entries, []);
  const archived = await (await post('school-pupil', 'list', { archived: true })).json();
  assert.equal(archived.entries[0].archivedAt, '2026-12-09T12:00:00.000Z');
  assert.equal(viewerRequests.at(-1).limit, 12);
  assert.equal((await view('school-pupil', entry.id)).status, 206);
});

test('el archivo protegido exige sesión y derecho vigente con una baja programada ya efectiva', async () => {
  const { post, view, rows, driveRequests } = fixture();
  const add = await post('ana', 'add', { classPath: before, title: 'Hoja', requestId: 'una-hoja',
    driveUrl: 'https://drive.google.com/file/d/privado/view' });
  const { entry } = await add.json();
  const missingSession = await view(null, entry.id);
  assert.equal(missingSession.status, 401);
  assert.deepEqual(await missingSession.json(), { error: 'Vuelve a iniciar sesión.' });
  const browserMessage = await view(null, entry.id, {}, { Accept: 'text/html' });
  assert.equal(browserMessage.status, 401);
  assert.match(browserMessage.headers.get('Content-Type'), /^text\/plain/);
  assert.equal(await browserMessage.text(), 'Vuelve a iniciar sesión.');
  assert.equal((await view('school-sister', entry.id)).status, 403);
  const response = await view('school-pupil', entry.id);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Location'), null);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(await response.text(), 'PDF');
  assert.deepEqual(driveRequests, [{ id: 'privado', range: 'bytes=0-2' }]);
  Object.assign(rows.get(personPath), { scheduledBaja: true, scheduledBajaEffectiveDate: '2026-12-09', hasMitobox: true });
  assert.equal((await view('school-pupil', entry.id)).status, 403);
  assert.equal(driveRequests.length, 1);
});

test('un recurso grupal protegido respeta destinatarios y separa clases con matrículas distintas', async () => {
  const { post, view, rows } = fixture();
  const bad = await post('ana', 'protectClass', { classPath: before, driveUrl: 'https://drive.google.com/file/d/publico/view' });
  assert.equal(bad.status, 422);
  const good = await post('ana', 'protectClass', { classPath: before, driveUrl: 'https://drive.google.com/file/d/privado/view' });
  const { id } = await good.json();
  const params = { source: 'class', classPath: before };
  assert.equal((await view('school-pupil', id, params)).status, 403);
  rows.get(before).resources.push({ id: 'hoja-grupal', protectedFileId: id, targetScope: 'students', targetStudentIds: ['alumno'] });
  assert.equal((await view('school-pupil', id, params)).status, 206);
  assert.equal((await view('school-sister', id, { ...params, studentId: 'hermana' })).status, 403);
  assert.equal((await view('school-pupil', id, { ...params, classPath: after })).status, 403);
  const copied = await post('ana', 'add', { classPath: before, classResourceId: 'hoja-grupal', requestId: 'recurso-reutilizado', title: 'Hoja hecha' });
  assert.equal(copied.status, 201);
  rows.get(before).resources = [];
  assert.equal((await view('school-pupil', id, params)).status, 403);
  assert.equal((await view('school-pupil', 'recurso-reutilizado')).status, 206);
});

test('Mitoverso sigue su propia vigencia y bloquea una baja de servicio efectiva sin consolidar', async () => {
  const { view, rows, cancellations } = fixture();
  const entry = { id: 'temario', fileId: 'privado', audience: 'mitoverso', instrument: 'Guitarra' };
  rows.set(`${entries}/${entry.id}`, entry);
  Object.assign(rows.get(personPath), { scheduledBaja: true, scheduledBajaEffectiveDate: '2026-12-09', hasMitoverso: true });
  assert.equal((await view('school-pupil', entry.id)).status, 206);
  cancellations.push({ type: 'baja_servicios', status: 'completado', scheduledEffectiveDate: '2026-12-09', cancelledServiceKeys: ['mitoverso'] });
  assert.equal((await view('school-pupil', entry.id)).status, 403);
});

test('Añadir recurso asigna el archivo por ID de alumno y conserva el acceso al cambiar de grupo', async () => {
  const { post, view, rows } = fixture();
  const assignment = { classPath: before, title: 'Hoja de acordes', notes: 'Practica el cambio a Re.',
    requestId: 'hoja-dic', url: 'https://drive.google.com/file/d/privado/view', type: 'pdf',
    targetScope: 'students', targetStudentIds: ['alumno'] };
  assert.equal((await post('school-pupil', 'assignResource', assignment)).status, 403);
  assert.equal((await post('luis', 'assignResource', assignment)).status, 403);
  assert.equal((await post('ana', 'assignResource', { ...assignment, targetStudentIds: ['alumno', 'otro'] })).status, 403);
  assert.equal(rows.has(`${entries}/hoja-dic`), false);
  assert.equal((await post('ana', 'assignResource', { ...assignment, url: 'https://drive.google.com/file/d/publico/view' })).status, 422);
  const response = await post('ana', 'assignResource', assignment);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { count: 1 });
  assert.deepEqual(rows.get(before).resources, []);
  const { entries: personal } = await (await post('school-pupil', 'list')).json();
  assert.equal(personal[0].title, assignment.title);
  assert.equal(personal[0].fileId, undefined);
  assert.equal(personal[0].externalUrl, '');
  assert.deepEqual((await (await post('school-sister', 'list', { studentId: 'hermana' })).json()).entries, []);

  rows.get(before).studentIds = ['hermana'];
  rows.get(before).students = [{ id: 'hermana' }];
  rows.get(after).studentIds = ['alumno'];
  rows.get(after).students = [{ id: 'alumno' }];
  assert.equal((await post('ana', 'assignResource', assignment)).status, 200);
  assert.equal((await post('ana', 'assignResource', { ...assignment, title: 'Otro' })).status, 409);
  assert.equal((await view('school-pupil', 'hoja-dic')).status, 206);
  assert.deepEqual((await (await post('luis', 'list', { classPath: after })).json()).entries.map(item => item.id), ['hoja-dic']);
  rows.get(after).studentIds = [];
  assert.equal((await view('school-pupil', 'hoja-dic')).status, 403);
});

test('Toda la clase entrega a las plazas fijas vigentes y excluye las altas futuras y las recuperaciones', async () => {
  const { post, rows } = fixture();
  const course = rows.get(before);
  for (const seat of [{ id: 'futuro', classStartDate: '2026-12-10' }, { id: 'recupera', isRecovery: true }]) {
    course.students.push(seat);
    course.studentIds.push(seat.id);
    rows.set(`${root}/students/${seat.id}`, { globalStatus: 'activo' });
  }
  const assignment = { classPath: before, title: 'Vídeo de referencia', requestId: 'video-grupo',
    url: 'https://example.com/video', type: 'video', targetScope: 'class' };
  const response = await post('ana', 'assignResource', assignment);
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { count: 2 });
  for (const [who, studentId] of [['school-pupil', 'alumno'], ['school-sister', 'hermana']]) {
    const data = await (await post(who, 'list', { studentId })).json();
    assert.deepEqual(data.entries.map(item => item.externalUrl), [assignment.url]);
  }
  assert.ok(![...rows.keys()].some(path => /students\/(futuro|recupera)\/learningProfiles/.test(path)));
});

test('el piloto de Drive limita las asignaciones, el historial y los archivos al alumno autorizado', async () => {
  const { post, view, rows } = fixture('alumno');
  const assignment = { classPath: before, title: 'Recurso del piloto', requestId: 'hoja-piloto',
    url: 'https://docs.google.com/document/d/privado/edit', targetScope: 'students', targetStudentIds: ['alumno'] };
  assert.equal((await post('ana', 'assignResource', { ...assignment, targetScope: 'class', targetStudentIds: [] })).status, 403);
  assert.equal((await post('ana', 'assignResource', { ...assignment, targetStudentIds: ['alumno', 'hermana'] })).status, 403);
  assert.equal((await post('ana', 'protectClass', { classPath: before, driveUrl: assignment.url })).status, 403);
  assert.equal((await post('ana', 'assignResource', assignment)).status, 201);
  assert.equal((await post('school-sister', 'list', { studentId: 'hermana' })).status, 403);
  assert.equal((await view('school-sister', 'hoja-piloto', { studentId: 'hermana' })).status, 403);
  assert.equal((await view('school-pupil', 'hoja-piloto')).status, 206);
  Object.assign(rows.get(personPath), { scheduledBaja: true, scheduledBajaEffectiveDate: '2026-12-09' });
  assert.equal((await view('school-pupil', 'hoja-piloto')).status, 403);
});

test('el Preview de solo lectura rechaza las escrituras aunque el alumno sea el autorizado', async () => {
  const { post, rows } = fixture('alumno', true);
  assert.equal((await post('ana', 'assignResource', { targetScope: 'students', targetStudentIds: ['alumno'] })).status, 403);
  assert.equal((await post('ana', 'add', { classPath: before, title: 'Prueba', requestId: 'prueba-previa' })).status, 403);
  assert.equal((await post('ana', 'archive', { classPath: before, entryId: 'prueba-previa', archived: true })).status, 403);
  assert.equal(rows.has(`${entries}/prueba-previa`), false);
  assert.equal((await post('school-pupil', 'list')).status, 200);
});

test('la verificación de Drive queda vinculada a la carpeta y a todas las copias aprobadas', () => {
  const config = { folderId: 'private-folder', folderVersion: '8', files: { 'private-png': '1', 'private-pdf': '13' } };
  const approvedFiles = Object.keys(config.files);
  const parse = (data, folder = config.folderId) => readVerifiedDriveVersions(JSON.stringify(data), folder, approvedFiles);
  const verified = parse(config);
  assert.equal(verified.folderVersion, '8');
  assert.equal(verified.files.get('private-pdf'), '13');
  assert.equal(parse(config, 'different-folder'), null);
  assert.equal(parse({ ...config, files: { 'private-png': '1' } }), null);
  assert.equal(parse({ ...config, files: { ...config.files, 'unknown-file': '1' } }), null);
  assert.equal(parse({ ...config, files: { ...config.files, 'private-pdf': 13 } }), null);
});

test('la primera clase de producción entrega solo las copias asignadas y conserva el historial al cambiar de grupo', async () => {
  const config = readClassMigration(JSON.stringify({
    classPath: before, files: [{ id: 'migrado', fileId: 'copia-privada', mimeType: 'application/pdf' }]
  }));
  assert.ok(config);
  const rows = new Map([
    [`${root}/roleData/studentClassCatalog`, { classes: [{ id: 'tarragona', refPath: after }] }],
    [before, null],
    [after, { subject: 'Guitarra', studentIds: ['alumno'], students: [{ id: 'alumno' }] }],
    [personPath, { classes: ['tarragona'], learningClassMigration: [
      { id: 'migrado', classPath: before, instrument: 'Guitarra', title: 'Recurso asignado', createdAt: '2026-12-09T12:00:00.000Z' },
      { id: 'sin-copia', classPath: before, instrument: 'Guitarra', title: 'Recurso que sigue en clase' }
    ] }]
  ]);
  const store = migrationStore(config, async path => rows.get(path) || null);
  const page = await store.list(entries, 12, '', false);
  assert.deepEqual(page.items.map(row => row.id), ['migrado']);
  assert.equal((await store.get(`${entries}/migrado`)).fileId, 'copia-privada');
  assert.equal(await store.get(`${entries}/sin-copia`), null);
  assert.equal((await store.classes('alumno'))[0].path, after);
  assert.deepEqual((await store.list(`${root}/students/hermana/learningProfiles/Z3VpdGFycmE/learningEntries`, 12, '', false)).items, []);
});

test('el propietario confirma carpeta y permisos sin modificar los archivos', async () => {
  const owner = 'owner@example.test';
  const reader = 'technical@example.test';
  const secret = 'a'.repeat(64);
  const properties = { DRIVE_OWNER: owner, DRIVE_READER: reader, RESOURCES_FOLDER: 'recursos', VERIFIER_SECRET: secret };
  const file = { parents: ['recursos'], version: '2', mimeType: 'image/png', owners: [{ emailAddress: owner }] };
  const folder = { version: '4', mimeType: 'application/vnd.google-apps.folder', owners: file.owners };
  const privateAcl = [{ type: 'user', role: 'owner', emailAddress: owner }, { type: 'user', role: 'reader', emailAddress: reader }];
  let sharing = privateAcl;
  const script = readFileSync(new URL('../instalacion-seguimiento-drive/Code.gs', import.meta.url), 'utf8');
  const handler = runInNewContext(`${script}\ndoPost`, {
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => properties[key] }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ setMimeType: () => text }) },
    Utilities: { computeHmacSha256Signature: (value, key) => [...createHmac('sha256', key).update(value).digest()] },
    Drive: { Files: { get: id => id === 'recursos' ? folder : file },
      Permissions: { list: id => ({ permissions: id === 'recursos' ? privateAcl : sharing }) } }
  });
  const verifier = async (_url, request) => new Response(handler({ postData: { contents: request.body } }));
  const settings = { secret, url: 'https://script.google.com/macros/s/example/exec' };
  assert.deepEqual(await verifyDriveSharing(settings, 'privado', verifier), {
    fileId: 'privado', fileVersion: '2', folderVersion: '4', mimeType: 'image/png'
  });
  sharing = [...privateAcl, { type: 'anyone', role: 'reader', view: 'published' }];
  await assert.rejects(verifyDriveSharing(settings, 'privado', verifier), error => error.status === 422);
  file.parents = ['otra-carpeta'];
  await assert.rejects(verifyDriveSharing(settings, 'privado', verifier), /carpeta privada/);
  assert.equal(JSON.parse(handler({ postData: { contents: '{}' } })).status, 'denied');
});

test('Añadir recurso guarda de forma atómica solo para los destinatarios vigentes de la clase piloto', async () => {
  const pilotPath = process.env.TEST_CLASS_CANONICAL || before;
  const rows = new Map([
    [pilotPath, { subject: 'Guitarra', studentIds: ['alumno', 'otro', 'futuro', 'recupera'], students: [
      { id: 'alumno' }, { id: 'otro' }, { id: 'futuro', startDate: '2026-12-11' }, { id: 'recupera', isRecovery: true }
    ] }],
    [personPath, { learningClassMigration: [{ id: 'anterior', classPath: pilotPath, instrument: 'Guitarra', hideLegacy: false }] }],
    ...['otro', 'futuro', 'recupera'].map(id => [`${root}/students/${id}`, {}]),
    [`${root}/access/school-pupil`, { role: 'student', studentId: 'alumno', email: 'alumno@example.test' }]
  ]);
  const read = async path => rows.get(path) || null;
  const configuration = readClassMigration(JSON.stringify({ classPath: pilotPath,
    files: [{ id: 'anterior', fileId: 'copia-anterior', mimeType: 'image/png' }] }));
  const store = migrationStore(configuration, read, { sealKey: 'b'.repeat(64),
    inTransaction: async operation => {
      const actions = [];
      const result = await operation(read, (path, entry) => actions.push(() => {
        const student = rows.get(path);
        student.learningClassMigration = [...(student.learningClassMigration || []), entry];
      }), (path, entry) => actions.push(() => rows.set(path, entry)));
      actions.forEach(action => action());
      return result;
    }
  });
  const proof = { fileId: 'archivo-nuevo', mimeType: 'image/png', fileVersion: '1', folderVersion: '3' };
  const drive = {
    async verifyNew(id) {
      if (id !== proof.fileId) throw new LearningError(422, 'El archivo no está en la carpeta privada.');
      return { mimeType: 'image/png', proof };
    },
    async check(id, verified) {
      assert.equal(id, proof.fileId);
      assert.deepEqual(verified, proof);
      return { mimeType: 'image/png' };
    },
    async open() { return new Response('fichero de prueba'); }
  };
  const handler = createLearningHandler({ store, drive, migrationClassPath: pilotPath, migrationAssignments: true,
    date: () => '2026-12-10', verifyToken: async uid => ({ uid, email: {
      admin: 'paco@escuelalosmitos.com', teacher: 'teacher@example.test', 'school-pupil': 'alumno@example.test'
    }[uid] }) });
  const post = (who, body) => handler(new Request('https://example.test/api/seguimiento', {
    method: 'POST', headers: { Authorization: `Bearer ${who}` }, body: JSON.stringify(body)
  }));
  const assignment = { action: 'assignResource', classPath: pilotPath, requestId: 'nuevo', title: 'Recurso nuevo',
    url: 'https://drive.google.com/file/d/archivo-nuevo/view', targetScope: 'students', targetStudentIds: ['alumno'] };
  assert.equal((await post('teacher', assignment)).status, 403);
  assert.equal((await post('admin', { ...assignment, classPath: after })).status, 403);
  assert.equal((await post('admin', { ...assignment, url: 'https://drive.google.com/file/d/ajeno/view' })).status, 422);
  assert.equal((await post('admin', { ...assignment, targetStudentIds: ['alumno', 'futuro'] })).status, 409);
  assert.equal(rows.size, 6);
  assert.equal((await post('admin', assignment)).status, 201);
  assert.equal((await post('admin', assignment)).status, 200);
  assert.equal((await post('admin', { ...assignment, title: 'Cambiado en un reintento' })).status, 409);
  const student = rows.get(personPath);
  assert.deepEqual(student.learningClassMigration.map(entry => entry.id), ['anterior', 'nuevo']);
  assert.equal(student.learningClassMigration[0].hideLegacy, false);
  assert.equal(student.learningClassMigration[1].fileId, undefined);
  assert.notEqual(student.learningClassMigration[1].sealedFile, 'archivo-nuevo');
  assert.equal(rows.get(`${root}/students/otro`).learningClassMigration, undefined);
  const visible = await (await post('school-pupil', { action: 'list', studentId: 'alumno', subject: 'Guitarra' })).json();
  assert.equal(visible.entries.find(entry => entry.id === 'nuevo').sealedFile, undefined);
  const file = await handler(new Request('https://example.test/api/seguimiento?studentId=alumno&subject=Guitarra&entryId=nuevo', {
    headers: { Authorization: 'Bearer school-pupil' }
  }));
  assert.equal(file.status, 200);
  assert.equal(await file.text(), 'fichero de prueba');
  assert.deepEqual(await (await post('admin', { ...assignment, requestId: 'grupo', targetScope: 'class', targetStudentIds: [] })).json(), { count: 2 });
  assert.deepEqual(rows.get(`${root}/students/otro`).learningClassMigration.map(entry => entry.id), ['grupo']);
  assert.equal(rows.get(`${root}/students/futuro`).learningClassMigration, undefined);
  assert.equal(rows.get(`${root}/students/recupera`).learningClassMigration, undefined);
});

test('el Preview guarda y entrega un documento solo a la ficha ficticia', async () => {
  const rows = new Map([
    [before, { subject: 'Guitarra', studentIds: ['alumno', 'otro'], students: [{ id: 'alumno' }, { id: 'otro' }] }],
    [personPath, { classes: ['reus'] }],
    [`${root}/access/school-pupil`, { role: 'student', studentId: 'alumno', email: 'alumno@example.test' }]
  ]);
  const read = async path => rows.get(path) || null;
  const config = { classPath: before, files: new Map() };
  const store = migrationStore(config, read, {
    previewFile: 'archivo-prueba',
    previewStudentId: 'alumno',
    previewVideos: { studentId: 'alumno', files: [
      { id: 'video-prueba-preview', title: 'Vídeo de prueba', fileId: 'video-privado' },
      { id: 'leccion-real-prueba-preview', title: 'Lección de prueba', fileId: 'leccion-privada' }
    ] },
    inTransaction: operation => operation(read, (path, entry) => {
      assert.equal(path, personPath);
      rows.get(path).learningClassMigration = [entry];
    }, (path, marker) => rows.set(path, marker))
  });
  const drive = {
    async verifyNew() { return { mimeType: 'application/pdf' }; },
    async check(id) {
      if (id === 'video-privado') return { mimeType: 'video/mp4' };
      assert.equal(id, 'archivo-prueba');
      return { mimeType: 'application/pdf' };
    },
    async open() { return new Response('PDF de prueba'); }
  };
  const handler = createLearningHandler({ store, drive, migrationClassPath: before, migrationAssignments: true,
    pilotStudentId: 'alumno', verifyToken: async uid => ({ uid, email: uid === 'admin'
      ? 'paco@escuelalosmitos.com' : 'alumno@example.test' }) });
  const base = 'https://example.test/api/seguimiento';
  const post = (who, body) => handler(new Request(base, {
    method: 'POST', headers: { Authorization: `Bearer ${who}` }, body: JSON.stringify(body)
  }));
  const assignment = { action: 'assignResource', classPath: before, requestId: 'prueba', title: 'Recurso para Edea',
    url: 'https://drive.google.com/file/d/archivo-prueba/view', targetScope: 'students', targetStudentIds: ['alumno'] };
  assert.equal((await post('admin', { ...assignment, targetStudentIds: ['otro'] })).status, 403);
  assert.equal((await post('school-pupil', assignment)).status, 403);
  assert.equal((await post('admin', assignment)).status, 201);
  assert.equal(rows.get(personPath).learningClassMigration[0].fileId, undefined);
  const params = { action: 'list', studentId: 'alumno', subject: 'Guitarra' };
  const list = await (await post('school-pupil', params)).json();
  assert.equal(list.entries.find(entry => entry.id === 'prueba')?.title, assignment.title);
  assert.equal(list.entries.find(entry => entry.id === 'pdf-profesorado-preview')?.resourceType, 'application/pdf');
  const video = list.entries.find(entry => entry.id === 'video-prueba-preview');
  assert.equal(video.resourceType, 'video/mp4');
  assert.equal(list.entries.find(entry => entry.id === 'leccion-real-prueba-preview')?.resourceType, 'video/mp4');
  assert.ok(list.entries.every(entry => !entry.fileId));
  const renewal = { ...params, action: 'session', entryId: video.id };
  const session = await post('school-pupil', renewal);
  assert.equal(session.status, 200);
  assert.match(session.headers.get('set-cookie'), /Max-Age=300/);
  assert.equal((await post('school-pupil', { ...renewal, studentId: 'otro' })).status, 403);
  const file = await handler(new Request(`${base}?studentId=alumno&subject=Guitarra&entryId=prueba`, {
    headers: { Authorization: 'Bearer school-pupil' }
  }));
  assert.equal(file.status, 200);
  assert.equal(await file.text(), 'PDF de prueba');
  const sharedPdf = entryId => handler(new Request(`${base}?studentId=alumno&subject=Guitarra&entryId=${entryId}`, {
    headers: { Authorization: 'Bearer school-pupil' }
  }));
  assert.equal((await sharedPdf('pdf-profesorado-preview')).status, 200);
  assert.equal((await sharedPdf('archivo-prueba')).status, 403);
  rows.get(personPath).globalStatus = 'baja';
  const revoked = await post('school-pupil', renewal);
  assert.equal(revoked.status, 403);
  assert.equal(revoked.headers.has('set-cookie'), false);
  const production = migrationStore(config, read);
  assert.deepEqual((await production.list(entries, 12, '', false)).items, []);
});
test('Profesorado comprueba el identificador de la unidad y los permisos efectivos del archivo real', async () => {
  const driveId = 'profesorado';
  const base = { driveId, parents: ['subcarpeta'], mimeType: 'application/pdf', version: '4', capabilities: { canDownload: true } };
  const requests = [];
  const allowed = await inspectSharedDriveFile({
    driveId, fileId: 'atajo', data: { driveId, mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'pdf' } },
    readMetadata: async id => { assert.equal(id, 'pdf'); return base; },
    readPermissions: async (id, token) => {
      requests.push([id, token]);
      return token
        ? { permissions: [{ type: 'user' }] }
        : { permissions: [{ type: 'group' }], nextPageToken: 'siguiente' };
    }
  });
  assert.equal(allowed.fileId, 'pdf');
  assert.deepEqual(requests, [['pdf', undefined], ['pdf', 'siguiente']]);

  const direct = (data, permissions) => inspectSharedDriveFile({
    driveId, fileId: 'pdf', data, readPermissions: async () => ({ permissions })
  });
  for (const permission of [{ type: 'anyone' }, { type: 'domain' }, { type: 'user', view: 'published' }]) {
    await assert.rejects(direct(base, [{ type: 'user' }, permission]), { status: 422 });
  }
  await assert.rejects(direct(base, []), { status: 422 });
  await assert.rejects(direct({ ...base, driveId: 'otra-unidad' }, [{ type: 'user' }]), { status: 422 });
  await assert.rejects(direct({ ...base, trashed: true }, [{ type: 'user' }]), { status: 422 });
  await assert.rejects(direct({ ...base, capabilities: { canDownload: false } }, [{ type: 'user' }]), { status: 422 });
  await assert.rejects(inspectSharedDriveFile({
    driveId, fileId: 'atajo', data: { driveId, mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'externo' } },
    readMetadata: async () => ({ ...base, driveId: 'otra-unidad' }),
    readPermissions: () => assert.fail('Fuera de la unidad autorizada')
  }), { status: 422 });
});
