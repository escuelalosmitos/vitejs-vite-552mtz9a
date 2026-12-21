import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { isExpansionDate, isPublicExpansionSeat } from './classExpansionUtils.js';
import { getSchoolDate } from './vacationChallengeUtils.js';

export const isStudentClassBaja = gestion => gestion.type === 'baja'
  && gestion.cancelClasses !== false && Boolean(gestion.studentId)
  && gestion.studentVisible !== false && !String(gestion.source || '').startsWith('manual_admin');

export const getBajaEffectiveDate = gestion => gestion.scheduledEffectiveDate
  || gestion.bajaEffectiveDate || gestion.effectiveDate || gestion.scheduledBajaEffectiveDate || '';

export const hasBajaStarted = gestion => Boolean(gestion.bajaTadosiStartedAt
  || gestion.tadosiDone || gestion.tadosiDoneAt
  || ['tadosi_hecho', 'listo_ejecucion', 'programado'].includes(gestion.workflowStatus));

export function getStudentBajaAction(gestion, today) {
  if (!isStudentClassBaja(gestion) || gestion.bajaRevocationStatus || gestion.consolidatedAt
    || gestion.workflowStatus === 'consolidado') return '';
  if (gestion.status === 'pendiente') {
    return Number(today.slice(8)) <= 19 && !hasBajaStarted(gestion) ? 'withdraw' : 'request';
  }
  const effectiveDate = getBajaEffectiveDate(gestion);
  return ['completado', 'programada', 'programado'].includes(gestion.status)
    && isExpansionDate(effectiveDate) && today < effectiveDate ? 'request' : '';
}

export function submitStudentBajaAction({ db, appId, gestionId, studentId, action }) {
  const ref = doc(db, 'artifacts', appId, 'gestiones', gestionId);
  return runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    const gestion = snapshot.data();
    if (!gestion || gestion.studentId !== studentId || getStudentBajaAction(gestion, getSchoolDate()) !== action) {
      throw new Error('El trámite ha cambiado. Revisa su estado en Inicio.');
    }
    transaction.update(ref, action === 'withdraw' ? {
      status: 'cancelado', bajaRevocationStatus: 'withdrawn', bajaRevocationAt: serverTimestamp(),
    } : {
      bajaRevocationStatus: 'requested', bajaRevocationAt: serverTimestamp(),
    });
  });
}

export function restoreBajaSeat(clase, gestionId, studentId, effectiveDate) {
  const entries = clase.students || [];
  const matches = entries.filter(entry => entry.id === studentId && entry.scheduledGestionId === gestionId
    && ['baja_total', 'baja_parcial'].includes(entry.scheduledEndReason));
  if (matches.length !== 1) throw new Error('Ha cambiado la matrícula original. Revisa esta clase antes de anular la baja.');
  const updated = entries.map(entry => {
    if (entry !== matches[0]) return entry;
    const { classEndDate, scheduledEndDate, scheduledEndReason, scheduledGestionId, scheduledAt, scheduledBy, ...restored } = entry;
    return restored;
  });
  const startsBy = entry => entry.classStartDate || entry.startDate || '';
  const dates = new Set([effectiveDate, ...updated.map(startsBy).filter(date => date > effectiveDate && isExpansionDate(date))]);
  const capacity = Number(clase.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || [...dates].some(date => updated.filter(entry =>
    isPublicExpansionSeat(entry, {}, date) && (!isExpansionDate(startsBy(entry)) || startsBy(entry) <= date)
  ).length > capacity)) {
    throw new Error('La plaza ya está comprometida. Revisa el aforo y las altas futuras de la clase.');
  }
  return updated;
}
