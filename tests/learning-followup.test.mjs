import test from 'node:test';
import { inspectSharedDriveFile } from '../server/learningSharedDrive.mjs';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createLearningHandler, LearningError } from '../server/learningFollowup.mjs';
import { assignmentWriter, firebaseTokenVerifier } from '../server/learningFollowupGoogle.mjs';
import { migrationStore, readClassMigration, readSchoolImport, readVerifiedDriveVersions } from '../server/learningProductionMigration.mjs';
import { verifyDriveSharing } from '../server/learningDriveVerification.mjs';
import { adminStudentLearningEntries, adminStudentLearningPage } from '../src/components/adminStudentLearningData.js';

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

test('el CRM combina en el navegador las tareas personales y el Repaso de las migradas sin mostrar referencias privadas', () => {
  const date = '2026-12-09T12:00:00.000Z';
  const migrated = { id: 'hoja', classPath: before, title: 'Hoja migrada', instrument: 'Guitarra',
    createdAt: date, archivedAt: '', sealedFile: 'privado' };
  const otherClass = { ...migrated, classPath: after, title: 'Hoja de otro turno', archivedAt: date };
  const current = { ...migrated, id: 'personal', scope: 'ana~reus', title: 'Tarea personal', kind: 'task' };
  const view = adminStudentLearningEntries([migrated, otherClass], [
    { id: 'hoja', scope: 'ana~reus', kind: 'archive', archivedAt: date },
    { id: 'hoja', scope: 'luis~tarragona', kind: 'archive', archivedAt: '' },
    current,
    { ...current, id: 'retirada', title: 'Tarea retirada', withdrawnAt: date }
  ], 'default-app-id');
  assert.deepEqual(adminStudentLearningPage(view, 'guitarra', true).entries.map(entry => entry.title), ['Hoja migrada']);
  assert.deepEqual(adminStudentLearningPage(view, 'Guitarra', false).entries.map(entry => entry.title),
    ['Hoja de otro turno', 'Tarea personal']);
  assert.ok(view.every(entry => !('sealedFile' in entry) && !('classPath' in entry)));
});

test('el CRM consulta por ficha e instrumento las tareas nuevas y migradas en su estado actual', async () => {
  const createdAt = '2026-12-09T12:00:00.000Z';
  const pending = { id: 'hoja', scope: 'ana~reus', kind: 'task', subjectKey: 'Z3VpdGFycmE',
    instrument: 'Guitarra', title: 'Hoja nueva', createdAt, archivedAt: '' };
  const legacy = { id: 'escalas', classPath: before, instrument: 'Guitarra', title: 'Escalas', createdAt, archivedAt: '' };
  const archive = { id: legacy.id, scope: pending.scope, kind: 'archive', subjectKey: pending.subjectKey, archivedAt: createdAt };
  const rows = new Map([
    [personPath, { globalStatus: 'baja', email: 'familia@example.com', learningClassMigration: [legacy] }],
    [`${root}/students/hermana`, { email: 'familia@example.com' }]
  ]);
  const tasks = {
    alumno: [
      pending, archive,
      { ...pending, id: 'piano', instrument: 'Piano', subjectKey: 'cGlhbm8' },
      { ...pending, id: 'retirada', instrument: 'Batería', withdrawnAt: createdAt }
    ],
    hermana: [{ ...pending, id: 'otra-ficha', title: 'Tarea de la hermana' }]
  };
  const reads = [];
  const migration = {
    classPath: before, files: new Map([[legacy.id, { fileId: 'original-privado', resourceType: 'application/pdf' }]])
  };
  const store = migrationStore(migration, async path => {
    reads.push(path);
    return rows.get(path);
  }, {
    listStudentTasks: async id => tasks[id] || []
  });
  const handler = createLearningHandler({
    store, migrationClassPath: before,
    verifyToken: async uid => ({ uid, email: {
      admin: 'paco@escuelalosmitos.com', teacher: 'ana@example.com', pupil: 'familia@example.com'
    }[uid] })
  });
  const post = (who, action, changes) => handler(new Request('https://example.test/api/seguimiento', {
    method: 'POST', headers: who ? { Authorization: `Bearer ${who}` } : {},
    body: JSON.stringify({ action, studentId: 'alumno', subject: 'Guitarra', archived: false, ...changes })
  }));
  for (const action of ['crmSubjects', 'crmList']) {
    assert.equal((await post(null, action)).status, 401);
    assert.equal((await post('teacher', action)).status, 403);
    assert.equal((await post('pupil', action)).status, 403);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(await (await post('admin', 'crmSubjects')).json(), { subjects: ['Guitarra', 'Piano'] });
  assert.deepEqual((await (await post('admin', 'crmList')).json()).entries.map(item => item.title), ['Hoja nueva']);
  const review = await (await post('admin', 'crmList', { archived: true })).json();
  assert.equal(review.entries[0].title, 'Escalas');
  assert.equal(review.entries[0].archivedAt, createdAt);
  assert.equal(review.entries[0].fileId, undefined);
  assert.equal(review.entries[0].classPath, undefined);
  assert.equal(review.entries.length, 1);
  assert.deepEqual((await (await post('admin', 'crmList', { studentId: 'hermana' })).json()).entries.map(item => item.title),
    ['Tarea de la hermana']);
  assert.equal((await post('admin', 'crmList', { studentId: 'inexistente' })).status, 403);
  assert.equal((await post('admin', 'crmList', { subject: '' })).status, 400);
});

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
        return { mimeType: id === 'pista-privada' ? 'audio/mpeg' : 'application/pdf' };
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
  assert.equal(response.headers.get('Content-Security-Policy'), "default-src 'none'; frame-ancestors 'self'");
  assert.equal(await response.text(), 'PDF');
  assert.deepEqual(driveRequests, [{ id: 'privado', range: 'bytes=0-2' }]);
  Object.assign(rows.get(personPath), { scheduledBaja: true, scheduledBajaEffectiveDate: '2026-12-09', hasMitobox: true });
  assert.equal((await view('school-pupil', entry.id)).status, 403);
  assert.equal(driveRequests.length, 1);
});

test('el audio protegido permite reproducir desde el mismo origen y conserva la autorización', async () => {
  const { post, view, driveRequests } = fixture();
  const added = await post('ana', 'add', { classPath: before, title: 'Pista', requestId: 'pista-audio',
    driveUrl: 'https://drive.google.com/file/d/pista-privada/view' });
  assert.equal(added.status, 201);
  const { entry } = await added.json();
  assert.equal((await view(null, entry.id)).status, 401);
  assert.equal((await view('school-sister', entry.id)).status, 403);
  const response = await view('school-pupil', entry.id);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Type'), 'audio/mpeg');
  assert.equal(response.headers.get('Content-Security-Policy'),
    "default-src 'none'; frame-ancestors 'self'; media-src 'self'");
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(driveRequests, [{ id: 'pista-privada', range: 'bytes=0-2' }]);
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
  let sharingOnSecondPage = [];
  const script = readFileSync(new URL('../instalacion-seguimiento-drive/Code.gs', import.meta.url), 'utf8');
  const handler = runInNewContext(`${script}\ndoPost`, {
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => properties[key] }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ setMimeType: () => text }) },
    Utilities: { computeHmacSha256Signature: (value, key) => [...createHmac('sha256', key).update(value).digest()] },
    Drive: { Files: { get: id => id === 'recursos' ? folder : file },
      Permissions: { list: (id, opts) => id === 'recursos' ? { permissions: privateAcl }
        : opts.pageToken ? { permissions: sharingOnSecondPage }
          : { permissions: sharing, ...(sharingOnSecondPage.length && { nextPageToken: 'otra' }) } } }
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

  properties.RESOURCES_SHARED_DRIVE = 'profesorado';
  file.driveId = 'profesorado';
  sharing = [{ type: 'user' }];
  sharingOnSecondPage = [{ type: 'group' }];
  assert.deepEqual(await verifyDriveSharing(settings, 'privado', verifier, 'profesorado'), {
    fileId: 'privado', fileVersion: '2', sharedDriveId: 'profesorado', mimeType: 'image/png'
  });
  await assert.rejects(verifyDriveSharing(settings, 'privado', verifier, 'otra-unidad'), { status: 503 });
  for (const permission of [{ type: 'anyone' }, { type: 'domain' }, { type: 'user', view: 'published' }]) {
    sharingOnSecondPage = [permission];
    await assert.rejects(verifyDriveSharing(settings, 'privado', verifier, 'profesorado'), { status: 422 });
  }
  sharing = [];
  sharingOnSecondPage = [];
  await assert.rejects(verifyDriveSharing(settings, 'privado', verifier, 'profesorado'), { status: 422 });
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

test('solo se renueva un vídeo asignado en la clase piloto con sesión y matrícula vigentes', async () => {
  const rows = new Map([
    [before, { subject: 'Guitarra', studentIds: ['alumno'], students: [{ id: 'alumno' }] }],
    [`${root}/access/school-pupil`, { role: 'student', studentId: 'alumno', email: 'alumno@example.test' }],
    [personPath, { classes: ['reus'], learningClassMigration: [
      { id: 'video', classPath: before, instrument: 'Guitarra' },
      { id: 'pdf', classPath: before, instrument: 'Guitarra' },
      { id: 'otra-clase', classPath: after, instrument: 'Guitarra' }
    ] }]
  ]);
  const config = readClassMigration(JSON.stringify({ classPath: before, files: [
    { id: 'video', fileId: 'privado', mimeType: 'video/mp4' },
    { id: 'pdf', fileId: 'hoja', mimeType: 'application/pdf' },
    { id: 'otra-clase', fileId: 'ajeno', mimeType: 'video/mp4' }
  ] }));
  const options = { store: migrationStore(config, async path => rows.get(path) || null),
    date: () => '2026-12-11', verifyToken: async uid => ({ uid, email: 'alumno@example.test' }) };
  const handler = createLearningHandler({ ...options, migrationClassPath: before });
  const session = (params = {}, authenticated = true) => new Request('https://example.test/api/seguimiento', {
    method: 'POST', headers: authenticated ? { Authorization: 'Bearer school-pupil' } : {},
    body: JSON.stringify({ action: 'session', studentId: 'alumno', subject: 'Guitarra', entryId: 'video', ...params })
  });
  const renewed = await handler(session());
  assert.equal(renewed.status, 200);
  assert.match(renewed.headers.get('set-cookie'), /Max-Age=300/);
  assert.deepEqual(await renewed.json(), { ok: true });
  assert.equal((await handler(session({}, false))).status, 401);
  assert.equal((await handler(session({ entryId: 'pdf' }))).status, 403);
  assert.equal((await handler(session({ entryId: 'otra-clase' }))).status, 403);
  assert.equal((await handler(session({ classPath: after }))).status, 403);
  assert.equal((await createLearningHandler(options)(session())).status, 403);
  const legacySession = await handler(session({ entryId: undefined }));
  assert.equal(legacySession.status, 200);
  Object.assign(rows.get(personPath), { scheduledBaja: true, scheduledBajaEffectiveDate: '2026-12-11' });
  const expired = await handler(session());
  assert.equal(expired.status, 403);
  assert.equal(expired.headers.has('set-cookie'), false);
});

test('el profesor del piloto archiva y devuelve a pendientes una asignación individual sin perder cambios concurrentes', async () => {
  const toFields = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { stringValue: value }]));
  const entry = (id, classPath = before) => ({ mapValue: { fields: toFields({ id, classPath, instrument: 'Guitarra' }) } });
  const array = values => ({ arrayValue: { values } });
  const existing = entry('migrado');
  const foreign = entry('otra', after);
  const concurrent = entry('otra-asignacion');
  const firstVersion = '2026-12-11T09:00:00Z';
  const secondVersion = '2026-12-11T09:01:00Z';
  const classData = { subject: 'Guitarra', studentIds: ['alumno'], students: [{ id: 'alumno' }] };
  const doc = { updateTime: firstVersion, fields: { ...toFields({ globalStatus: 'activo' }),
    learningClassMigration: array([existing, foreign]) } };
  const clazz = { updateTime: firstVersion, fields: { ...toFields({ subject: classData.subject }),
    studentIds: array(classData.studentIds.map(id => ({ stringValue: id }))),
    students: array(classData.students.map(student => ({ mapValue: { fields: toFields(student) } }))) } };
  const read = async path => path === personPath ? doc : path === before ? clazz : null;
  const config = readClassMigration(JSON.stringify({ classPath: before,
    files: [{ id: 'migrado', fileId: 'original-privado', mimeType: 'application/pdf' }] }));
  const documents = 'projects/demo-escuela-seguridad/databases/(default)/documents';
  let commits = 0;
  const inTransaction = assignmentWriter({ documents, readDocument: read, async commit({ writes }) {
    const [update, verify] = writes;
    assert.deepEqual(update.updateMask.fieldPaths, ['learningClassMigration']);
    assert.equal(update.update.name, `${documents}/${personPath}`);
    assert.equal(verify.verify, `${documents}/${before}`);
    assert.equal(update.currentDocument.updateTime, doc.updateTime);
    if (++commits === 1) {
      doc.updateTime = secondVersion;
      doc.fields.learningClassMigration = array([existing, foreign, concurrent]);
      throw Object.assign(new Error('Cambió la ficha'), { reason: 'FAILED_PRECONDITION' });
    }
    assert.deepEqual(update.update.fields.learningClassMigration.arrayValue.values.slice(1), [foreign, concurrent]);
    doc.fields.learningClassMigration = update.update.fields.learningClassMigration;
  } });
  const readFollowup = async path => {
    if (path === before) return classData;
    if (path === `${root}/access/alumno`) return { role: 'student', studentId: 'alumno', email: 'alumno@example.test' };
    if (path !== personPath) return null;
    const records = doc.fields.learningClassMigration.arrayValue.values;
    return { classes: ['reus'], learningClassMigration: records.map(row => Object.fromEntries(
      Object.entries(row.mapValue.fields).map(([key, value]) => [key, value.stringValue]))) };
  };
  const post = (who, overrides = {}) => {
    const handler = createLearningHandler({ store: migrationStore(config, readFollowup, { inTransaction }),
      migrationClassPath: before, migrationAssignments: true, date: () => '2026-12-11',
      now: () => new Date('2026-12-11T10:00:00Z'), verifyToken: async uid => ({ uid,
        email: uid === 'paco' ? 'paco@escuelalosmitos.com' : 'alumno@example.test' }) });
    return handler(new Request('https://example.test/api/seguimiento', {
      method: 'POST', headers: { Authorization: `Bearer ${who}` }, body: JSON.stringify({
        action: 'archive', studentId: 'alumno', classPath: before, entryId: 'migrado', archived: true, ...overrides
      })
    }));
  };
  assert.equal((await post('alumno')).status, 403);
  assert.equal((await post('paco', { classPath: after })).status, 403);
  assert.equal((await post('paco', { entryId: 'otra' })).status, 404);
  const archived = await post('paco');
  assert.equal(archived.status, 200);
  const result = await archived.json();
  assert.equal(result.entry.archivedAt, '2026-12-11T10:00:00.000Z');
  assert.equal(result.entry.fileId, undefined);
  const pending = await (await post('paco', { action: 'list', archived: false })).json();
  const history = await (await post('alumno', { action: 'list', classPath: undefined, subject: classData.subject, archived: true })).json();
  assert.deepEqual(pending.entries, []);
  assert.deepEqual(history.entries.map(item => item.id), ['migrado']);
  assert.equal((await post('paco')).status, 200);
  assert.equal(commits, 2);
  assert.equal((await (await post('paco', { archived: false })).json()).entry.archivedAt, '');
  const restored = await (await post('paco', { action: 'list', archived: false })).json();
  assert.deepEqual(restored.entries.map(item => item.id), ['migrado']);
  assert.equal(doc.fields.globalStatus.stringValue, 'activo');
});

test('el segundo piloto comparte las funciones del primero y mantiene aisladas las asignaciones de cada clase', async () => {
  const classes = `${root}/users/paco_escuelalosmitos_com/recurringClasses`;
  const monday = `${classes}/1779536427657`;
  const saturday = `${classes}/1788256365909`;
  const mondayStudent = `${root}/students/lunes`;
  const saturdayStudent = `${root}/students/sabado`;
  const guitarClass = studentId => ({ subject: 'Guitarra', studentIds: [studentId], students: [{ id: studentId }] });
  const rows = new Map([
    [monday, guitarClass('lunes')],
    [saturday, guitarClass('sabado')],
    [mondayStudent, { classes: ['1779536427657'], learningClassMigration: [
      { id: 'migrado', classPath: monday, instrument: 'Guitarra' }
    ] }],
    [saturdayStudent, { classes: ['1788256365909'], learningClassMigration: [
      { id: 'migrado', classPath: saturday, instrument: 'Guitarra', source: 'preview' }
    ] }],
    [`${root}/access/sabado`, { role: 'student', studentId: 'sabado', email: 'sabado@example.test' }]
  ]);
  const read = async path => rows.get(path) || null;
  const config = readClassMigration(JSON.stringify({ classPath: monday,
    files: [{ id: 'migrado', fileId: 'copia-del-lunes', mimeType: 'application/pdf' }] }));
  const inTransaction = operation => operation(read,
    (path, entry) => rows.get(path).learningClassMigration.push(entry),
    (path, entry) => rows.set(path, entry),
    (path, index, archivedAt) => { rows.get(path).learningClassMigration[index].archivedAt = archivedAt; });
  const post = (who, params) => createLearningHandler({
    store: migrationStore(config, read, { inTransaction, sealKey: 'b'.repeat(64) }),
    migrationClassPath: monday, migrationAssignments: true,
    date: () => '2026-12-11',
    verifyToken: async uid => ({ uid, email: uid === 'paco' ? 'paco@escuelalosmitos.com' : 'sabado@example.test' })
  })(new Request('https://example.test/api/seguimiento', {
    method: 'POST', headers: { Authorization: `Bearer ${who}` }, body: JSON.stringify(params)
  }));
  const studentList = { action: 'list', studentId: 'sabado', subject: 'Guitarra' };
  const initial = await post('sabado', studentList);
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).entries, []);

  const assignment = { action: 'assignResource', classPath: saturday, requestId: 'nueva',
    title: 'Tarea del sábado', url: 'https://example.test/lectura', targetScope: 'students', targetStudentIds: ['sabado'] };
  assert.equal((await post('paco', assignment)).status, 201);
  assert.equal((await post('paco', assignment)).status, 200);
  assert.deepEqual((await (await post('sabado', studentList)).json()).entries.map(entry => entry.id), ['nueva']);
  const mondayList = await post('paco', { action: 'list', studentId: 'lunes', classPath: monday });
  assert.deepEqual((await mondayList.json()).entries.map(entry => entry.id), ['migrado']);
  const otherClassList = await post('paco', { ...studentList, classPath: monday });
  assert.deepEqual((await otherClassList.json()).entries, []);

  const archive = { action: 'archive', studentId: 'sabado', classPath: saturday, entryId: 'nueva', archived: true };
  assert.equal((await post('sabado', archive)).status, 403);
  assert.equal((await post('paco', { ...archive, classPath: monday })).status, 403);
  assert.equal((await post('paco', { ...archive, entryId: 'migrado' })).status, 404);
  assert.equal((await post('paco', archive)).status, 200);
  assert.deepEqual((await (await post('sabado', { ...studentList, archived: true })).json()).entries.map(entry => entry.id), ['nueva']);
  assert.equal((await post('paco', { ...archive, archived: false })).status, 200);
  assert.deepEqual((await (await post('sabado', studentList)).json()).entries.map(entry => entry.id), ['nueva']);
});

test('el piloto de otro profesor abre solo las copias importadas y asignadas a su clase', async () => {
  const primary = `${root}/users/paco_escuelalosmitos_com/recurringClasses/1779536427657`;
  const scope = `${root}/users/elia_escuelalosmitos_com/recurringClasses/1779877049723`;
  const mapping = (classPath, fileId) => readClassMigration(JSON.stringify({ classPath,
    files: [{ id: 'hoja', fileId, mimeType: 'application/pdf' }] }));
  const config = mapping(primary, 'copia-del-lunes');
  const legacyImport = mapping(scope, 'copia-de-elia');
  const record = { classes: ['1779877049723'], learningClassMigration: [
    { id: 'hoja', legacyId: 'hoja', classPath: scope, instrument: 'Guitarra', source: 'legacy-import' }
  ] };
  const rows = new Map([
    [scope, { subject: 'Guitarra', teacher: 'Elia', studentIds: ['alumno'], students: [{ id: 'alumno' }] }],
    [personPath, record],
    [`${root}/access/school-pupil`, { role: 'student', studentId: 'alumno', email: 'alumno@example.test' }],
    [`${root}/staffAccess/elia@example.test`, { role: 'teacher', email: 'elia@example.test', teacherNameLower: 'elia' }]
  ]);
  const handler = createLearningHandler({
    store: migrationStore(config, async path => rows.get(path) || null, { legacyImport }),
    migrationClassPath: primary,
    drive: {
      async check(fileId) {
        assert.equal(fileId, 'copia-de-elia');
        return { mimeType: 'application/pdf' };
      },
      async open() { return new Response('%PDF-1.7'); }
    },
    verifyToken: async uid => ({ uid, email: {
      'school-pupil': 'alumno@example.test', teacher: 'elia@example.test', visitor: 'otro@example.test'
    }[uid] })
  });
  const get = (token, extras = '') => handler(new Request(
    `https://example.test/api/seguimiento?studentId=alumno&subject=Guitarra&entryId=hoja${extras}`,
    { headers: { Authorization: `Bearer ${token}` } }
  ));
  const response = await get('school-pupil');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(await response.text(), '%PDF-1.7');
  assert.equal((await get('teacher', `&classPath=${scope}`)).status, 200);
  assert.equal((await get('visitor')).status, 403);
  assert.equal((await get('teacher', `&classPath=${primary}`)).status, 403);
});

test('el seguimiento en paralelo verifica la matrícula vigente y sirve la copia compartida solo en fichas con asignación', async () => {
  const active = `${root}/users/tano/recurringClasses/clase-vigente`;
  const origin = `${root}/users/elia/recurringClasses/clase-anterior`;
  const otherStudent = `${root}/students/otro`;
  const copy = { id: 'hoja-conservada', legacyId: 'original', classPath: origin,
    source: 'school-import', instrument: 'Guitarra', copyRef: 'copia-comun', hideLegacy: false };
  const profile = { classes: [], learningClassMigration: [copy] };
  const rows = new Map([
    [active, { subject: 'Guitarra', teacher: 'Tano', studentIds: ['alumno', 'otro'], students: [{ id: 'alumno' }, { id: 'otro' }] }],
    [origin, { subject: 'Guitarra', teacher: 'Elia', studentIds: [], students: [] }],
    [personPath, profile],
    [otherStudent, { classes: [] }],
    [`${root}/access/school-pupil`, { role: 'student', studentId: 'alumno', email: 'alumno@example.test' }],
    [`${root}/access/another-pupil`, { role: 'student', studentId: 'otro', email: 'otro@example.test' }],
    [`${root}/staffAccess/elia@example.test`, { role: 'teacher', email: 'elia@example.test', teacherNameLower: 'elia' }]
  ]);
  const schoolImport = readSchoolImport(JSON.stringify([{ id: 'copia-comun', fileId: 'protegida', mimeType: 'application/pdf' }]));
  const config = readClassMigration(JSON.stringify({ classPath: before,
    files: [{ id: 'primera', fileId: 'original-privado', mimeType: 'application/pdf' }] }));
  const drive = {
    async check(fileId) { assert.equal(fileId, 'protegida'); return { mimeType: 'application/pdf' }; },
    async open() { return new Response('%PDF-1.7'); }
  };
  const makeHandler = schoolFollowup => createLearningHandler({
    store: migrationStore(config, async path => rows.get(path) || null, { schoolFollowup, schoolImport }),
    migrationClassPath: before, schoolFollowup, drive, date: () => '2026-12-11',
    verifyToken: async uid => ({ uid, email: {
      'school-pupil': 'alumno@example.test', 'another-pupil': 'otro@example.test', teacher: 'elia@example.test'
    }[uid] })
  });
  const media = (who, studentId, route = active) => new Request(
    `https://example.test/api/seguimiento?studentId=${studentId}&subject=Guitarra&entryId=hoja-conservada&enrollmentPath=${route}`,
    { headers: { Authorization: `Bearer ${who}` } }
  );
  const handler = makeHandler(true);
  assert.equal((await handler(media('school-pupil', 'alumno'))).status, 200);
  assert.equal((await handler(media('another-pupil', 'alumno'))).status, 403);
  assert.equal((await handler(media('another-pupil', 'otro'))).status, 403);
  assert.equal((await handler(media('school-pupil', 'alumno', origin))).status, 403);
  assert.equal((await makeHandler(false)(media('school-pupil', 'alumno'))).status, 403);

  const deniedTeacher = await handler(new Request('https://example.test/api/seguimiento', {
    method: 'POST', headers: { Authorization: 'Bearer teacher' },
    body: JSON.stringify({ action: 'list', studentId: 'alumno', classPath: active })
  }));
  assert.equal(deniedTeacher.status, 403);
  profile.globalStatus = 'baja';
  assert.equal((await handler(media('school-pupil', 'alumno'))).status, 403);
});

test('el profesorado asigna, corrige destinatarios y retira tareas nuevas durante la convivencia con recursos por clase', async () => {
  const active = `${root}/users/elia/recurringClasses/grupo`;
  const transfer = `${root}/users/paco/recurringClasses/grupo`;
  const legacy = { id: 'hoja-anterior', classPath: active, source: 'school-import',
    instrument: 'Guitarra', copyRef: 'copia', title: 'Hoja anterior', archivedAt: '' };
  const student = { learningClassMigration: [legacy] };
  const legacyResource = { id: 'recurso-clase', url: 'https://example.test/legacy' };
  const classData = { subject: 'Guitarra', teacher: 'Elia', resources: [legacyResource],
    studentIds: ['alumno', 'otro', 'futuro'],
    students: [{ id: 'alumno' }, { id: 'otro' }, { id: 'futuro', classStartDate: '2027-01-01' }] };
  const students = {
    'school-pupil': ['alumno', 'alumno@example.test'], 'another-pupil': ['otro', 'otro@example.test']
  };
  const teachers = { teacher: 'elia@example.test', unrelated: 'paco@example.test' };
  const rows = new Map([
    [active, classData], [transfer, { ...classData, teacher: 'Paco' }],
    [personPath, student], [`${root}/students/otro`, {}], [`${root}/students/futuro`, {}],
    ...Object.entries(students).map(([uid, [studentId, email]]) => [`${root}/access/${uid}`, { role: 'student', studentId, email }]),
    ...Object.values(teachers).map(email => [`${root}/staffAccess/${email}`, {
      role: 'teacher', email, teacherNameLower: email.split('@')[0]
    }])
  ]);
  const config = readClassMigration(JSON.stringify({ classPath: before,
    files: [{ id: 'piloto', fileId: 'original-privado', mimeType: 'application/pdf' }] }));
  const schoolImport = readSchoolImport(JSON.stringify([{ id: 'copia', fileId: 'protegida', mimeType: 'application/pdf' }]));
  const read = async path => rows.get(path) || null;
  const proof = { fileId: 'archivo-nuevo', mimeType: 'application/pdf', sharedDriveId: 'profesorado', fileVersion: '2' };
  const replacementProof = { ...proof, fileId: 'archivo-corregido', fileVersion: '3' };
  const fileProofs = new Map([[proof.fileId, proof], [replacementProof.fileId, replacementProof]]);
  const opts = {
    schoolFollowup: true, schoolAssignments: true, schoolImport, sealKey: 'b'.repeat(64),
    queryTasks: async (studentId, field, value) => [...rows].filter(([path, data]) =>
      path.startsWith(`${root}/students/${studentId}/learningTasks/`) && data[field] === value)
      .map(([, data]) => data),
    inTransaction: async operation => {
      const writes = new Map();
      const response = await operation(read,
        () => assert.fail('La ficha histórica se conserva'),
        (path, data) => { assert.equal(rows.has(path), false); writes.set(path, data); },
        () => assert.fail('El estado histórico se conserva'),
        (path, data) => writes.set(path, { ...rows.get(path), ...data }));
      for (const [path, data] of writes) rows.set(path, data);
      return response;
    }
  };
  const send = (uid, values, method = 'POST') => createLearningHandler({
    store: migrationStore(config, read, opts), migrationClassPath: before, migrationAssignments: true,
    schoolFollowup: true, schoolAssignments: true, date: () => '2026-12-11',
    now: () => new Date('2026-12-11T12:00:00Z'),
    verifyToken: async name => ({ uid: name, email: teachers[name] || students[name][1] }),
    drive: {
      async verifyNew(id) {
        const checked = fileProofs.get(id);
        if (!checked) throw new LearningError(422, 'El archivo no está en la unidad autorizada.');
        return { mimeType: checked.mimeType, proof: checked };
      },
      async check(id, storedProof) {
        assert.ok(id === 'protegida' || fileProofs.has(id));
        if (fileProofs.has(id)) assert.deepEqual(storedProof, fileProofs.get(id));
        return { mimeType: 'application/pdf' };
      },
      async open(id) { return new Response(`%PDF-1.7 ${id}`); }
    }
  })(new Request(`https://example.test/api/seguimiento${method === 'GET' ? `?${new URLSearchParams(values)}` : ''}`, {
    method, headers: { Authorization: `Bearer ${uid}` }, ...(method === 'POST' && { body: JSON.stringify(values) })
  }));
  const targeted = { action: 'assignResource', classPath: active, requestId: 'hoja', title: 'Hoja nueva',
    targetScope: 'students', targetStudentIds: ['alumno'], url: 'https://drive.google.com/file/d/archivo-nuevo/view' };
  assert.equal((await send('unrelated', targeted)).status, 403);
  assert.equal((await send('school-pupil', targeted)).status, 403);
  assert.equal((await send('teacher', { ...targeted, targetStudentIds: ['futuro'] })).status, 409);
  assert.equal((await send('teacher', targeted)).status, 201);
  assert.equal((await send('teacher', targeted)).status, 200);
  assert.equal(rows.get(`${active}/personalResourceAssignments/hoja`).assignedAt, '2026-12-11T12:00:00.000Z');
  const group = await send('teacher', { ...targeted, requestId: 'tarea', title: 'Practicar', notes: 'Dos vueltas',
    url: '', targetScope: 'class', targetStudentIds: [] });
  assert.equal(group.status, 201);
  assert.equal((await group.json()).count, 2);
  assert.equal(rows.get(`${active}/personalResourceAssignments/tarea`).assignedAt, undefined);
  assert.equal([...rows.keys()].some(path => path.includes('/futuro/learningTasks/')), false);
  const list = (uid, studentId, archived = false, enrollmentPath = active) => send(uid, {
    action: 'list', studentId, subject: 'Guitarra', archived, enrollmentPath
  }).then(response => response.json());
  const personalId = 'elia~grupo~hoja';
  const classTaskId = 'elia~grupo~tarea';
  assert.deepEqual(new Set((await list('school-pupil', 'alumno')).entries.map(entry => entry.id)),
    new Set([personalId, classTaskId, legacy.id]));
  assert.deepEqual((await list('another-pupil', 'otro')).entries.map(entry => entry.id), [classTaskId]);

  const listGroup = { action: 'listGroupTasks', classPath: active };
  const archiveGroup = { action: 'archiveGroupTask', classPath: active, entryId: classTaskId, targetStudentIds: ['alumno'] };
  assert.equal((await send('school-pupil', listGroup)).status, 403);
  assert.equal((await send('unrelated', archiveGroup)).status, 403);
  assert.equal((await send('teacher', { ...archiveGroup, classPath: transfer })).status, 403);
  assert.equal((await send('teacher', { ...archiveGroup, entryId: personalId, targetStudentIds: ['alumno', 'otro'] })).status, 404);
  assert.equal((await list('school-pupil', 'alumno', true)).entries.length, 0);
  assert.equal((await send('teacher', { ...archiveGroup, targetStudentIds: ['alumno', 'futuro'] })).status, 403);
  const managed = () => send('teacher', listGroup).then(response => response.json());
  const initial = await managed();
  assert.deepEqual(initial.eligibleStudentIds, ['alumno', 'otro']);
  const newTasks = initial.tasks.filter(task => task.edit);
  assert.deepEqual(newTasks.map(task => [task.id, task.title, task.students]), [
    [classTaskId, 'Practicar', [{ id: 'alumno', archived: false }, { id: 'otro', archived: false }]],
    [personalId, 'Hoja nueva', [{ id: 'alumno', archived: false, hasProtectedResource: true }]]
  ]);
  assert.doesNotMatch(JSON.stringify(initial), /archivo-nuevo|fileId|driveProof/);
  const teacherMedia = { classPath: active, studentId: 'alumno', entryId: personalId };
  assert.equal(await (await send('teacher', teacherMedia, 'GET')).text(), '%PDF-1.7 archivo-nuevo');
  assert.equal((await send('unrelated', teacherMedia, 'GET')).status, 403);
  assert.equal((await send('teacher', { ...teacherMedia, studentId: 'otro' }, 'GET')).status, 403);
  assert.equal(newTasks[0].edit.notes, 'Dos vueltas');
  assert.match(newTasks[1].edit.version, /^[a-f0-9]{64}$/);
  const individualImport = initial.tasks.find(task => task.id === legacy.id);
  assert.equal(individualImport?.title, 'Hoja anterior');
  assert.deepEqual(individualImport.students, [{ id: 'alumno', archived: false, hasProtectedResource: true }]);
  assert.equal(await (await send('teacher', { ...teacherMedia, entryId: legacy.id }, 'GET')).text(), '%PDF-1.7 protegida');
  assert.equal(individualImport.edit, undefined);
  assert.deepEqual(await (await send('teacher', archiveGroup)).json(), { count: 1 });
  assert.deepEqual(await (await send('teacher', archiveGroup)).json(), { count: 1 });
  assert.deepEqual((await list('school-pupil', 'alumno', true)).entries.map(entry => entry.id), [classTaskId]);
  assert.deepEqual((await list('another-pupil', 'otro')).entries.map(entry => entry.id), [classTaskId]);
  assert.deepEqual((await managed()).tasks.find(task => task.id === classTaskId).students,
    [{ id: 'alumno', archived: true }, { id: 'otro', archived: false }]);
  const separateTask = { action: 'archive', studentId: 'alumno', entryId: classTaskId, classPath: active, archived: false };
  assert.equal((await send('teacher', separateTask)).status, 200);

  rows.get(`${root}/students/otro`).learningClassMigration = [{ ...legacy }];
  const tasksAfterImport = (await (await send('teacher', listGroup)).json()).tasks;
  assert.ok(tasksAfterImport.some(task => task.id === legacy.id && task.students.length === 2));
  assert.equal(tasksAfterImport.find(task => task.id === legacy.id).edit, undefined);
  assert.equal((await send('teacher', { ...archiveGroup, entryId: legacy.id, targetStudentIds: ['otro'] })).status, 200);
  assert.deepEqual((await list('another-pupil', 'otro', true)).entries.map(entry => entry.id), [legacy.id]);
  assert.deepEqual((await list('school-pupil', 'alumno', true)).entries, []);

  const archive = { action: 'archive', studentId: 'alumno', entryId: personalId, classPath: active, archived: true };
  assert.equal((await send('school-pupil', archive)).status, 403);
  assert.equal((await send('unrelated', archive)).status, 403);
  assert.equal((await send('teacher', archive)).status, 200);
  assert.equal((await send('teacher', { ...archive, entryId: legacy.id })).status, 200);
  assert.deepEqual(new Set((await list('school-pupil', 'alumno', true)).entries.map(entry => entry.id)),
    new Set([personalId, legacy.id]));
  assert.equal((await send('teacher', { ...archive, archived: false })).status, 200);
  assert.equal((await send('teacher', { ...archive, entryId: legacy.id, archived: false })).status, 200);
  assert.equal((await list('school-pupil', 'alumno', true)).entries.length, 0);
  assert.deepEqual(classData.resources, [legacyResource]);
  assert.equal(legacy.archivedAt, '');
  const media = { studentId: 'alumno', subject: 'Guitarra', entryId: personalId, enrollmentPath: transfer };
  assert.equal((await send('school-pupil', { ...media, entryId: proof.fileId }, 'GET')).status, 403);
  assert.equal((await send('school-pupil', media, 'GET')).status, 200);
  assert.equal((await send('another-pupil', { ...media, studentId: 'otro' }, 'GET')).status, 403);

  assert.equal((await send('teacher', archive)).status, 200);
  assert.equal((await send('school-pupil', media, 'GET')).status, 200);
  const getVersion = async () => (await managed()).tasks.find(task => task.id === personalId)?.edit.version;
  const edit = { action: 'editAssignment', classPath: active, entryId: personalId, version: await getVersion(),
    title: 'Hoja corregida', notes: 'Se trabaja despacio', targetStudentIds: ['alumno', 'otro'],
    url: 'https://drive.google.com/file/d/archivo-corregido/view' };
  assert.equal((await send('school-pupil', edit)).status, 403);
  assert.equal((await send('unrelated', edit)).status, 403);
  assert.equal((await send('teacher', { ...edit, entryId: legacy.id })).status, 400);
  assert.equal((await send('teacher', { ...edit, targetStudentIds: ['alumno', 'futuro'] })).status, 403);
  assert.equal((await send('teacher', { ...edit, url: 'https://drive.google.com/file/d/publico/view' })).status, 422);
  assert.equal((await send('teacher', edit)).status, 200);
  assert.equal((await send('teacher', edit)).status, 409);

  const archived = (await list('school-pupil', 'alumno', true)).entries.find(entry => entry.id === personalId);
  const added = (await list('another-pupil', 'otro')).entries.find(entry => entry.id === personalId);
  assert.equal(archived.title, 'Hoja corregida');
  assert.equal(archived.notes, 'Se trabaja despacio');
  assert.ok(archived.archivedAt);
  assert.equal(added.title, archived.title);
  assert.equal(added.archivedAt, '');
  assert.equal('driveProof' in added, false);
  assert.equal((await (await send('school-pupil', media, 'GET')).text()), '%PDF-1.7 archivo-corregido');
  const otherMedia = { ...media, studentId: 'otro', enrollmentPath: active };
  assert.equal((await (await send('another-pupil', otherMedia, 'GET')).text()), '%PDF-1.7 archivo-corregido');

  const moved = await send('teacher', { ...edit, version: await getVersion(), targetStudentIds: ['otro'], url: '' });
  assert.deepEqual(await moved.json(), { count: 1 });
  assert.equal((await list('school-pupil', 'alumno', true)).entries.some(entry => entry.id === personalId), false);
  assert.equal((await send('school-pupil', media, 'GET')).status, 403);
  assert.equal((await send('teacher', archive)).status, 404);
  assert.equal((await (await send('another-pupil', otherMedia, 'GET')).text()), '%PDF-1.7 archivo-corregido');
  const withdrawal = { action: 'withdrawAssignment', classPath: active, entryId: personalId, version: await getVersion() };
  assert.equal((await send('unrelated', withdrawal)).status, 403);
  assert.deepEqual(await (await send('teacher', withdrawal)).json(), { count: 1 });
  assert.equal((await send('teacher', withdrawal)).status, 409);
  assert.equal((await list('another-pupil', 'otro')).entries.some(entry => entry.id === personalId), false);
  assert.equal((await send('another-pupil', otherMedia, 'GET')).status, 403);
  assert.equal((await managed()).tasks.some(task => task.id === personalId), false);
  assert.deepEqual(classData.resources, [legacyResource]);
  assert.deepEqual(student.learningClassMigration, [legacy]);

  classData.studentIds = classData.studentIds.filter(id => id !== 'alumno');
  classData.students = classData.students.filter(seat => seat.id !== 'alumno');
  const stayingTask = (await managed()).tasks.find(task => task.id === classTaskId);
  assert.deepEqual(stayingTask.students, [{ id: 'otro', archived: false }]);
  const withdrawFromCurrentClass = { ...withdrawal, entryId: classTaskId, version: stayingTask.edit.version };
  assert.deepEqual(await (await send('teacher', withdrawFromCurrentClass)).json(), { count: 1 });
  assert.equal((await list('another-pupil', 'otro')).entries.some(entry => entry.id === classTaskId), false);
  assert.ok((await list('school-pupil', 'alumno', false, transfer)).entries.some(entry => entry.id === classTaskId));

  const externalUrl = 'https://example.test/ejercicio';
  assert.equal((await send('teacher', { ...targeted, requestId: 'enlace', url: externalUrl, targetStudentIds: ['otro'] })).status, 201);
  const external = (await managed()).tasks.find(task => task.id === 'elia~grupo~enlace');
  assert.deepEqual(external.students, [{ id: 'otro', archived: false, externalUrl }]);

  student.globalStatus = 'baja';
  assert.equal((await send('school-pupil', { ...media, entryId: legacy.id }, 'GET')).status, 403);
});
test('Profesorado comprueba el identificador de la unidad del archivo real', async () => {
  const driveId = 'profesorado';
  const base = { driveId, parents: ['subcarpeta'], mimeType: 'application/pdf', version: '4', capabilities: { canDownload: true } };
  const allowed = await inspectSharedDriveFile({
    driveId, fileId: 'atajo', data: { driveId, mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'pdf' } },
    readMetadata: async id => { assert.equal(id, 'pdf'); return base; }
  });
  assert.equal(allowed.fileId, 'pdf');
  const direct = data => inspectSharedDriveFile({ driveId, fileId: 'pdf', data });
  await assert.rejects(direct({ ...base, driveId: 'otra-unidad' }), { status: 422 });
  await assert.rejects(direct({ ...base, trashed: true }), { status: 422 });
  await assert.rejects(direct({ ...base, capabilities: { canDownload: false } }), { status: 422 });
  await assert.rejects(inspectSharedDriveFile({
    driveId, fileId: 'atajo', data: { driveId, mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'externo' } },
    readMetadata: async () => ({ ...base, driveId: 'otra-unidad' })
  }), { status: 422 });
});
