import test from 'node:test';
import assert from 'node:assert/strict';
import { createLearningHandler, LearningError } from '../server/learningFollowup.mjs';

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
  const view = (who, entryId, params = {}) => handler(new Request(`${base}?${new URLSearchParams({
    studentId: 'alumno', subject: 'Guitarra', entryId, ...params
  })}`, { headers: who ? { Cookie: `los_mitos_recursos=${who}`, Range: 'bytes=0-2' } : {} }));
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
  assert.equal((await view(null, entry.id)).status, 401);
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
