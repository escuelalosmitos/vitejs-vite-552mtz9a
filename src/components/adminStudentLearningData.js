import { collection, doc, getDocFromServer, getDocsFromServer } from 'firebase/firestore';

const pageSize = 12;
const instrumentKey = value => String(value ?? '').trim().toLowerCase();

export function adminStudentLearningEntries(legacy, tasks, appId) {
  const archiveDates = new Map(tasks.filter(task => task.kind === 'archive')
    .map(task => [`${task.scope}~${task.id}`, task.archivedAt]));
  const displayEntry = (entry, id, archivedAt) => {
    if (typeof entry?.title !== 'string' || typeof entry.instrument !== 'string' || !entry.instrument.trim()) return null;
    const { title, instrument, notes, author, createdAt } = entry;
    return { id, title, instrument: instrument.trim(), notes, author, createdAt, archivedAt };
  };
  const migrated = (Array.isArray(legacy) ? legacy : []).flatMap(item => {
    const [root, app, users, owner, classes, classId, extra] = String(item?.classPath || '').split('/');
    if (root !== 'artifacts' || app !== appId || users !== 'users' || classes !== 'recurringClasses' || extra !== undefined
      || !owner || !classId || !item.id) return [];
    const id = `${owner}~${classId}~${item.id}`;
    return [displayEntry(item, id, archiveDates.has(id) ? archiveDates.get(id) : item.archivedAt)];
  });
  const current = tasks.filter(task => task.kind === 'task' && !task.withdrawnAt && task.scope && task.id)
    .map(task => displayEntry(task, `${task.scope}~${task.id}`, task.archivedAt));
  return [...migrated, ...current].filter(Boolean).sort((left, right) =>
    String(right.createdAt).localeCompare(String(left.createdAt)) || right.id.localeCompare(left.id));
}

export async function loadAdminStudentLearning(db, appId, studentId) {
  const student = doc(db, 'artifacts', appId, 'students', studentId);
  const [profile, tasks] = await Promise.all([
    getDocFromServer(student),
    getDocsFromServer(collection(student, 'learningTasks'))
  ]);
  if (!profile.exists()) throw new Error('No se encuentra la ficha del alumno.');
  const entries = adminStudentLearningEntries(profile.data().learningClassMigration, tasks.docs.map(item => item.data()), appId);
  const subjects = [...new Map(entries.map(({ instrument }) => [instrumentKey(instrument), instrument])).values()]
    .sort((left, right) => left.localeCompare(right, 'es'));
  return { entries, subjects };
}

export function adminStudentLearningPage(entries, subject, archived, cursor) {
  const filtered = entries.filter(entry => instrumentKey(entry.instrument) === instrumentKey(subject) && Boolean(entry.archivedAt) === archived);
  const start = cursor ? Number(cursor) : 0;
  const end = start + pageSize;
  return { entries: filtered.slice(start, end), cursor: end < filtered.length ? String(end) : '' };
}
