import { doc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { studentContactPhonePath } from './studentContactPhoneUtils.js';

export const invalidContactPhoneMessage = 'Introduce un número válido. Para números extranjeros, incluye el prefijo del país.';

export function contactPhoneData(phone) {
  const timestamp = serverTimestamp();
  return { phone, updatedAt: timestamp, crmSyncRequestedAt: timestamp, crmAgendaChecked: false };
}

export function saveNewStudentWithPhone(db, appId, studentId, student, phone, classUpdate) {
  const studentRef = doc(db, 'artifacts', appId, 'students', studentId);
  if (!phone && !classUpdate) return setDoc(studentRef, student);
  const batch = writeBatch(db);
  batch.set(studentRef, student);
  if (phone) batch.set(doc(db, studentContactPhonePath(appId, studentId)), contactPhoneData(phone));
  if (classUpdate) batch.update(classUpdate.ref, classUpdate.data);
  return batch.commit();
}
