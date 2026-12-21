import { getSchoolDate, schoolDateTimeMillis } from '../src/components/vacationChallengeUtils.js';
import { gymusikCreditRef } from '../src/components/gymusikCreditStore.js';
import { startMusicAttempt, saveMusicAttempt } from '../src/components/musicChallengeStore.js';
import { createMitoboxContractDraft, createMitoboxAcceptance } from '../src/components/mitoboxContractUtils.js';
import { MUSIC_GAMES } from '../src/components/musicChallengeCatalog.js';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileAttendedAbsence } from '../src/components/absenceAttendanceReconciliation.js';
import { buildPublicClassSelectionId } from '../src/components/classExpansionUtils.js';
import { publishWebAvailability, saveCenterAvailability, saveClassWebSettings } from '../src/components/publicAvailabilityStore.js';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  orderBy,
  limit,
  query,
  runTransaction,
  setDoc,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { createMockUserToken } from '@firebase/util';
import { createLearningHandler } from '../server/learningFollowup.mjs';
import { assignmentWriter, listStudentLearningTasks } from '../server/learningFollowupGoogle.mjs';
import { migrationStore } from '../server/learningProductionMigration.mjs';
import { adminStudentLearningPage, loadAdminStudentLearning } from '../src/components/adminStudentLearningData.js';

const PROJECT_ID = 'demo-escuela-seguridad';
const APP_ID = 'default-app-id';
const ROOT = `artifacts/${APP_ID}`;

const ADMIN = {
  uid: 'admin-uid',
  email: 'paco@escuelalosmitos.com'
};
const TEACHER = {
  uid: 'teacher-uid',
  email: 'norman@escuelalosmitos.com'
};
const OTHER_TEACHER = {
  uid: 'other-teacher-uid',
  email: 'dago@escuelalosmitos.com'
};
const STUDENT = {
  uid: 'student-uid',
  id: 'student-1',
  email: 'student1@example.com'
};
const OTHER_STUDENT = {
  uid: 'student-2-uid',
  id: 'student-2',
  email: 'student2@example.com'
};
const MITOBOX_STUDENT = {
  uid: 'mitobox-student-uid',
  id: 'mitobox-student',
  email: 'mitobox@example.com'
};
const NO_SERVICE_STUDENT = {
  uid: 'no-service-student-uid',
  id: 'no-service-student',
  email: 'noservice@example.com'
};
const GYMUSIK_STUDENT = {
  uid: 'gymusik-student-uid',
  id: 'gymusik-student',
  email: 'gymusik@example.com'
};

function authenticated(testEnv, identity) {
  return testEnv.authenticatedContext(identity.uid, {
    email: identity.email,
    email_verified: true
  }).firestore();
}

async function seed(testEnv) {
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const documents = [
      ['publicData/classAvailability', { locations: ['Tarragona'] }],
      ['publicData/privateConfiguration', { secret: true }],

      [`${ROOT}/staffAccess/${TEACHER.email}`, {
        role: 'teacher',
        email: TEACHER.email,
        teacherNameLower: 'norman',
        teacherKey: 'norman',
        classOwnerIds: [TEACHER.uid]
      }],
      [`${ROOT}/staffAccess/${OTHER_TEACHER.email}`, {
        role: 'teacher',
        email: OTHER_TEACHER.email,
        teacherNameLower: 'dago',
        teacherKey: 'dago',
        classOwnerIds: [OTHER_TEACHER.uid]
      }],

      [`${ROOT}/students/${STUDENT.id}`, {
        name: 'Alumna Uno',
        email: STUDENT.email,
        claimed: true,
        authUid: STUDENT.uid,
        classes: ['class-own'],
        internalNotes: 'Dato privado'
      }],
      [`${ROOT}/students/${OTHER_STUDENT.id}`, {
        name: 'Alumno Dos',
        email: OTHER_STUDENT.email,
        claimed: true,
        authUid: OTHER_STUDENT.uid,
        classes: ['class-other'],
        internalNotes: 'Dato privado de otro alumno'
      }],
      [`${ROOT}/students/${MITOBOX_STUDENT.id}`, {
        name: 'Usuario Mitobox',
        email: MITOBOX_STUDENT.email,
        claimed: true,
        authUid: MITOBOX_STUDENT.uid,
        classes: [],
        hasMitobox: true,
        hasMitoverso: false,
        globalStatus: 'activo'
      }],
      [`${ROOT}/students/${NO_SERVICE_STUDENT.id}`, {
        name: 'Usuario sin servicio',
        email: NO_SERVICE_STUDENT.email,
        claimed: true,
        authUid: NO_SERVICE_STUDENT.uid,
        classes: [],
        hasMitobox: false,
        hasMitoverso: false,
        globalStatus: 'activo'
      }],
      [`${ROOT}/students/${GYMUSIK_STUDENT.id}`, {
        name: 'Usuario Gymusik',
        email: GYMUSIK_STUDENT.email,
        claimed: true,
        authUid: GYMUSIK_STUDENT.uid,
        classes: [],
        hasGymusik: true,
        gymusikStatus: 'active',
        globalStatus: 'activo'
      }],
      [`${ROOT}/access/${STUDENT.uid}`, {
        role: 'student',
        studentId: STUDENT.id,
        email: STUDENT.email,
        portalEnabled: true
      }],
      [`${ROOT}/access/${OTHER_STUDENT.uid}`, {
        role: 'student',
        studentId: OTHER_STUDENT.id,
        email: OTHER_STUDENT.email,
        portalEnabled: true
      }],
      [`${ROOT}/access/${MITOBOX_STUDENT.uid}`, {
        role: 'student',
        studentId: MITOBOX_STUDENT.id,
        email: MITOBOX_STUDENT.email,
        portalEnabled: true
      }],
      [`${ROOT}/access/${NO_SERVICE_STUDENT.uid}`, {
        role: 'student',
        studentId: NO_SERVICE_STUDENT.id,
        email: NO_SERVICE_STUDENT.email,
        portalEnabled: false
      }],
      [`${ROOT}/access/${GYMUSIK_STUDENT.uid}`, {
        role: 'student',
        studentId: GYMUSIK_STUDENT.id,
        email: GYMUSIK_STUDENT.email,
        portalEnabled: true
      }],

      [`${ROOT}/gymusikSettings/main`, {
        active: true,
        studentPrice: 20,
        externalPrice: 35,
        monthlyCredits: 4,
        minimumMembers: 6,
        cancellationHours: 24
      }],
      [`${ROOT}/gymusikMembers/${GYMUSIK_STUDENT.id}`, {
        studentId: GYMUSIK_STUDENT.id,
        studentName: 'Usuario Gymusik',
        studentEmail: GYMUSIK_STUDENT.email,
        instrument: 'Guitarra',
        creditLedgerVersion: 1,
        status: 'active'
      }],
      [`${ROOT}/gymusikSessions/gym-session-1`, {
        title: 'Entrenamiento',
        instrument: 'Guitarra',
        date: '2026-10-03',
        time: '12:00',
        capacity: 6,
        reservedCount: 0,
        waitlistCount: 0,
        status: 'published',
        teacherName: 'Norman',
        teacherEmail: TEACHER.email,
        lastReservationId: ''
      }],

      [`${ROOT}/settings/global`, { adminSecret: 'solo personal' }],
      [`${ROOT}/roleData/studentSettings`, { maintenanceFee: 15, mitoboxRoomCapacities: { 'tarragona__sala-1': 2 } }],
      [`${ROOT}/roleData/studentClassCatalog`, { classes: [{ id: 'class-own' }] }],
      [`${ROOT}/roleData/adminProjection`, { secret: 'solo admin' }],

      [`${ROOT}/announcements/announcement-all`, {
        title: 'Aviso general',
        audienceType: 'all',
        pollVoteCounts: {},
        pollResponseCount: 0
      }],
      [`${ROOT}/announcements/announcement-teachers`, {
        title: 'Aviso de profesores',
        audienceType: 'teachers'
      }],

      [`${ROOT}/gestiones/gestion-own`, {
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        teacherKeys: ['norman'],
        teacherEmails: [TEACHER.email],
        status: 'pendiente'
      }],
      [`${ROOT}/gestiones/gestion-other`, {
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email,
        teacherKeys: ['dago'],
        teacherEmails: [OTHER_TEACHER.email],
        status: 'pendiente'
      }],
      [`${ROOT}/temporaryRelocations/relocation-own`, { studentId: STUDENT.id, studentEmail: STUDENT.email, teacherKeys: ['norman'], teacherEmails: [TEACHER.email] }],
      [`${ROOT}/temporaryRelocations/relocation-other`, { studentId: OTHER_STUDENT.id, studentEmail: OTHER_STUDENT.email, teacherKeys: ['dago'], teacherEmails: [OTHER_TEACHER.email] }],
      [`${ROOT}/temporaryRelocations/relocation-shared`, { studentId: STUDENT.id, studentEmail: STUDENT.email, teacherKeys: ['dago', 'norman'], teacherEmails: [OTHER_TEACHER.email, TEACHER.email] }],
      [`${ROOT}/maintenancePeriods/maintenance-own`, { studentId: STUDENT.id, studentEmail: STUDENT.email }],
      [`${ROOT}/temporaryClassChanges/change-private`, { teacherName: 'Norman', teacherKeys: ['norman'], teacherEmails: [TEACHER.email] }],
      [`${ROOT}/temporaryClassChanges/change-other`, { teacherName: 'Dago', teacherKeys: ['dago'], teacherEmails: [OTHER_TEACHER.email] }],
      [`${ROOT}/temporaryClassChanges/change-shared`, { teacherName: 'Dago', teacherKeys: ['dago', 'norman'], teacherEmails: [OTHER_TEACHER.email, TEACHER.email] }],

      [`${ROOT}/substitutions/substitution-cross`, {
        status: 'open',
        originalTeacherUid: OTHER_TEACHER.uid,
        originalTeacherName: 'Dago',
        date: '2026-09-01',
        subject: 'Guitarra'
      }],
      [`${ROOT}/substitutions/substitution-forged`, {
        status: 'open',
        originalTeacherUid: OTHER_TEACHER.uid,
        originalTeacherName: 'Dago',
        date: '2026-09-02',
        subject: 'Batería'
      }],
      [`${ROOT}/substitutions/substitution-own`, {
        status: 'open',
        originalTeacherUid: TEACHER.uid,
        originalTeacherName: 'Norman',
        date: '2026-09-03',
        subject: 'Piano'
      }],

      [`${ROOT}/workshops/workshop-1`, {
        title: 'Taller',
        confirmedCount: 0,
        pendingCount: 0,
        waitlistCount: 0
      }],
      [`${ROOT}/workshopRegistrations/workshop-1_${STUDENT.id}`, {
        workshopId: 'workshop-1',
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        status: 'pending'
      }],
      [`${ROOT}/workshopRegistrations/workshop-1_${OTHER_STUDENT.id}`, {
        workshopId: 'workshop-1',
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email,
        status: 'pending'
      }],
      [`${ROOT}/pollResponses/poll-1_${STUDENT.id}`, {
        pollId: 'poll-1',
        studentId: STUDENT.id,
        studentEmail: STUDENT.email
      }],
      [`${ROOT}/pollResponses/poll-1_${OTHER_STUDENT.id}`, {
        pollId: 'poll-1',
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email
      }],
      [`${ROOT}/callResponses/call-1_${STUDENT.id}`, {
        callId: 'call-1',
        studentId: STUDENT.id,
        studentEmail: STUDENT.email
      }],
      [`${ROOT}/callResponses/call-1_${OTHER_STUDENT.id}`, {
        callId: 'call-1',
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email
      }],

      [`${ROOT}/teacherEvaluations/evaluation-own`, {
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        classId: 'class-own',
        period: '2026-08'
      }],
      [`${ROOT}/teacherEvaluations/evaluation-other`, {
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email,
        classId: 'class-other',
        period: '2026-08'
      }],

      [`${ROOT}/teacherNotifications/notification-own`, {
        teacherUid: TEACHER.uid,
        teacherEmail: TEACHER.email,
        status: 'pending'
      }],
      [`${ROOT}/teacherNotifications/notification-other`, {
        teacherUid: OTHER_TEACHER.uid,
        teacherEmail: OTHER_TEACHER.email,
        status: 'pending'
      }],
      [`${ROOT}/teacherTasks/task-own`, {
        teacherUid: TEACHER.uid,
        teacherEmail: TEACHER.email,
        status: 'pending'
      }],
      [`${ROOT}/teacherTasks/task-other`, {
        teacherUid: OTHER_TEACHER.uid,
        teacherEmail: OTHER_TEACHER.email,
        status: 'pending'
      }],
      [`${ROOT}/availability/norman`, { slots: [] }],
      [`${ROOT}/availability/dago`, { slots: [] }],
      [`${ROOT}/payrollAdjustments/payroll-own`, { teacher: 'Norman', amount: 10 }],
      [`${ROOT}/payrollAdjustments/payroll-other`, { teacher: 'Dago', amount: 20 }],

      [`${ROOT}/users/${TEACHER.uid}`, { displayName: 'Norman' }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}`, { displayName: 'Dago' }],
      [`${ROOT}/users/${TEACHER.uid}/records/record-own`, { date: '2026-08-30' }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}/records/record-other`, { date: '2026-08-30' }],
      [`${ROOT}/users/${TEACHER.uid}/dailyReports/report-own`, { date: '2026-08-30' }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}/dailyReports/report-other`, { date: '2026-08-30' }],
      [`${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`, {
        teacher: 'Norman',
        teacherName: 'Norman',
        authorizedTeacherKeys: ['norman'],
        authorizedTeacherEmails: [TEACHER.email],
        studentIds: [STUDENT.id],
        students: [{ id: STUDENT.id, name: 'Alumna Uno' }],
        exceptions: []
      }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-other`, {
        teacher: 'Dago',
        teacherName: 'Dago',
        authorizedTeacherKeys: ['dago'],
        authorizedTeacherEmails: [OTHER_TEACHER.email],
        studentIds: [OTHER_STUDENT.id],
        students: [{ id: OTHER_STUDENT.id, name: 'Alumno Dos' }],
        exceptions: []
      }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-temporary-shared`, {
        teacher: 'Dago',
        teacherName: 'Dago',
        authorizedTeacherKeys: ['dago', 'norman'],
        authorizedTeacherEmails: [OTHER_TEACHER.email, TEACHER.email],
        studentIds: [STUDENT.id],
        students: [{ id: STUDENT.id, name: 'Alumna Uno' }],
        exceptions: []
      }],
      [`${ROOT}/users/${TEACHER.uid}/tickets/ticket-own`, {
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        subject: 'Guitarra',
        teacherKeys: ['norman'],
        recoveryTeacherKeys: [],
        teacherEmails: [TEACHER.email],
        recoveryTeacherEmails: [],
        status: 'pending'
      }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-other`, {
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email,
        subject: 'Batería',
        teacherKeys: ['dago'],
        recoveryTeacherKeys: [],
        teacherEmails: [OTHER_TEACHER.email],
        recoveryTeacherEmails: [],
        status: 'pending'
      }],
      [`${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-recovery-shared`, {
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        subject: 'Guitarra',
        teacherKeys: ['dago'],
        recoveryTeacherKeys: ['norman'],
        teacherEmails: [OTHER_TEACHER.email],
        recoveryTeacherEmails: [TEACHER.email],
        isUsed: false,
        status: 'pending'
      }]
    ];

    await Promise.all(documents.map(([path, data]) => setDoc(doc(db, path), data)));
  });
}

test('las reglas aíslan visitante, alumno, profesor y administrador', async t => {
  const emulatorAddress = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(
    emulatorAddress,
    'Estas pruebas deben ejecutarse con "npm run test:rules" para arrancar el emulador.'
  );
  const separator = emulatorAddress.lastIndexOf(':');
  const host = emulatorAddress.slice(0, separator);
  const port = Number(emulatorAddress.slice(separator + 1));
  assert.ok(host && Number.isInteger(port), `Dirección de emulador no válida: ${emulatorAddress}`);

  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules: await readFile('firestore.rules', 'utf8')
    }
  });

  try {
    await testEnv.clearFirestore();
    await seed(testEnv);

    await t.test('seguimiento docente aislado por clase canónica y alumno, con guardado REST atómico', async () => {
      const teacher = authenticated(testEnv, TEACHER);
      const otherTeacher = authenticated(testEnv, OTHER_TEACHER);
      const owner = authenticated(testEnv, STUDENT);
      const otherStudent = authenticated(testEnv, OTHER_STUDENT);
      const scope = `${TEACHER.uid}~class-own`;
      const classPath = `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`;
      const studentPath = `${ROOT}/students/${STUDENT.id}`;
      const marker = `${classPath}/personalResourceAssignments/hoja`;
      const key = `${scope}~hoja`;
      const tasks = `${studentPath}/learningTasks`;
      const task = `${tasks}/${key}`;
      const archivedAt = '2026-12-11T12:00:00.000Z';
      const entry = {
        kind: 'task', scope, id: 'hoja', subjectKey: 'Z3VpdGFycmE', archivedAt: '',
        title: 'Hoja', notes: 'Practicar el lunes', type: 'pdf', instrument: 'Guitarra',
        author: 'Norman', authorUid: TEACHER.uid, createdAt: archivedAt,
        resourceType: '', externalUrl: '', sealedFile: ''
      };
      const documents = `projects/${PROJECT_ID}/databases/(default)/documents`;
      const database = `http://${emulatorAddress}/v1/${documents}`;
      const token = createMockUserToken({ sub: TEACHER.uid, email: TEACHER.email, email_verified: true }, PROJECT_ID);
      const rest = (suffix, options = {}) => fetch(`${database}${suffix}`, {
        ...options,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
      });
      const write = assignmentWriter({
        documents,
        async readDocument(path) {
          const response = await rest(`/${path}`);
          if (response.status === 404) return null;
          assert.ok(response.ok, await response.clone().text());
          return response.json();
        },
        async commit(body) {
          const response = await rest(':commit', { method: 'POST', body: JSON.stringify(body) });
          assert.ok(response.ok, await response.text());
        }
      });
      await write(async (read, _append, create) => {
        assert.ok(await read(classPath));
        assert.ok(await read(studentPath));
        assert.ok(await read(`${ROOT}/staffAccess/${TEACHER.email}`));
        assert.equal(await read(marker), null);
        create(marker, { count: '1', fingerprint: 'a'.repeat(64), assignedAt: archivedAt });
        create(task, entry);
      });
      await assertSucceeds(getDoc(doc(owner, task)));
      await assertFails(getDoc(doc(otherStudent, task)));
      await assertFails(getDoc(doc(otherTeacher, task)));
      const recentResource = db => query(collection(db, `${classPath}/personalResourceAssignments`),
        where('assignedAt', '<=', archivedAt), orderBy('assignedAt', 'desc'), limit(1));
      const latest = await assertSucceeds(getDocs(recentResource(teacher)));
      assert.equal(latest.docs[0].data().assignedAt, archivedAt);
      await assertFails(getDocs(recentResource(owner)));
      await assertFails(getDocs(recentResource(otherTeacher)));
      await assertFails(getDocs(collection(teacher, `${classPath}/personalResourceAssignments`)));
      await assertFails(getDocs(collection(teacher, tasks)));
      const byClass = db => query(collection(db, tasks), where('scope', '==', scope));
      assert.equal((await assertSucceeds(getDocs(byClass(teacher)))).size, 1);
      await assertFails(getDocs(byClass(otherTeacher)));
      await assertSucceeds(getDocs(query(collection(owner, tasks), where('subjectKey', '==', entry.subjectKey))));
      const admin = authenticated(testEnv, ADMIN);
      const byKind = db => query(collection(db, tasks), where('kind', '==', 'task'));
      assert.equal((await assertSucceeds(getDocs(byKind(admin)))).size, 1);
      assert.equal((await assertSucceeds(getDocs(query(collection(admin, tasks), where('subjectKey', '==', entry.subjectKey))))).size, 1);
      await assertFails(getDocs(byKind(otherStudent)));
      await assertFails(getDocs(byKind(teacher)));
      const adminToken = createMockUserToken({ sub: ADMIN.uid, email: ADMIN.email, email_verified: true }, PROJECT_ID);
      const adminFetch = (url, options) => {
        assert.equal(new URL(url).pathname, `/v1/${documents}/${tasks}`);
        assert.equal(options?.method ?? 'GET', 'GET');
        return fetch(url, {
          ...options, headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }
        });
      };
      const crmHandler = createLearningHandler({
        migrationClassPath: classPath,
        store: migrationStore({ classPath, files: new Map() }, async path => {
          const snapshot = await getDoc(doc(admin, path));
          return snapshot.exists() ? snapshot.data() : null;
        }, {
          queryTasks: () => { throw Object.assign(new Error('Firestore task query failed'), { code: 403 }); },
          listStudentTasks: studentId => listStudentLearningTasks(adminFetch, `${database}/${ROOT}/students/${studentId}`)
        }),
        verifyToken: async tokenString => tokenString === adminToken ? ADMIN : TEACHER
      });
      const crm = (action, archived = false, credential = adminToken) => crmHandler(new Request('https://escuela.test/api/seguimiento', {
        method: 'POST', headers: { Authorization: `Bearer ${credential}` },
        body: JSON.stringify({ action, studentId: STUDENT.id, subject: 'Guitarra', archived })
      }));
      const listed = await crm('crmSubjects');
      assert.equal(listed.status, 200);
      assert.deepEqual(await listed.json(), { subjects: ['Guitarra'] });
      assert.deepEqual((await (await crm('crmList')).json()).entries.map(item => item.id), [key]);
      assert.deepEqual((await (await crm('crmList', true)).json()).entries, []);
      assert.equal((await crm('crmSubjects', false, token)).status, 403);
      const browserLearning = await loadAdminStudentLearning(admin, APP_ID, STUDENT.id);
      assert.deepEqual(browserLearning.subjects, ['Guitarra']);
      assert.deepEqual(adminStudentLearningPage(browserLearning.entries, 'Guitarra', false).entries.map(item => item.id), [key]);
      await assert.rejects(loadAdminStudentLearning(otherStudent, APP_ID, STUDENT.id), { code: 'permission-denied' });
      await assert.rejects(loadAdminStudentLearning(testEnv.unauthenticatedContext().firestore(), APP_ID, STUDENT.id),
        { code: 'permission-denied' });
      await assertFails(updateDoc(doc(owner, task), { archivedAt }));
      await assertFails(updateDoc(doc(otherTeacher, task), { archivedAt }));
      await assertFails(updateDoc(doc(teacher, task), { title: 'Manipulado', archivedAt }));
      await assertFails(setDoc(doc(teacher, `${ROOT}/students/${OTHER_STUDENT.id}/learningTasks/${key}`), entry));
      await assertFails(updateDoc(doc(teacher, studentPath), { learningClassMigration: [] }));
      await assertSucceeds(updateDoc(doc(teacher, task), { archivedAt }));
      assert.deepEqual((await (await crm('crmList', true)).json()).entries.map(item => item.archivedAt), [archivedAt]);
      const browserReview = await loadAdminStudentLearning(admin, APP_ID, STUDENT.id);
      assert.deepEqual(adminStudentLearningPage(browserReview.entries, 'Guitarra', true).entries.map(item => item.archivedAt), [archivedAt]);
      await assertSucceeds(updateDoc(doc(teacher, task), { archivedAt: '' }));
      const legacy = `${tasks}/${scope}~anterior`;
      await assertSucceeds(setDoc(doc(teacher, legacy), {
        kind: 'archive', scope, id: 'anterior', subjectKey: entry.subjectKey, archivedAt
      }));
      await assertSucceeds(updateDoc(doc(teacher, legacy), { archivedAt: '' }));
      await assertFails(setDoc(doc(teacher, `${classPath}/personalResourceAssignments/invalido`), { count: '1', fingerprint: 'erróneo' }));

      const secondStudentPath = `${ROOT}/students/${OTHER_STUDENT.id}`;
      const secondTask = `${secondStudentPath}/learningTasks/${key}`;
      const setup = operation => testEnv.withSecurityRulesDisabled(context => operation(context.firestore()));
      let originalIds;
      await setup(async db => {
        originalIds = (await getDoc(doc(db, classPath))).data().studentIds;
        await updateDoc(doc(db, classPath), { studentIds: [...originalIds, OTHER_STUDENT.id] });
        await setDoc(doc(db, secondTask), entry);
      });
      try {
        await write(async (read, _append, _create, _setArchiveDate, update) => {
          assert.ok(await read(classPath));
          assert.ok(await read(`${ROOT}/staffAccess/${TEACHER.email}`));
          assert.ok(await read(studentPath));
          assert.ok(await read(secondStudentPath));
          assert.ok(await read(task));
          assert.ok(await read(secondTask));
          update(task, { archivedAt });
          update(secondTask, { archivedAt });
        });
        assert.equal((await getDoc(doc(owner, task))).data().archivedAt, archivedAt);
        assert.equal((await getDoc(doc(otherStudent, secondTask))).data().archivedAt, archivedAt);
      } finally {
        await setup(async db => {
          await updateDoc(doc(db, classPath), { studentIds: originalIds });
          await deleteDoc(doc(db, secondTask));
          await updateDoc(doc(db, task), { archivedAt: '' });
        });
      }
    });

    await t.test('cada alumno registra solo la lectura de sus avisos con hora del servidor', async () => {
      const owner = authenticated(testEnv, STUDENT);
      const other = authenticated(testEnv, OTHER_STUDENT);
      const teacher = authenticated(testEnv, TEACHER);
      const path = `${ROOT}/students/${STUDENT.id}/noticeReads`;
      await assertFails(setDoc(doc(owner, path, 'aviso-1'), { readAt: Timestamp.fromMillis(0) }));
      await assertFails(setDoc(doc(owner, path, 'aviso-1'), { readAt: serverTimestamp(), extra: true }));
      await assertSucceeds(setDoc(doc(owner, path, 'aviso-1'), { readAt: serverTimestamp() }));
      await assertSucceeds(setDoc(doc(owner, path, 'tablon-2'), { readAt: serverTimestamp() }));
      const allRead = writeBatch(owner);
      for (let index = 0; index < 100; index++) {
        allRead.set(doc(owner, path, `aviso-lote-${index}`), { readAt: serverTimestamp() });
      }
      await assertSucceeds(allRead.commit());
      await assertSucceeds(getDocs(collection(owner, path)));
      await assertFails(getDocs(collection(other, path)));
      await assertFails(setDoc(doc(other, path, 'aviso-1'), { readAt: serverTimestamp() }));
      await assertFails(getDoc(doc(teacher, path, 'aviso-1')));
      await assertFails(deleteDoc(doc(owner, path, 'aviso-1')));
    });

    await t.test('retirada y solicitud de anulación solo para el titular y en el estado permitido', async () => {
      const owner = authenticated(testEnv, STUDENT);
      const other = authenticated(testEnv, OTHER_STUDENT);
      const beforeCutoff = Number(getSchoolDate().slice(8)) <= 19;
      const pending = { type: 'baja', studentId: STUDENT.id, studentEmail: STUDENT.email, status: 'pendiente', cancelClasses: true };
      await testEnv.withSecurityRulesDisabled(async context => {
        const seed = context.firestore();
        await Promise.all(Object.entries({
          withdrawal: pending,
          started: { ...pending, bajaTadosiStartedAt: Timestamp.now() },
          scheduled: { ...pending, status: 'completado', scheduledEffectiveDate: '2099-12-01' },
          expired: { ...pending, status: 'completado', scheduledEffectiveDate: '2020-12-01' },
          family: { ...pending, studentId: OTHER_STUDENT.id, bajaTadosiStartedAt: Timestamp.now() },
          services: { ...pending, type: 'baja_servicios', cancelClasses: false }
        }).map(([id, data]) => setDoc(doc(seed, ROOT + '/gestiones/baja-' + id), data)));
      });
      const ref = (db, id) => doc(db, ROOT + '/gestiones/baja-' + id);
      const request = () => ({ bajaRevocationStatus: 'requested', bajaRevocationAt: serverTimestamp() });
      const withdraw = () => ({ bajaRevocationStatus: 'withdrawn', bajaRevocationAt: serverTimestamp(), status: 'cancelado' });
      await assertFails(updateDoc(ref(other, 'started'), request()));
      await assertFails(updateDoc(ref(owner, 'family'), request()));
      await assertFails(updateDoc(ref(owner, 'started'), withdraw()));
      await assertFails(updateDoc(ref(owner, 'scheduled'), { ...request(), status: 'cancelado' }));
      await assertFails(updateDoc(ref(owner, 'scheduled'), { ...request(), scheduledEffectiveDate: '2099-12-31' }));
      await assertFails(updateDoc(ref(owner, 'expired'), request()));
      await assertFails(updateDoc(ref(owner, 'services'), request()));
      await assertSucceeds(updateDoc(ref(owner, 'scheduled'), request()));
      await assertFails(updateDoc(ref(owner, 'scheduled'), request()));
      await assertSucceeds(updateDoc(ref(owner, 'started'), request()));
      if (beforeCutoff) {
        await assertFails(updateDoc(ref(owner, 'withdrawal'), request()));
        await assertSucceeds(updateDoc(ref(owner, 'withdrawal'), withdraw()));
      } else {
        await assertFails(updateDoc(ref(owner, 'withdrawal'), withdraw()));
        await assertSucceeds(updateDoc(ref(owner, 'withdrawal'), request()));
      }
    });

    await t.test('la hora de recepción de una ausencia es del servidor y los avisos antiguos siguen admitidos', async () => {
      const student = authenticated(testEnv, STUDENT);
      const notice = { type: 'aviso_ausencia', status: 'pendiente', studentId: STUDENT.id, studentEmail: STUDENT.email };
      await assertFails(setDoc(doc(student, ROOT, 'gestiones', 'aviso-fecha-inventada'), { ...notice, notifiedAt: Timestamp.fromMillis(0) }));
      await assertSucceeds(setDoc(doc(student, ROOT, 'gestiones', 'aviso-fecha-servidor'), { ...notice, notifiedAt: serverTimestamp() }));
      await assertSucceeds(setDoc(doc(student, ROOT, 'gestiones', 'aviso-formato-antiguo'), notice));
    });

    await t.test('contactos, inventario Mitolocker, revisiones, gastos y detalles de rentabilidad son privados de Admin', async () => {
      const admin = authenticated(testEnv, ADMIN);
      const student = authenticated(testEnv, STUDENT);
      const teacher = authenticated(testEnv, TEACHER);
      for (const suffix of [`roleData/studentContacts/entries/${STUDENT.id}`, 'roleData/mitolockerInventory/entries/test',
        'roleData/centerExpenses', 'gestionPrivateNotes/test', 'gestionPrivateNotes/test/revisions/uno']) {
        const path = `${ROOT}/${suffix}`;
        await assertSucceeds(setDoc(doc(admin, path), { details: 'Apunte interno de prueba' }));
        await assertSucceeds(getDoc(doc(admin, path)));
        await assertFails(getDoc(doc(student, path)));
        await assertFails(getDoc(doc(teacher, path)));
        await assertFails(setDoc(doc(student, path), { details: 'Otro texto' }));
        await assertFails(setDoc(doc(teacher, path), { details: 'Otro texto' }));
      }
    });

    await t.test('el estado de Google Contactos se consulta por ficha y se escribe solo desde servidor', async () => {
      const path = `googleContactSync/${STUDENT.id}`;
      await testEnv.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), path), { status: 'pending', dueAt: 0 });
        await setDoc(doc(context.firestore(), 'googleContactSyncControl/account'), { accountSub: 'cuenta-ficticia' });
      });
      const admin = authenticated(testEnv, ADMIN);
      await assertSucceeds(getDoc(doc(admin, path)));
      await assertFails(getDocs(collection(admin, 'googleContactSync')));
      await assertFails(updateDoc(doc(admin, path), { resourceName: 'people/c999' }));
      await assertFails(getDoc(doc(admin, 'googleContactSyncControl/account')));
      for (const db of [authenticated(testEnv, STUDENT), authenticated(testEnv, TEACHER), testEnv.unauthenticatedContext().firestore()]) {
        await assertFails(getDoc(doc(db, path)));
        await assertFails(setDoc(doc(db, path), { status: 'synced' }));
      }
    });

    await t.test('alumno con foto: iniciar sesión no depende de revalidar una ruta ya guardada', async () => {
      const profilePath = `${ROOT}/students/${STUDENT.id}`;
      await testEnv.withSecurityRulesDisabled(async context => {
        await updateDoc(doc(context.firestore(), profilePath), {
          avatarPath: `studentAvatars/${STUDENT.uid}/${STUDENT.id}/profile-1792670400000.webp`,
          avatarUpdatedAt: '2026-10-22T12:00:00.000Z'
        });
      });
      const db = authenticated(testEnv, STUDENT);
      const profileRef = doc(db, profilePath);
      await assertSucceeds(updateDoc(profileRef, { claimed: true, authUid: STUDENT.uid }));
      await assertSucceeds(updateDoc(profileRef, {
        avatarPath: `studentAvatars/${STUDENT.uid}/${STUDENT.id}/profile-1792670400001.webp`
      }));
      await assertFails(updateDoc(profileRef, {
        avatarPath: `studentAvatars/${OTHER_STUDENT.uid}/${STUDENT.id}/profile-1792670400001.webp`
      }));
      await assertFails(updateDoc(profileRef, {
        avatarPath: `studentAvatars/${STUDENT.uid}/${OTHER_STUDENT.id}/profile.webp`
      }));
      await assertFails(updateDoc(profileRef, {
        avatarPath: `studentAvatars/${STUDENT.uid}/${STUDENT.id}/cualquier-archivo.webp`
      }));
      await assertSucceeds(updateDoc(profileRef, {
        avatarPath: `studentAvatars/${STUDENT.uid}/${STUDENT.id}/profile.webp`
      }));
      await assertSucceeds(updateDoc(profileRef, { avatarPath: deleteField(), avatarUpdatedAt: deleteField() }));
    });

    await t.test('retos de vacaciones: intento privado, vinculado a clase, plazo del servidor y lectura sólo administrativa', async () => {
      const db = authenticated(testEnv, STUDENT);
      const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      const festive = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
      await testEnv.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), `${ROOT}/roleData/studentSettings`), {
          vacaciones: [date, past], festivos: [festive], vacationChallengeDeadlines: {
            [date]: Timestamp.fromMillis(Date.now() + 4 * 86400000),
            [past]: Timestamp.fromMillis(Date.now() - 86400000)
          }
        }, { merge: true });
      });
      const makePayload = vacationDate => ({
        studentId: STUDENT.id, studentEmail: STUDENT.email, studentName: 'Alumna Uno',
        vacationDate, challengeId: 'tempo-v1', challengeTitle: 'Detective del tempo', difficulty: 'beginner',
        classId: 'class-own', classOwnerUid: TEACHER.uid, classDocumentId: 'class-own', subject: 'Guitarra',
        status: 'in_progress', cursor: 0, answers: [], revision: 0, elapsedSeconds: 0,
        answered: 0, firstCorrect: 0, finalCorrect: 0, withHelp: 0,
        startedAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      const attemptPath = `${ROOT}/vacationChallengeAttempts/${STUDENT.id}_${date}`;
      const reference = doc(db, attemptPath);
      await assertSucceeds(getDoc(reference));
      await assertFails(setDoc(doc(db, `${ROOT}/vacationChallengeAttempts/${STUDENT.id}_${past}`), makePayload(past)));
      await assertFails(setDoc(doc(db, `${ROOT}/vacationChallengeAttempts/${STUDENT.id}_${festive}`), makePayload(festive)));
      await assertFails(setDoc(reference, { ...makePayload(date), classOwnerUid: OTHER_TEACHER.uid, classDocumentId: 'class-other' }));
      await assertFails(setDoc(reference, { ...makePayload(date), adminSeenBy: { admin: true } }));
      await assertSucceeds(setDoc(reference, makePayload(date)));
      await assertSucceeds(getDocs(query(collection(db, `${ROOT}/vacationChallengeAttempts`), where('studentId', '==', STUDENT.id))));
      await assertFails(getDocs(collection(db, `${ROOT}/vacationChallengeAttempts`)));
      await assertFails(getDoc(doc(authenticated(testEnv, OTHER_STUDENT), attemptPath)));
      await assertFails(getDoc(doc(authenticated(testEnv, TEACHER), attemptPath)));
      await assertFails(updateDoc(reference, { adminSeenBy: { admin: true }, revision: 1, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(reference, { vacationDate: festive, revision: 1, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(reference, { firstCorrect: 100, revision: 1, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(reference, { difficulty: 'imposible', contentVersion: 2, revision: 1, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(reference, { contentVersion: 3, revision: 1, updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(reference, { difficulty: 'advanced', contentVersion: 2, revision: 1, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(reference, { contentVersion: 1, revision: 2, updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(reference, { difficulty: 'beginner', revision: 2, updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(reference, {
        cursor: 36, answers: Array.from({ length: 36 }, (_, index) => ({ questionId: `q-${index}` })),
        answered: 36, firstCorrect: 30, finalCorrect: 35, withHelp: 5,
        revision: 3, elapsedSeconds: 900, status: 'completed', completedAt: serverTimestamp(), updatedAt: serverTimestamp()
      }));
      await assertFails(updateDoc(reference, { status: 'in_progress', cursor: 0, revision: 4, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(reference, { difficulty: 'advanced', revision: 4, updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(doc(authenticated(testEnv, ADMIN), attemptPath), { adminSeenBy: { [ADMIN.uid]: serverTimestamp() } }));
    });

    await t.test('catálogo musical: siete formatos, secuencia atómica, privacidad e identidad inmutable', async () => {
      const db = authenticated(testEnv, STUDENT);
      const dates = Array.from({ length: 9 }, (_, index) => new Date(Date.now() + (30 + index) * 86400000).toISOString().slice(0, 10));
      await testEnv.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), `${ROOT}/roleData/studentSettings`), {
          vacaciones: dates, musicChallengeOrder: MUSIC_GAMES.map(game => game.id),
          vacationChallengeDeadlines: Object.fromEntries(dates.map(date => [date, Timestamp.fromMillis(Date.now() + 50 * 86400000)]))
        }, { merge: true });
        await deleteDoc(doc(context.firestore(), `${ROOT}/studentMusicProgress/${STUDENT.id}`));
      });
      const options = { db, appId: APP_ID, student: { id: STUDENT.id, email: STUDENT.email, name: 'Alumna' },
        classData: { id: 'class-own', refPath: `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`, subject: 'Guitarra' }, difficulty: 'beginner' };
      const attempts = [];
      const pair = await Promise.all([startMusicAttempt({ ...options, dateStr: dates[0] }), startMusicAttempt({ ...options, dateStr: dates[0] })]);
      assert.equal(pair[0].seed, pair[1].seed); attempts.push(pair[0]);
      for (const dateStr of dates.slice(1, 8)) attempts.push(await startMusicAttempt({ ...options, dateStr }));
      assert.deepEqual(attempts.map(attempt => attempt.challengeId), [...MUSIC_GAMES.map(game => game.id), 'tempo-v1']);
      assert.notEqual(attempts[0].seed, attempts[7].seed);
      const progressPath = `${ROOT}/studentMusicProgress/${STUDENT.id}`;
      assert.equal((await getDoc(doc(db, progressPath))).data().nextOrdinal, 8);
      await assertFails(updateDoc(doc(db, progressPath), { nextOrdinal: 100, revision: 8, updatedAt: serverTimestamp() }));
      await assertFails(getDoc(doc(authenticated(testEnv, OTHER_STUDENT), progressPath)));
      await assertFails(getDoc(doc(authenticated(testEnv, TEACHER), progressPath)));
      await assertFails(getDocs(collection(db, `${ROOT}/studentMusicProgress`)));
      for (const attempt of attempts.slice(0, 7)) {
        const reference = doc(db, `${ROOT}/vacationChallengeAttempts/${attempt.id}`);
        await assertFails(updateDoc(reference, { seed: '1234', revision: 1, updatedAt: serverTimestamp() }));
        const differentChallengeId = attempt.challengeId === 'composer-v1' ? 'tempo-v1' : 'composer-v1';
        await assertFails(updateDoc(reference, { challengeId: differentChallengeId, revision: 1, updatedAt: serverTimestamp() }));
        const answers = Array.from({ length: attempt.totalActivities }, (_, index) => ({ questionId: `q-${index}`, firstOption: 0, lastOption: 0, firstCorrect: true, correct: true }));
        await assertSucceeds(saveMusicAttempt({ db, appId: APP_ID, attempt: { ...attempt, answers, cursor: attempt.totalActivities, status: 'completed' }, expectedRevision: 0, vacationDates: dates }));
        await assertFails(updateDoc(reference, { difficulty: 'advanced', revision: 2, updatedAt: serverTimestamp() }));
      }
      const { id, ...forged } = attempts[7];
      await assertFails(setDoc(doc(db, `${ROOT}/vacationChallengeAttempts/${STUDENT.id}_${dates[8]}`), {
        ...forged, vacationDate: dates[8], startedAt: serverTimestamp(), updatedAt: serverTimestamp()
      }));
      assert.ok(id);
    });

    await t.test('visitante: solo puede leer classAvailability', async () => {
      const db = testEnv.unauthenticatedContext().firestore();

      await assertSucceeds(getDoc(doc(db, 'publicData/classAvailability')));
      await assertFails(getDoc(doc(db, 'publicData/privateConfiguration')));
      await assertFails(getDocs(collection(db, 'publicData')));
      await assertFails(setDoc(doc(db, 'publicData/classAvailability'), { tampered: true }));
      await assertFails(getDoc(doc(db, `${ROOT}/roleData/studentSettings`)));
    });

    await t.test('ocultar un turno retira su plaza y una publicación antigua no vuelve a ofrecerla', async () => {
      const admin = authenticated(testEnv, ADMIN);
      const visitor = testEnv.unauthenticatedContext().firestore();
      const publicRef = doc(admin, 'publicData/classAvailability');
      const original = (await getDoc(publicRef)).data();
      const classPath = `${ROOT}/users/${TEACHER.uid}/recurringClasses/web-visibility-fixture`;
      const otherPath = `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/web-visibility-fixture`;
      const otherClassId = buildPublicClassSelectionId(otherPath);
      const selectionId = buildPublicClassSelectionId(classPath);
      const turn = { selectionId, escuela: 'Tarragona', instrumento: 'Guitarra', dayNum: 6, horario: 'Sábado a las 11:00h', timeStr: '11:00', maxCap: 4, plazas: 3 };
      const parallelTurn = { ...turn, selectionId: otherClassId };
      const campaigns = [{ id: 'promo-fixture' }];
      const signatureFor = JSON.stringify;
      const publication = { classes: [turn, parallelTurn], campaigns, sourcePaths: new Map([[selectionId, classPath], [otherClassId, otherPath]]), sourceCenters: new Map() };
      const publicDoc = { schemaVersion: 5, classes: publication.classes, campaigns, signature: signatureFor([publication.classes, campaigns]) };
      const visible = async () => (await getDoc(doc(visitor, 'publicData/classAvailability'))).data();
      const save = db => saveClassWebSettings({ db, classPath, changes: { isWebVisible: false }, signatureFor });
      const publish = () => publishWebAvailability({ db: admin, appId: APP_ID, publication, schemaVersion: 5, generatedForDate: '2026-11-24', signatureFor, isCenterOpen: () => true, force: true });
      try {
        await setDoc(doc(admin, classPath), { isWebVisible: true, isRecurring: true });
        await setDoc(doc(admin, otherPath), { isWebVisible: true, isRecurring: true });
        await setDoc(publicRef, publicDoc);
        await assertFails(save(visitor));
        assert.equal((await visible()).classes.length, 2);
        assert.deepEqual(await assertSucceeds(save(admin)), { needsRepublish: false, removedFromWeb: true });
        assert.equal((await getDoc(doc(admin, classPath))).data().isWebVisible, false);
        assert.deepEqual((await visible()).classes, [parallelTurn]);
        assert.deepEqual((await visible()).campaigns, campaigns);
        assert.deepEqual(await assertSucceeds(save(admin)), { needsRepublish: false, removedFromWeb: false });
        assert.deepEqual((await visible()).classes, [parallelTurn]);
        await publish();
        assert.deepEqual((await visible()).classes, [parallelTurn]);

        await setDoc(publicRef, publicDoc);
        await assertSucceeds(save(admin)); // Configuración ya apagada y una copia pública anterior.
        assert.deepEqual((await visible()).classes, [parallelTurn]);
        await saveClassWebSettings({ db: admin, classPath, changes: { isWebVisible: true }, signatureFor });
        await publish();
        assert.deepEqual((await visible()).classes, [turn, parallelTurn]);
        assert.equal((await visible()).sourcePaths, undefined);
      } finally {
        await Promise.all([setDoc(publicRef, original), deleteDoc(doc(admin, classPath)), deleteDoc(doc(admin, otherPath))]);
      }
    });

    await t.test('cerrar la sede retira los turnos, conserva la campaña e impide a una publicación antigua volver a ofrecerlos', async () => {
      const admin = authenticated(testEnv, ADMIN);
      const visitor = testEnv.unauthenticatedContext().firestore();
      const settingsRef = doc(admin, `${ROOT}/settings/global`);
      const studentSettingsRef = doc(admin, `${ROOT}/roleData/studentSettings`);
      const publicRef = doc(admin, 'publicData/classAvailability');
      const classPath = `${ROOT}/users/${TEACHER.uid}/recurringClasses/center-close-fixture`;
      const center = { id: 'costa', name: 'Costa', status: 'active' };
      const selectionId = buildPublicClassSelectionId(classPath);
      const row = { selectionId, escuela: center.name, plazas: 3 };
      const campaigns = [{ id: 'preserved' }];
      const signatureFor = JSON.stringify;
      const isCenterOpen = (centers, value) => centers?.find(item => item.id === value || item.name === value)?.status !== 'inactive';
      const original = await Promise.all([settingsRef, studentSettingsRef, publicRef].map(getDoc));
      try {
        await setDoc(settingsRef, { centers: [center] }, { merge: true });
        await setDoc(doc(admin, classPath), { centerId: center.id, isWebVisible: true, isRecurring: true });
        await setDoc(publicRef, { classes: [row], campaigns });
        const save = db => saveCenterAvailability({
          db, appId: APP_ID, patch: { centers: [{ ...center, status: 'inactive' }], mitoboxRoomCapacities: {} },
          expectedCenters: [center], normalizeCenters: centers => centers, legacySettingsFor: () => ({}), isCenterOpen, signatureFor
        });
        await assertFails(save(visitor));
        await assertSucceeds(save(admin));
        await assert.rejects(save(admin), /configuración de sedes cambió/);
        assert.deepEqual((await getDoc(publicRef)).data().classes, []);
        const publication = { classes: [row], campaigns, sourcePaths: new Map([[selectionId, classPath]]), sourceCenters: new Map([[selectionId, center.id]]) };
        await publishWebAvailability({ db: admin, appId: APP_ID, publication, schemaVersion: 5, signatureFor, isCenterOpen, generatedForDate: '2026-11-24', force: true });
        assert.deepEqual((await getDoc(publicRef)).data().classes, []);
        assert.deepEqual((await getDoc(publicRef)).data().campaigns, campaigns);
        assert.deepEqual((await getDoc(studentSettingsRef)).data().mitoboxRoomCapacities, {});
        assert.equal((await getDoc(doc(admin, classPath))).data().isWebVisible, true);
      } finally {
        const refs = [settingsRef, studentSettingsRef, publicRef];
        await Promise.all([...original.map((snapshot, index) => snapshot.exists() ? setDoc(refs[index], snapshot.data()) : deleteDoc(refs[index])), deleteDoc(doc(admin, classPath))]);
      }
    });

    await t.test('usuario autenticado sin rol: no obtiene acceso sensible', async () => {
      const db = authenticated(testEnv, {
        uid: 'unknown-uid',
        email: 'desconocido@escuelalosmitos.com'
      });

      await assertSucceeds(getDoc(doc(db, 'publicData/classAvailability')));
      await assertFails(getDoc(doc(db, `${ROOT}/students/${STUDENT.id}`)));
      await assertFails(getDoc(doc(db, `${ROOT}/settings/global`)));
      await assertFails(setDoc(doc(db, `${ROOT}/roleData/intrusion`), { admin: true }));
    });

    await t.test('alumno: inicia por su email, lee su ficha y no las ajenas', async () => {
      const db = authenticated(testEnv, STUDENT);
      const ownEmailQuery = query(
        collection(db, `${ROOT}/students`),
        where('email', '==', STUDENT.email)
      );

      await assertSucceeds(getDocs(ownEmailQuery));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/students/${STUDENT.id}`)));
      await assertFails(getDoc(doc(db, `${ROOT}/students/${OTHER_STUDENT.id}`)));
      await assertFails(getDocs(collection(db, `${ROOT}/students`)));

      await assertSucceeds(updateDoc(doc(db, `${ROOT}/students/${STUDENT.id}`), {
        lastSeenTablon: '2026-08-29T10:00:00.000Z'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/students/${STUDENT.id}`), {
        internalNotes: 'Intento de modificación'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/students/${OTHER_STUDENT.id}`), {
        lastSeenTablon: '2026-08-29T10:00:00.000Z'
      }));
    });

    await t.test('alumno: solo ve proyecciones y avisos destinados a alumnos', async () => {
      const db = authenticated(testEnv, STUDENT);

      await assertSucceeds(getDoc(doc(db, `${ROOT}/roleData/studentSettings`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/roleData/studentClassCatalog`)));
      await assertFails(getDoc(doc(db, `${ROOT}/roleData/adminProjection`)));
      await assertFails(getDoc(doc(db, `${ROOT}/settings/global`)));
      await assertFails(getDoc(doc(db, `${ROOT}/temporaryClassChanges/change-private`)));

      await assertSucceeds(getDoc(doc(db, `${ROOT}/announcements/announcement-all`)));
      await assertFails(getDoc(doc(db, `${ROOT}/announcements/announcement-teachers`)));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/announcements`),
        where('audienceType', 'in', ['all', 'sede', 'instrumento', 'profesor'])
      )));
      await assertFails(getDocs(collection(db, `${ROOT}/announcements`)));
    });

    await t.test('tablón con filtros: cada alumno consulta sólo los nuevos segmentos que lo incluyen', async () => {
      await testEnv.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), `${ROOT}/announcements/filtered-own`), {
          title: 'Guitarra lunes', type: 'notice', audienceType: 'filtered', recipientStudentIds: [STUDENT.id]
        });
        await setDoc(doc(context.firestore(), `${ROOT}/announcements/filtered-other`), {
          title: 'Otro grupo', type: 'notice', audienceType: 'filtered', recipientStudentIds: [OTHER_STUDENT.id]
        });
      });
      const db = authenticated(testEnv, STUDENT);
      await assertSucceeds(getDoc(doc(db, `${ROOT}/announcements/filtered-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/announcements/filtered-other`)));
      const own = await assertSucceeds(getDocs(query(collection(db, `${ROOT}/announcements`), where('recipientStudentIds', 'array-contains', STUDENT.id))));
      assert.deepEqual(own.docs.map(item => item.id), ['filtered-own']);
      await assertFails(getDocs(query(collection(db, `${ROOT}/announcements`), where('recipientStudentIds', 'array-contains', OTHER_STUDENT.id))));
      await assertFails(getDocs(collection(db, `${ROOT}/announcements`)));
      const legacy = await assertSucceeds(getDocs(query(collection(db, `${ROOT}/announcements`), where('audienceType', 'in', ['all', 'sede', 'instrumento', 'profesor']))));
      assert.ok(legacy.docs.every(item => ['all', 'sede', 'instrumento', 'profesor'].includes(item.data().audienceType)));
      await assertFails(getDocs(query(collection(db, `${ROOT}/announcements`), where('audienceType', '==', 'filtered'))));
      await assertFails(getDocs(query(collection(db, `${ROOT}/announcements`), where('audienceType', '==', 'teachers'))));
      await assertFails(updateDoc(doc(db, `${ROOT}/announcements/filtered-own`), { recipientStudentIds: [STUDENT.id, OTHER_STUDENT.id] }));
      await assertFails(getDoc(doc(authenticated(testEnv, OTHER_STUDENT), `${ROOT}/announcements/filtered-own`)));
    });

    await t.test('alumno: solo consulta sus clases, tickets y gestiones', async () => {
      const db = authenticated(testEnv, STUDENT);

      await assertSucceeds(getDoc(doc(
        db,
        `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`
      )));
      await assertFails(getDoc(doc(
        db,
        `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-other`
      )));
      await assertFails(getDocs(query(
        collectionGroup(db, 'recurringClasses'),
        where('studentIds', 'array-contains', STUDENT.id)
      )));
      await assertFails(getDocs(collectionGroup(db, 'recurringClasses')));

      await assertSucceeds(getDocs(query(
        collectionGroup(db, 'tickets'),
        where('studentEmail', '==', STUDENT.email)
      )));
      await assertFails(getDocs(query(
        collectionGroup(db, 'tickets'),
        where('studentId', '==', STUDENT.id)
      )));
      await assertFails(getDoc(doc(
        db,
        `${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-other`
      )));

      await assertSucceeds(getDoc(doc(db, `${ROOT}/gestiones/gestion-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/gestiones/gestion-other`)));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/gestiones`),
        where('studentEmail', '==', STUDENT.email)
      )));
      await assertFails(getDocs(collection(db, `${ROOT}/gestiones`)));

      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/temporaryRelocations`),
        where('studentEmail', '==', STUDENT.email)
      )));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/maintenancePeriods`),
        where('studentEmail', '==', STUDENT.email)
      )));
    });

    await t.test('alumno: solo crea solicitudes y evaluaciones con su identidad', async () => {
      const db = authenticated(testEnv, STUDENT);

      await assertSucceeds(setDoc(doc(db, `${ROOT}/gestiones/new-own`), {
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        type: 'consulta',
        status: 'pendiente'
      }));
      await assertFails(setDoc(doc(db, `${ROOT}/gestiones/new-forged`), {
        studentId: OTHER_STUDENT.id,
        studentEmail: OTHER_STUDENT.email,
        type: 'consulta',
        status: 'pendiente'
      }));

      await assertSucceeds(setDoc(doc(db, `${ROOT}/teacherEvaluations/new-own`), {
        studentId: STUDENT.id,
        studentEmail: STUDENT.email,
        classId: 'class-own',
        period: '2026-09'
      }));
      await assertFails(setDoc(doc(db, `${ROOT}/teacherEvaluations/new-forged`), {
        studentId: OTHER_STUDENT.id,
        studentEmail: STUDENT.email,
        classId: 'class-other',
        period: '2026-09'
      }));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/teacherEvaluations/evaluation-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/teacherEvaluations/evaluation-other`)));

      await assertSucceeds(getDoc(doc(
        db,
        `${ROOT}/workshopRegistrations/workshop-1_${STUDENT.id}`
      )));
      await assertFails(getDoc(doc(
        db,
        `${ROOT}/workshopRegistrations/workshop-1_${OTHER_STUDENT.id}`
      )));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/workshopRegistrations`),
        where('studentEmail', '==', STUDENT.email)
      )));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/pollResponses`),
        where('studentEmail', '==', STUDENT.email)
      )));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/callResponses`),
        where('studentEmail', '==', STUDENT.email)
      )));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/teacherEvaluations`),
        where('studentEmail', '==', STUDENT.email),
        where('classId', '==', 'class-own'),
        where('period', '==', '2026-08')
      )));
    });

    await t.test('Mitobox: contrato obligatorio, sello del servidor, identidad de cuenta y aceptación no editable por alumno', async () => {
      const db = authenticated(testEnv, STUDENT);
      const draft = { ...createMitoboxContractDraft({ id: STUDENT.id, name: 'Alumna Uno Apellido' }, { uid: STUDENT.uid, email: STUDENT.email }, 35), accepted: true };
      const contract = await createMitoboxAcceptance(draft);
      const request = {
        type: 'alta_mitobox', studentId: STUDENT.id, studentName: draft.studentFullName, studentEmail: STUDENT.email,
        status: 'pendiente', extraMonthlyFee: 35, mitoboxContract: { ...contract, acceptedAt: serverTimestamp() }
      };
      const requestRef = doc(db, `${ROOT}/gestiones/mitobox-contract-valid`);
      await assertSucceeds(setDoc(requestRef, request));
      await assertFails(updateDoc(requestRef, { 'mitoboxContract.signerFullName': 'Otra Persona' }));
      for (const [index, patch] of [
        { accepted: false }, { authUid: OTHER_STUDENT.uid }, { accountEmail: OTHER_STUDENT.email },
        { acceptedAt: Timestamp.fromMillis(1) }, { version: 'old-version' }
      ].entries()) {
        await assertFails(setDoc(doc(db, `${ROOT}/gestiones/mitobox-contract-invalid-${index}`), { ...request, mitoboxContract: { ...request.mitoboxContract, ...patch } }));
      }
      const missing = { ...request }; delete missing.mitoboxContract;
      await assertFails(setDoc(doc(db, `${ROOT}/gestiones/mitobox-contract-missing`), missing));
    });

    await t.test('usuario solo Mitobox: entra sin clase y reserva con aforo transaccional', async () => {
      const db = authenticated(testEnv, MITOBOX_STUDENT);
      const bookingDate = getSchoolDate(Date.now() + 48 * 3600000);
      const reservationId = '2026-09-21_1800_mitobox-student';
      const slotId = '2026-09-21_tarragona_sala-1_1800';
      const reservationRef = doc(db, `${ROOT}/mitoboxReservations/${reservationId}`);
      const slotRef = doc(db, `${ROOT}/mitoboxSlots/${slotId}`);

      await assertSucceeds(getDoc(doc(db, `${ROOT}/roleData/studentSettings`)));
      await assertSucceeds(runTransaction(db, async transaction => {
        const reservationSnapshot = await transaction.get(reservationRef);
        const slotSnapshot = await transaction.get(slotRef);
        assert.equal(reservationSnapshot.exists(), false);
        assert.equal(slotSnapshot.exists(), false);
        transaction.set(slotRef, {
          reservationDate: bookingDate,
          reservationTime: '18:00',
          centerId: 'tarragona',
          roomId: 'sala-1',
          reservedCount: 1,
          capacity: 2,
          updatedAt: '2026-09-20T10:00:00.000Z',
          lastMutationId: reservationId
        });
        transaction.set(reservationRef, {
          studentId: MITOBOX_STUDENT.id,
          studentName: 'Usuario Mitobox',
          studentEmail: MITOBOX_STUDENT.email,
          status: 'confirmed',
          startsAt: Timestamp.fromMillis(schoolDateTimeMillis(bookingDate, '18:00')),
          reservationDate: bookingDate,
          reservationTime: '18:00',
          durationMinutes: 60,
          instrument: 'Piano',
          sede: 'Tarragona',
          sala: 'Sala 1',
          centerId: 'tarragona',
          roomId: 'sala-1',
          slotId,
          capacity: 2,
          createdAt: '2026-09-20T10:00:00.000Z',
          updatedAt: '2026-09-20T10:00:00.000Z'
        });
      }));

      await assertSucceeds(getDoc(reservationRef));
      await assertSucceeds(getDoc(slotRef));
      await assertFails(updateDoc(slotRef, {
        reservedCount: 2,
        lastMutationId: 'reserva-inexistente',
        updatedAt: '2026-09-20T10:05:00.000Z'
      }));

      const admin = authenticated(testEnv, ADMIN);
      const configRef = doc(admin, `${ROOT}/settings/global`);
      const configBeforeClosure = await getDoc(configRef);
      const activeReservation = (await getDoc(reservationRef)).data();
      const activeSlot = (await getDoc(slotRef)).data();
      await setDoc(configRef, { mitoboxRoomCapacities: {} }, { mergeFields: ['mitoboxRoomCapacities'] });
      try {
      await assertSucceeds(runTransaction(db, async transaction => {
        await transaction.get(reservationRef);
        await transaction.get(slotRef);
        transaction.update(reservationRef, {
          status: 'cancelled',
          cancelledAt: '2026-09-20T11:00:00.000Z',
          cancelledBy: 'student',
          updatedAt: '2026-09-20T11:00:00.000Z'
        });
        transaction.update(slotRef, {
          reservedCount: 0,
          updatedAt: '2026-09-20T11:00:00.000Z',
          lastMutationId: reservationId
        });
      }));
        await assertFails(runTransaction(db, async transaction => {
          await transaction.get(reservationRef);
          await transaction.get(slotRef);
          transaction.set(reservationRef, activeReservation);
          transaction.set(slotRef, activeSlot);
        }));
        const newReservationId = '2026-09-21_1900_mitobox-student';
        const newSlotId = '2026-09-21_tarragona_sala-1_1900';
        await assertFails(runTransaction(db, async transaction => {
          transaction.set(doc(db, `${ROOT}/mitoboxReservations/${newReservationId}`), {
            ...activeReservation, reservationTime: '19:00', slotId: newSlotId,
            startsAt: Timestamp.fromMillis(schoolDateTimeMillis(bookingDate, '19:00'))
          });
          transaction.set(doc(db, `${ROOT}/mitoboxSlots/${newSlotId}`), {
            ...activeSlot, reservationTime: '19:00', lastMutationId: newReservationId
          });
        }));
        assert.equal((await getDoc(slotRef)).data().reservedCount, 0);
      } finally {
        if (configBeforeClosure.exists()) await setDoc(configRef, configBeforeClosure.data());
        else await deleteDoc(configRef);
      }
    });

    await t.test('usuario sin clase ni servicio: su vínculo antiguo no abre el portal', async () => {
      const db = authenticated(testEnv, NO_SERVICE_STUDENT);
      await assertFails(getDoc(doc(db, `${ROOT}/roleData/studentSettings`)));
      await assertFails(getDoc(doc(db, `${ROOT}/mitoboxSlots/any-slot`)));
      await assertFails(setDoc(doc(db, `${ROOT}/gestiones/no-entitlement`), {
        studentId: NO_SERVICE_STUDENT.id,
        studentEmail: NO_SERVICE_STUDENT.email,
        type: 'consulta',
        status: 'pendiente'
      }));
    });

    await t.test('alumno: puede autorizar su ticket exacto para una recuperación, pero no consumirlo ni tocar tickets ajenos', async () => {
      const db = authenticated(testEnv, STUDENT);
      const ownTicket = doc(db, `${ROOT}/users/${TEACHER.uid}/tickets/ticket-own`);

      await assertSucceeds(updateDoc(ownTicket, {
        recoveryTeacherKeys: ['dago'],
        recoveryTeacherEmails: [OTHER_TEACHER.email],
        recoveryGestionIds: ['recovery-own'],
        recoveryAuthorizedAt: '2026-08-30T12:00:00.000Z'
      }));
      await assertFails(updateDoc(ownTicket, {
        isUsed: true,
        usedAt: '2026-08-30T12:05:00.000Z'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-other`), {
        recoveryTeacherKeys: ['norman'],
        recoveryTeacherEmails: [TEACHER.email],
        recoveryGestionIds: ['forged'],
        recoveryAuthorizedAt: '2026-08-30T12:00:00.000Z'
      }));
    });

    await t.test('alta de alumno: solo puede reclamar una ficha con su propio email', async () => {
      const identity = {
        uid: 'new-student-uid',
        email: OTHER_STUDENT.email
      };
      const db = authenticated(testEnv, identity);

      await assertSucceeds(setDoc(doc(db, `${ROOT}/access/${identity.uid}`), {
        role: 'student',
        studentId: OTHER_STUDENT.id,
        email: identity.email,
        portalEnabled: true,
        createdAt: '2026-08-29T10:00:00.000Z'
      }));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/students/${OTHER_STUDENT.id}`)));

      const attackerDb = authenticated(testEnv, {
        uid: 'attacker-uid',
        email: 'attacker@example.com'
      });
      await assertFails(setDoc(doc(attackerDb, `${ROOT}/access/attacker-uid`), {
        role: 'student',
        studentId: STUDENT.id,
        email: 'attacker@example.com'
      }));
    });

    await t.test('profesor autorizado: accede al trabajo docente pero no a administración', async () => {
      const db = authenticated(testEnv, TEACHER);

      await assertSucceeds(getDoc(doc(db, `${ROOT}/staffAccess/${TEACHER.email}`)));
      await assertSucceeds(getDocs(collection(db, `${ROOT}/students`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/settings/global`)));
      await assertSucceeds(getDocs(collectionGroup(db, 'recurringClasses')));
      await assertSucceeds(getDocs(query(
        collectionGroup(db, 'recurringClasses'),
        where('authorizedTeacherEmails', 'array-contains', TEACHER.email)
      )));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-other`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/temporaryClassChanges/change-private`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/temporaryClassChanges/change-other`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/temporaryClassChanges/change-shared`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/temporaryRelocations/relocation-shared`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/gestiones/gestion-own`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/gestiones/gestion-other`)));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/gestiones`),
        where('teacherEmails', 'array-contains', TEACHER.email)
      )));
      await assertSucceeds(getDocs(collection(db, `${ROOT}/gestiones`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/tickets/ticket-own`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-other`)));
      await assertSucceeds(getDocs(query(
        collectionGroup(db, 'tickets'),
        where('teacherEmails', 'array-contains', TEACHER.email)
      )));
      await assertSucceeds(getDocs(query(
        collectionGroup(db, 'tickets'),
        where('recoveryTeacherEmails', 'array-contains', TEACHER.email)
      )));
      await assertSucceeds(getDocs(collectionGroup(db, 'tickets')));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-temporary-shared`)));
      await assertSucceeds(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-temporary-shared`), {
        notes: 'Trabajo durante el cambio temporal'
      }));
      const formattedNotes = { notes: 'Bitácora', notesFormat: '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Bitácora","marks":[{"type":"bold"}]}]}]}' };
      await assertSucceeds(updateDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`), formattedNotes));
      const temporaryClassPath = `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-temporary-shared`;
      await assertSucceeds(updateDoc(doc(db, temporaryClassPath), formattedNotes));
      await assertFails(updateDoc(doc(db, temporaryClassPath), { notesFormat: false }));
      await assertFails(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-other`), formattedNotes));
      const studentWithAccess = authenticated(testEnv, STUDENT);
      await assertFails(updateDoc(doc(studentWithAccess, temporaryClassPath), formattedNotes));
      await assertFails(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-temporary-shared`), {
        capacity: 99
      }));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-recovery-shared`)));
      await assertSucceeds(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-recovery-shared`), {
        isUsed: true,
        usedAt: '2026-09-01T18:00:00.000Z',
        usedOn: '2026-09-01',
        usedInSubject: 'Guitarra',
        usedInClassId: 'class-own'
      }));

      await assertSucceeds(updateDoc(doc(db, `${ROOT}/students/${STUDENT.id}`), {
        internalNotes: 'Nota docente actualizada'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/students/${STUDENT.id}`), {
        email: 'cambiado@example.com'
      }));
      await assertFails(setDoc(doc(db, `${ROOT}/settings/global`), { hacked: true }));
      await assertFails(setDoc(doc(db, `${ROOT}/roleData/studentSettings`), { hacked: true }));
      await assertFails(setDoc(doc(db, `${ROOT}/staffAccess/intruso@escuelalosmitos.com`), {
        role: 'teacher',
        email: 'intruso@escuelalosmitos.com'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-other`), {
        notes: 'Intento sobre otra lista'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/tickets/ticket-other`), {
        isUsed: true,
        usedAt: '2026-09-01T18:00:00.000Z',
        usedOn: '2026-09-01',
        usedInSubject: 'Batería',
        usedInClassId: 'class-other'
      }));
      await assertSucceeds(updateDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`), {
        notes: 'Nota de la clase propia'
      }));
    });

    await t.test('anotaciones de clase: acceso exclusivo de Administración y docentes autorizados', async () => {
      const classPath = `${ROOT}/users/${TEACHER.uid}/recurringClasses/class-own`;
      const sharedClassPath = `${ROOT}/users/${OTHER_TEACHER.uid}/recurringClasses/class-temporary-shared`;
      const teacher = authenticated(testEnv, TEACHER);
      const colleague = authenticated(testEnv, OTHER_TEACHER);
      const student = authenticated(testEnv, STUDENT);
      const admin = authenticated(testEnv, ADMIN);
      const guest = testEnv.unauthenticatedContext().firestore();
      const note = database => doc(database, classPath, 'privateNotes', 'internal');
      const savedNote = { text: 'Indicaciones para el equipo docente', updatedAt: serverTimestamp() };

      await assertSucceeds(getDoc(note(teacher)));
      await assertSucceeds(setDoc(note(teacher), savedNote));
      await assertSucceeds(setDoc(doc(teacher, sharedClassPath, 'privateNotes', 'internal'), savedNote));
      await assertSucceeds(getDoc(doc(colleague, sharedClassPath, 'privateNotes', 'internal')));
      await assertSucceeds(getDoc(note(admin)));
      await assertSucceeds(setDoc(note(admin), { ...savedNote, text: 'Nota actualizada' }));
      await assertSucceeds(getDoc(doc(student, classPath)));
      for (const database of [student, colleague, guest]) {
        await assertFails(getDoc(note(database)));
        await assertFails(setDoc(note(database), savedNote));
      }
      await assertFails(getDocs(collection(teacher, classPath, 'privateNotes')));
      await assertFails(setDoc(doc(teacher, classPath, 'privateNotes', 'other'), savedNote));
      await assertFails(updateDoc(note(teacher), { ...savedNote, public: true }));
      await assertFails(updateDoc(note(teacher), { ...savedNote, text: 'a'.repeat(4001) }));
      await assertFails(updateDoc(note(teacher), { ...savedNote, updatedAt: Timestamp.fromMillis(0) }));
      assert.equal((await getDoc(note(teacher))).data().text, 'Nota actualizada');
    });

    await t.test('asistencia: repara un aviso archivado y anula sólo un ticket propio no usado con prueba de asistencia', async () => {
      const noticeId = 'aviso-asistencia';
      const recordId = 'registro-asistencia';
      const ticketId = 'ticket-asistencia';
      const ticketPath = `${ROOT}/users/${TEACHER.uid}/tickets/${ticketId}`;
      const noticeData = {
        type: 'aviso_ausencia', studentId: STUDENT.id, studentEmail: STUDENT.email,
        studentName: 'Alumna Uno', requestedClass: 'class-own', absenceDate: '2026-10-09',
        teacherEmails: [TEACHER.email], status: 'archivado', ticketOutcome: 'awaiting_attendance'
      };
      const recordData = {
        classId: 'class-own', date: '2026-10-09', subject: 'Guitarra', teacher: 'Norman',
        students: [{ id: STUDENT.id, status: 'present' }]
      };
      await testEnv.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await setDoc(doc(db, `${ROOT}/gestiones/${noticeId}`), noticeData);
        await setDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/records/${recordId}`), recordData);
        await setDoc(doc(db, ticketPath), {
          studentId: STUDENT.id, studentEmail: STUDENT.email, subject: 'Guitarra',
          originalDate: recordData.date, originalClassId: recordData.classId,
          absenceGestionId: noticeId, teacherEmails: [TEACHER.email], isUsed: false
        });
      });
      const db = authenticated(testEnv, TEACHER);
      const invalidation = {
        isUsed: true, voided: true, voidReason: 'attendance_confirmed',
        voidedAt: '2026-10-22T12:00:00.000Z', voidedBy: TEACHER.email,
        attendanceRecordId: recordId, attendanceCorrectedOn: '2026-10-09', attendanceClassId: 'class-own'
      };
      // El registro antiguo aún no contiene la prueba presentStudentIds.
      await assertFails(updateDoc(doc(db, ticketPath), invalidation));
      await assertFails(updateDoc(doc(authenticated(testEnv, STUDENT), ticketPath), invalidation));
      await assertFails(updateDoc(doc(authenticated(testEnv, OTHER_TEACHER), ticketPath), invalidation));

      await assertSucceeds(reconcileAttendedAbsence({
        db, appId: APP_ID, user: TEACHER,
        gestion: { ...noticeData, id: noticeId }, record: { ...recordData, id: recordId }
      }));
      const resolved = (await getDoc(doc(db, `${ROOT}/gestiones/${noticeId}`))).data();
      assert.equal(resolved.status, 'archivado');
      assert.equal(resolved.ticketOutcome, 'attended');
      assert.equal((await getDoc(doc(db, ticketPath))).data().voided, true);
      await assertFails(updateDoc(doc(db, ticketPath), { ...invalidation, studentId: OTHER_STUDENT.id }));
      await assertFails(updateDoc(doc(db, ticketPath), { voided: false, isUsed: false }));
    });

    await t.test('asistencia: concilia tickets duplicados, conserva el consumido y abre una sola incidencia', async () => {
      const noticeId = 'aviso-tickets-mixtos';
      const recordId = 'registro-tickets-mixtos';
      const noticeData = {
        type: 'aviso_ausencia', studentId: STUDENT.id, studentEmail: STUDENT.email,
        studentName: 'Alumna Uno', requestedClass: 'class-own', absenceDate: '2026-10-10',
        teacherEmails: [TEACHER.email], status: 'archivado', ticketOutcome: 'awaiting_attendance'
      };
      const recordData = {
        classId: 'class-own', date: '2026-10-10', subject: 'Guitarra', teacher: 'Norman',
        students: [{ id: STUDENT.id, status: 'present' }]
      };
      const ids = ['mixed-free-1', 'mixed-free-2', 'mixed-used', 'mixed-gift'];
      const ticketPath = id => `${ROOT}/users/${TEACHER.uid}/tickets/${id}`;
      await testEnv.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await setDoc(doc(db, `${ROOT}/gestiones/${noticeId}`), noticeData);
        await setDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/records/${recordId}`), recordData);
        for (const id of ids) await setDoc(doc(db, ticketPath(id)), {
          studentId: STUDENT.id, studentEmail: STUDENT.email, subject: 'Guitarra',
          originalDate: recordData.date, originalClassId: recordData.classId,
          absenceGestionId: noticeId, teacherEmails: [TEACHER.email],
          isUsed: id === 'mixed-used', isGift: id === 'mixed-gift'
        });
      });
      const db = authenticated(testEnv, TEACHER);
      const reconcile = () => reconcileAttendedAbsence({ db, appId: APP_ID, user: TEACHER,
        gestion: { ...noticeData, id: noticeId }, record: { ...recordData, id: recordId } });
      await assertSucceeds(reconcile());
      for (const id of ids.slice(0, 2)) assert.equal((await getDoc(doc(db, ticketPath(id)))).data().voided, true);
      const consumed = (await getDoc(doc(db, ticketPath('mixed-used')))).data();
      assert.equal(consumed.isUsed, true); assert.equal(consumed.voided, undefined);
      const gift = (await getDoc(doc(db, ticketPath('mixed-gift')))).data();
      assert.equal(gift.isUsed, false); assert.equal(gift.voided, undefined);
      const resolved = (await getDoc(doc(db, `${ROOT}/gestiones/${noticeId}`))).data();
      assert.equal(resolved.status, 'archivado');
      assert.equal(resolved.ticketOutcome, 'attended_ticket_already_used');
      const incidentRef = doc(db, `${ROOT}/gestiones/attendance-reconciliation-${noticeId}`);
      const incident = (await getDoc(incidentRef)).data();
      assert.equal(incident.status, 'pendiente'); assert.deepEqual(incident.relatedTicketIds, ['mixed-used']);
      assert.equal(await reconcile(), false);
      assert.deepEqual((await getDoc(incidentRef)).data(), incident);
    });

    await t.test('profesor autorizado: comparte la bolsa de sustituciones sin poder alterar ofertas ajenas', async () => {
      const db = authenticated(testEnv, TEACHER);

      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/substitutions`),
        where('status', '==', 'open')
      )));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/substitutions`),
        where('originalTeacherUid', '==', TEACHER.uid)
      )));
      await assertSucceeds(getDocs(collection(db, `${ROOT}/substitutions`)));
      await assertSucceeds(updateDoc(doc(db, `${ROOT}/substitutions/substitution-cross`), {
        status: 'assigned',
        assumedAt: '2026-08-30T13:00:00.000Z',
        assumedByUid: TEACHER.uid,
        assumedByEmail: TEACHER.email,
        assumedTeacherName: 'Norman',
        assumedClassId: 'assumed-substitution-cross',
        assumedClassRefPath: `${ROOT}/users/${TEACHER.uid}/recurringClasses/assumed-substitution-cross`
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/substitutions/substitution-forged`), {
        subject: 'Contenido manipulado'
      }));
      await assertFails(updateDoc(doc(db, `${ROOT}/substitutions/substitution-own`), {
        status: 'assigned',
        assumedAt: '2026-08-30T13:00:00.000Z',
        assumedByUid: TEACHER.uid,
        assumedByEmail: TEACHER.email,
        assumedTeacherName: 'Norman',
        assumedClassId: 'assumed-own',
        assumedClassRefPath: `${ROOT}/users/${TEACHER.uid}/recurringClasses/assumed-own`
      }));
    });

    await t.test('profesor autorizado: nómina, disponibilidad y tareas quedan separadas', async () => {
      const db = authenticated(testEnv, TEACHER);

      await assertSucceeds(getDoc(doc(db, `${ROOT}/payrollAdjustments/payroll-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/payrollAdjustments/payroll-other`)));
      await assertSucceeds(getDocs(query(
        collection(db, `${ROOT}/payrollAdjustments`),
        where('teacher', '==', 'Norman')
      )));
      await assertFails(getDocs(collection(db, `${ROOT}/payrollAdjustments`)));

      await assertSucceeds(setDoc(doc(db, `${ROOT}/availability/norman`), {
        slots: ['lunes-17']
      }));
      await assertFails(setDoc(doc(db, `${ROOT}/availability/dago`), {
        slots: ['lunes-18']
      }));

      await assertSucceeds(getDoc(doc(db, `${ROOT}/teacherTasks/task-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/teacherTasks/task-other`)));
      await assertSucceeds(setDoc(doc(db, `${ROOT}/teacherTasks/new-own`), {
        teacherUid: TEACHER.uid,
        teacherEmail: TEACHER.email,
        status: 'pending'
      }));
      await assertFails(setDoc(doc(db, `${ROOT}/teacherTasks/new-forged`), {
        teacherUid: OTHER_TEACHER.uid,
        teacherEmail: OTHER_TEACHER.email,
        status: 'pending'
      }));
      await assertSucceeds(deleteDoc(doc(db, `${ROOT}/teacherTasks/task-own`)));

      await assertSucceeds(setDoc(doc(db, `${ROOT}/users/${TEACHER.uid}`), {
        displayName: 'Norman actualizado'
      }));
      await assertFails(setDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}`), {
        displayName: 'Intento de acceso'
      }));

      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/records/record-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/records/record-other`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/users/${TEACHER.uid}/dailyReports/report-own`)));
      await assertFails(getDoc(doc(db, `${ROOT}/users/${OTHER_TEACHER.uid}/dailyReports/report-other`)));
    });

    await t.test('Gymusik: el alumno reserva lo propio y el profesor solo gestiona su asistencia', async () => {
      const studentDb = authenticated(testEnv, GYMUSIK_STUDENT);
      const reservationId = `gym-session-1_${GYMUSIK_STUDENT.id}`;
      const sessionRef = doc(studentDb, `${ROOT}/gymusikSessions/gym-session-1`);
      const reservationRef = doc(studentDb, `${ROOT}/gymusikReservations/${reservationId}`);

      await assertSucceeds(getDoc(doc(studentDb, `${ROOT}/gymusikSettings/main`)));
      await assertSucceeds(getDoc(doc(studentDb, `${ROOT}/gymusikMembers/${GYMUSIK_STUDENT.id}`)));
      await assertSucceeds(runTransaction(studentDb, async transaction => {
        const sessionSnapshot = await transaction.get(sessionRef);
        transaction.set(gymusikCreditRef(studentDb, APP_ID, GYMUSIK_STUDENT.id, '2026-10'), { studentId: GYMUSIK_STUDENT.id, studentEmail: GYMUSIK_STUDENT.email, month: '2026-10', reservationIds: [reservationId], lastReservationId: reservationId, revision: 1, updatedAt: 'test' });
        transaction.set(reservationRef, {
          sessionId: 'gym-session-1',
          sessionDate: '2026-10-03',
          sessionTime: '12:00',
          instrument: 'Guitarra',
          teacherName: 'Norman',
          teacherEmail: TEACHER.email,
          studentId: GYMUSIK_STUDENT.id,
          studentName: 'Usuario Gymusik',
          studentEmail: GYMUSIK_STUDENT.email,
          status: 'confirmed',
          creditMonth: '2026-10',
          creditConsumed: false,
          createdAt: '2026-10-01T10:00:00.000Z',
          updatedAt: '2026-10-01T10:00:00.000Z',
          createdBy: 'student'
        });
        transaction.update(sessionRef, {
          reservedCount: Number(sessionSnapshot.data().reservedCount || 0) + 1,
          waitlistCount: Number(sessionSnapshot.data().waitlistCount || 0),
          lastReservationId: reservationId,
          updatedAt: '2026-10-01T10:00:00.000Z'
        });
      }));

      const otherStudentDb = authenticated(testEnv, OTHER_STUDENT);
      await assertFails(getDoc(doc(otherStudentDb, `${ROOT}/gymusikReservations/${reservationId}`)));

      const teacherDb = authenticated(testEnv, TEACHER);
      await assertSucceeds(getDocs(query(
        collection(teacherDb, `${ROOT}/gymusikSessions`),
        where('teacherEmail', '==', TEACHER.email)
      )));
      await assertSucceeds(getDocs(query(
        collection(teacherDb, `${ROOT}/gymusikReservations`),
        where('teacherEmail', '==', TEACHER.email)
      )));
      await assertSucceeds(updateDoc(doc(teacherDb, `${ROOT}/gymusikReservations/${reservationId}`), {
        status: 'attended',
        attendanceMarkedAt: '2026-10-03T13:00:00.000Z',
        attendanceMarkedBy: TEACHER.email,
        creditConsumed: true,
        updatedAt: '2026-10-03T13:00:00.000Z'
      }));

      const otherTeacherDb = authenticated(testEnv, OTHER_TEACHER);
      await assertFails(getDoc(doc(otherTeacherDb, `${ROOT}/gymusikReservations/${reservationId}`)));
    });

    await t.test('administrador: conserva acceso completo y publica disponibilidad', async () => {
      const db = authenticated(testEnv, ADMIN);

      await assertSucceeds(getDocs(collection(db, `${ROOT}/students`)));
      await assertSucceeds(getDocs(collection(db, `${ROOT}/staffAccess`)));
      await assertSucceeds(getDoc(doc(db, `${ROOT}/roleData/adminProjection`)));
      await assertSucceeds(setDoc(doc(db, `${ROOT}/settings/global`), {
        adminSetting: true
      }));
      await assertSucceeds(setDoc(doc(db, `${ROOT}/adminOnly/new-document`), {
        createdBy: ADMIN.uid
      }));
      await assertSucceeds(setDoc(doc(db, 'publicData/classAvailability'), {
        locations: ['Tarragona', 'Reus']
      }));
    });
  } finally {
    await testEnv.cleanup();
  }
});
