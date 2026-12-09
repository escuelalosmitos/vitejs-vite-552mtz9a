import { getLocalDayOfWeekFromDate } from './payrollVacationUtils.js';
import { buildPublicClassSelectionId, compareClassWeekdayAndTime } from './classExpansionUtils.js';

export function formatSchoolTimestamp(value) {
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value || NaN);
  if (!Number.isFinite(date.getTime())) return '';
  const dateOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  return new Intl.DateTimeFormat('es-ES', {
    timeZone: 'Europe/Madrid', day: '2-digit', month: 'short', year: 'numeric',
    ...(dateOnly ? {} : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  }).format(date);
}

export function describeCancellation({ classes, services = [], keeps = [], complete = false }) {
  const cancelled = [classes, ...services].filter(Boolean).join(' · ');
  return [
    complete ? 'Baja completa de la escuela' : '',
    cancelled && `Se cancela · ${cancelled}`,
    keeps.length && `Se conserva · ${keeps.join(' · ')}`
  ].filter(Boolean).join('\n');
}

export function getRoomCollisionDate(existing, proposed, today) {
  const existingDate = existing.date || existing.specificDate || '';
  const proposedDate = proposed.isRecurring === false ? proposed.specificDate : '';
  if (existing.isRecurring === false || existing.date) {
    if (!existingDate) return '';
    return (proposedDate ? existingDate === proposedDate
      : existingDate >= today && getLocalDayOfWeekFromDate(existingDate) === Number(proposed.dayOfWeek))
      ? existingDate : '';
  }
  if (proposedDate) return getLocalDayOfWeekFromDate(proposedDate) === Number(existing.dayOfWeek) ? proposedDate : '';
  return Number(existing.dayOfWeek) === Number(proposed.dayOfWeek) ? today : '';
}

export const compareClassOptions = compareClassWeekdayAndTime;

export function getProfitabilityFollowups(classes, { today, endDateFor, estimate, membersFor }) {
  const followups = [];
  for (const clase of classes) {
    if (!clase.refPath) continue;
    const dates = [...new Set((clase.students || []).map(endDateFor).filter(Boolean))].sort();
    for (const date of dates) {
      if (date < today) continue;
      const before = estimate(clase, date, false);
      const after = estimate(clase, date, true);
      if (!before?.isClassOperative || before.beneficio < 0 || !after?.isClassOperative || after.beneficio >= 0) continue;
      const members = membersFor(clase, date);
      if (!members.length) continue;
      followups.push({
        id: `rentabilidad-${buildPublicClassSelectionId(clase.refPath)}`,
        date, margin: after.beneficio, clase, members
      });
      break;
    }
  }
  return followups;
}
