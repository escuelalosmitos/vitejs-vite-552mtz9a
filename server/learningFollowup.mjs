import { createHash, randomUUID } from 'node:crypto';
import { cancelledServiceKeys } from '../src/components/fixedServicesUtils.js';
import { learningPilotClassPaths } from '../src/components/learningPilotScope.js';

const app = 'artifacts/default-app-id';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const validEntryId = value => typeof value === 'string' && (validId(value)
  || /^[A-Za-z0-9_-]{1,128}~[A-Za-z0-9_-]{1,128}~[A-Za-z0-9_-]{1,128}$/.test(value));
const classPattern = /^artifacts\/default-app-id\/users\/[A-Za-z0-9_-]+\/recurringClasses\/[A-Za-z0-9_-]+$/;
const normalize = value => String(value ?? '').trim().toLowerCase();
const subjectKey = subject => Buffer.from(normalize(subject)).toString('base64url');
const dayInSpain = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid', dateStyle: 'short' }).format();
const pageSize = 12;

export class LearningError extends Error {
  constructor(status, text) {
    super(text);
    this.status = status;
  }
}

const denied = () => new LearningError(403, 'Tu acceso a este recurso o ficha no está disponible.');
const invalid = () => new LearningError(400, 'Revisa los datos de la solicitud.');
const expiredSeat = (student, date) => student.scheduledBaja === true
  && (student.scheduledBajaEffectiveDate || student.bajaEffectiveDate || student.effectiveBajaDate || '9999') <= date;
const studentPath = studentId => `${app}/students/${studentId}`;
const entriesPath = (studentId, instrument) => `${studentPath(studentId)}/learningProfiles/${subjectKey(instrument)}/learningEntries`;
const mentionsDrive = text => /(?:drive|docs|drive\.usercontent)\.google\.com\//i.test(text);
const resourceTypes = new Set(['pdf', 'drive_folder', 'video', 'audio', 'document', 'link', 'other']);
const seatIsCurrent = (clase, student, studentId, date, singleClass = false) => (
  ((!clase.date && clase.isRecurring !== false) || (singleClass && clase.date === date))
  && !expiredSeat(student, date)
  && Array.isArray(clase.studentIds) && clase.studentIds.includes(studentId)
  && (clase.students || []).some(seat => {
    if ((seat.id || seat.studentId) !== studentId || seat.isRecovery || seat.isTemporaryRelocation
      || (!singleClass && (seat.isTemporary || seat.isPunctual || seat.temporaryRelocationId || seat.type === 'recovery' || seat.status === 'recovery'))
      || seat.pendingStart === true || normalize(seat.enrollmentStatus) === 'pending_start') return false;
    const start = seat.classStartDate || seat.scheduledStartDate || seat.startDate || student.classStartDate || student.startDate;
    const end = seat.classEndDate || seat.scheduledEndDate || seat.endDate || seat.until
      || student.classEndDate || student.endDate || (student.scheduledBaja && student.scheduledBajaClassEndDate);
    return (!start || start <= date) && (!end || end >= date);
  })
);

function readDriveId(input) {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:') return '';
    const id = url.hostname === 'drive.google.com'
      ? url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1] || url.searchParams.get('id')
      : url.hostname === 'docs.google.com'
        ? url.pathname.match(/^\/(?:document|spreadsheets|presentation)(?:\/u\/\d+)?\/d\/(?!e\/)([\w-]+)(?:\/|$)/)?.[1]
        : '';
    return validId(id) ? id : '';
  } catch {
    return '';
  }
}

function assignmentContent(params, requireLink = false) {
  const title = String(params.title || '').trim();
  const notes = String(params.notes || '').trim();
  const rawUrl = String(params.url || '').trim();
  if (!title || title.length > 120 || notes.length > 3000 || rawUrl.length > 2048 || (requireLink && !rawUrl)) {
    throw invalid();
  }
  if (mentionsDrive(`${title} ${notes}`)) {
    throw new LearningError(400, 'Pega el enlace de Drive en el campo Enlace.');
  }
  let url;
  if (rawUrl) {
    try { url = new URL(rawUrl); } catch { throw invalid(); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw invalid();
  }
  const isDrive = url && mentionsDrive(`${url.hostname.replace(/\.$/, '')}/`);
  const fileId = isDrive ? readDriveId(url.href) : '';
  if (isDrive && !fileId) throw new LearningError(400, 'Indica el enlace de un archivo restringido de Google Drive.');
  return { title, notes, url, fileId };
}

function taskResource(entry) {
  if (entry.fileId) return { hasProtectedResource: true };
  if (!entry.externalUrl) return {};
  try {
    const url = new URL(entry.externalUrl);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      && !mentionsDrive(`${url.hostname.replace(/\.$/, '')}/`)) return { externalUrl: url.href };
  } catch {
    // Los enlaces antiguos que no se pueden abrir se omiten.
  }
  return {};
}

const assignmentVersion = students => createHash('sha256').update(JSON.stringify(students
  .map(({ id, editVersion }) => [id, editVersion || ''])
  .sort(([left], [right]) => left.localeCompare(right)))).digest('hex');
const assignmentChanged = () => new LearningError(409, 'La asignación o sus destinatarios han cambiado. Actualiza la lista.');

function publicEntry(entry) {
  const { id, title, notes, instrument, author, createdAt, archivedAt, resourceType, audience, externalUrl, type } = entry;
  return { id, title, notes, instrument, author, createdAt, archivedAt, resourceType, audience, externalUrl, type };
}

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const reply = (data, status = 200, extra = {}) => Response.json(data, { status, headers: { ...headers, ...extra } });
const sessionCookie = 'los_mitos_recursos';
const fileSession = user => reply({ ok: true }, 200, {
  'Set-Cookie': `${sessionCookie}=${user.token}; Max-Age=300; Path=/api/seguimiento; HttpOnly; Secure; SameSite=Strict`
});

export function createLearningHandler({ store, drive, verifyToken, pilotStudentId, pilotReadOnly = false, migrationClassPath,
  migrationAssignments = false, schoolFollowup = false, schoolAssignments = false, date = dayInSpain, now = () => new Date() }) {
  const migrationClasses = learningPilotClassPaths(migrationClassPath);

  async function identify(request, media) {
    const header = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9._-]+)$/)?.[1];
    const cookie = (request.headers.get('cookie') || '').match(/(?:^|;\s*)los_mitos_recursos=([A-Za-z0-9._-]+)(?:;|$)/)?.[1];
    const token = media ? header || cookie : header;
    if (!token) throw new LearningError(401, 'Vuelve a iniciar sesión.');
    try {
      const user = await verifyToken(token);
      if (validId(user.uid) && /^[^\s/@]+@[^\s/@]+$/.test(user.email || '')) return { ...user, email: normalize(user.email), token };
    } catch { /* The token may have expired or belong to another Firebase project. */ }
    throw new LearningError(401, 'Vuelve a iniciar sesión.');
  }

  async function authorize(user, studentId, classPath, subject, enrollmentPath) {
    if (!validId(studentId)) throw invalid();
    const student = await store.get(`${app}/students/${studentId}`);
    if (!student) throw denied();
    if (classPath) {
      if (!classPattern.test(classPath)) throw invalid();
      const clase = await store.get(classPath);
      if (user.email === 'paco@escuelalosmitos.com' && clase?.subject) {
        return { staff: true, student, clase, subject: clase.subject, author: 'Administración' };
      }
      const staff = await classTeacher(user, clase);
      if (!clase.subject || normalize(student.globalStatus) === 'baja' || !seatIsCurrent(clase, student, studentId, date())) throw denied();
      return { staff: true, student, clase, subject: clase.subject, author: staff.teacherName || clase.teacher || 'Profesorado' };
    }

    await studentSession(user, studentId, student);
    if (schoolFollowup && typeof enrollmentPath === 'string' && classPattern.test(enrollmentPath)) {
      const enrollment = await store.get(enrollmentPath);
      if (enrollment && normalize(enrollment.subject) === normalize(subject) && seatIsCurrent(enrollment, student, studentId, date())) {
        return { staff: false, student, seats: [enrollment], subject };
      }
    }
    const classes = await store.classes(studentId);
    const seats = classes.filter(clase => classPattern.test(clase.path) && seatIsCurrent(clase, student, studentId, date()));
    return { staff: false, student, seats, subject };
  }

  async function studentSession(user, studentId, student) {
    const link = await store.get(`${app}/access/${user.uid}`);
    if (!student || link?.role !== 'student' || link.studentId !== studentId || normalize(link.email) !== user.email
      || link.portalEnabled === false || ['baja', 'impago'].includes(normalize(student.globalStatus))) throw denied();
  }

  async function classTeacher(user, clase, reader = store) {
    if (!clase) throw denied();
    if (user.email === 'paco@escuelalosmitos.com') return { teacherName: 'Administración' };
    const staff = await reader.get(`${app}/staffAccess/${user.email}`);
    if (staff?.role !== 'teacher' || normalize(staff.email) !== user.email) throw denied();
    const teaches = clase.teacherUid === user.uid || normalize(clase.teacherEmail) === user.email
      || (Array.isArray(clase.authorizedTeacherEmails) && clase.authorizedTeacherEmails.includes(user.email))
      || Boolean(staff.teacherNameLower && normalize(clase.teacher) === staff.teacherNameLower);
    if (!teaches) throw denied();
    return staff;
  }

  async function currentGroupStudents(clase, ids, reader) {
    const day = date();
    return (await Promise.all(ids.map(async id => {
      const student = await reader.get(studentPath(id));
      return student && !['baja', 'impago'].includes(normalize(student.globalStatus)) && seatIsCurrent(clase, student, id, day)
        ? { id, student } : null;
    }))).filter(Boolean);
  }

  async function assignResource(user, params) {
    const { classPath, requestId, targetScope, targetStudentIds = [] } = params;
    const type = resourceTypes.has(params.type) ? params.type : 'link';
    const targeted = targetScope === 'students';
    if (typeof classPath !== 'string' || !classPattern.test(classPath) || !validId(requestId)
      || !['class', 'students'].includes(targetScope) || !Array.isArray(targetStudentIds)
      || targetStudentIds.length > 499 || !targetStudentIds.every(validId)
      || targeted !== (targetStudentIds.length > 0)) throw invalid();
    const { title, notes, url, fileId } = assignmentContent(params, !schoolAssignments);

    const selected = [...new Set(targetStudentIds)].sort();
    const markerPath = `${classPath}/personalResourceAssignments/${requestId}`;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([user.uid, title, notes, url?.href || '', type, targetScope, selected]))
      .digest('hex');
    const repeat = saved => {
      if (saved.fingerprint !== fingerprint) {
        throw new LearningError(409, 'El envío original ya está guardado. Usa «Añadir recurso» para crear otro.');
      }
      return reply({ count: Number(saved.count) });
    };

    await classTeacher(user, await store.get(classPath));
    const existing = await store.get(markerPath);
    if (existing) return repeat(existing);
    const file = fileId ? await (migrationAssignments ? drive.verifyNew(fileId) : drive.check(fileId)) : null;

    return store.transaction(async transaction => {
      const clase = await transaction.get(classPath);
      const staff = await classTeacher(user, clase, transaction);
      const saved = await transaction.get(markerPath);
      if (saved) return repeat(saved);

      const instrument = String(clase.subject || '').trim();
      if (!instrument || instrument.length > 100 || clase.date || clase.isRecurring === false) throw invalid();
      const enrolled = [...new Set((clase.studentIds || []).filter(validId))];
      if (targeted && selected.some(id => !enrolled.includes(id))) throw denied();
      const candidates = targeted ? selected : enrolled;
      const recipients = await currentGroupStudents(clase, candidates, transaction);
      if (!recipients.length || recipients.length > 499 || (targeted && recipients.length !== selected.length)) {
        throw new LearningError(409, 'Revisa la selección. Los destinatarios deben tener una plaza vigente en esta clase.');
      }

      const entry = {
        id: requestId, title, notes, type, instrument, author: staff.teacherName || clase.teacher || 'Profesorado',
        authorUid: user.uid, classPath, createdAt: now().toISOString(), archivedAt: '',
        fileId, resourceType: file?.mimeType || '', externalUrl: fileId ? '' : url?.href || '', audience: 'class',
        ...(file?.proof && { driveProof: file.proof })
      };
      transaction.create(markerPath, {
        fingerprint, count: String(recipients.length),
        ...(schoolAssignments && url && { assignedAt: entry.createdAt })
      });
      for (const { id } of recipients) transaction.create(`${entriesPath(id, instrument)}/${requestId}`, entry);
      return reply({ count: recipients.length }, 201);
    });
  }

  async function manageAssignment(params, readClass) {
    const { action, classPath, entryId, version, targetStudentIds } = params;
    const withdrawing = action === 'withdrawAssignment';
    const [, , , owner, , classId] = classPath.split('/');
    if (!validEntryId(entryId) || !entryId.startsWith(`${owner}~${classId}~`)
      || typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version)) throw invalid();
    if (!withdrawing && (!Array.isArray(targetStudentIds) || !targetStudentIds.length
      || targetStudentIds.length > 499 || !targetStudentIds.every(validId))) throw invalid();

    await readClass(store);
    const content = withdrawing ? null : assignmentContent(params);
    const file = content?.fileId ? await drive.verifyNew(content.fileId) : null;
    const selected = new Set(withdrawing ? [] : targetStudentIds);
    const changedAt = now().toISOString();
    const editVersion = randomUUID();
    return store.transaction(async transaction => {
      const clase = await readClass(transaction);
      const enrolled = [...new Set((clase.studentIds || []).filter(validId))];
      const seats = await currentGroupStudents(clase, enrolled, transaction);
      const eligible = new Set(seats.map(({ id }) => id));
      if ([...selected].some(id => !eligible.has(id))) throw denied();

      const rows = await Promise.all(seats.map(async ({ id }) => ({
        id, task: await transaction.readAssignment(id, clase.subject, entryId, classPath)
      })));
      const recipients = rows.filter(({ task }) => task && !task.withdrawnAt);
      if (!recipients.length || version !== assignmentVersion(recipients.map(({ id, task }) => ({
        id, editVersion: task.editVersion
      })))) throw assignmentChanged();

      const latest = recipients.reduce((previous, row) =>
        (row.task.modifiedAt || '') > (previous.task.modifiedAt || '') ? row : previous).task;
      const fields = content && {
        title: content.title, notes: content.notes,
        resourceType: content.url ? file?.mimeType || '' : latest.resourceType,
        externalUrl: content.url ? (file ? '' : content.url.href) : latest.externalUrl || '',
        driveProof: content.url ? file?.proof : latest.driveProof,
        modifiedAt: changedAt, editVersion
      };
      for (const { id, task } of rows) {
        if (selected.has(id)) transaction.saveAssignment(id, clase.subject, latest, fields, task);
        else if (task && !task.withdrawnAt) transaction.withdrawAssignment(id, task, changedAt);
      }
      return reply({ count: withdrawing ? recipients.length : selected.size });
    });
  }

  async function groupTasks(user, params) {
    const { action, classPath, entryId, targetStudentIds } = params;
    if (!schoolAssignments || pilotReadOnly || pilotStudentId) throw denied();
    if (typeof classPath !== 'string' || !classPattern.test(classPath)) throw invalid();
    const readClass = async reader => {
      const clase = await reader.get(classPath);
      await classTeacher(user, clase, reader);
      if (!clase.subject || clase.date || clase.isRecurring === false) throw invalid();
      return clase;
    };

    if (action === 'listGroupTasks') {
      const clase = await readClass(store);
      const ids = [...new Set((clase.studentIds || []).filter(validId))];
      const seats = await currentGroupStudents(clase, ids, store);
      const entriesByStudent = await Promise.all(seats.map(async ({ id }) => ({
        id, entries: await store.classEntries(entriesPath(id, clase.subject), classPath)
      })));
      const groups = new Map();
      for (const { id, entries } of entriesByStudent) {
        for (const entry of entries) {
          if (!groups.has(entry.id)) {
            groups.set(entry.id, { id: entry.id, title: entry.title, createdAt: entry.createdAt, students: [], latest: entry, versions: [] });
          }
          const group = groups.get(entry.id);
          if ((entry.modifiedAt || '') > (group.latest.modifiedAt || '')) {
            group.latest = entry;
            group.title = entry.title;
          }
          group.students.push({ id, archived: Boolean(entry.archivedAt), ...taskResource(entry) });
          group.versions.push({ id, editVersion: entry.editVersion });
        }
      }
      const tasks = [...groups.values()]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id));
      return reply({
        tasks: tasks.map(({ latest, versions, ...group }) => group.id.includes('~') ? {
          ...group, edit: { version: assignmentVersion(versions), notes: latest.notes || '' }
        } : group),
        eligibleStudentIds: seats.map(({ id }) => id)
      });
    }

    if (action === 'editAssignment' || action === 'withdrawAssignment') return manageAssignment(params, readClass);

    if (!validEntryId(entryId) || !Array.isArray(targetStudentIds) || !targetStudentIds.length
      || targetStudentIds.length > 499 || !targetStudentIds.every(validId)) throw invalid();
    const ids = [...new Set(targetStudentIds)];
    await classTeacher(user, await store.get(classPath));
    const archivedAt = now().toISOString();
    return store.transaction(async transaction => {
      const clase = await readClass(transaction);
      if (!ids.every(id => clase.studentIds?.includes(id))) throw denied();
      const seats = await currentGroupStudents(clase, ids, transaction);
      if (seats.length !== ids.length) throw denied();
      await Promise.all(seats.map(({ id, student }) =>
        transaction.setArchived(id, student, clase.subject, entryId, archivedAt, classPath)));
      return reply({ count: seats.length });
    });
  }

  async function classMaterial(request, user, params, media) {
    const { classPath, studentId, entryId } = params;
    if (!classPattern.test(classPath)) throw invalid();
    const clase = await store.get(classPath);
    if (!clase) throw denied();
    const path = `${classPath}/protectedLearningFiles`;
    if (!media) {
      await classTeacher(user, clase);
      const fileId = readDriveId(params.driveUrl);
      if (!fileId) throw invalid();
      const file = await drive.check(fileId);
      const id = randomUUID();
      await store.create(path, { id, fileId, resourceType: file.mimeType });
      return reply({ id }, 201);
    }

    if (!validId(entryId)) throw invalid();
    const resource = clase.resources?.find(resource => resource.protectedFileId === entryId);
    if (!resource) throw denied();
    if (studentId) {
      if (!validId(studentId)) throw invalid();
      const student = await store.get(`${app}/students/${studentId}`);
      await studentSession(user, studentId, student);
      if (!seatIsCurrent(clase, student, studentId, date(), true) || resource.visibleToStudents === false
        || resource.targetScope === 'teachers' || (resource.targetScope === 'students'
          && !resource.targetStudentIds?.includes(studentId))) throw denied();
    } else await classTeacher(user, clase);
    return protectedFile(request, await store.get(`${path}/${entryId}`));
  }

  async function hasMitoverso(access, studentId) {
    if (access.student.hasMitoverso !== true) return false;
    const cancellations = await store.cancellations(studentId);
    return !cancellations.some(gestion => {
      const effective = gestion.scheduledEffectiveDate || gestion.bajaEffectiveDate;
      return gestion.status === 'completado' && !gestion.consolidatedAt && effective && effective <= date()
        && cancelledServiceKeys(gestion, access.student).includes('mitoverso');
    });
  }

  const teachesInstrument = (access, instrument) => access.seats.some(clase => normalize(clase.subject) === normalize(instrument));

  async function protectedFile(request, entry) {
    if (!entry?.fileId) throw new LearningError(404, 'Este recurso ya no está disponible.');
    const file = await drive.check(entry.fileId, entry.driveProof);
    const range = request.headers.get('range');
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
      throw new LearningError(416, 'Rango de archivo no válido.');
    }
    const upstream = await drive.open(entry.fileId, range, request.signal, file);
    if (upstream.status === 416) return new Response(null, { status: 416, headers });
    if (![200, 206].includes(upstream.status)) throw new LearningError(404, 'Este recurso ya no está disponible.');
    // The browser's native audio player requests this same protected URL again.
    const audioPolicy = file.mimeType.startsWith('audio/') ? "; media-src 'self'" : '';
    const responseHeaders = new Headers({
      ...headers, 'Content-Type': file.mimeType, 'Content-Disposition': 'inline',
      'Content-Security-Policy': `default-src 'none'; frame-ancestors 'self'${audioPolicy}`
    });
    for (const header of ['content-range', 'accept-ranges']) {
      if (upstream.headers.has(header)) responseHeaders.set(header, upstream.headers.get(header));
    }
    if (!upstream.headers.has('content-encoding') && upstream.headers.has('content-length')) {
      responseHeaders.set('content-length', upstream.headers.get('content-length'));
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  }

  return async request => {
    try {
      const media = request.method === 'GET';
      if (!media && request.method !== 'POST') return reply({ error: 'Método no permitido.' }, 405, { Allow: 'GET, POST' });
      const params = media ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
      if (!params || typeof params !== 'object') throw invalid();
      if (!media && params.action === 'closeSession') return reply({ ok: true }, 200, {
        'Set-Cookie': `${sessionCookie}=; Max-Age=0; Path=/api/seguimiento; HttpOnly; Secure; SameSite=Strict`
      });
      const user = await identify(request, media);
      if (!media && ['crmSubjects', 'crmList'].includes(params.action)) {
        const { studentId, subject, archived, cursor, action } = params;
        if (user.email !== 'paco@escuelalosmitos.com' || pilotReadOnly
          || (pilotStudentId && studentId !== pilotStudentId)) throw denied();
        if (!validId(studentId)) throw invalid();
        if (!await store.get(studentPath(studentId))) throw denied();
        if (action === 'crmSubjects') {
          const subjects = new Map();
          for (const value of await store.listSubjects(studentId)) {
            const key = normalize(value);
            if (typeof value === 'string' && key && key.length <= 100 && !subjects.has(key)) subjects.set(key, value.trim());
          }
          return reply({ subjects: [...subjects.values()].sort((left, right) => left.localeCompare(right, 'es')) });
        }
        if (typeof subject !== 'string' || !normalize(subject) || subject.length > 100 || typeof archived !== 'boolean') throw invalid();
        const page = await store.list(entriesPath(studentId, subject), pageSize, cursor, archived, undefined, true);
        return reply({ entries: page.items.map(publicEntry), cursor: page.cursor });
      }
      const sessionRequested = !media && params.action === 'session';
      if (sessionRequested && params.entryId === undefined) return fileSession(user);
      if (sessionRequested && !migrationClassPath) throw denied();

      const inPilotClass = migrationClasses.has(params.classPath);
      const groupAction = ['listGroupTasks', 'archiveGroupTask', 'editAssignment', 'withdrawAssignment'].includes(params.action);
      const migrationWrite = (params.action === 'assignResource' || params.action === 'archive')
        && (schoolAssignments || (migrationAssignments && user.email === 'paco@escuelalosmitos.com' && inPilotClass));
      if ((pilotReadOnly || migrationClassPath) && !media && !sessionRequested && params.action !== 'list'
        && !migrationWrite && !groupAction) throw denied();
      if (migrationClassPath && (params.source === 'class'
        || (params.classPath && !inPilotClass && !(schoolFollowup && classPattern.test(params.classPath))))) throw denied();
      if (pilotStudentId) {
        if (!media && params.action === 'assignResource') {
          if (params.targetScope !== 'students' || !Array.isArray(params.targetStudentIds)
            || params.targetStudentIds.length !== 1 || params.targetStudentIds[0] !== pilotStudentId) throw denied();
        } else if (params.studentId !== pilotStudentId || params.source === 'class' || params.action === 'protectClass') {
          throw denied();
        }
      }

      if ((media && params.source === 'class') || (!media && params.action === 'protectClass')) {
        return await classMaterial(request, user, params, media);
      }
      if (!media && params.action === 'assignResource') return await assignResource(user, params);
      if (!media && groupAction) return await groupTasks(user, params);
      const { studentId, classPath, subject, entryId, action } = params;
      if (!media && migrationWrite && action === 'archive') {
        if (!validId(studentId) || !validEntryId(entryId) || !classPattern.test(classPath || '') || typeof params.archived !== 'boolean') throw invalid();
        await classTeacher(user, await store.get(classPath));
        return await store.transaction(async transaction => {
          const [student, clase] = await Promise.all([transaction.get(studentPath(studentId)), transaction.get(classPath)]);
          await classTeacher(user, clase, transaction);
          if (!student || !clase?.subject || ['baja', 'impago'].includes(normalize(student.globalStatus))
            || !seatIsCurrent(clase, student, studentId, date())) throw denied();
          const archivedAt = params.archived ? now().toISOString() : '';
          const entry = await transaction.setArchived(studentId, student, clase.subject, entryId, archivedAt, classPath);
          return reply({ entry: publicEntry(entry) });
        });
      }
      const access = await authorize(user, studentId, classPath, subject, params.enrollmentPath);
      const instrument = String(access.subject || '').trim();
      if (!instrument || instrument.length > 100) throw invalid();
      const entries = entriesPath(studentId, instrument);

      if (media || sessionRequested) {
        if (!validEntryId(entryId)) throw invalid();
        const entry = await store.get(`${entries}/${entryId}`, classPath);
        if (!entry) throw denied();
        if (!access.staff && !(entry.audience === 'mitoverso'
          ? await hasMitoverso(access, studentId)
          : teachesInstrument(access, entry.instrument))) throw denied();
        if (sessionRequested) {
          if (!entry.fileId || !entry.resourceType?.startsWith('video/')) throw denied();
          return fileSession(user);
        }
        return await protectedFile(request, entry);
      }
      if (action === 'list') {
        const hasClass = access.staff || teachesInstrument(access, instrument);
        const canUseMitoverso = access.staff || await hasMitoverso(access, studentId);
        if (!hasClass && !canUseMitoverso) throw denied();
        const page = await store.list(entries, pageSize, params.cursor, params.archived === true, classPath);
        const rows = page.items.filter(entry => entry.audience === 'mitoverso' ? canUseMitoverso : hasClass);
        return reply({ entries: rows.map(publicEntry), cursor: page.cursor });
      }
      if (!access.staff) throw denied();
      if (action === 'add') {
        const title = String(params.title || '').trim();
        const notes = String(params.notes || '').trim();
        const driveUrl = String(params.driveUrl || '').trim();
        if (!validId(params.requestId) || !title || title.length > 120 || notes.length > 3000 || driveUrl.length > 500) throw invalid();
        if (mentionsDrive(`${title} ${notes}`)) {
          throw new LearningError(400, 'Pega el enlace de Drive en el campo del recurso protegido.');
        }
        let fileId = driveUrl ? readDriveId(driveUrl) : '';
        if (driveUrl && !fileId) throw new LearningError(400, 'Indica el enlace de un archivo de Google Drive.');
        if (params.classResourceId) {
          if (driveUrl || !validId(params.classResourceId)) {
            throw new LearningError(400, 'Elige un recurso de la clase o pega un enlace de Drive.');
          }
          const resource = access.clase.resources?.find(item => item.id === params.classResourceId);
          if (resource?.targetScope === 'teachers' || resource?.visibleToStudents === false) throw denied();
          if (resource?.targetScope === 'students' && !resource.targetStudentIds?.includes(studentId)) throw denied();
          fileId = validId(resource?.protectedFileId)
            ? (await store.get(`${classPath}/protectedLearningFiles/${resource.protectedFileId}`))?.fileId
            : readDriveId(resource?.url);
          if (!fileId) throw new LearningError(404, 'El recurso de la clase ya no está disponible.');
        }
        const resourceType = fileId ? (await drive.check(fileId)).mimeType : '';
        const entry = {
          id: params.requestId, title, notes, instrument, author: access.author,
          authorUid: user.uid, classPath, createdAt: now().toISOString(),
          archivedAt: '', fileId, resourceType, audience: 'class'
        };
        try {
          await store.create(entries, entry);
        } catch (error) {
          if (error.code !== 409) throw error;
          const previous = await store.get(`${entries}/${entry.id}`);
          if (!previous || !['authorUid', 'title', 'notes', 'fileId', 'classPath'].every(key => previous[key] === entry[key])) {
            throw new LearningError(409, 'Hay una anotación distinta con esta referencia. Abre otra anotación.');
          }
          return reply({ entry: publicEntry(previous) });
        }
        return reply({ entry: publicEntry(entry) }, 201);
      }
      if (action === 'archive' && validId(entryId) && typeof params.archived === 'boolean') {
        const path = `${entries}/${entryId}`;
        const entry = await store.get(path);
        if (!entry) throw new LearningError(404, 'No se encuentra la entrada.');
        const archivedAt = params.archived ? entry.archivedAt || now().toISOString() : '';
        await store.update(path, { archivedAt });
        return reply({ entry: publicEntry({ ...entry, archivedAt }) });
      }
      throw invalid();
    } catch (error) {
      if (error instanceof LearningError) {
        // A resource opened in a browser tab should display a readable message.
        if (request.method === 'GET' && request.headers.get('accept')?.includes('text/html')) {
          return new Response(error.message, { status: error.status, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return reply({ error: error.message }, error.status);
      }
      console.error('Error de seguimiento', error?.phase || '', error?.code || error?.name);
      return reply({ error: 'No se ha podido completar la operación. Inténtalo de nuevo.' }, 503);
    }
  };
}
