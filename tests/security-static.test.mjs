import { access, readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const read = path => readFile(path, 'utf8');

test('conserva los recursos visuales originales', async () => {
  await Promise.all([
    access('src/App.css'),
    access('src/assets/hero.png'),
    access('src/assets/react.svg'),
    access('src/assets/vite.svg'),
    access('public/favicon.svg'),
    access('public/icons.svg'),
    access('public/logo.png')
  ]);
});

test('el rol de profesor exige lista privada y no solo el dominio', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /staffAccess/);
  assert.match(app, /staffData\.role === 'teacher'/);
  assert.match(app, /setAccessRole\(isAuthorizedTeacher \? 'teacher' : 'denied'\)/);
});

test('el cierre de sesión restablece el estado y vuelve al acceso', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const handleLogout = async/);
  assert.match(app, /setAccessRole\(null\)/);
  assert.match(app, /await signOut\(auth\)/);
  assert.match(app, /setUser\(null\)/);
});

test('el alumno usa proyecciones privadas en lugar de colecciones globales sensibles', async () => {
  const student = await read('src/components/StudentPortal.jsx');
  assert.match(student, /roleData', 'studentSettings/);
  assert.match(student, /roleData', 'studentClassCatalog/);
  assert.doesNotMatch(student, /collectionGroup\(db, 'recurringClasses'\)/);
  assert.doesNotMatch(student, /onSnapshot\(\s*collection\(db, 'artifacts', appId, 'temporaryClassChanges'\)/);
  assert.match(student, /where\('studentEmail', '==', studentEmail\)/);
  assert.match(student, /doc\(db, classPath\)/);
});

test('administración mantiene sincronizadas las clases privadas de cada alumno', async () => {
  const admin = await read('src/components/AdminPortal.jsx');
  assert.match(admin, /classIdsByStudentId/);
  assert.match(admin, /classSubjectsByStudentId/);
  assert.match(admin, /expectedClassIds/);
  assert.match(admin, /expectedInstruments/);
  assert.match(admin, /classes: expectedClassIds/);
  assert.match(admin, /instruments: expectedInstruments/);
  assert.match(admin, /getClassStudentIds\(classData\.students \|\| \[\]\)/);
});

test('las recuperaciones quedan vinculadas al ticket y a su instrumento', async () => {
  const [student, admin, teacher, recoveryAttendance] = await Promise.all([
    read('src/components/StudentPortal.jsx'),
    read('src/components/AdminPortal.jsx'),
    read('src/components/TeacherPortal.jsx'),
    read('src/components/recoveryAttendance.js')
  ]);

  assert.doesNotMatch(student, /profile\.instruments\s*&&\s*profile\.instruments\[0\]/);
  assert.match(student, /ticketId: isTicketRedemption \? selectedRecoveryTicket\.id/);
  assert.match(student, /ticketRefPath: isTicketRedemption \? selectedRecoveryTicket\.refPath/);
  assert.match(student, /requestedSubject: isTicketRedemption \? resolvedRecoverySubject/);
  assert.match(student, /ticketMatchesSubject\(selectedRecoveryTicket, selectedNewClass\.subject\)/);

  assert.match(admin, /matchedRecoveryTicket/);
  assert.match(admin, /ticketMatchesSubject\(matchedRecoveryTicket, targetClass\.subject\)/);
  assert.match(admin, /recoveryTicketRefPath/);
  assert.match(admin, /subjectScope: 'specific'/);

  assert.match(teacher, /recoveryTicketRefPath/);
  assert.match(teacher, /await readRecoveryAttendance\(/);
  assert.match(recoveryAttendance, /ticketMatchesSubject\(ticket, session\.subject\)/);
  assert.match(teacher, /usedInSubject: currentSession\.subject/);
});

test('el portal del alumno no reinicia sus listeners por identidad del array de clases', async () => {
  const student = await read('src/components/StudentPortal.jsx');
  assert.match(student, /const profileClassIdsSignature =/);
  assert.match(student, /\[profile\?\.id, profileClassIdsSignature,/);
  assert.doesNotMatch(student, /\[profile\?\.id, profile\?\.classes,/);
  assert.match(student, /setClassesLoadError\('No se ha podido cargar el catálogo privado necesario/);
});

test('una baja programada antigua no invalida una reincorporación ya reactivada', async () => {
  const [app, student, admin] = await Promise.all([
    read('src/App.jsx'),
    read('src/components/StudentPortal.jsx'),
    read('src/components/AdminPortal.jsx')
  ]);
  assert.match(app, /chooseStudentDocument/);
  assert.match(app, /accessData\.studentId/);
  assert.match(student, /studentInfo\.scheduledBaja === true \? studentInfo\.scheduledBajaClassEndDate : ''/);
  assert.match(admin, /scheduledBajaClassEndDate: deleteField\(\)/);
  assert.match(admin, /maintenanceReconciliationRef/);
});

test('impago y baja inmediata aplican el flujo administrativo completo', async () => {
  const admin = await read('src/components/AdminPortal.jsx');
  assert.match(admin, /Pago pendiente y acceso temporalmente bloqueado/);
  assert.match(admin, /executeImmediateFinalBajaFromCrm/);
  assert.match(admin, /baja_inmediata_consolidada/);
  assert.match(admin, /cancelStudentWorkshopRegistrationsForFinalBaja/);
  assert.match(admin, /where\('studentEmail', '==', studentEmail\)/);
});

test('los talleres cancelados desaparecen y el alumno puede revocar su inscripción', async () => {
  const [admin, student] = await Promise.all([
    read('src/components/AdminPortal.jsx'),
    read('src/components/StudentPortal.jsx')
  ]);
  assert.match(admin, /cancellationMode: 'allowed_until_start'/);
  assert.match(admin, /cancellationReason: 'Taller cancelado por Administración'/);
  assert.match(admin, /workshop\.status !== 'cancelled'/);
  assert.match(student, /if \(workshop\.status === 'cancelled'\) return false/);
  assert.match(student, /canStudentCancelWorkshop/);
  assert.match(student, /cancelledBy: 'student'/);
  assert.match(student, /billingPending: false/);
});

test('las nuevas reformas mantienen cada aviso en su sección y evitan lecturas o mensajes innecesarios', async () => {
  const [admin, student, teacher, publicForm] = await Promise.all([
    read('src/components/AdminPortal.jsx'),
    read('src/components/StudentPortal.jsx'),
    read('src/components/TeacherPortal.jsx'),
    read('FORMULARIO_PUBLICO_WORDPRESS.html')
  ]);

  assert.match(admin, /unreadAnnouncementResponses/);
  assert.match(admin, /unreadMitoboxReservations/);
  assert.match(admin, /const totalInboxNotifications = totalPendingInbox/);
  assert.match(admin, /\.filter\(c => c\.isClassOperative \|\| biMovementsByClass\.get\(biClassKey\(c\)\)\?\.length\)/);
  assert.match(admin, /ajuste_cuota_apertura_grupo/);
  assert.match(admin, /privateOpeningSelected/);

  assert.match(student, /window\.scrollTo\(\{ top: 0, left: 0, behavior: 'auto' \}\)/);
  assert.match(student, /type: 'otras_gestiones'/);
  assert.match(student, /Anulación solicitada\. Administración debe confirmarla/);
  assert.match(student, /Retirar mi solicitud/);
  assert.match(student, /adminSeenAt: ''/);

  const absenceAlertBlock = teacher.slice(
    teacher.indexOf('const createRepeatedAbsenceAlerts'),
    teacher.indexOf('const executeSaveRecord')
  );
  assert.match(absenceAlertBlock, /streakRecords\.length < 12/);
  assert.doesNotMatch(absenceAlertBlock, /teacherNotifications/);
  assert.match(teacher, /Final anunciado ·/);

  assert.match(publicForm, /Inicio previsto/);
  assert.match(publicForm, /data-opening-mode="private"/);
  assert.match(publicForm, /privateOpeningUrl/);
  assert.match(publicForm, /120(?:&nbsp;|\s|\u00a0)€\/mes/);
});

test('la plantilla docente conserva nombre normalizado y correo corporativo explícito', async () => {
  const admin = await read('src/components/AdminPortal.jsx');
  assert.match(admin, /teacherEmails: \{\}/);
  assert.match(admin, /addConfiguredTeacher/);
  assert.match(admin, /adminTeacherEmailInput/);
  assert.match(admin, /settings\.teacherEmails/);
  assert.match(admin, /teacherAccessPublication/);
  assert.match(admin, /\(settings\.teachersList \|\| \[\]\)\.forEach\(t => ensureTeacher\(t\)\)/);
});

test('Firestore indexa la consulta privada de tickets del alumno', async () => {
  const indexConfig = JSON.parse(await read('firestore.indexes.json'));
  const ticketEmailOverride = indexConfig.fieldOverrides.find(field => (
    field.collectionGroup === 'tickets' && field.fieldPath === 'studentEmail'
  ));

  assert.ok(ticketEmailOverride);
  assert.ok(ticketEmailOverride.indexes.some(index => (
    index.order === 'ASCENDING' && index.queryScope === 'COLLECTION_GROUP'
  )));
});

test('Firestore indexa la consulta segura de tickets del profesor por correo autenticado', async () => {
  const teacher = await read('src/components/TeacherPortal.jsx');
  const indexConfig = JSON.parse(await read('firestore.indexes.json'));
  const teacherEmailFields = ['teacherEmails', 'recoveryTeacherEmails'];

  teacherEmailFields.forEach(fieldPath => {
    assert.match(teacher, new RegExp(`where\\('${fieldPath}', 'array-contains', teacherEmail\\)`));
    const override = indexConfig.fieldOverrides.find(field => (
      field.collectionGroup === 'tickets' && field.fieldPath === fieldPath
    ));
    assert.ok(override);
    assert.ok(override.indexes.some(index => (
      index.arrayConfig === 'CONTAINS' && index.queryScope === 'COLLECTION_GROUP'
    )));
  });
});

test('los profesores comparten lectura operativa sin adquirir permisos administrativos', async () => {
  const [rules, admin, teacher, student] = await Promise.all([
    read('firestore.rules'),
    read('src/components/AdminPortal.jsx'),
    read('src/components/TeacherPortal.jsx'),
    read('src/components/StudentPortal.jsx')
  ]);

  assert.match(rules, /authorizedTeacherEmails/);
  assert.match(rules, /recoveryTeacherEmails/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/gestiones\/\{gestionId\}[\s\S]*allow read: if isAdmin\(\) \|\| isTeacher\(appId\) \|\| studentOwnsResource\(appId\);/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/temporaryRelocations\/\{relocationId\}[\s\S]*allow read: if isAdmin\(\) \|\| isTeacher\(appId\) \|\| studentOwnsResource\(appId\);/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/temporaryClassChanges\/\{changeId\}[\s\S]*allow read: if isAdmin\(\) \|\| isTeacher\(appId\);/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/payrollAdjustments\/\{adjustmentId\}[\s\S]*resource\.data\.teacher\.lower\(\) == get\(staffAccessPath\(appId\)\)\.data\.teacherNameLower/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/roleData\/\{document=\*\*\}[\s\S]*allow read, write: if isAdmin\(\);/);
  assert.match(rules, /resource\.data\.originalTeacherUid != request\.auth\.uid/);
  assert.match(admin, /teacherSecurityAuthorization/);
  assert.match(admin, /teacherEmails/);
  assert.match(admin, /teacherSecurityAuthorizationVersion: 2/);
  assert.match(teacher, /where\('authorizedTeacherEmails', 'array-contains', teacherEmail\)/);
  assert.match(teacher, /where\('teacherEmails', 'array-contains', teacherEmail\)/);
  assert.match(await read('src/components/recoveryCapacityStore.js'), /recoveryTeacherEmails:\s*sdk.arrayUnion/);
});

test('Firestore indexa la localización de clases por alumno', async () => {
  const indexConfig = JSON.parse(await read('firestore.indexes.json'));
  const classStudentIdsOverride = indexConfig.fieldOverrides.find(field => (
    field.collectionGroup === 'recurringClasses' && field.fieldPath === 'studentIds'
  ));

  assert.ok(classStudentIdsOverride);
  assert.ok(classStudentIdsOverride.indexes.some(index => (
    index.arrayConfig === 'CONTAINS' && index.queryScope === 'COLLECTION_GROUP'
  )));
});

test('solo classAvailability declara lectura pública', async () => {
  const rules = await read('firestore.rules');
  const publicReads = rules.match(/allow read: if true;/g) || [];
  assert.equal(publicReads.length, 1);
  assert.match(rules, /match \/publicData\/classAvailability/);
  assert.match(rules, /match \/publicData\/\{document=\*\*\}[\s\S]*allow read, write: if false;/);
});

test('Firebase solo despliega Firestore; Vercel aloja la aplicación', async () => {
  const config = JSON.parse(await read('firebase.json'));
  assert.ok(config.firestore);
  assert.equal('hosting' in config, false);
  assert.equal('functions' in config, false);
});

test('la prueba real usa solo el emulador y un proyecto ficticio', async () => {
  await Promise.all([
    access('tests/firestore-rules.test.mjs'),
    access('PRUEBA_SEGURIDAD_WINDOWS.md')
  ]);
  const packageConfig = JSON.parse(await read('package.json'));
  assert.match(packageConfig.scripts['test:rules'], /--only firestore/);
  assert.match(packageConfig.scripts['test:rules'], /--project demo-escuela-seguridad/);
  assert.doesNotMatch(packageConfig.scripts['test:rules'], /deploy/);
});

test('los servicios extra permiten un portal sin plaza y el alta directa desde CRM', async () => {
  const [app, admin, student, rules] = await Promise.all([
    read('src/App.jsx'),
    read('src/components/AdminPortal.jsx'),
    read('src/components/StudentPortal.jsx'),
    read('firestore.rules')
  ]);
  assert.match(app, /hasStudentPortalEntitlement/);
  assert.match(app, /studentData\.hasMitobox === true \|\| studentData\.hasMitoverso === true \|\| studentData\.hasGymusik === true/);
  assert.match(admin, /createServiceOnlyStudent/);
  assert.match(admin, /Alta solo servicios/);
  assert.match(student, /isServiceOnlyStudent/);
  assert.match(student, /Solicitar una plaza de clases/);
  assert.match(student, /Dar de baja mis servicios/);
  assert.match(rules, /studentHasPortalEntitlement/);
});

test('Gymusik separa administración, alumno y profesor con reservas transaccionales', async () => {
  const [admin, student, teacher, services, gymusikStudent, gymusikTeacher, rules] = await Promise.all([
    read('src/components/AdminPortal.jsx'),
    read('src/components/StudentPortal.jsx'),
    read('src/components/TeacherPortal.jsx'),
    read('src/components/ServicesAdmin.jsx'),
    read('src/components/GymusikStudent.jsx'),
    read('src/components/GymusikTeacher.jsx'),
    read('firestore.rules')
  ]);
  assert.match(admin, /label: 'Servicios'/);
  assert.match(admin, /ServicesAdmin/);
  assert.match(student, /GymusikStudent/);
  assert.match(teacher, /GymusikTeacher/);
  assert.match(services, /gymusikSessions/);
  assert.match(services, /formationCount/);
  assert.match(gymusikStudent, /reserveGymusik/);
  assert.match(await read('src/components/gymusikCreditStore.js'), /runTransaction\(db/);
  assert.match(await read('src/components/gymusikCreditStore.js'), /buildGymusikReservationId/);
  assert.match(gymusikTeacher, /Sesión Gymusik/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/gymusikMembers\/\{studentId\}/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/gymusikSessions\/\{sessionId\}/);
  assert.match(rules, /match \/artifacts\/\{appId\}\/gymusikReservations\/\{reservationId\}/);
});

test('Mitobox usa reservas dedicadas, aforo transaccional y radar diferido', async () => {
  const [admin, student, rules] = await Promise.all([
    read('src/components/AdminPortal.jsx'),
    read('src/components/StudentPortal.jsx'),
    read('firestore.rules')
  ]);
  assert.match(student, /runTransaction\(db/);
  assert.match(student, /mitoboxReservations/);
  assert.match(student, /mitoboxSlots/);
  assert.match(student, /reservedCount >= capacity/);
  assert.match(admin, /activeTab !== 'mitobox'/);
  assert.match(admin, /Reservas confirmadas/);
  assert.match(admin, /cancelMitoboxReservationFromAdmin/);
  assert.match(rules, /reservationMatchesSlot/);
  assert.match(rules, /request\.resource\.data\.reservedCount <= request\.resource\.data\.capacity/);
});

test('la bandeja pagina el histórico real y abre el detalle bajo demanda visual', async () => {
  const admin = await read('src/components/AdminPortal.jsx');
  const indexConfig = JSON.parse(await read('firestore.indexes.json'));
  assert.match(admin, /limit\(HISTORIAL_TRAMITES_BLOCK_SIZE\)/);
  assert.match(admin, /startAfter\(resolvedGestionesCursorRef\.current\)/);
  assert.match(admin, /loadMoreResolvedGestiones/);
  assert.match(admin, /Abrir detalles/);
  assert.match(admin, /showGestionDetails\(g\)/);
  assert.match(admin, /const showGestionDetails = async gestion/);
  assert.match(admin, /setGestionDetailsModal\(gestion\)/);
  assert.doesNotMatch(admin, /onSnapshot\(collection\(db, 'artifacts', appId, 'gestiones'\)/);
  assert.ok(indexConfig.indexes.some(index => (
    index.collectionGroup === 'gestiones'
    && index.fields.some(field => field.fieldPath === 'status')
    && index.fields.some(field => field.fieldPath === 'date')
  )));
});


test('el detalle abre datos públicos y carga notas privadas solo bajo demanda', async () => {
  const admin = await read('src/components/AdminPortal.jsx');
  const start = admin.indexOf('  const showGestionDetails = async gestion => {');
  const end = admin.indexOf('  const isExtraServiceGestion', start);
  assert.ok(start >= 0 && end > start);
  let opened;
  let reads = 0;
  let fail = false;
  const ctx = {
    db: {}, appId: 'test', console: { error() {} },
    doc: (...parts) => parts,
    getDoc: async () => { reads++; if (fail) throw new Error('offline'); return { exists: () => true, data: () => ({ details: 'Nota interna' }) }; },
    setGestionDetailsModal: data => { opened = data; }
  };
  const show = vm.runInNewContext(admin.slice(start, end) + '\nshowGestionDetails;', ctx);
  await show(null);
  assert.equal(reads, 0);
  const ordinary = { id: 'public', details: 'Solicitud' };
  await show(ordinary);
  assert.equal(opened, ordinary);
  assert.equal(reads, 0);
  await show({ id: 'private', hasPrivateDetails: true });
  assert.equal(reads, 1);
  assert.equal(opened.details, 'Nota interna');
  fail = true;
  await show({ id: 'private', hasPrivateDetails: true });
  assert.equal(opened.privateDetailsLoadError, true);
  assert.equal(opened.details, '');
});
