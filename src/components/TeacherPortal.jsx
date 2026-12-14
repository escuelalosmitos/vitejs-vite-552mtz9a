import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  ClipboardList, History, BarChart3, Check, X, AlertCircle, Save, Mail, 
  Trash2, Calendar, Clock, User, Music, RefreshCw, Play, 
  MessageSquare, LogOut, CornerDownRight, BookOpen, CalendarOff, Ticket, 
  Snowflake, Timer, Palmtree, PartyPopper, Coffee, MapPin, Bell, UserMinus, 
  RefreshCcw, PlusCircle, CheckCircle, ShieldAlert, LayoutGrid, FileText, Ghost,
  Megaphone, Send, Link as LinkIcon, ChevronLeft, ChevronRight
} from 'lucide-react';
import { collection, query, where, orderBy, limit, documentId, getDocs, getDocsFromServer, onSnapshot, doc, setDoc, deleteDoc, updateDoc, collectionGroup, runTransaction } from 'firebase/firestore';
import { calculateVacationPayroll, getLocalDayOfWeekFromDate } from './payrollVacationUtils';
import { createRecoveryCapacityStore } from './recoveryCapacityStore.js';
import { readRecoveryAttendance } from './recoveryAttendance.js';
import GymusikTeacher from './GymusikTeacher';
import { retainGestionForAttendance, getMatchingAbsenceGestiones, getRelatedAbsenceTickets, getAbsenceAttendanceUpdate, findRecordedPresentAbsence } from './absenceAttendanceUtils.js';
import { reconcileAttendedAbsence } from './absenceAttendanceReconciliation.js';
import StudentLearningFollowup from './StudentLearningFollowup.jsx';
import ClassLearningGroupTasks from './ClassLearningGroupTasks.jsx';
import LearningTaskForm from './LearningTaskForm.jsx';
import { isGoogleDriveLink, learningFollowupEnabled, learningMigrationClasses, learningMigrationClassPath, learningPilotAssignmentsEnabled, learningSchoolFollowup, openFollowupFile, requestFollowup } from './learningFollowupClient.js';

const INSTRUMENTOS = ["Guitarra", "Canto", "Teclado", "Batería", "Bajo", "Ukelele", "Armónica", "Sensibilización", "Violín"];
const LEGACY_CENTER_NAMES = ["Tarragona", "Reus"];
const LEGACY_ROOM_NAMES = ["Sala 1", "Sala 2", "Sala 3"];
const CLOSING_CHECKLIST_START_DATE = '2026-09-01';

const normalizeTicketSubject = (value = '') => String(value || '').trim();
const isFlexibleRecoveryTicket = (ticket = {}) => {
  const subject = normalizeTicketSubject(ticket.subject).toLocaleLowerCase('es');
  return ticket.isGift === true || ticket.subjectScope === 'any' || !subject || subject === 'cortesía escuela';
};
const ticketMatchesSubject = (ticket = {}, subject = '') => (
  isFlexibleRecoveryTicket(ticket)
  || normalizeTicketSubject(ticket.subject).toLocaleLowerCase('es') === normalizeTicketSubject(subject).toLocaleLowerCase('es')
);

const normalizeConfigId = (value = '', fallback = 'item') => {
  const normalized = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || fallback;
};

const uniqueStrings = (values = []) => [...new Set((values || [])
  .map(value => String(value || '').trim())
  .filter(Boolean))];

const getLogicalClassKey = (classData = {}) => String(
  classData.id || classData.classId || classData.refPath || ''
).trim();

const getRecordVersion = (record = {}) => {
  const timestamp = Date.parse(record.savedAt || record.updatedAt || record.completedAt || '');
  if (Number.isFinite(timestamp)) return timestamp;
  const numericId = Number(record.id);
  return Number.isFinite(numericId) ? numericId : 0;
};

const dedupeAttendanceRecords = (recordsList = []) => {
  const bySession = new Map();

  (recordsList || []).forEach((record, index) => {
    const classId = String(record?.classId || '').trim();
    const recordDate = String(record?.date || '').trim();
    const sessionKey = classId && recordDate
      ? `${recordDate}|${classId}`
      : `record|${record?.refPath || record?.id || index}`;
    const previous = bySession.get(sessionKey);
    if (!previous || getRecordVersion(record) >= getRecordVersion(previous)) {
      bySession.set(sessionKey, record);
    }
  });

  return [...bySession.values()];
};

const buildAttendanceRecordId = (session = {}, sessionDate = '') => {
  const classKey = session.classId || session.id || session.refPath || `${session.time || 'hora'}-${session.subject || 'clase'}`;
  return `attendance-${normalizeConfigId(sessionDate, 'fecha')}-${normalizeConfigId(classKey, 'clase')}`;
};

const DEFAULT_CENTERS = LEGACY_CENTER_NAMES.map(name => ({
  id: normalizeConfigId(name, 'sede'),
  name,
  aliases: [],
  status: 'active',
  holidays: [],
  rooms: LEGACY_ROOM_NAMES.map(roomName => ({
    id: normalizeConfigId(roomName, 'sala'),
    name: roomName,
    aliases: [],
    active: true
  }))
}));

const getLegacyCenterHolidays = (center = {}, legacySettings = {}) => {
  const centerId = normalizeConfigId(center.id || center.name, 'sede');
  if (centerId === 'tarragona') return legacySettings.festivosTarragona || [];
  if (centerId === 'reus') return legacySettings.festivosReus || [];
  return legacySettings.centerHolidays?.[centerId] || [];
};

const normalizeCenters = (rawCenters = [], legacySettings = {}) => {
  const hasConfiguredCenters = Array.isArray(rawCenters) && rawCenters.length > 0;
  const source = hasConfiguredCenters ? rawCenters : DEFAULT_CENTERS;

  return source.map((rawCenter, centerIndex) => {
    const name = String(rawCenter?.name || LEGACY_CENTER_NAMES[centerIndex] || `Sede ${centerIndex + 1}`).trim();
    const id = normalizeConfigId(rawCenter?.id || name, `sede-${centerIndex + 1}`);
    const rawRooms = Array.isArray(rawCenter?.rooms) && rawCenter.rooms.length > 0
      ? rawCenter.rooms
      : LEGACY_ROOM_NAMES.map(roomName => ({ name: roomName }));

    return {
      ...rawCenter,
      id,
      name,
      aliases: uniqueStrings(rawCenter?.aliases || []),
      status: ['draft', 'active', 'inactive'].includes(rawCenter?.status) ? rawCenter.status : 'active',
      holidays: uniqueStrings(
        hasConfiguredCenters
          ? (rawCenter?.holidays || legacySettings.centerHolidays?.[id] || [])
          : getLegacyCenterHolidays({ id, name }, legacySettings)
      ),
      rooms: rawRooms.map((rawRoom, roomIndex) => ({
        ...rawRoom,
        id: normalizeConfigId(rawRoom?.id || rawRoom?.name, `sala-${roomIndex + 1}`),
        name: String(rawRoom?.name || `Sala ${roomIndex + 1}`).trim(),
        aliases: uniqueStrings(rawRoom?.aliases || []),
        active: rawRoom?.active !== false
      }))
    };
  });
};

const findCenterByValue = (centers = [], value = '') => {
  const normalizedValue = normalizeConfigId(value, '');
  const plainValue = String(value || '').trim().toLocaleLowerCase('es');
  return (centers || []).find(center => (
    center.id === value
    || normalizeConfigId(center.id, '') === normalizedValue
    || String(center.name || '').trim().toLocaleLowerCase('es') === plainValue
    || (center.aliases || []).some(alias => String(alias || '').trim().toLocaleLowerCase('es') === plainValue)
  )) || null;
};

const findRoomByValue = (center, value = '') => {
  if (!center) return null;
  const normalizedValue = normalizeConfigId(value, '');
  const plainValue = String(value || '').trim().toLocaleLowerCase('es');
  return (center.rooms || []).find(room => (
    room.id === value
    || normalizeConfigId(room.id, '') === normalizedValue
    || String(room.name || '').trim().toLocaleLowerCase('es') === plainValue
    || (room.aliases || []).some(alias => String(alias || '').trim().toLocaleLowerCase('es') === plainValue)
  )) || null;
};

const CLASS_RESOURCE_TYPES = [
  { value: 'pdf', label: 'PDF' },
  { value: 'drive_folder', label: 'Carpeta Drive' },
  { value: 'video', label: 'Vídeo' },
  { value: 'audio', label: 'Audio' },
  { value: 'document', label: 'Documento' },
  { value: 'link', label: 'Enlace' },
  { value: 'other', label: 'Otro' }
];

const EMPTY_RESOURCE_FORM = {
  id: null,
  title: '',
  url: '',
  type: 'pdf',
  targetScope: 'class',
  targetStudentIds: [],
  notes: ''
};

const getClassResourceTypeLabel = (type = 'link') => CLASS_RESOURCE_TYPES.find(t => t.value === type)?.label || 'Recurso';


const PLANNING_GESTION_TYPES = new Set(["baja", "mantenimiento", "reactivar_plaza", "cambio_horario", "ampliar_clases"]);

const PLANNING_GESTION_LABELS = {
  baja: 'Baja pendiente',
  mantenimiento: 'Mantenimiento pendiente',
  reactivar_plaza: 'Fin mantenimiento pendiente',
  cambio_horario: 'Cambio pendiente',
  ampliar_clases: 'Ampliación pendiente'
};

const PLANNING_GESTION_STYLE = {
  baja: 'bg-red-50 text-red-700 border-red-200',
  mantenimiento: 'bg-blue-50 text-blue-700 border-blue-200',
  reactivar_plaza: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cambio_horario: 'bg-violet-50 text-violet-700 border-violet-200',
  ampliar_clases: 'bg-amber-50 text-amber-800 border-amber-200'
};

const TEACHER_TASK_REQUEST_TYPES = [
  { value: 'clase_puntual', label: 'Crear clase puntual' },
  { value: 'material', label: 'Material o aula' },
  { value: 'alumno', label: 'Alumno o familia' },
  { value: 'horario', label: 'Horario o agenda' },
  { value: 'incidencia', label: 'Incidencia' },
  { value: 'otro', label: 'Otra petición' }
];

const TEACHER_TASK_STATUS_LABELS = {
  pendiente: 'Pendiente',
  en_revision: 'En revisión',
  en_curso: 'En curso',
  completada: 'Completada',
  resuelta: 'Resuelta',
  rechazada: 'Rechazada',
  cancelada: 'Cancelada'
};

const TEACHER_TASK_STATUS_STYLE = {
  pendiente: 'bg-amber-50 text-amber-800 border-amber-200',
  en_revision: 'bg-blue-50 text-blue-700 border-blue-200',
  en_curso: 'bg-violet-50 text-violet-700 border-violet-200',
  completada: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  resuelta: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  rechazada: 'bg-red-50 text-red-700 border-red-200',
  cancelada: 'bg-zinc-50 text-zinc-500 border-zinc-200'
};

const TEACHER_TASK_OPEN_STATUSES = new Set(['pendiente', 'en_revision', 'en_curso']);
const TEACHER_TASK_CLOSED_STATUSES = new Set(['completada', 'resuelta', 'rechazada', 'cancelada']);

const isAdminAssignmentTask = (task = {}) => (
  task.type === 'admin_assignment' ||
  task.type === 'admin_to_teacher' ||
  task.direction === 'admin_to_teacher'
);

const isTeacherTaskOpen = (task = {}) => TEACHER_TASK_OPEN_STATUSES.has(task.status || 'pendiente');
const isTeacherTaskClosed = (task = {}) => TEACHER_TASK_CLOSED_STATUSES.has(task.status || '');

const getPlanningGestionLabel = (gestion = {}) => PLANNING_GESTION_LABELS[gestion.type] || 'Gestión pendiente';
const getPlanningGestionStyle = (gestion = {}) => PLANNING_GESTION_STYLE[gestion.type] || 'bg-zinc-50 text-zinc-700 border-zinc-200';

const isFixedClassStudent = (studentEntry = {}) => !(
  studentEntry?.isRecovery === true ||
  studentEntry?.isTemporary === true ||
  studentEntry?.isPunctual === true ||
  studentEntry?.isTemporaryRelocation === true ||
  Boolean(studentEntry?.temporaryRelocationId) ||
  studentEntry?.type === 'recovery' ||
  studentEntry?.status === 'recovery'
);

const DEFAULT_DEAD_HOUR_TASKS = [
  'Ordenar y revisar material del aula',
  'Preparar ejercicios personalizados para alumnos',
  'Actualizar notas de seguimiento en la ficha interna',
  'Revisar repertorio y propuestas para próximas clases',
  'Organizar el aula y comprobar instrumentos/equipos',
  'Grabar o preparar material didáctico breve'
];

const getDayOfWeek = (dateString) => {
  if (!dateString) return 0;
  const [year, month, day] = dateString.split('-');
  return new Date(year, month - 1, day).getDay();
};

const getDayName = (dayIndex) => {
  const days = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  return days[dayIndex];
};

const formatDateSpanish = (dateString) => {
  if (!dateString) return '';
  return dateString.split('-').reverse().join('/');
};

const getSafeAnnouncementUrl = (url = '') => {
  const cleanUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return '';
  return cleanUrl;
};

const getTeacherTaskStatusLabel = (status = 'pendiente') => TEACHER_TASK_STATUS_LABELS[status] || 'Pendiente';
const getTeacherTaskStatusStyle = (status = 'pendiente') => TEACHER_TASK_STATUS_STYLE[status] || TEACHER_TASK_STATUS_STYLE.pendiente;

const normalizeStudentClassDate = (value) => String(value || '').trim();

const getStudentClassStartDate = (studentEntry = {}, studentInfo = {}) => normalizeStudentClassDate(
  studentEntry.classStartDate ||
  studentEntry.startDate ||
  studentInfo.classStartDate ||
  studentInfo.startDate ||
  ''
);

const getStudentClassEndDate = (studentEntry = {}, studentInfo = {}) => {
  const classSpecificEndDate = normalizeStudentClassDate(
    studentEntry.classEndDate ||
    studentEntry.scheduledEndDate ||
    studentEntry.endDate ||
    studentEntry.until ||
    ''
  );

  if (classSpecificEndDate) return classSpecificEndDate;

  const globalEndDate = normalizeStudentClassDate(
    studentInfo.classEndDate ||
    studentInfo.endDate ||
    ''
  );

  if (globalEndDate) return globalEndDate;

  const scheduledBajaEndDate = normalizeStudentClassDate(studentInfo.scheduledBajaClassEndDate || '');
  const scheduledBajaStillApplies = studentInfo.scheduledBaja === true || studentInfo.globalStatus === 'baja';

  return scheduledBajaStillApplies ? scheduledBajaEndDate : '';
};

const hasClassStartedForDate = (studentEntry = {}, studentInfo = {}, targetDate = '') => {
  if (studentEntry.pendingStart === true || String(studentEntry.enrollmentStatus || '').toLowerCase() === 'pending_start') return false;
  const startDate = getStudentClassStartDate(studentEntry, studentInfo);
  return !startDate || !targetDate || startDate <= targetDate;
};

const hasClassEndedBeforeDate = (studentEntry = {}, studentInfo = {}, targetDate = '') => {
  const endDate = getStudentClassEndDate(studentEntry, studentInfo);
  return Boolean(endDate && targetDate && endDate < targetDate);
};

const isStudentClassActiveForDate = (studentEntry = {}, studentInfo = {}, targetDate = '') => (
  hasClassStartedForDate(studentEntry, studentInfo, targetDate) &&
  !hasClassEndedBeforeDate(studentEntry, studentInfo, targetDate)
);

const normalizeNumber = (value) => {
  const number = Number(String(value).replace(',', '.'));
  return Number.isFinite(number) ? number : 0;
};

const isPunctualClass = (clase) => Boolean(clase?.date) || clase?.isRecurring === false;

const parseTimeToMinutes = (time = '') => {
  const [hoursRaw, minutesRaw = '0'] = String(time || '').split(':');
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return (hours * 60) + minutes;
};

const formatMinutesToTime = (totalMinutes) => {
  if (!Number.isFinite(totalMinutes)) return '';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
};

const getClassTimeRange = (time, duration = 60) => {
  const start = parseTimeToMinutes(time);
  const classDuration = Number(String(duration || 60).replace(',', '.')) || 60;
  if (start === null) return null;
  return { start, end: start + classDuration };
};

const isClassFullyCoveredBySlot = (classData = {}, slot = {}) => {
  const range = getClassTimeRange(classData.time, classData.duration);
  const slotStart = parseTimeToMinutes(slot.start);
  const slotEnd = parseTimeToMinutes(slot.end);
  if (!range || slotStart === null || slotEnd === null) return false;
  return range.start >= slotStart && range.end <= slotEnd;
};

const getClassEndTime = (time, duration = 60) => {
  const range = getClassTimeRange(time, duration);
  return range ? formatMinutesToTime(range.end) : '';
};

const cleanTeacherDisplayName = (name = '') => String(name || '')
  .trim()
  .replace(/\s+/g, ' ');

const normalizeTeacherKey = (name = '') => cleanTeacherDisplayName(name)
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase('es-ES');

const isSameTeacher = (left, right) => Boolean(normalizeTeacherKey(left)) && normalizeTeacherKey(left) === normalizeTeacherKey(right);

const TEMPORARY_CLASS_CHANGE_FINAL_STATUSES = new Set([
  'cancelled',
  'cancelada',
  'finalizada',
  'expired'
]);

const normalizeTemporaryClassChangeDate = (value = '') => {
  if (!value) return '';
  const dateValue = typeof value?.toDate === 'function'
    ? value.toDate()
    : (value instanceof Date ? value : null);

  if (dateValue && !Number.isNaN(dateValue.getTime())) {
    const year = dateValue.getFullYear();
    const month = String(dateValue.getMonth() + 1).padStart(2, '0');
    const day = String(dateValue.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const cleanValue = String(value || '').trim();
  const isoMatch = cleanValue.match(/^\d{4}-\d{2}-\d{2}/);
  return isoMatch ? isoMatch[0] : cleanValue.slice(0, 10);
};

const isTemporaryClassChangeClosed = (change = {}) => (
  TEMPORARY_CLASS_CHANGE_FINAL_STATUSES.has(String(change.status || '').toLowerCase())
);

const isTemporaryClassChangeActiveForDate = (change = {}, targetDate = '') => {
  if (!change || isTemporaryClassChangeClosed(change)) return false;
  const from = normalizeTemporaryClassChangeDate(change.from);
  const until = normalizeTemporaryClassChangeDate(change.until);
  const referenceDate = normalizeTemporaryClassChangeDate(targetDate);
  return Boolean(from && until && referenceDate && from <= referenceDate && until >= referenceDate);
};

const getTodayLocalString = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const shiftLocalDateString = (dateString = getTodayLocalString(), days = 0) => {
  const [year, month, day] = String(dateString || '').split('-').map(Number);
  if (!year || !month || !day) return getTodayLocalString();
  const shifted = new Date(year, month - 1, day + Number(days || 0));
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}-${String(shifted.getDate()).padStart(2, '0')}`;
};

const getClassStudentIds = (students = []) => [...new Set((students || [])
  .map(student => String(student?.id || '').trim())
  .filter(Boolean))];

const chunkValues = (values = [], size = 10) => {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
};

const isSummerRecoveryDate = (dateString) => {
  if (!dateString) return false;
  const month = Number(dateString.split('-')[1]);
  return month >= 6 && month <= 8;
};

const generateTicketDates = (dateString) => {
  if (!dateString) return { validFrom: '', validUntil: '', recoveryPolicy: 'standard', isSummerTicket: false };
  const [y, m] = dateString.split('-').map(Number);

  if (m >= 6 && m <= 8) {
    return {
      validFrom: `${y}-09-01`,
      validUntil: `${y}-12-31`,
      recoveryPolicy: 'summer',
      isSummerTicket: true
    };
  }

  let nextY = y;
  let nextM = m + 1;
  if (nextM > 12) {
    nextM = 1;
    nextY++;
  }
  const validFrom = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
  const lastDay = new Date(nextY, nextM, 0).getDate();
  const validUntil = `${nextY}-${String(nextM).padStart(2, '0')}-${lastDay}`;
  return { validFrom, validUntil, recoveryPolicy: 'standard', isSummerTicket: false };
};


const NON_COMPUTABLE_REASONS = {
  auto_cancelled_all_notified: {
    label: 'Clase cancelada por aviso previo',
    tag: 'CLASE CANCELADA',
    detail: 'Todos los alumnos activos avisaron con antelación suficiente. La clase no computa y no requiere protocolo de hora muerta.'
  },
  teacher_renounced_dead_hour: {
    label: 'Hora renunciada por el profesor',
    tag: 'RENUNCIA VOLUNTARIA',
    detail: 'Todos los alumnos faltaron y el profesor renunció a realizar una tarea del protocolo de hora muerta. La hora no computa.'
  },
  last_hour_all_absent: {
    label: 'Última hora sin alumnos',
    tag: 'ÚLTIMA HORA SIN ALUMNOS',
    detail: 'Todos los alumnos activos faltaron y no quedaban más clases computables después. No se aplica protocolo de hora muerta.'
  },
  last_minute_class_not_taught: {
    label: 'Clase no impartida por incidencia de última hora',
    tag: 'CLASE NO IMPARTIDA',
    detail: 'La clase no llegó a impartirse por una incidencia de última hora comunicada por el profesor. La hora no computa y la escuela conserva la relación de alumnos afectados.'
  },
  legacy_renounced: {
    label: 'Hora no computable registrada sin motivo específico',
    tag: 'HORA NO COMPUTABLE',
    detail: 'Registro antiguo o sin motivo estructurado. La hora no computa.'
  }
};

const getNonComputableInfo = (reason) => NON_COMPUTABLE_REASONS[reason] || NON_COMPUTABLE_REASONS.legacy_renounced;

const formatDateTimeSpanish = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('es-ES', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
};

const daysSince = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.floor((today - d) / (1000 * 60 * 60 * 24));
};

const buildNotesFreshnessLine = (updatedAt, resourcesUnavailable = false) => {
  if ((!updatedAt || daysSince(updatedAt) > 30) && resourcesUnavailable) {
    return 'No se pudo comprobar la fecha de la última asignación de recursos.';
  }
  if (!updatedAt) return 'Bitácora y recursos: no consta actividad pedagógica registrada.';
  const formatted = formatDateTimeSpanish(updatedAt);
  const age = daysSince(updatedAt);
  if (age !== null && age > 30) {
    return `⚠️ Sin actividad pedagógica registrada en los últimos 30 días. Última actividad: ${formatted}.`;
  }
  return `Última actividad pedagógica (bitácora o recursos): ${formatted}.`;
};

const getComputableHoursFromRecords = (recordsList = []) => {
  const computableMinutes = recordsList
    .filter(record => !record.isRenounced && !record.isNonComputable)
    .reduce((acc, record) => acc + normalizeNumber(record.duration || 60), 0);
  return computableMinutes / 60;
};

const cleanAttendanceNotesForReport = (record = {}) => {
  let notes = String(record.classNotes || record.notes || '').trim();
  if (!notes) return 'Ninguna';

  if (record.isDeadHourWorked && record.deadHourNote) {
    const deadHourNote = String(record.deadHourNote || '').trim();
    const exactPrefix = `[HORA MUERTA]: ${deadHourNote}.`;
    const loosePrefix = `[HORA MUERTA]: ${deadHourNote}`;

    if (notes.startsWith(exactPrefix)) {
      notes = notes.slice(exactPrefix.length).trim();
    } else if (notes.startsWith(loosePrefix)) {
      notes = notes.slice(loosePrefix.length).replace(/^\.\s*/, '').trim();
    } else {
      notes = notes.replace(/^\[HORA MUERTA\]:\s*/i, '').trim();
    }
  }

  if (record.isRenounced) {
    const nonComputableInfo = getNonComputableInfo(record.nonComputableReason || 'legacy_renounced');
    const tagPrefix = `[${nonComputableInfo.tag}]:`;
    if (notes.startsWith(tagPrefix)) {
      notes = notes.slice(tagPrefix.length).trim();
      const detail = String(record.nonComputableDetail || nonComputableInfo.detail || '').trim();
      if (detail && notes.startsWith(detail)) {
        notes = notes.slice(detail.length).trim();
      }
    }
  }

  return notes || 'Ninguna';
};

const generateLast12Months = () => {
  const months = [];
  const d = new Date();
  for (let i = 0; i < 12; i++) {
    const monthStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const labelStr = d.toLocaleString('es-ES', { month: 'long', year: 'numeric' });
    months.push({ value: monthStr, label: labelStr.charAt(0).toUpperCase() + labelStr.slice(1) });
    d.setMonth(d.getMonth() - 1);
  }
  return months;
};

const DeadHourModalComponent = ({ tasks = [], onCancel, onConfirm, onRenounce }) => {
  const safeTasks = Array.isArray(tasks) && tasks.length > 0 ? tasks : DEFAULT_DEAD_HOUR_TASKS;
  const [note, setNote] = useState('');
  const [selectedTask, setSelectedTask] = useState(safeTasks[0] || '');
  const [saving, setSaving] = useState(false);

  const handleConfirm = async () => {
    if (!selectedTask || !note.trim() || saving) return;
    setSaving(true);
    await onConfirm(selectedTask, note.trim());
    setSaving(false);
  };

  const handleRenounce = async () => {
    if (saving) return;
    const isConfirmed = window.confirm("¿Estás seguro de que quieres renunciar a esta hora? \n\nNo se te exigirá ninguna tarea, pero la hora NO sumará a tu nómina.");
    if (!isConfirmed) return;
    setSaving(true);
    await onRenounce();
    setSaving(false);
  };

  return (
    <div className="fixed inset-0 bg-black/80 z-[100] flex items-start sm:items-center justify-center p-3 sm:p-4 backdrop-blur-sm overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-lg w-full p-5 sm:p-8 shadow-2xl animate-in zoom-in-95 duration-200 my-4 max-h-[calc(100vh-2rem)] overflow-y-auto">
        <div className="flex items-start gap-3 text-red-600 mb-4">
          <AlertCircle className="w-8 h-8 shrink-0" />
          <div>
            <h2 className="text-lg sm:text-xl font-bold uppercase tracking-tight">Protocolo Hora Muerta</h2>
            <p className="text-[10px] font-black uppercase tracking-widest text-red-400 mt-1">Ausencia total sin aviso suficiente</p>
          </div>
        </div>
        <p className="text-zinc-600 mb-5 font-medium text-sm leading-relaxed">Todos los alumnos activos han faltado. Selecciona una tarea productiva para realizar durante esta hora o renuncia a cobrarla si prefieres descansar.</p>
        
        <div className="space-y-2 mb-5 max-h-44 overflow-y-auto pr-1">
          {safeTasks.map((t, i) => (
            <button key={`${t}-${i}`} disabled={saving} onClick={() => setSelectedTask(t)} className={`w-full text-left p-3 rounded-xl border-2 transition-all text-sm ${selectedTask === t ? 'border-black bg-zinc-50 font-bold text-black' : 'border-zinc-100 text-zinc-500 hover:border-zinc-300'}`}>
              {t}
            </button>
          ))}
        </div>

        <textarea 
          placeholder="Escribe brevemente qué has hecho..."
          value={note} onChange={e => setNote(e.target.value)}
          disabled={saving}
          className="w-full p-4 border-2 border-zinc-200 rounded-xl focus:border-black outline-none mb-5 min-h-[90px] text-sm disabled:opacity-60"
        />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sticky bottom-0 bg-white pt-2">
          <button disabled={saving} onClick={onCancel} className="w-full bg-zinc-100 text-zinc-600 font-bold py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors disabled:opacity-50">
            Cancelar
          </button>
          
          <button 
            disabled={saving}
            onClick={handleRenounce}
            className="w-full bg-amber-100 border-2 border-amber-200 text-amber-800 font-bold py-3 rounded-xl uppercase text-[10px] tracking-widest hover:bg-amber-200 transition-colors flex flex-col items-center justify-center gap-1 disabled:opacity-50"
          >
            <Coffee className="w-4 h-4" /> Renunciar
          </button>

          <button 
            disabled={!selectedTask || !note.trim() || saving}
            onClick={handleConfirm}
            className="w-full bg-black text-white font-bold py-4 rounded-xl uppercase text-[10px] tracking-widest disabled:opacity-30 transition-all hover:bg-zinc-800"
          >
            {saving ? 'Guardando...' : 'Confirmar Tarea'}
          </button>
        </div>
      </div>
    </div>
  );
};

const NotesModalComponent = ({ notesModal, onClose, globalStudents, db, appId, showNotification }) => {
  const globalStudentInfo = globalStudents.find(s => s.id === notesModal.id);
  const [text, setText] = useState(globalStudentInfo?.internalNotes || '');
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'students', notesModal.id), { internalNotes: text });
      showNotification({ type: 'success', text: 'Notas internas guardadas.' });
      onClose();
    } catch (e) {
      showNotification({ type: 'error', text: 'Error al guardar las notas.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl max-w-lg w-full p-6 md:p-8 shadow-2xl relative max-h-[90dvh] overflow-y-auto">
        <button onClick={onClose} className="absolute top-4 right-4 text-zinc-400 hover:text-black bg-zinc-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
        <div className="flex items-center gap-3 text-indigo-600 mb-2">
          <FileText className="w-8 h-8" />
          <h2 className="text-xl font-black uppercase tracking-tight">Ficha Interna</h2>
        </div>
        <p className="text-sm font-bold text-slate-800 mb-6 uppercase tracking-widest">{notesModal.name}</p>
        <div className="bg-indigo-50 border border-indigo-100 p-4 rounded-xl mb-6">
          <p className="text-xs text-indigo-800 font-medium leading-relaxed">Este bloc de notas es privado y compartido entre todos los profesores y coordinación. Úsalo para anotar parentescos o evolución.</p>
        </div>
        <textarea 
          value={text} 
          onChange={e => setText(e.target.value)} 
          placeholder="Ej: Es el hermano menor de Hugo..."
          className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-2xl focus:border-indigo-500 outline-none min-h-[150px] resize-y text-sm font-medium text-slate-700 mb-6 transition-colors"
        />
        <div className="flex gap-4">
          <button onClick={onClose} className="flex-1 bg-zinc-100 text-zinc-600 font-black py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors">Cancelar</button>
          <button onClick={handleSave} disabled={saving} className="flex-1 bg-indigo-600 text-white font-black py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-indigo-700 transition-all shadow-md disabled:opacity-50">
            {saving ? 'Guardando...' : 'Guardar Notas'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default function TeacherPortal({ user, logout, db, auth, appId, ADMIN_EMAIL, APPS_SCRIPT_URL, switchToAdmin, staffProfile = null }) {
  const [loadingData, setLoadingData] = useState(true);
  const [recurringClasses, setRecurringClasses] = useState([]);
  const [externalRecurringClasses, setExternalRecurringClasses] = useState([]);
  const allRecurringClasses = useMemo(() => {
    const byLogicalClass = new Map();
    [...recurringClasses, ...externalRecurringClasses].forEach(classData => {
      if (!classData) return;
      const logicalKey = getLogicalClassKey(classData);
      if (!logicalKey || byLogicalClass.has(logicalKey)) return;
      byLogicalClass.set(logicalKey, classData);
    });
    return [...byLogicalClass.values()];
  }, [recurringClasses, externalRecurringClasses]);
  const [records, setRecords] = useState([]);
  const uniqueRecords = useMemo(() => dedupeAttendanceRecords(records), [records]);
  const [dailyReports, setDailyReports] = useState([]);
  const [globalStudents, setGlobalStudents] = useState([]);
  const [tickets, setTickets] = useState([]); 
  const [substitutions, setSubstitutions] = useState([]); 
  const [gestiones, setGestiones] = useState([]); 
  const absenceReconciliationInFlight = useRef(new Set());

  useEffect(() => {
    if (loadingData || !user?.uid) return;
    const repairs = gestiones.map(gestion => ({
      gestion, record: findRecordedPresentAbsence(gestion, uniqueRecords),
      key: `${user.uid}|${gestion.id}`
    })).filter(item => item.record && !absenceReconciliationInFlight.current.has(item.key));
    // Reservar antes de arrancar: las notificaciones de Firestore pueden volver
    // a renderizar el portal mientras se está corrigiendo otro aviso.
    repairs.forEach(item => absenceReconciliationInFlight.current.add(item.key));
    void (async () => {
      for (const item of repairs) {
        try {
          await reconcileAttendedAbsence({ db, appId, user, gestion: item.gestion, record: item.record });
        } catch (error) {
          console.error('No se pudo sincronizar el aviso con su asistencia guardada:', error);
        } finally {
          absenceReconciliationInFlight.current.delete(item.key);
        }
      }
    })();
  }, [loadingData, user?.uid, user?.email, db, appId, gestiones, uniqueRecords]);

  const [payrollAdjustments, setPayrollAdjustments] = useState([]);
  const [temporaryRelocations, setTemporaryRelocations] = useState([]);
  const [temporaryClassChanges, setTemporaryClassChanges] = useState([]);
  const [maintenancePeriods, setMaintenancePeriods] = useState([]);
  const [announcements, setAnnouncements] = useState([]);
  const [teacherNotifications, setTeacherNotifications] = useState([]);
  const [teacherTasks, setTeacherTasks] = useState([]);
  const [closingScheduleCatalog, setClosingScheduleCatalog] = useState({ classes: [], temporaryClassChanges: [] });
  const [closingScheduleLoaded, setClosingScheduleLoaded] = useState(false);
  
  const [lastReportSentDate, setLastReportSentDate] = useState('');
  const [lastSeenTeacherTablon, setLastSeenTeacherTablon] = useState('');
  const [historyLimit, setHistoryLimit] = useState(10);

  const [availability, setAvailability] = useState({ 1:[], 2:[], 3:[], 4:[], 5:[], 6:[] });
  const [newSlot, setNewSlot] = useState({ day: null, start: '', end: '' });
  const [scheduleView, setScheduleView] = useState('schedule');
  const [calendarMonth, setCalendarMonth] = useState(() => getTodayLocalString().slice(0, 7));
  const [selectedCalendarDate, setSelectedCalendarDate] = useState(() => getTodayLocalString());

  const [settings, setSettings] = useState({
    hourlyRate: 17.33,
    generalTasks: [],
    festivos: [],
    festivosTarragona: [],
    festivosReus: [],
    vacaciones: [],
    teacherRules: '',
    centers: normalizeCenters([], {})
  });

  const [activeTab, setActiveTab] = useState('attendance');
  const [notificationsView, setNotificationsView] = useState('notifications');
  const [tasksView, setTasksView] = useState('pending');
  const [taskModal, setTaskModal] = useState(null);
  const [taskForm, setTaskForm] = useState({
    type: 'self_task',
    requestType: 'otro',
    title: '',
    description: '',
    priority: 'normal',
    dueDate: '',
    relatedClassId: ''
  });
  const [isSavingTask, setIsSavingTask] = useState(false);
  const [notification, setNotification] = useState(null);
  const [date, setDate] = useState(() => getTodayLocalString());
  const localDayRef = useRef(getTodayLocalString());

  useEffect(() => {
    const timer = window.setInterval(() => {
      const previousDay = localDayRef.current;
      const nextDay = getTodayLocalString();
      if (nextDay === previousDay) return;
      setDate(current => current === previousDay ? nextDay : current);
      setSelectedCalendarDate(current => current === previousDay ? nextDay : current);
      setCalendarMonth(current => current === previousDay.slice(0, 7) ? nextDay.slice(0, 7) : current);
      localDayRef.current = nextDay;
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);
  
  const [selectedPayrollMonth, setSelectedPayrollMonth] = useState(new Date().toISOString().substring(0, 7));
  const availableMonths = useMemo(() => generateLast12Months(), []);

  const [currentSession, setCurrentSession] = useState(null);
  const [isSavingAttendance, setIsSavingAttendance] = useState(false);
  const attendanceSaveLockRef = useRef(false);
  const [gymusikSessionsOnDate, setGymusikSessionsOnDate] = useState(0);
  const [isSendingReport, setIsSendingReport] = useState(false);
  
  const [deadHourModal, setDeadHourModal] = useState(null);
  const [notesModal, setNotesModal] = useState(null);
  const [followupStudent, setFollowupStudent] = useState(null);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showResourceForm, setShowResourceForm] = useState(false);
  const [resourceForm, setResourceForm] = useState(EMPTY_RESOURCE_FORM);
  const [isSavingResource, setIsSavingResource] = useState(false);
  const [groupTasksVersion, setGroupTasksVersion] = useState(0);

  const [dailyForm, setDailyForm] = useState({
    generalFeedback: '',
    incidents: '',
    newStudents: '',
    materialIssues: '',
    hoursTaught: '',
    equipmentAndRoomChecked: false,
    closingChecked: false
  });

  const isAdmin = user?.email === ADMIN_EMAIL;

  const centers = useMemo(() => normalizeCenters(settings.centers, settings), [
    settings.centers,
    settings.centerHolidays,
    settings.festivosTarragona,
    settings.festivosReus
  ]);

  const getCenterForValue = (value = '') => findCenterByValue(centers, value);
  const getClassCenter = (classData = {}) => getCenterForValue(classData.centerId || classData.sede);
  const getClassCenterName = (classData = {}) => getClassCenter(classData)?.name || classData.sede || 'Tarragona';
  const getClassRoom = (classData = {}) => findRoomByValue(getClassCenter(classData), classData.roomId || classData.sala);
  const getClassRoomName = (classData = {}) => getClassRoom(classData)?.name || classData.sala || 'Sala 1';
  const getLocationIdentity = (centerValue = '', roomValue = '') => {
    const center = getCenterForValue(centerValue);
    const room = findRoomByValue(center, roomValue);
    return {
      centerId: center?.id || normalizeConfigId(centerValue, 'sede'),
      roomId: room?.id || normalizeConfigId(roomValue, 'sala')
    };
  };
  const isSameCenter = (leftValue = '', rightValue = '') => {
    const left = getCenterForValue(leftValue);
    const right = getCenterForValue(rightValue);
    if (left && right) return left.id === right.id;
    return String(leftValue || '').trim().toLocaleLowerCase('es') === String(rightValue || '').trim().toLocaleLowerCase('es');
  };
  const isClassOnLocalHoliday = (classData = {}, targetDate = '') => {
    if (!targetDate) return false;
    const center = getClassCenter(classData);
    if (center) return (center.holidays || []).includes(targetDate);
    const legacyCenterId = normalizeConfigId(classData.centerId || classData.sede, '');
    if (legacyCenterId === 'tarragona') return (settings.festivosTarragona || []).includes(targetDate);
    if (legacyCenterId === 'reus') return (settings.festivosReus || []).includes(targetDate);
    return (settings.centerHolidays?.[legacyCenterId] || []).includes(targetDate);
  };
  const isClassBlockedForDate = (classData = {}, targetDate = '') => (
    (settings.festivos || []).includes(targetDate)
    || (settings.vacaciones || []).includes(targetDate)
    || isClassOnLocalHoliday(classData, targetDate)
  );
  
  const getTeacherName = () => {
    if (staffProfile?.teacherName) return cleanTeacherDisplayName(staffProfile.teacherName);
    if (isAdmin) return 'Paco';
    if (!user || !user.email) return 'Profesor';
    return cleanTeacherDisplayName(user.email.split('@')[0]);
  };

  const getOfficialTeacherName = (name = getTeacherName()) => {
    const cleanName = cleanTeacherDisplayName(name);
    const configuredName = (settings.teachersList || []).find(teacherName => isSameTeacher(teacherName, cleanName));
    return configuredName || cleanName || 'Profesor';
  };

  useEffect(() => {
    if (!user) return;

    setLoadingData(true);
    const myName = getTeacherName();
    const teacherEmail = String(user.email || '').trim().toLowerCase();
    const today = getTodayLocalString();
    const operationalLookbackDate = shiftLocalDateString(today, -3);

    // Las clases creadas desde Admin no siempre viven bajo el UID de Auth del
    // profesor. Históricamente también se han guardado bajo una clave derivada
    // de su correo (por ejemplo, profesor_escuelalosmitos_com). Escuchamos
    // ambas rutas conocidas y las rutas privadas publicadas por Administración.
    // Nunca abrimos una consulta global de clases de otros profesores.
    const teacherSchoolEmail = `${String(myName || '')
      .trim()
      .toLocaleLowerCase('es-ES')
      .replace(/\s+/g, '.')}@escuelalosmitos.com`;
    const recurringOwnerUids = [...new Set([
      user.uid,
      ...(Array.isArray(staffProfile?.classOwnerIds) ? staffProfile.classOwnerIds : []),
      teacherEmail ? teacherEmail.replace(/[@.]/g, '_') : '',
      teacherSchoolEmail.replace(/[@.]/g, '_')
    ].filter(Boolean))];
    const recurringRefs = recurringOwnerUids.map(ownerUid => ({
      ownerUid,
      ref: query(
        collection(db, 'artifacts', appId, 'users', ownerUid, 'recurringClasses'),
        where('authorizedTeacherEmails', 'array-contains', teacherEmail)
      )
    }));
    const recordsRef = collection(db, 'artifacts', appId, 'users', user.uid, 'records');
    const settingsRef = doc(db, 'artifacts', appId, 'settings', 'global');
    const substitutionsCollection = collection(db, 'artifacts', appId, 'substitutions');
    const substitutionSources = isAdmin
      ? [substitutionsCollection]
      : [
          query(substitutionsCollection, where('status', '==', 'open')),
          query(substitutionsCollection, where('originalTeacherUid', '==', user.uid)),
          query(substitutionsCollection, where('assumedByUid', '==', user.uid))
        ];
    const gestionesCollection = collection(db, 'artifacts', appId, 'gestiones');
    const teacherGestionesRef = query(gestionesCollection, where('teacherEmails', 'array-contains', teacherEmail));
    const payrollAdjustmentsRef = query(
      collection(db, 'artifacts', appId, 'payrollAdjustments'),
      where('teacher', '==', myName)
    );
    const temporaryRelocationsRef = query(collection(db, 'artifacts', appId, 'temporaryRelocations'), where('teacherEmails', 'array-contains', teacherEmail));
    const temporaryClassChangesRef = query(collection(db, 'artifacts', appId, 'temporaryClassChanges'), where('teacherEmails', 'array-contains', teacherEmail));
    const announcementsRef = collection(db, 'artifacts', appId, 'announcements');
    const teacherNotificationsCollection = collection(db, 'artifacts', appId, 'teacherNotifications');
    const teacherTasksCollection = collection(db, 'artifacts', appId, 'teacherTasks');
    const availRef = doc(db, 'artifacts', appId, 'availability', normalizeTeacherKey(myName));
    const userDocRef = doc(db, 'artifacts', appId, 'users', user.uid);

    let recordsLoaded = false;
    let recurringLoaded = false;
    let settingsLoaded = false;
    let subsLoaded = false;
    let gestionesLoaded = false;
    let payrollAdjustmentsLoaded = false;
    let temporaryRelocationsLoaded = false;
    let temporaryClassChangesLoaded = false;
    let announcementsLoaded = false;
    let teacherNotificationsLoaded = false;
    let teacherTasksLoaded = false;
    let availLoaded = false;
    let userDocLoaded = false;

    const checkLoading = () => {
      if (recordsLoaded && recurringLoaded && settingsLoaded && subsLoaded && gestionesLoaded && payrollAdjustmentsLoaded && temporaryRelocationsLoaded && temporaryClassChangesLoaded && announcementsLoaded && teacherNotificationsLoaded && teacherTasksLoaded && availLoaded && userDocLoaded) setLoadingData(false);
    };

    const subscribeMergedQueries = (sources, handleData, handleReady, label) => {
      const buckets = new Map();
      const completedSources = new Set();
      const publish = () => {
        const byId = new Map();
        buckets.forEach(items => items.forEach(item => byId.set(item.id, item)));
        handleData([...byId.values()]);
      };

      const unsubs = sources.map((source, sourceIndex) => onSnapshot(
        source,
        snapshot => {
          buckets.set(sourceIndex, snapshot.docs.map(docSnap => ({ id: docSnap.id, refPath: docSnap.ref.path, ...docSnap.data() })));
          completedSources.add(sourceIndex);
          publish();
          if (completedSources.size === sources.length) handleReady();
        },
        error => {
          console.error(`No se pudo cargar ${label}:`, error);
          buckets.set(sourceIndex, []);
          completedSources.add(sourceIndex);
          publish();
          if (completedSources.size === sources.length) handleReady();
        }
      ));

      return () => unsubs.forEach(unsub => unsub());
    };

    let recordsFallbackUnsub = null;
    let temporaryRelocationsFallbackUnsub = null;
    let temporaryClassChangesFallbackUnsub = null;

    const unsubUserDoc = onSnapshot(userDocRef, (docSnap) => {
      if (docSnap.exists()) {
        const userDocData = docSnap.data();
        if (userDocData.lastReportSentDate) setLastReportSentDate(userDocData.lastReportSentDate);
        if (userDocData.lastSeenTeacherTablon) setLastSeenTeacherTablon(userDocData.lastSeenTeacherTablon);
      }
      userDocLoaded = true;
      checkLoading();
    });

    const recurringBuckets = new Map();
    const recurringReadySources = new Set();

    const publishDirectRecurringClasses = () => {
      const byLogicalClass = new Map();
      recurringBuckets.forEach(classes => classes.forEach(classData => {
        const logicalKey = getLogicalClassKey(classData);
        if (!logicalKey) return;
        const previous = byLogicalClass.get(logicalKey);
        if (!previous) {
          byLogicalClass.set(logicalKey, classData);
          return;
        }

        const previousVersion = Date.parse(previous.updatedAt || previous.createdAt || '');
        const candidateVersion = Date.parse(classData.updatedAt || classData.createdAt || '');
        if (Number.isFinite(candidateVersion) && (!Number.isFinite(previousVersion) || candidateVersion > previousVersion)) {
          byLogicalClass.set(logicalKey, classData);
        }
      }));
      const myClasses = [...byLogicalClass.values()].filter(classData => (
        isSameTeacher(classData.teacher, myName)
        || classData.originalTeacherUid === user.uid
        || recurringOwnerUids.includes(String(classData.ownerUid || ''))
      ));

      if (recurringReadySources.size < recurringRefs.length) return;
      setRecurringClasses(myClasses);
      recurringLoaded = true;
      checkLoading();
    };

    const recurringDirectUnsubs = recurringRefs.map(({ ownerUid, ref }, sourceIndex) => onSnapshot(
      ref,
      snapshot => {
        recurringBuckets.set(sourceIndex, snapshot.docs.map(docSnap => ({
          id: docSnap.id,
          refPath: docSnap.ref.path,
          ...docSnap.data(),
          ownerUid
        })));
        recurringReadySources.add(sourceIndex);
        publishDirectRecurringClasses();
      },
      error => {
        console.error(`La consulta directa de clases en ${ownerUid} falló:`, error);
        recurringBuckets.set(sourceIndex, []);
        recurringReadySources.add(sourceIndex);
        publishDirectRecurringClasses();
      }
    ));

    const unsubRecords = onSnapshot(recordsRef, (snapshot) => {
      const recs = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
      recs.sort((a, b) => new Date(`${b.date || ''}T${b.time || '00:00'}`) - new Date(`${a.date || ''}T${a.time || '00:00'}`));
      setRecords(recs);
      recordsLoaded = true;
      checkLoading();
    }, (error) => {
      console.error('La consulta privada de asistencias falló:', error);
      setRecords([]);
      recordsLoaded = true;
      checkLoading();
    });

    const unsubSettings = onSnapshot(settingsRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        setSettings({ ...data, centers: normalizeCenters(data.centers, data) });
      }
      settingsLoaded = true;
      checkLoading();
    }, (error) => {
      console.error('No se pudo cargar la configuración general:', error);
      settingsLoaded = true;
      checkLoading();
    });

    const unsubSubs = subscribeMergedQueries(
      substitutionSources,
      data => setSubstitutions(data.filter(substitution => String(substitution.date || '') >= today)),
      () => {
        subsLoaded = true;
        checkLoading();
      },
      'las sustituciones disponibles o relacionadas con el profesor'
    );

    const unsubGestiones = onSnapshot(teacherGestionesRef, snapshot => {
      setGestiones(snapshot.docs
        .map(docSnap => ({ id: docSnap.id, ...docSnap.data() }))
        .filter(gestion => retainGestionForAttendance(gestion, today)));
      gestionesLoaded = true;
      checkLoading();
    }, error => {
      console.error('No se pudieron cargar los trámites asignados al profesor:', error);
      setGestiones([]);
      gestionesLoaded = true;
      checkLoading();
    });

    const unsubPayrollAdjustments = onSnapshot(payrollAdjustmentsRef, (snapshot) => {
      setPayrollAdjustments(snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() })));
      payrollAdjustmentsLoaded = true;
      checkLoading();
    });

    const unsubTemporaryRelocations = onSnapshot(temporaryRelocationsRef, (snapshot) => {
      setTemporaryRelocations(snapshot.docs
        .map(docSnap => ({ id: docSnap.id, ...docSnap.data() }))
        .filter(relocation => String(relocation.until || '') >= operationalLookbackDate));
      temporaryRelocationsLoaded = true;
      checkLoading();
    }, error => {
      console.error('No se pudieron cargar las recolocaciones del profesor:', error);
      setTemporaryRelocations([]);
      temporaryRelocationsLoaded = true;
      checkLoading();
    });

    const unsubTemporaryClassChanges = onSnapshot(temporaryClassChangesRef, (snapshot) => {
      setTemporaryClassChanges(snapshot.docs
        .map(docSnap => ({ id: docSnap.id, ...docSnap.data() }))
        .filter(change => normalizeTemporaryClassChangeDate(change.until) >= operationalLookbackDate));
      temporaryClassChangesLoaded = true;
      checkLoading();
    }, (error) => {
      console.error('No se pudieron cargar los cambios temporales del profesor:', error);
      setTemporaryClassChanges([]);
      temporaryClassChangesLoaded = true;
      checkLoading();
    });

    const unsubAnnouncements = onSnapshot(announcementsRef, (snapshot) => {
      const data = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
      data.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
      setAnnouncements(data);
      announcementsLoaded = true;
      checkLoading();
    });

    const notificationSources = isAdmin
      ? [teacherNotificationsCollection]
      : [
          query(teacherNotificationsCollection, where('teacherEmail', '==', teacherEmail)),
          query(teacherNotificationsCollection, where('teacherNameNormalized', '==', String(myName || '').trim().toLowerCase()))
        ];
    const unsubTeacherNotifications = subscribeMergedQueries(
      notificationSources,
      data => setTeacherNotifications(data.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))),
      () => {
        teacherNotificationsLoaded = true;
        checkLoading();
      },
      'los avisos internos del profesor'
    );

    const taskSources = isAdmin
      ? [teacherTasksCollection]
      : [
          query(teacherTasksCollection, where('teacherUid', '==', user.uid)),
          query(teacherTasksCollection, where('teacherEmail', '==', teacherEmail)),
          query(teacherTasksCollection, where('teacherName', '==', myName))
        ];
    const unsubTeacherTasks = subscribeMergedQueries(
      taskSources,
      data => setTeacherTasks(data.sort((a, b) => new Date(b.createdAt || b.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0))),
      () => {
        teacherTasksLoaded = true;
        checkLoading();
      },
      'las tareas del profesor'
    );

    const unsubAvail = onSnapshot(availRef, (docSnap) => {
      if (docSnap.exists()) {
        setAvailability(docSnap.data().slots || { 1:[], 2:[], 3:[], 4:[], 5:[], 6:[] });
      } else {
        setAvailability({ 1:[], 2:[], 3:[], 4:[], 5:[], 6:[] });
      }
      availLoaded = true;
      checkLoading();
    });

    return () => {
      recurringDirectUnsubs.forEach(unsub => unsub());
      unsubRecords();
      unsubSettings();
      unsubSubs();
      unsubGestiones();
      unsubPayrollAdjustments();
      unsubTemporaryRelocations();
      unsubTemporaryClassChanges();
      unsubAnnouncements();
      unsubTeacherNotifications();
      unsubTeacherTasks();
      unsubAvail();
      unsubUserDoc();
      if (recordsFallbackUnsub) recordsFallbackUnsub();
      if (temporaryRelocationsFallbackUnsub) temporaryRelocationsFallbackUnsub();
      if (temporaryClassChangesFallbackUnsub) temporaryClassChangesFallbackUnsub();
    };
  }, [user, db, appId, staffProfile]);

  // Catálogo saneado de horarios: solo contiene datos operativos de las clases
  // (sin alumnos, correos ni notas). Se usa para saber quién termina el último
  // turno de cada sede en la fecha seleccionada.
  useEffect(() => {
    if (!user) {
      setClosingScheduleCatalog({ classes: [], temporaryClassChanges: [] });
      setClosingScheduleLoaded(false);
      return undefined;
    }

    setClosingScheduleLoaded(false);
    return onSnapshot(
      doc(db, 'artifacts', appId, 'roleData', 'studentClassCatalog'),
      catalogSnapshot => {
        const catalogData = catalogSnapshot.exists() ? catalogSnapshot.data() : {};
        setClosingScheduleCatalog({
          classes: Array.isArray(catalogData.classes) ? catalogData.classes : [],
          temporaryClassChanges: Array.isArray(catalogData.temporaryClassChanges) ? catalogData.temporaryClassChanges : []
        });
        setClosingScheduleLoaded(true);
      },
      error => {
        console.error('No se pudo cargar el horario necesario para determinar el cierre de sede:', error);
        setClosingScheduleCatalog({ classes: [], temporaryClassChanges: [] });
        setClosingScheduleLoaded(false);
      }
    );
  }, [user, db, appId]);

  // Las clases propias se resuelven desde las rutas directas conocidas del profesor.
  // Solo añadimos clases externas cuando un cambio temporal se las asigna.
  useEffect(() => {
    if (!user) {
      setExternalRecurringClasses([]);
      return;
    }

    const myName = getTeacherName();
    const ownPaths = new Set(recurringClasses.map(classData => classData.refPath).filter(Boolean));
    const ownIds = new Set(recurringClasses.map(classData => String(classData.id || '')).filter(Boolean));
    const assignedChanges = temporaryClassChanges.filter(change => (
      !isTemporaryClassChangeClosed(change) && isSameTeacher(change.teacher, myName)
    ));

    const externalPaths = [...new Set(assignedChanges
      .map(change => String(change.classRefPath || '').trim())
      .filter(classPath => classPath && !ownPaths.has(classPath)))];
    const missingExternalIds = [...new Set(assignedChanges
      .filter(change => !change.classRefPath)
      .map(change => String(change.classId || '').trim())
      .filter(classId => classId && !ownIds.has(classId)))];

    if (externalPaths.length === 0 && missingExternalIds.length === 0) {
      setExternalRecurringClasses([]);
      return;
    }

    let cancelled = false;
    const byReference = new Map();
    const publish = () => {
      if (!cancelled) setExternalRecurringClasses([...byReference.values()]);
    };
    const unsubs = externalPaths.map(classPath => onSnapshot(
      doc(db, classPath),
      classSnap => {
        if (classSnap.exists()) {
          byReference.set(classPath, { id: classSnap.id, refPath: classSnap.ref.path, ...classSnap.data() });
        } else {
          byReference.delete(classPath);
        }
        publish();
      },
      error => console.error('No se pudo cargar una clase asignada temporalmente:', error)
    ));

    if (missingExternalIds.length > 0) {
      console.error('Hay cambios temporales antiguos sin classRefPath. Administración debe sincronizarlos antes de usarlos.', missingExternalIds);
    }

    return () => {
      cancelled = true;
      unsubs.forEach(unsub => unsub());
    };
  }, [user?.uid, user?.email, db, recurringClasses, temporaryClassChanges]);

  const relevantStudentIds = useMemo(() => {
    const ids = new Set();
    const relevantClassIds = new Set();
    const myName = getTeacherName();

    allRecurringClasses.forEach(classData => {
      if (classData?.id) relevantClassIds.add(String(classData.id));
      (classData?.students || []).forEach(student => {
        if (student?.id) ids.add(String(student.id));
      });
    });

    temporaryRelocations.forEach(relocation => {
      if (
        relevantClassIds.has(String(relocation.sourceClassId || '')) ||
        relevantClassIds.has(String(relocation.targetClassId || ''))
      ) {
        if (relocation.studentId) ids.add(String(relocation.studentId));
      }
    });

    gestiones.forEach(gestion => {
      const relevantByClass = gestion.requestedClass && relevantClassIds.has(String(gestion.requestedClass));
      const relevantByTeacher = gestion.requestedTeacher && isSameTeacher(gestion.requestedTeacher, myName);
      if ((relevantByClass || relevantByTeacher) && gestion.studentId) ids.add(String(gestion.studentId));
    });

    return [...ids].sort();
  }, [allRecurringClasses, temporaryRelocations, gestiones, user?.email]);

  // Los perfiles, mantenimientos y tickets se consultan únicamente para los alumnos
  // relacionados con las clases y solicitudes de este profesor.
  useEffect(() => {
    if (!user || relevantStudentIds.length === 0) {
      setGlobalStudents([]);
      setTickets([]);
      setMaintenancePeriods([]);
      return;
    }

    const relevantIds = new Set(relevantStudentIds);
    const chunks = chunkValues(relevantStudentIds, 10);
    const studentBuckets = new Map();
    const maintenanceBuckets = new Map();
    const unsubs = [];
    let studentsFallbackUnsub = null;
    let maintenanceFallbackUnsub = null;
    let studentsFallbackStarted = false;
    let maintenanceFallbackStarted = false;

    const publishBuckets = (buckets, setter, getKey = item => item.id) => {
      const byId = new Map();
      buckets.forEach(items => items.forEach(item => byId.set(getKey(item), item)));
      setter([...byId.values()]);
    };

    const startStudentsFallback = error => {
      if (studentsFallbackStarted) return;
      studentsFallbackStarted = true;
      console.error('La consulta optimizada de alumnos falló; se aplica compatibilidad heredada:', error);
      studentsFallbackUnsub = onSnapshot(
        collection(db, 'artifacts', appId, 'students'),
        snapshot => setGlobalStudents(snapshot.docs
          .filter(studentDoc => relevantIds.has(studentDoc.id))
          .map(studentDoc => ({ id: studentDoc.id, ...studentDoc.data() }))),
        fallbackError => {
          console.error('No se pudieron cargar los alumnos relacionados:', fallbackError);
          setGlobalStudents([]);
        }
      );
    };

    const startMaintenanceFallback = error => {
      if (maintenanceFallbackStarted) return;
      maintenanceFallbackStarted = true;
      console.error('La consulta optimizada de mantenimientos falló; se aplica compatibilidad heredada:', error);
      maintenanceFallbackUnsub = onSnapshot(
        collection(db, 'artifacts', appId, 'maintenancePeriods'),
        snapshot => setMaintenancePeriods(snapshot.docs
          .map(periodDoc => ({ id: periodDoc.id, ...periodDoc.data() }))
          .filter(period => relevantIds.has(String(period.studentId || '')))),
        fallbackError => {
          console.error('No se pudieron cargar los mantenimientos relacionados:', fallbackError);
          setMaintenancePeriods([]);
        }
      );
    };

    chunks.forEach((studentIds, chunkIndex) => {
      const studentsQuery = query(
        collection(db, 'artifacts', appId, 'students'),
        where(documentId(), 'in', studentIds)
      );
      unsubs.push(onSnapshot(
        studentsQuery,
        snapshot => {
          if (studentsFallbackStarted) return;
          studentBuckets.set(chunkIndex, snapshot.docs.map(studentDoc => ({ id: studentDoc.id, ...studentDoc.data() })));
          publishBuckets(studentBuckets, setGlobalStudents);
        },
        startStudentsFallback
      ));

      const maintenanceQuery = query(
        collection(db, 'artifacts', appId, 'maintenancePeriods'),
        where('studentId', 'in', studentIds)
      );
      unsubs.push(onSnapshot(
        maintenanceQuery,
        snapshot => {
          if (maintenanceFallbackStarted) return;
          maintenanceBuckets.set(chunkIndex, snapshot.docs.map(periodDoc => ({ id: periodDoc.id, ...periodDoc.data() })));
          publishBuckets(maintenanceBuckets, setMaintenancePeriods);
        },
        startMaintenanceFallback
      ));
    });

    const teacherEmail = String(user?.email || '').trim().toLowerCase();
    const ticketSources = [
      query(collectionGroup(db, 'tickets'), where('teacherEmails', 'array-contains', teacherEmail)),
      query(collectionGroup(db, 'tickets'), where('recoveryTeacherEmails', 'array-contains', teacherEmail))
    ];
    const secureTicketBuckets = new Map();
    ticketSources.forEach((ticketSource, sourceIndex) => {
      unsubs.push(onSnapshot(ticketSource, snapshot => {
        secureTicketBuckets.set(sourceIndex, snapshot.docs
          .map(ticketDoc => ({ id: ticketDoc.id, refPath: ticketDoc.ref.path, ...ticketDoc.data() })));
        const byPath = new Map();
        secureTicketBuckets.forEach(items => items.forEach(ticket => {
          if (relevantIds.has(String(ticket.studentId || ''))) byPath.set(ticket.refPath || ticket.id, ticket);
        }));
        setTickets([...byPath.values()]);
      }, error => {
        console.error('No se pudieron cargar los tickets autorizados del profesor:', error);
        secureTicketBuckets.set(sourceIndex, []);
      }));
    });

    return () => {
      unsubs.forEach(unsub => unsub());
      if (studentsFallbackUnsub) studentsFallbackUnsub();
      if (maintenanceFallbackUnsub) maintenanceFallbackUnsub();
    };
  }, [user?.uid, db, appId, relevantStudentIds]);

  // Mantenemos una única escucha estable para los resúmenes del profesor.
  // Antes se desmontaba y recreaba un listener distinto cada vez que cambiaba
  // `date`. Firestore 12.x puede dejar su contador interno de targets en -1
  // durante esa sucesión rápida de altas/bajas y lanzar ca9/b815, bloqueando
  // por completo la interfaz. La fecha seleccionada se filtra después en
  // memoria, por lo que no necesitamos rotar la suscripción al navegar.
  useEffect(() => {
    if (!user?.uid) {
      setDailyReports([]);
      return;
    }

    return onSnapshot(
      collection(db, 'artifacts', appId, 'users', user.uid, 'dailyReports'),
      reportsSnapshot => setDailyReports(reportsSnapshot.docs.map(reportSnap => ({
        id: reportSnap.id,
        ...reportSnap.data()
      }))),
      error => {
        console.error('No se pudieron cargar los resúmenes diarios del profesor:', error);
        setDailyReports([]);
      }
    );
  }, [user?.uid, db, appId]);

  useEffect(() => {
    const reportForDate = dailyReports.find(r => r.id === date);
    if (reportForDate) {
      setDailyForm({
        generalFeedback: reportForDate.generalFeedback || '',
        incidents: reportForDate.incidents || '',
        newStudents: reportForDate.newStudents || '',
        materialIssues: reportForDate.materialIssues || '',
        hoursTaught: reportForDate.hoursTaught || '',
        equipmentAndRoomChecked: reportForDate.equipmentAndRoomChecked === true,
        closingChecked: reportForDate.closingChecked === true
      });
    } else {
      setDailyForm({
        generalFeedback: '',
        incidents: '',
        newStudents: '',
        materialIssues: '',
        hoursTaught: '',
        equipmentAndRoomChecked: false,
        closingChecked: false
      });
    }
  }, [date, dailyReports]);

  const handleAddSlot = async (day) => {
    if (!newSlot.start || !newSlot.end) return showNotification({type:'error', text: 'Debes rellenar inicio y fin.'});
    if (newSlot.start >= newSlot.end) return showNotification({type:'error', text: 'La hora de inicio debe ser anterior al fin.'});
    
    const updatedSlots = { ...availability };
    updatedSlots[day] = [...(updatedSlots[day] || []), { start: newSlot.start, end: newSlot.end }];
    updatedSlots[day].sort((a,b) => a.start.localeCompare(b.start));

    try {
      await setDoc(doc(db, 'artifacts', appId, 'availability', normalizeTeacherKey(getTeacherName())), { slots: updatedSlots }, { merge: true });
      setNewSlot({ day: null, start: '', end: '' });
      showNotification({type:'success', text: 'Franja añadida a tu horario disponible para el centro.'});
    } catch(e) {
      showNotification({type:'error', text: 'Error al guardar la franja.'});
    }
  };

  const handleDeleteSlot = async (day, index) => {
    const updatedDaySlots = (availability[day] || []).filter((_, i) => i !== index);
    const updatedSlots = { ...availability, [day]: updatedDaySlots };

    try {
      await setDoc(doc(db, 'artifacts', appId, 'availability', normalizeTeacherKey(getTeacherName())), { slots: updatedSlots }, { merge: true });
      showNotification({type:'success', text: 'Franja eliminada de tu disponibilidad declarada. Las clases ya asignadas no se modifican.'});
    } catch(e) {
      showNotification({type:'error', text: 'Error al eliminar.'});
    }
  };

  const doesTemporaryChangeBelongToClass = (change = {}, classDataOrId = '') => {
    const classData = typeof classDataOrId === 'object' && classDataOrId !== null ? classDataOrId : null;
    const classId = classData?.id ?? classDataOrId;
    const classes = [...recurringClasses, ...externalRecurringClasses];
    const candidates = [...new Map(classes.filter(item => String(item.id) === String(classId)).map(item => [item.refPath || item.id, item])).values()];
    const resolved = classData || (candidates.length === 1 ? candidates[0] : null);
    if (change.classRefPath) return Boolean(resolved?.refPath && change.classRefPath === resolved.refPath);
    return Boolean(candidates.length <= 1 && String(change.classId || '') && String(change.classId) === String(classId));
  };

  const getClassTemporaryChanges = (classDataOrId = '') => temporaryClassChanges
    .filter(change =>
      doesTemporaryChangeBelongToClass(change, classDataOrId) &&
      !isTemporaryClassChangeClosed(change)
    )
    .sort((a, b) => {
      const dateComparison = normalizeTemporaryClassChangeDate(a.from).localeCompare(normalizeTemporaryClassChangeDate(b.from));
      if (dateComparison !== 0) return dateComparison;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });

  const getActiveClassTemporaryChange = (classDataOrId = '', targetDate = getTodayLocalString()) => (
    getClassTemporaryChanges(classDataOrId).find(change => isTemporaryClassChangeActiveForDate(change, targetDate)) || null
  );

  const getUpcomingClassTemporaryChange = (classDataOrId = '', targetDate = getTodayLocalString()) => {
    const referenceDate = normalizeTemporaryClassChangeDate(targetDate);
    return getClassTemporaryChanges(classDataOrId)
      .find(change => {
        const from = normalizeTemporaryClassChangeDate(change.from);
        const until = normalizeTemporaryClassChangeDate(change.until);
        return Boolean(from && until && referenceDate && from > referenceDate && until >= referenceDate);
      }) || null;
  };

  const getEffectiveClassForDate = (classData = {}, targetDate = getTodayLocalString()) => {
    if (!classData || isPunctualClass(classData)) return classData;
    const temporaryChange = getActiveClassTemporaryChange(classData, targetDate);
    if (!temporaryChange) return classData;

    const rawOfficialSchedule = temporaryChange.officialSchedule || {
      dayOfWeek: classData.dayOfWeek,
      time: classData.time,
      sede: classData.sede,
      sala: classData.sala,
      centerId: classData.centerId,
      roomId: classData.roomId,
      teacher: classData.teacher,
      duration: classData.duration
    };
    const officialLocation = getLocationIdentity(
      rawOfficialSchedule.centerId || rawOfficialSchedule.sede,
      rawOfficialSchedule.roomId || rawOfficialSchedule.sala
    );
    const normalizedOfficialSchedule = {
      ...rawOfficialSchedule,
      sede: getClassCenterName({ ...classData, ...rawOfficialSchedule }),
      sala: getClassRoomName({ ...classData, ...rawOfficialSchedule }),
      centerId: rawOfficialSchedule.centerId || officialLocation.centerId,
      roomId: rawOfficialSchedule.roomId || officialLocation.roomId
    };
    const effectiveLocationData = {
      ...classData,
      sede: temporaryChange.sede || classData.sede,
      sala: temporaryChange.sala || classData.sala,
      centerId: temporaryChange.centerId || classData.centerId,
      roomId: temporaryChange.roomId || classData.roomId
    };
    const effectiveLocation = getLocationIdentity(
      effectiveLocationData.centerId || effectiveLocationData.sede,
      effectiveLocationData.roomId || effectiveLocationData.sala
    );

    return {
      ...classData,
      dayOfWeek: Number(temporaryChange.dayOfWeek),
      time: temporaryChange.time || classData.time,
      sede: getClassCenterName(effectiveLocationData),
      sala: getClassRoomName(effectiveLocationData),
      centerId: temporaryChange.centerId || classData.centerId || effectiveLocation.centerId,
      roomId: temporaryChange.roomId || classData.roomId || effectiveLocation.roomId,
      teacher: getOfficialTeacherName(temporaryChange.teacher || classData.teacher),
      duration: Number(temporaryChange.duration) || Number(classData.duration) || 60,
      temporaryClassChange: temporaryChange,
      officialSchedule: normalizedOfficialSchedule
    };
  };

  const teacherClassIds = useMemo(() => new Set(recurringClasses.map(c => c.id)), [recurringClasses]);

  const isPlanningGestionRelevantForClass = (gestion = {}, classData = {}) => {
    if (!gestion || gestion.status !== 'pendiente' || !PLANNING_GESTION_TYPES.has(gestion.type) || !classData) return false;
    const classId = classData.id || classData.classId;

    if (gestion.requestedClass && classId && gestion.requestedClass === classId) return true;

    if (gestion.studentId) {
      return (classData.students || []).some(studentEntry =>
        studentEntry.id === gestion.studentId && isFixedClassStudent(studentEntry)
      );
    }

    return false;
  };

  const pendingPlanningGestiones = useMemo(() => {
    const teacherName = normalizeTeacherKey(getTeacherName());

    return gestiones
      .filter(g => g.status === 'pendiente' && PLANNING_GESTION_TYPES.has(g.type))
      .filter(g => {
        if (g.requestedClass && teacherClassIds.has(g.requestedClass)) return true;
        if (g.requestedTeacher && normalizeTeacherKey(g.requestedTeacher) === teacherName) return true;
        return recurringClasses.some(c => isPlanningGestionRelevantForClass(g, c));
      })
      .sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  }, [gestiones, recurringClasses, teacherClassIds, user]);

  const getPlanningGestionesForClass = (classData = {}) => {
    if (!classData) return [];
    return pendingPlanningGestiones.filter(g => isPlanningGestionRelevantForClass(g, classData));
  };

  const getPlanningGestionesForStudent = (studentId, classData = null) => {
    if (!studentId) return [];
    return pendingPlanningGestiones.filter(g => {
      if (g.studentId !== studentId) return false;
      if (!classData) return true;
      const classId = classData.id || classData.classId;
      if (g.type === 'ampliar_clases') return g.requestedClass === classId;
      return true;
    });
  };

  const getPlanningGestionClassContext = (gestion = {}, classData = null) => {
    const classId = classData?.id || classData?.classId || '';
    if (gestion.type === 'cambio_horario') {
      if (gestion.requestedClass && gestion.requestedClass === classId) return 'Entra en esta clase si Admin ejecuta el cambio.';
      return 'Sale de esta clase si Admin ejecuta el cambio.';
    }
    if (gestion.type === 'ampliar_clases') return 'Entraría en esta clase si Admin ejecuta la ampliación.';
    if (gestion.type === 'baja') return 'Dejará de venir si Admin ejecuta la baja.';
    if (gestion.type === 'mantenimiento') return 'Quedará en mantenimiento/plaza reservada si Admin lo ejecuta.';
    if (gestion.type === 'reactivar_plaza') return 'Finalizará anticipadamente el mantenimiento si Admin lo ejecuta.';
    return 'Gestión pendiente de coordinación.';
  };

  const renderPlanningBadge = (gestion = {}, classData = null) => {
    const label = getPlanningGestionLabel(gestion);
    const style = getPlanningGestionStyle(gestion);
    return (
      <span key={gestion.id} title={getPlanningGestionClassContext(gestion, classData)} className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest ${style}`}>
        {gestion.type === 'baja' && <UserMinus className="w-3 h-3" />}
        {gestion.type === 'mantenimiento' && <Snowflake className="w-3 h-3" />}
        {gestion.type === 'reactivar_plaza' && <CheckCircle className="w-3 h-3" />}
        {gestion.type === 'cambio_horario' && <RefreshCcw className="w-3 h-3" />}
        {gestion.type === 'ampliar_clases' && <PlusCircle className="w-3 h-3" />}
        {label}
        {gestion.targetMonth ? ` · ${gestion.targetMonth}` : ''}
      </span>
    );
  };

  const notifications = useMemo(() => {
    const isRelevantForTeacher = (g) => {
      if (g.status !== 'pendiente') return false;

      if (PLANNING_GESTION_TYPES.has(g.type)) {
        if (g.requestedClass && teacherClassIds.has(g.requestedClass)) return true;
        if (g.requestedTeacher && isSameTeacher(g.requestedTeacher, getTeacherName())) return true;
        return recurringClasses.some(c => isPlanningGestionRelevantForClass(g, c));
      }

      if (g.type === 'aviso_ausencia' && g.requestedClass && teacherClassIds.has(g.requestedClass)) {
        return true;
      }

      if (g.type === 'recuperacion') {
        if (g.requestedClass && teacherClassIds.has(g.requestedClass)) return true;
        if (g.requestedTeacher && isSameTeacher(g.requestedTeacher, getTeacherName())) return true;
      }

      return false;
    };

    const visibleGestiones = isAdmin
      ? gestiones.filter(g => g.status === 'pendiente')
      : gestiones.filter(isRelevantForTeacher);

    return visibleGestiones.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  }, [gestiones, recurringClasses, teacherClassIds, isAdmin, user]);

  const visibleInternalTeacherNotifications = useMemo(() => {
    const teacherName = normalizeTeacherKey(getTeacherName());
    const teacherEmail = String(user?.email || '').trim().toLowerCase();
    const assignedTeacherNames = new Set(recurringClasses.map(clase => normalizeTeacherKey(clase.teacher)).filter(Boolean));

    return teacherNotifications.filter(notification => {
      const targetName = normalizeTeacherKey(notification.teacherNameNormalized || notification.teacherName || '');
      const targetEmail = String(notification.teacherEmail || '').trim().toLowerCase();
      const targetUid = String(notification.teacherUid || '').trim();
      return Boolean(
        (targetUid && targetUid === user?.uid) ||
        (targetEmail && targetEmail === teacherEmail) ||
        (targetName && (targetName === teacherName || assignedTeacherNames.has(targetName)))
      );
    });
  }, [teacherNotifications, recurringClasses, user?.uid, user?.email]);

  const pendingInternalTeacherNotifications = useMemo(() => (
    visibleInternalTeacherNotifications.filter(notification => notification.status !== 'read' && !notification.readAt)
  ), [visibleInternalTeacherNotifications]);

  const readInternalTeacherNotifications = useMemo(() => (
    visibleInternalTeacherNotifications
      .filter(notification => notification.status === 'read' || notification.readAt)
      .sort((a, b) => new Date(b.readAt || b.createdAt || 0) - new Date(a.readAt || a.createdAt || 0))
  ), [visibleInternalTeacherNotifications]);



  const teacherAnnouncementMatches = (ann = {}) => {
    if (ann.archived || ann.pollStatus === 'archived' || ann.callStatus === 'archived') return false;
    const audienceType = ann.audienceType || 'all';
    const audienceValue = String(ann.audienceValue || '').trim();

    // Avisos generales: los leen alumnos y profesores.
    if (audienceType === 'all') return true;

    // Avisos internos publicados desde AdminPortal solo para profesores.
    if (audienceType === 'teachers') return true;

    if (!audienceValue) return false;

    const teacherName = normalizeTeacherKey(getTeacherName());
    const teacherEmail = String(user?.email || '').toLowerCase();
    const valueLower = normalizeTeacherKey(audienceValue);
    const announcementClasses = [
      ...recurringClasses,
      ...allRecurringClasses
        .map(classData => getEffectiveClassForDate(classData, getTodayLocalString()))
        .filter(classData => isSameTeacher(classData.teacher, getTeacherName()))
    ];

    if (audienceType === 'profesor') {
      return valueLower === teacherName || audienceValue.toLowerCase() === teacherEmail;
    }
    if (audienceType === 'sede') {
      return announcementClasses.some(c => isSameCenter(c.centerId || c.sede || 'Tarragona', audienceValue));
    }
    if (audienceType === 'instrumento') {
      return announcementClasses.some(c => (c.subject || '') === audienceValue);
    }

    // Cierre seguro: si aparece un tipo de audiencia nuevo, no lo mostramos por defecto.
    return false;
  };

  const visibleTeacherAnnouncements = useMemo(() => {
    return announcements.filter(teacherAnnouncementMatches);
  }, [announcements, recurringClasses, allRecurringClasses, temporaryClassChanges, settings.teachersList, user, centers]);

  const latestTeacherAnnouncementId = visibleTeacherAnnouncements.length > 0 ? String(visibleTeacherAnnouncements[0].id) : null;
  const hasUnreadTeacherTablon = Boolean(latestTeacherAnnouncementId && latestTeacherAnnouncementId !== lastSeenTeacherTablon);

  useEffect(() => {
    if (activeTab !== 'notifications' || notificationsView !== 'tablon' || !latestTeacherAnnouncementId || !user?.uid) return;
    if (latestTeacherAnnouncementId === lastSeenTeacherTablon) return;

    setDoc(doc(db, 'artifacts', appId, 'users', user.uid), {
      lastSeenTeacherTablon: latestTeacherAnnouncementId
    }, { merge: true }).catch(e => console.error('Error al marcar tablón de profesor como leído', e));
    setLastSeenTeacherTablon(latestTeacherAnnouncementId);
  }, [activeTab, notificationsView, latestTeacherAnnouncementId, lastSeenTeacherTablon, db, appId, user?.uid]);

  const getTeacherTaskClassLine = (classId = '') => {
    if (!classId) return '';
    const selectedClass = recurringClasses.find(c => c.id === classId);
    return selectedClass ? formatClassSummary(selectedClass) : '';
  };

  const openTaskModal = (type = 'self_task') => {
    setTaskForm({
      type,
      requestType: type === 'admin_request' ? 'otro' : '',
      title: '',
      description: '',
      priority: 'normal',
      dueDate: '',
      relatedClassId: ''
    });
    setTaskModal(type);
  };

  const closeTaskModal = () => {
    if (isSavingTask) return;
    setTaskModal(null);
  };

  const saveTeacherTask = async () => {
    if (!taskForm.title.trim() || isSavingTask) {
      showNotification({ type: 'error', text: 'Escribe un título para la tarea.' });
      return;
    }

    setIsSavingTask(true);
    const now = new Date().toISOString();
    const taskId = `teacher-task-${Date.now()}`;
    const selectedClass = recurringClasses.find(c => c.id === taskForm.relatedClassId) || null;
    const payload = {
      type: taskForm.type,
      requestType: taskForm.type === 'admin_request' ? (taskForm.requestType || 'otro') : '',
      teacherUid: user.uid,
      teacherEmail: user.email,
      teacherName: getOfficialTeacherName(),
      title: taskForm.title.trim(),
      description: taskForm.description.trim(),
      priority: taskForm.priority || 'normal',
      dueDate: taskForm.dueDate || '',
      relatedClassId: selectedClass?.id || '',
      relatedClassLine: selectedClass ? formatClassSummary(selectedClass) : '',
      relatedClassTeacher: selectedClass?.teacher || '',
      status: 'pendiente',
      createdAt: now,
      updatedAt: now,
      createdFrom: 'teacher_portal'
    };

    try {
      await setDoc(doc(db, 'artifacts', appId, 'teacherTasks', taskId), payload);

      // Las peticiones a coordinación se guardan en teacherTasks y las recoge AdminPortal.
      // No enviamos email para evitar duplicar ruido interno.

      setTaskModal(null);
      showNotification({ type: 'success', text: payload.type === 'admin_request' ? 'Petición registrada para coordinación.' : 'Tarea creada.' });
    } catch (e) {
      console.error('Error al guardar tarea de profesor', e);
      showNotification({ type: 'error', text: 'No se pudo guardar la tarea.' });
    } finally {
      setIsSavingTask(false);
    }
  };

  const updateTeacherTaskStatus = async (task, status) => {
    if (!task?.id) return;

    const now = new Date().toISOString();
    const payload = {
      status,
      updatedAt: now,
      updatedBy: user?.email || '',
      updatedByName: getOfficialTeacherName()
    };

    if (isAdminAssignmentTask(task)) {
      if (status === 'en_curso') {
        payload.startedAt = task.startedAt || now;
        payload.startedBy = user?.email || '';
        payload.startedByName = getOfficialTeacherName();
      }

      if (status === 'completada') {
        const response = window.prompt('Respuesta para coordinación al completar el encargo (opcional):', task.teacherResponse || task.completionNote || '');
        if (response === null) return;
        payload.completedAt = now;
        payload.completedBy = user?.email || '';
        payload.completedByName = getOfficialTeacherName();
        payload.teacherResponse = String(response || '').trim();
        payload.completionNote = String(response || '').trim();
      }

      if (status === 'rechazada') {
        const reason = window.prompt('Motivo del rechazo para coordinación:', task.rejectionReason || '');
        if (reason === null) return;
        const cleanReason = String(reason || '').trim();
        if (!cleanReason) {
          showNotification({ type: 'error', text: 'Para rechazar un encargo debes escribir un motivo.' });
          return;
        }
        payload.rejectedAt = now;
        payload.rejectedBy = user?.email || '';
        payload.rejectedByName = getOfficialTeacherName();
        payload.rejectionReason = cleanReason;
        payload.teacherResponse = cleanReason;
      }
    } else if (status === 'completada' || status === 'resuelta') {
      payload.completedAt = now;
      payload.completedBy = user?.email || '';
      payload.completedByName = getOfficialTeacherName();
    }

    try {
      await updateDoc(doc(db, 'artifacts', appId, 'teacherTasks', task.id), payload);
      showNotification({ type: 'success', text: 'Tarea actualizada.' });
    } catch (e) {
      console.error('Error al actualizar tarea', e);
      showNotification({ type: 'error', text: 'No se pudo actualizar la tarea.' });
    }
  };

  const deleteTeacherTask = async (task) => {
    if (!task?.id) return;
    const ok = window.confirm('¿Eliminar esta tarea definitivamente?');
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'artifacts', appId, 'teacherTasks', task.id));
      showNotification({ type: 'success', text: 'Tarea eliminada.' });
    } catch (e) {
      console.error('Error al eliminar tarea', e);
      showNotification({ type: 'error', text: 'No se pudo eliminar la tarea.' });
    }
  };

  const visibleTeacherTasks = useMemo(() => {
    const teacherName = normalizeTeacherKey(getTeacherName());
    const teacherEmail = String(user?.email || '').toLowerCase();
    return teacherTasks.filter(task => {
      if (isAdmin) return true;
      if (task.teacherUid && task.teacherUid === user?.uid) return true;
      if (task.teacherEmail && String(task.teacherEmail).toLowerCase() === teacherEmail) return true;
      return task.teacherName && normalizeTeacherKey(task.teacherName) === teacherName;
    });
  }, [teacherTasks, user, isAdmin]);

  const openTeacherTasksCount = visibleTeacherTasks.filter(isTeacherTaskOpen).length;
  const pendingSelfTasks = visibleTeacherTasks.filter(task => task.type === 'self_task' && isTeacherTaskOpen(task));
  const pendingAdminRequests = visibleTeacherTasks.filter(task => task.type === 'admin_request' && isTeacherTaskOpen(task));
  const pendingAdminAssignments = visibleTeacherTasks.filter(task => isAdminAssignmentTask(task) && isTeacherTaskOpen(task));
  const completedTeacherTasks = visibleTeacherTasks.filter(isTeacherTaskClosed);

  const recordsForSelectedDate = useMemo(() => {
    return uniqueRecords
      .filter(record => record.date === date)
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));
  }, [uniqueRecords, date]);

  const selectedDailyReport = useMemo(() => {
    return dailyReports.find(report => report.id === date);
  }, [dailyReports, date]);

  const isDailyReportSubmitted = Boolean(
    selectedDailyReport?.submittedAt || lastReportSentDate === date
  );

  const dashboardItems = useMemo(() => {
    const selectedDayOfWeek = getDayOfWeek(date);
    const items = [];
    const recordsToday = uniqueRecords.filter(r => r.date === date);

    const scheduledToday = allRecurringClasses
      .map(classData => getEffectiveClassForDate(classData, date))
      .filter(classData => isSameTeacher(classData.teacher, getTeacherName()))
      .filter(classData => {
        if (isPunctualClass(classData)) {
          const punctualDate = classData.date || classData.specificDate;
          if (punctualDate !== date) return false;
        } else if (Number(classData.dayOfWeek) !== Number(selectedDayOfWeek)) {
          return false;
        }

        if (classData.cancelledDates && classData.cancelledDates.includes(date)) return false;
        return true;
      });

    scheduledToday.forEach(rc => {
      const recordExists = recordsToday.find(r => r.classId === rc.id);
      if (recordExists) items.push({ type: 'completed', data: recordExists });
      else items.push({ type: 'pending', data: rc });
    });

    recordsToday.forEach(r => {
      const isScheduled = scheduledToday.find(rc => rc.id === r.classId);
      if (!isScheduled) items.push({ type: 'completed', data: r });
    });

    return items.sort((a, b) => (a.data.time || '').localeCompare(b.data.time || ''));
  }, [date, uniqueRecords, allRecurringClasses, temporaryClassChanges, settings.teachersList, centers]);

  const isExpiredDate = useMemo(() => {
    const classDate = new Date(date);
    const now = new Date();
    const diffMs = now - classDate;
    const diffHours = diffMs / (1000 * 60 * 60);
    return diffHours > 36;
  }, [date]);

  const showNotification = (msg) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 3000);
  };

  const markInternalTeacherNotificationRead = async (notificationItem) => {
    if (!notificationItem?.id) return;
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'teacherNotifications', notificationItem.id), {
        status: 'read',
        readAt: new Date().toISOString(),
        readByUid: user?.uid || '',
        readByEmail: user?.email || '',
        readByName: getOfficialTeacherName()
      });
      showNotification({ type: 'success', text: 'Aviso marcado como enterado.' });
    } catch (error) {
      console.error('Error al marcar el aviso interno como leído:', error);
      showNotification({ type: 'error', text: 'No se pudo marcar el aviso como leído.' });
    }
  };

  const dismissNotification = async (id) => {
    try {
      await updateDoc(doc(db, 'artifacts', appId, 'gestiones', id), { status: 'completado' });
    } catch (e) {
      console.error("Error al ocultar notificación", e);
    }
  };

  const getRecoveryClass = (gestion = {}) => {
    if (gestion.requestedClassRefPath) return recurringClasses.find(c => c.refPath === gestion.requestedClassRefPath) || null;
    const matches = recurringClasses.filter(c => c.id === gestion.requestedClass);
    return matches.length === 1 ? matches[0] : null;
  };

  const formatClassSummary = (clase = {}) => {
    if (!clase) return 'Clase no localizada';
    return `${clase.subject || 'Clase'} · ${getDayName(clase.dayOfWeek)} · ${clase.time || ''}h · ${getClassCenterName(clase)}${clase.sala || clase.roomId ? ` · ${getClassRoomName(clase)}` : ''}`;
  };

  const isTemporaryRelocationActiveForDate = (relocation = {}, targetDate = date) => {
    if (!relocation || relocation.status === 'cancelled') return false;
    return Boolean(relocation.from && relocation.until && relocation.from <= targetDate && relocation.until >= targetDate);
  };

  const getTemporaryRelocationsForDate = (targetDate = date) => {
    return temporaryRelocations.filter(rel => isTemporaryRelocationActiveForDate(rel, targetDate));
  };

  const isMaintenanceStatusClosed = (status = '') => ['cancelled', 'cancelada', 'finalizada', 'expired'].includes(String(status || '').toLowerCase());

  const isMaintenancePeriodActiveForDate = (period = {}, targetDate = date) => {
    if (!period || isMaintenanceStatusClosed(period.status)) return false;
    return Boolean(period.from && period.until && period.from <= targetDate && period.until >= targetDate);
  };

  const getActiveStudentMaintenancePeriod = (studentId, targetDate = date) => {
    if (!studentId) return null;
    return maintenancePeriods.find(period =>
      period.studentId === studentId && isMaintenancePeriodActiveForDate(period, targetDate)
    ) || null;
  };

  const isStudentInMaintenance = (studentId, targetDate = date) => Boolean(getActiveStudentMaintenancePeriod(studentId, targetDate));

  const formatMaintenancePeriodLine = (period = {}) => {
    if (!period?.from || !period?.until) return 'mantenimiento temporal';
    return `mantenimiento temporal · ${formatDateSpanish(period.from)} - ${formatDateSpanish(period.until)}`;
  };

  const isAttendanceBlockedStudent = (student = {}, targetDate = date) => Boolean(
    student.isMaintenance ||
    isStudentInMaintenance(student.id, targetDate)
  );

  const enrichStudentMaintenanceState = (studentEntry = {}, targetDate = date) => {
    const maintenancePeriod = getActiveStudentMaintenancePeriod(studentEntry.id, targetDate);
    if (!maintenancePeriod) return { ...studentEntry, isMaintenance: false, maintenancePeriod: null, maintenanceLabel: '' };

    return {
      ...studentEntry,
      isMaintenance: true,
      maintenancePeriod,
      maintenanceFrom: maintenancePeriod.from || '',
      maintenanceUntil: maintenancePeriod.until || '',
      maintenanceLabel: formatMaintenancePeriodLine(maintenancePeriod)
    };
  };

  const buildTemporaryRelocatedStudent = (relocation = {}) => {
    const studentInfo = globalStudents.find(s => s.id === relocation.studentId) || {};
    const displayName = studentInfo?.useAlias && studentInfo?.alias
      ? studentInfo.alias
      : (studentInfo?.name || relocation.studentName || 'Alumno');

    return {
      id: relocation.studentId,
      name: displayName,
      email: studentInfo?.email || relocation.studentEmail || '',
      isPaused: false,
      status: 'present',
      isTemporaryRelocation: true,
      temporaryRelocationId: relocation.id,
      temporaryFrom: relocation.from,
      temporaryUntil: relocation.until,
      sourceClassId: relocation.sourceClassId,
      targetClassId: relocation.targetClassId,
      sourceClassLine: relocation.sourceClassLine || '',
      targetClassLine: relocation.targetClassLine || '',
      relocationLabel: `Recolocado temporalmente aquí · ${formatDateSpanish(relocation.from)} - ${formatDateSpanish(relocation.until)}`
    };
  };

  const buildTemporaryRelocatedOutStudent = (studentEntry = {}, relocation = {}) => {
    const studentInfo = globalStudents.find(s => s.id === studentEntry.id || s.id === relocation.studentId) || {};
    const displayName = studentInfo?.useAlias && studentInfo?.alias
      ? studentInfo.alias
      : (studentInfo?.name || studentEntry.name || relocation.studentName || 'Alumno');

    return {
      ...studentEntry,
      id: studentEntry.id || relocation.studentId,
      name: displayName,
      email: studentInfo?.email || studentEntry.email || relocation.studentEmail || '',
      status: 'relocated_out',
      isTemporarilyRelocatedOut: true,
      temporaryRelocationId: relocation.id,
      temporaryFrom: relocation.from,
      temporaryUntil: relocation.until,
      sourceClassId: relocation.sourceClassId,
      targetClassId: relocation.targetClassId,
      sourceClassLine: relocation.sourceClassLine || '',
      targetClassLine: relocation.targetClassLine || '',
      nonComputableReason: 'relocated_out',
      nonComputableLabel: `Fuera temporalmente · ${formatDateSpanish(relocation.from)} - ${formatDateSpanish(relocation.until)}`
    };
  };

  const getStudentStartInfoLine = (student = {}) => {
    const startDate = student.classStartDate || student.startDate || '';
    return startDate ? `Inicio previsto: ${formatDateSpanish(startDate)}` : 'Inicio futuro';
  };

  const getStudentEndInfoLine = (student = {}) => {
    const endDate = student.classEndDate || student.scheduledEndDate || student.endDate || '';
    return endDate ? `Finalizó: ${formatDateSpanish(endDate)}` : 'Fin programado';
  };

  const getEffectiveStudentsForClass = (classData = {}, targetDate = date) => {
    const activeRelocations = getTemporaryRelocationsForDate(targetDate);

    const relocatedOutIds = new Set(
      activeRelocations
        .filter(rel => rel.sourceClassId === classData.id)
        .map(rel => rel.studentId)
    );

    const baseStudents = (classData.students || [])
      .filter(studentEntry => !relocatedOutIds.has(studentEntry.id))
      .filter(studentEntry => {
        const studentInfo = globalStudents.find(g => g.id === studentEntry.id) || {};
        if (studentInfo?.globalStatus === 'baja') return false;
        return isStudentClassActiveForDate(studentEntry, studentInfo, targetDate);
      })
      .map(studentEntry => enrichStudentMaintenanceState(studentEntry, targetDate));

    const relocatedIn = activeRelocations
      .filter(rel => rel.targetClassId === classData.id)
      .filter(rel => {
        const studentInfo = globalStudents.find(g => g.id === rel.studentId) || {};
        return studentInfo?.globalStatus !== 'baja';
      })
      .filter(rel => !baseStudents.some(studentEntry => studentEntry.id === rel.studentId))
      .map(rel => enrichStudentMaintenanceState(buildTemporaryRelocatedStudent(rel), targetDate));

    return [...baseStudents, ...relocatedIn];
  };

  const getEffectiveActiveStudentsForClass = (classData = {}, targetDate = date) => {
    return getEffectiveStudentsForClass(classData, targetDate).filter(s => {
      const studentInfo = globalStudents.find(g => g.id === s.id);
      return !isAttendanceBlockedStudent(s, targetDate) &&
        isStudentClassActiveForDate(s, studentInfo, targetDate) &&
        (!s.isRecovery || s.recoveryDate === targetDate);
    });
  };

  const monthlyPayroll = useMemo(() => {
    const targetMonth = selectedPayrollMonth;
    const teacherName = getTeacherName();
    const teacherKey = normalizeTeacherKey(teacherName);
    const vacationDates = (settings.vacaciones || []).filter(item => String(item || '').startsWith(`${targetMonth}-`));
    const scheduledHoursByDate = {};
    const isHoliday = (classData, day) => (settings.festivos || []).includes(day) || isClassOnLocalHoliday(classData, day);
    const attendanceOutsideHolidays = uniqueRecords.filter(record => !isHoliday(record, String(record.date || '').trim().slice(0, 10)));

    vacationDates.forEach(vacationDate => {
      const vacationDay = getLocalDayOfWeekFromDate(vacationDate);
      if (vacationDay === null) return;
      scheduledHoursByDate[vacationDate] = allRecurringClasses
        .filter(classData => !isPunctualClass(classData))
        .filter(classData => isSameTeacher(classData.teacher, teacherName))
        .filter(classData => Number(classData.dayOfWeek) === vacationDay)
        .filter(classData => !isHoliday(classData, vacationDate))
        .filter(classData => getEffectiveActiveStudentsForClass(classData, vacationDate).length > 0)
        .reduce((hours, classData) => hours + Math.max(1, normalizeNumber(classData.duration || 60)) / 60, 0);
    });

    const vacationCalculation = calculateVacationPayroll({
      targetMonth,
      vacationDates,
      records: attendanceOutsideHolidays,
      scheduledHoursByDate
    });
    const currentRecords = attendanceOutsideHolidays.filter(record => record.date?.startsWith(targetMonth) && !record.isRenounced);
    const currentHours = currentRecords.reduce((hours, record) => hours + normalizeNumber(record.duration || 60) / 60, 0);
    const adjustmentItems = payrollAdjustments
      .filter(adjustment => adjustment.month === targetMonth && normalizeTeacherKey(adjustment.teacher) === teacherKey)
      .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
    const adjustmentHours = adjustmentItems.reduce((hours, adjustment) => hours + normalizeNumber(adjustment.hours), 0);
    const totalBeforeAdjustments = currentHours + vacationCalculation.vacationHours;
    const totalHours = totalBeforeAdjustments + adjustmentHours;
    const earnings = totalHours * (settings.hourlyRate || 0);

    return {
      realHours: currentHours.toFixed(2),
      projectedHours: vacationCalculation.vacationHours.toFixed(2),
      vacationDays: vacationCalculation.vacationDays,
      vacationCalculation,
      adjustmentHours: adjustmentHours.toFixed(2),
      adjustmentItems,
      totalBeforeAdjustments: totalBeforeAdjustments.toFixed(2),
      totalHours: totalHours.toFixed(2),
      earnings: earnings.toFixed(2)
    };
  }, [uniqueRecords, selectedPayrollMonth, settings, centers, payrollAdjustments, allRecurringClasses, globalStudents, maintenancePeriods, temporaryRelocations, user, staffProfile]);

  const closingChecklistApplies = date >= CLOSING_CHECKLIST_START_DATE;

  const closingDuty = useMemo(() => {
    if (!closingChecklistApplies || !closingScheduleLoaded || !date) return null;

    const selectedDayOfWeek = getDayOfWeek(date);
    const myTeacherName = getTeacherName();
    const catalogChanges = closingScheduleCatalog.temporaryClassChanges || [];
    const rows = [];

    const findSubstitutionForClass = classData => substitutions.find(substitution => {
      if (String(substitution.date || '') !== date) return false;
      return String(substitution.originalClassId || '') === String(classData.id || '')
        || Boolean(
          substitution.originalClassRefPath
          && classData.refPath
          && String(substitution.originalClassRefPath) === String(classData.refPath)
        );
    }) || null;

    const addScheduleRow = (classData = {}, source = 'catalog') => {
      const range = getClassTimeRange(classData.time, classData.duration);
      if (!range) return;
      const location = getLocationIdentity(
        classData.centerId || classData.sede || 'Tarragona',
        classData.roomId || classData.sala || 'Sala 1'
      );
      rows.push({
        id: String(classData.id || `${source}-${rows.length}`),
        centerId: location.centerId,
        centerName: getClassCenterName(classData),
        teacher: classData.teacher,
        endMinutes: range.end,
        endTime: formatMinutesToTime(range.end),
        source
      });
    };

    (closingScheduleCatalog.classes || []).forEach(baseClass => {
      if (Number(baseClass.activeStudentCount || 0) <= 0) return;

      const activeChange = catalogChanges.find(change => (
        String(change.classId || '') === String(baseClass.id || '')
        && isTemporaryClassChangeActiveForDate(change, date)
      ));
      let effectiveClass = activeChange
        ? {
            ...baseClass,
            dayOfWeek: Number(activeChange.dayOfWeek),
            time: activeChange.time || baseClass.time,
            sede: activeChange.sede || baseClass.sede,
            sala: activeChange.sala || baseClass.sala,
            centerId: activeChange.centerId || baseClass.centerId,
            roomId: activeChange.roomId || baseClass.roomId,
            duration: Number(activeChange.duration) || Number(baseClass.duration) || 60,
            teacher: activeChange.teacher || baseClass.teacher
          }
        : baseClass;

      if (Number(effectiveClass.dayOfWeek) !== Number(selectedDayOfWeek)) return;
      if ((baseClass.cancelledDates || []).includes(date)) return;
      if (isClassBlockedForDate(effectiveClass, date)) return;

      const substitution = findSubstitutionForClass(baseClass);
      if (substitution) {
        const substitutionStatus = String(
          substitution.status || (substitution.assumedByUid ? 'assigned' : 'open')
        ).toLowerCase();
        if (substitutionStatus === 'open') return;
        if (substitutionStatus === 'assigned') {
          effectiveClass = {
            ...effectiveClass,
            teacher: substitution.assumedTeacherName || substitution.assumedByEmail || effectiveClass.teacher
          };
        }
      }

      addScheduleRow(effectiveClass, 'catalog');
    });

    // Las clases puntuales (incluidas las sustituciones asumidas) viven en la
    // agenda privada del profesor y no forman parte del catálogo recurrente.
    allRecurringClasses
      .filter(isPunctualClass)
      .filter(classData => (classData.date || classData.specificDate || '') === date)
      .filter(classData => !(classData.cancelledDates || []).includes(date))
      .filter(classData => !isClassBlockedForDate(classData, date))
      .filter(classData => getEffectiveActiveStudentsForClass(classData, date).length > 0)
      .forEach(classData => addScheduleRow(classData, 'punctual'));

    if (rows.length === 0) return null;

    const latestEndByCenter = new Map();
    rows.forEach(row => {
      latestEndByCenter.set(
        row.centerId,
        Math.max(latestEndByCenter.get(row.centerId) ?? -1, row.endMinutes)
      );
    });

    return rows
      .filter(row => isSameTeacher(row.teacher, myTeacherName))
      .filter(row => row.endMinutes === latestEndByCenter.get(row.centerId))
      .sort((left, right) => right.endMinutes - left.endMinutes)[0] || null;
  }, [
    closingChecklistApplies,
    closingScheduleLoaded,
    closingScheduleCatalog,
    substitutions,
    allRecurringClasses,
    globalStudents,
    temporaryRelocations,
    maintenancePeriods,
    settings,
    centers,
    date,
    user
  ]);

  const teacherScheduleModel = useMemo(() => {
    const todayStr = getTodayLocalString();
    const teacherName = getTeacherName();
    const classRows = [];

    const buildClassRow = ({ classData, officialClass, status, role, temporaryChange = null, upcomingChange = null, detail = '' }) => {
      const activeCount = getEffectiveActiveStudentsForClass(officialClass || classData, todayStr).length;
      const dayOfWeek = Number(classData.dayOfWeek);
      const duration = Number(classData.duration) || 60;
      const declaredSlots = availability[String(dayOfWeek)] || availability[dayOfWeek] || [];
      return {
        key: `${role}-${classData.id}`,
        classId: classData.id,
        dayOfWeek,
        time: classData.time || '00:00',
        endTime: getClassEndTime(classData.time || '00:00', duration),
        duration,
        status,
        role,
        classData,
        officialClass: officialClass || classData,
        activeCount,
        temporaryChange,
        upcomingChange,
        detail,
        outsideAvailability: !declaredSlots.some(slot => isClassFullyCoveredBySlot(classData, slot))
      };
    };

    allRecurringClasses.filter(classData => !isPunctualClass(classData)).forEach(officialClass => {
      const officialMatches = isSameTeacher(officialClass.teacher, teacherName);
      const activeChange = getActiveClassTemporaryChange(officialClass, todayStr);
      const upcomingChange = getUpcomingClassTemporaryChange(officialClass, todayStr);

      if (!activeChange) {
        if (!officialMatches) return;
        const activeCount = getEffectiveActiveStudentsForClass(officialClass, todayStr).length;
        classRows.push(buildClassRow({
          classData: officialClass,
          officialClass,
          status: activeCount > 0 ? 'active' : 'inactive',
          role: 'official',
          upcomingChange
        }));
        return;
      }

      const effectiveClass = getEffectiveClassForDate(officialClass, todayStr);
      const effectiveMatches = isSameTeacher(effectiveClass.teacher, teacherName);
      const movedFromOfficialSlot = (
        Number(effectiveClass.dayOfWeek) !== Number(officialClass.dayOfWeek) ||
        effectiveClass.time !== officialClass.time ||
        !isSameTeacher(effectiveClass.teacher, officialClass.teacher)
      );

      if (officialMatches && movedFromOfficialSlot) {
        classRows.push(buildClassRow({
          classData: officialClass,
          officialClass,
          status: 'reserved',
          role: 'reserved',
          temporaryChange: activeChange,
          detail: `Ahora: ${getDayName(effectiveClass.dayOfWeek)} ${effectiveClass.time}h · ${getClassCenterName(effectiveClass)} · ${getClassRoomName(effectiveClass)}${!isSameTeacher(effectiveClass.teacher, officialClass.teacher) ? ` · ${getOfficialTeacherName(effectiveClass.teacher)}` : ''}`
        }));
      }

      if (effectiveMatches) {
        const activeCount = getEffectiveActiveStudentsForClass(officialClass, todayStr).length;
        classRows.push(buildClassRow({
          classData: effectiveClass,
          officialClass,
          status: activeCount > 0 ? 'temporary_active' : 'temporary_inactive',
          role: 'temporary',
          temporaryChange: activeChange,
          detail: `Temporal hasta ${formatDateSpanish(normalizeTemporaryClassChangeDate(activeChange.until))}`
        }));
      }
    });

    const visibleClassRows = classRows.filter(row => (
      ['active', 'temporary_active'].includes(row.status)
      || (row.status === 'reserved' && row.activeCount > 0)
    ));
    const statusOrder = { active: 0, temporary_active: 0, reserved: 1 };
    const weeklyRows = [...visibleClassRows].sort((a, b) =>
      Number(a.dayOfWeek) - Number(b.dayOfWeek) ||
      String(a.time || '').localeCompare(String(b.time || '')) ||
      (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9)
    );

    const punctualRows = allRecurringClasses
      .filter(isPunctualClass)
      .filter(classData => isSameTeacher(classData.teacher, teacherName))
      .filter(classData => (classData.date || classData.specificDate || '') >= todayStr)
      .filter(classData => getEffectiveActiveStudentsForClass(classData, classData.date || classData.specificDate).length > 0)
      .map(classData => {
        const punctualDate = classData.date || classData.specificDate;
        return {
          ...buildClassRow({
            classData,
            officialClass: classData,
            status: getEffectiveActiveStudentsForClass(classData, punctualDate).length > 0 ? 'punctual' : 'punctual_inactive',
            role: 'punctual'
          }),
          date: punctualDate
        };
      })
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time).localeCompare(String(b.time)));

    const upcomingChanges = temporaryClassChanges
      .filter(change => !isTemporaryClassChangeClosed(change))
      .filter(change => normalizeTemporaryClassChangeDate(change.from) > todayStr)
      .map(change => ({
        change,
        officialClass: allRecurringClasses.find(classData => doesTemporaryChangeBelongToClass(change, classData))
      }))
      .filter(item => item.officialClass && (
        isSameTeacher(item.officialClass.teacher, teacherName) ||
        isSameTeacher(item.change.teacher, teacherName)
      ))
      .filter(item => getEffectiveActiveStudentsForClass(item.officialClass, normalizeTemporaryClassChangeDate(item.change.from)).length > 0)
      .sort((a, b) => normalizeTemporaryClassChangeDate(a.change.from).localeCompare(normalizeTemporaryClassChangeDate(b.change.from)));

    const uniqueIdsForStatus = status => new Set(classRows.filter(row => status.includes(row.status)).map(row => row.classId)).size;
    return {
      weeklyRows,
      punctualRows,
      upcomingChanges,
      outsideRows: [...visibleClassRows, ...punctualRows].filter(row =>
        row.outsideAvailability && ['active', 'temporary_active', 'punctual'].includes(row.status)
      ),
      summary: {
        activeClasses: uniqueIdsForStatus(['active', 'temporary_active']),
        reservedClasses: new Set(visibleClassRows.filter(row => row.status === 'reserved').map(row => row.classId)).size
      }
    };
  }, [allRecurringClasses, temporaryClassChanges, availability, globalStudents, maintenancePeriods, temporaryRelocations, settings.teachersList, centers]);

  const teacherCalendarModel = useMemo(() => {
    const [year, month] = String(calendarMonth || '').split('-').map(Number);
    if (!Number.isFinite(year) || !Number.isFinite(month)) {
      return { monthLabel: '', cells: [], eventsByDate: {}, selectedEvents: [], assignedCenters: [] };
    }

    const assignedCenterIds = new Set();
    [...teacherScheduleModel.weeklyRows, ...teacherScheduleModel.punctualRows].forEach(row => {
      const center = getClassCenter(row.classData || row.officialClass || {});
      if (center?.id) assignedCenterIds.add(center.id);
    });
    const assignedCenters = centers.filter(center => assignedCenterIds.has(center.id));
    const eventsByDate = {};
    const addEvent = (eventDate, event) => {
      if (!String(eventDate || '').startsWith(`${calendarMonth}-`)) return;
      if (!eventsByDate[eventDate]) eventsByDate[eventDate] = [];
      eventsByDate[eventDate].push(event);
    };

    (settings.vacaciones || []).forEach(eventDate => addEvent(eventDate, { type: 'vacation', label: 'Vacaciones' }));
    (settings.festivos || []).forEach(eventDate => addEvent(eventDate, { type: 'holiday', label: 'Festivo general' }));
    assignedCenters.forEach(center => {
      (center.holidays || []).forEach(eventDate => addEvent(eventDate, { type: 'local', label: `Festivo local · ${center.name}` }));
    });

    const daysInMonth = new Date(year, month, 0).getDate();
    const firstWeekdayMondayFirst = (new Date(year, month - 1, 1).getDay() + 6) % 7;
    const cells = [
      ...Array(firstWeekdayMondayFirst).fill(null),
      ...Array.from({ length: daysInMonth }, (_, index) => `${calendarMonth}-${String(index + 1).padStart(2, '0')}`)
    ];
    while (cells.length % 7 !== 0) cells.push(null);

    return {
      monthLabel: new Date(year, month - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }),
      cells,
      eventsByDate,
      selectedEvents: eventsByDate[selectedCalendarDate] || [],
      assignedCenters
    };
  }, [calendarMonth, selectedCalendarDate, teacherScheduleModel, centers, settings.vacaciones, settings.festivos]);

  const sanitizeTemplateStudentForSave = (student = {}) => {
    const cleanStudent = {
      id: student.id,
      name: student.name,
      email: student.email || '',
      isPaused: false
    };

    if (student.pendingStart === true) cleanStudent.pendingStart = true;
    if (student.enrollmentStatus) cleanStudent.enrollmentStatus = student.enrollmentStatus;
    if (student.pendingStartCreatedAt) cleanStudent.pendingStartCreatedAt = student.pendingStartCreatedAt;

    if (student.classStartDate) cleanStudent.classStartDate = student.classStartDate;
    if (student.startDate) cleanStudent.startDate = student.startDate;
    if (student.classEndDate) cleanStudent.classEndDate = student.classEndDate;
    if (student.scheduledEndDate) cleanStudent.scheduledEndDate = student.scheduledEndDate;
    if (student.endDate) cleanStudent.endDate = student.endDate;
    return cleanStudent;
  };

  const getTemplateStudentsForSave = (session, liveStudents, closedRecoveryIds = new Set()) => {
    const byKey = new Map();
    const addStudentToTemplate = (student = {}) => {
      if (!student?.id || student.isTemporaryRelocation) return;
      const studentInfo = globalStudents.find(g => g.id === student.id) || {};
      if (studentInfo?.globalStatus === 'baja') return;
      byKey.set(`${student.id}-fixed`, sanitizeTemplateStudentForSave(student));
    };

    (session?.formalTemplateStudents || []).forEach(student => {
      if (student?.isRecovery) return;
      addStudentToTemplate(student);
    });

    (session?.hiddenStudents || []).forEach(student => {
      if (student?.isRecovery) return;
      addStudentToTemplate(student);
    });

    (session?.nonComputableStudents || []).forEach(student => {
      if (student?.isRecovery) return;
      addStudentToTemplate(student);
    });

    (session?.students || [])
      .filter(student => !student.isRecovery && !student.isTemporaryRelocation)
      .forEach(addStudentToTemplate);

    // Conservar la versión vigente de las recuperaciones de otras sesiones.
    (liveStudents || []).filter(student => student.isRecovery).forEach(student => {
      if (student.recoveryDate === date && closedRecoveryIds.has(String(student.id))) return;
      const key = `${student.id}-recovery-${student.recoveryDate || ''}`;
      byKey.set(key, student);
    });
    return Array.from(byKey.values());
  };

  const getCapacityCountForSession = (session = currentSession) => {
    if (!session) return 0;

    const byId = new Map();
    const addCapacityStudent = (student = {}) => {
      if (!student?.id || student.isRecovery || student.isTemporaryRelocation) return;
      const studentInfo = globalStudents.find(g => g.id === student.id) || {};
      if (studentInfo?.globalStatus === 'baja') return;
      if (hasClassEndedBeforeDate(student, studentInfo, date)) return;
      byId.set(student.id, student);
    };

    (session.formalTemplateStudents || []).forEach(addCapacityStudent);
    (session.hiddenStudents || []).forEach(addCapacityStudent);
    (session.nonComputableStudents || []).forEach(addCapacityStudent);
    (session.students || []).forEach(addCapacityStudent);

    return byId.size;
  };

  const getSubstitutionStatus = (sub = {}) => {
    if (sub.status) return sub.status;
    if (sub.assumedAt || sub.assumedByUid || sub.assumedTeacherName) return 'assigned';
    return 'open';
  };

  const isOwnSubstitution = (sub = {}) => {
    const teacherName = normalizeTeacherKey(getTeacherName());
    return Boolean(
      (sub.originalTeacherUid && sub.originalTeacherUid === user?.uid) ||
      (sub.originalTeacherEmail && String(sub.originalTeacherEmail).toLowerCase() === String(user?.email || '').toLowerCase()) ||
      (sub.originalTeacherName && normalizeTeacherKey(sub.originalTeacherName) === teacherName)
    );
  };

  const getSubstitutionStudentStats = (sub = {}) => {
    const studentsList = Array.isArray(sub.students) ? sub.students : [];
    const total = Number.isFinite(Number(sub.studentCount)) ? Number(sub.studentCount) : studentsList.length;
    const active = Number.isFinite(Number(sub.activeStudentCount))
      ? Number(sub.activeStudentCount)
      : studentsList.filter(student => !isAttendanceBlockedStudent(student, sub.date) && (!student.isRecovery || student.recoveryDate === sub.date)).length;
    const maintenance = Number.isFinite(Number(sub.maintenanceStudentCount))
      ? Number(sub.maintenanceStudentCount)
      : studentsList.filter(student => isAttendanceBlockedStudent(student, sub.date)).length;

    return { total, active, maintenance };
  };

  const formatAttendanceStudentName = (student = {}) => {
    const tags = [];
    if (student.isRecovery) tags.push('Recuperación');
    if (student.isTemporaryRelocation) tags.push('Recolocado temporalmente');
    if (student.isMaintenance) tags.push('Mantenimiento temporal');
    return `${student.name}${tags.length ? ` (${tags.join(' · ')})` : ''}`;
  };

  const getRecoveryTicketInfo = (gestion = {}) => {
    const recoveryDate = gestion.recoveryDate || date;
    const today = new Date().toISOString().split('T')[0];
    const targetClass = getRecoveryClass(gestion);
    const requestedSubject = normalizeTicketSubject(gestion.requestedSubject || gestion.ticketSubject || targetClass?.subject || '');
    const requestedTicketId = String(gestion.ticketId || '').trim();
    const requestedTicketRefPath = String(gestion.ticketRefPath || '').trim();

    const validTickets = tickets.filter(t =>
      t.studentId === gestion.studentId &&
      !t.isUsed &&
      !t.voided &&
      (!t.validFrom || t.validFrom <= recoveryDate) &&
      (!t.validUntil || t.validUntil >= recoveryDate) &&
      (!requestedSubject || ticketMatchesSubject(t, requestedSubject)) &&
      (!requestedTicketRefPath || t.refPath === requestedTicketRefPath) &&
      (!requestedTicketId || String(t.id || '') === requestedTicketId)
    );

    const committedRequests = gestiones.filter(g =>
      g.id !== gestion.id &&
      g.studentId === gestion.studentId &&
      g.type === 'recuperacion' &&
      (g.status === 'pendiente' || g.status === 'completado') &&
      (!g.recoveryDate || g.recoveryDate >= today) &&
      (!requestedSubject || !g.requestedSubject || normalizeTicketSubject(g.requestedSubject).toLocaleLowerCase('es') === requestedSubject.toLocaleLowerCase('es'))
    ).length;
    const exactTicketCommitted = Boolean(requestedTicketId || requestedTicketRefPath) && gestiones.some(g => (
      g.id !== gestion.id
      && g.studentId === gestion.studentId
      && g.type === 'recuperacion'
      && (g.status === 'pendiente' || (g.status === 'completado' && (!g.recoveryDate || g.recoveryDate >= today)))
      && (
        (requestedTicketRefPath && g.ticketRefPath === requestedTicketRefPath)
        || (requestedTicketId && g.ticketId === requestedTicketId)
      )
    ));

    return {
      valid: validTickets.length,
      committed: committedRequests,
      free: requestedTicketId || requestedTicketRefPath
        ? (exactTicketCommitted ? 0 : validTickets.length)
        : Math.max(validTickets.length - committedRequests, 0),
      ticket: validTickets[0] || null,
      subject: requestedSubject
    };
  };

  const getClassOccupancyForDate = (clase = {}, targetDate = date) => {
    const studentsForDate = getEffectiveStudentsForClass(clase, targetDate);

    const visibleStudents = studentsForDate.filter(s => {
      const studentInfo = globalStudents.find(g => g.id === s.id);
      return !isAttendanceBlockedStudent(s, targetDate) &&
        isStudentClassActiveForDate(s, studentInfo, targetDate) &&
        (!s.isRecovery || s.recoveryDate === targetDate);
    });
    const fixedStudentIds = new Set(studentsForDate
      .filter(s => {
        const studentInfo = globalStudents.find(g => g.id === s.id);
        return !s.isRecovery && !s.isTemporaryRelocation && isStudentClassActiveForDate(s, studentInfo, targetDate);
      })
      .map(s => s.id));

    return {
      count: visibleStudents.length,
      fixedStudentIds,
      capacity: parseInt(clase.capacity, 10) || 0
    };
  };

  const approveRecoveryRequest = async (gestion) => {
    if (!gestion?.id) return;

    const targetClass = getRecoveryClass(gestion);
    if (!targetClass?.refPath) {
      showNotification({ type: 'error', text: 'No se ha encontrado la clase de destino.' });
      return;
    }

    const recoveryDate = gestion.recoveryDate;
    if (!recoveryDate) {
      showNotification({ type: 'error', text: 'La solicitud no tiene fecha de recuperación.' });
      return;
    }

    const studentInfo = globalStudents.find(s => s.id === gestion.studentId);
    if (studentInfo?.globalStatus === 'baja' || studentInfo?.globalStatus === 'impago' || isStudentInMaintenance(gestion.studentId, recoveryDate)) {
      showNotification({ type: 'error', text: 'El alumno no está operativo para recuperación en esa fecha. Coordina la recuperación desde administración.' });
      return;
    }

    const ticketInfo = getRecoveryTicketInfo(gestion);
    if (ticketInfo.free <= 0) {
      showNotification({ type: 'error', text: 'El alumno no tiene tickets libres válidos para esa fecha.' });
      return;
    }
    if (!ticketInfo.subject || normalizeTicketSubject(targetClass.subject).toLocaleLowerCase('es') !== ticketInfo.subject.toLocaleLowerCase('es')) {
      showNotification({ type: 'error', text: 'La asignatura del ticket no coincide con la clase de destino.' });
      return;
    }
    if (!ticketInfo.ticket || !ticketMatchesSubject(ticketInfo.ticket, targetClass.subject)) {
      showNotification({ type: 'error', text: 'No se ha localizado el ticket concreto correspondiente a este instrumento.' });
      return;
    }

    const occupancy = getClassOccupancyForDate(targetClass, recoveryDate);
    if (occupancy.fixedStudentIds.has(gestion.studentId)) {
      showNotification({ type: 'error', text: 'El alumno ya pertenece de forma fija a esta clase.' });
      return;
    }

    const alreadyScheduled = (targetClass.students || []).some(s =>
      s.id === gestion.studentId &&
      s.isRecovery &&
      s.recoveryDate === recoveryDate
    );

    if (!alreadyScheduled && occupancy.capacity > 0 && occupancy.count >= occupancy.capacity) {
      showNotification({ type: 'error', text: 'La clase ya está completa para ese día.' });
      return;
    }

    const ok = window.confirm(`¿Aceptar la recuperación de ${gestion.studentName || 'este alumno'}?

${gestion.requestedClassLine || formatClassSummary(targetClass)}
Fecha: ${formatDateSpanish(recoveryDate)}

El alumno aparecerá en tu lista solo ese día. El ticket se consumirá únicamente si asiste y guardas la asistencia.`);
    if (!ok) return;

    try {
      {
        const displayName = studentInfo?.useAlias && studentInfo?.alias ? studentInfo.alias : (studentInfo?.name || gestion.studentName || 'Alumno');
        const email = studentInfo?.email || gestion.studentEmail || '';

        const recoveryStudent = {
          id: gestion.studentId,
          name: displayName,
          email,
          isPaused: false,
          status: 'present',
          isRecovery: true,
          recoveryDate,
          recoveryTicketId: ticketInfo.ticket.id || gestion.ticketId || '',
          recoveryTicketRefPath: ticketInfo.ticket.refPath || gestion.ticketRefPath || '',
          recoveryTicketSubject: normalizeTicketSubject(ticketInfo.ticket.subject || ticketInfo.subject)
        };

        await createRecoveryCapacityStore({ db, appId }).approve({ gestionId: gestion.id, clase: targetClass, newStudentPayload: recoveryStudent,
          today: todayISO, options: { students: globalStudents, maintenancePeriods, temporaryRelocations } });
      }

      await updateDoc(doc(db, 'artifacts', appId, 'gestiones', gestion.id), {
        status: 'completado',
        approvedByTeacher: true,
        approvedBy: user?.email || getTeacherName(),
        approvedAt: new Date().toISOString(),
        teacherDecision: 'aprobada'
      });

      showNotification({ type: 'success', text: 'Recuperación aceptada. Aparecerá en tu lista el día indicado.' });
    } catch (e) {
      console.error('Error al aprobar recuperación', e);
      showNotification({ type: 'error', text: e.message || 'No se pudo aprobar la recuperación.' });
    }
  };

  const rejectRecoveryRequest = async (gestion) => {
    if (!gestion?.id) return;
    const reason = window.prompt(`Motivo del rechazo para ${gestion.studentName || 'el alumno'} (opcional):`, '');
    if (reason === null) return;

    try {
      await createRecoveryCapacityStore({ db, appId }).release({ gestionId: gestion.id, status: 'rechazado', clase: getRecoveryClass(gestion) });
      await updateDoc(doc(db, 'artifacts', appId, 'gestiones', gestion.id), {
        status: 'rechazado',
        rejectedByTeacher: true,
        rejectedBy: user?.email || getTeacherName(),
        rejectedAt: new Date().toISOString(),
        rejectionReason: String(reason || '').trim(),
        teacherDecision: 'rechazada'
      });
      showNotification({ type: 'success', text: 'Recuperación rechazada.' });
    } catch (e) {
      console.error('Error al rechazar recuperación', e);
      showNotification({ type: 'error', text: 'No se pudo rechazar la recuperación.' });
    }
  };

  const buildAttendanceDetails = async () => {
    if (recordsForSelectedDate.length === 0) {
      return 'No hay registros de asistencia guardados para esta fecha.';
    }

    const classesByPath = new Map(allRecurringClasses.map(clase => [clase.refPath, clase]));
    const resourceActivity = new Map();
    const reportTime = new Date();
    const loadResourceActivity = async path => {
      try {
        const latest = await getDocsFromServer(query(
          collection(db, path, 'personalResourceAssignments'),
          where('assignedAt', '<=', reportTime.toISOString()), orderBy('assignedAt', 'desc'), limit(1)
        ));
        return { assignedAt: latest.docs[0]?.data().assignedAt };
      } catch {
        return { unavailable: true };
      }
    };
    const readClassActivity = path => {
      if (!resourceActivity.has(path)) resourceActivity.set(path, loadResourceActivity(path));
      return resourceActivity.get(path);
    };

    return (await Promise.all(recordsForSelectedDate.map(async record => {
      const students = record.students || [];

      if (record.nonComputableReason === 'last_minute_class_not_taught') {
        const affectedStudents = students
          .map(student => `- ${formatAttendanceStudentName(student)}`)
          .join('\n') || '- Ninguno';
        const incidentCause = String(record.incidentCause || record.nonComputableDetail || 'No especificada').trim();

        return `
CLASE: ${record.time} - ${record.subject} (NO IMPARTIDA)
Sede: ${getClassCenterName(record)} (${getClassRoomName(record)})
Profesor: ${record.teacher}
Estado de hora: NO COMPUTABLE - Clase no impartida por incidencia de última hora
Causa comunicada: ${incidentCause}
Total alumnos afectados: ${students.length}

Alumnos a quienes la escuela debe una clase:
${affectedStudents}
        `.trim();
      }

      const present = students
        .filter(s => s.status === 'present')
        .map(s => `- ${formatAttendanceStudentName(s)}`)
        .join('\n') || '- Ninguno';

      const notified = students
        .filter(s => s.status === 'notified')
        .map(s => `- ${formatAttendanceStudentName(s)}`)
        .join('\n') || '- Ninguno';

      const absent = students
        .filter(s => s.status === 'absent')
        .map(s => `- ${formatAttendanceStudentName(s)}`)
        .join('\n') || '- Ninguno';

      const nonComputableInfo = record.isRenounced
        ? getNonComputableInfo(record.nonComputableReason || 'legacy_renounced')
        : null;
      const hourStatus = record.isRenounced
        ? `NO COMPUTABLE - ${record.nonComputableLabel || nonComputableInfo.label}`
        : (record.isDeadHourWorked ? 'COMPUTABLE - Hora muerta trabajada' : 'COMPUTABLE');
      const reasonLine = record.isRenounced
        ? `\nMotivo no computable: ${record.nonComputableDetail || nonComputableInfo.detail}`
        : (record.isDeadHourWorked && record.deadHourNote ? `\nHora muerta realizada: ${record.deadHourNote}` : '');
      const candidates = record.classRefPath ? [] : allRecurringClasses.filter(clase => String(clase.id) === String(record.classId));
      const classPath = record.classRefPath || (candidates.length === 1 ? candidates[0].refPath : '');
      const clase = classesByPath.get(classPath);
      const activity = learningSchoolFollowup && clase && !isPunctualClass(clase)
        ? await readClassActivity(classPath)
        : {};
      const dates = [
        record.classNotesUpdatedAt || record.notesUpdatedAt,
        clase?.notesUpdatedAt,
        activity.assignedAt,
        ...(Array.isArray(clase?.resources) ? clase.resources : []).filter(resource => resource && resource.visibleToStudents !== false
          && resource.targetScope !== 'teachers' && (resource.url || resource.protectedFileId))
          .map(resource => resource.createdAt)
      ].filter(value => typeof value === 'string' && Date.parse(value) <= reportTime.getTime());
      const latest = dates.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
      const notesFreshnessLine = buildNotesFreshnessLine(latest, activity.unavailable);
      const reportNotes = cleanAttendanceNotesForReport(record);

      return `
CLASE: ${record.time} - ${record.subject} ${record.isRenounced ? '(NO COMPUTABLE)' : ''}
Sede: ${getClassCenterName(record)} (${getClassRoomName(record)})
Profesor: ${record.teacher}
Estado de hora: ${hourStatus}${reasonLine}
Total alumnos: ${students.length}
Anotaciones: ${reportNotes}
${notesFreshnessLine}

Presentes:
${present}

Avisaron falta:
${notified}

Faltaron sin aviso:
${absent}
      `.trim();
    }))).join('\n\n---------------------------------\n\n');
  };

  const buildObservations = (formData = null) => {
    const report = formData || selectedDailyReport || dailyForm;
    return `
¿Cómo han ido las clases?
${report?.generalFeedback?.trim() || 'Sin observaciones.'}

Incidencias o algo fuera de lo habitual:
${report?.incidents?.trim() || 'Sin incidencias.'}

Alumnos nuevos:
${report?.newStudents?.trim() || 'No se han indicado alumnos nuevos.'}

Material roto o cosas a mejorar:
${report?.materialIssues?.trim() || 'No se han indicado problemas de material.'}

Comprobación de aula, material y aparatos:
${report?.equipmentAndRoomChecked === true ? 'Confirmada por el profesor.' : 'No confirmada.'}

Comprobación final de sede:
${report?.closingDutyRequired === true
  ? (report?.closingChecked === true
      ? `Confirmada para ${report?.closingDutyCenterName || 'la sede correspondiente'}.`
      : 'No confirmada.')
  : 'No correspondía a este profesor según el horario del día.'}
    `.trim();
  };

  const sendReportByEmail = async (formData = null) => {
    if (!user) return;
    
    const pendingClasses = dashboardItems.filter(item => {
      if (item.type !== 'pending') return false;
      if (isClassBlockedForDate(item.data, date)) return false;

      const activeCount = getEffectiveActiveStudentsForClass(item.data, date).length;
      return activeCount > 0;
    });

    if (pendingClasses.length > 0) {
      const ok = window.confirm(`⚠️ ¡ATENCIÓN!\n\nTienes ${pendingClasses.length} clase(s) sin pasar lista hoy.\nSi envías el reporte ahora, esas horas no constarán en tu nómina.\n\n¿Seguro que quieres enviar el reporte ya?`);
      if (!ok) return;
    }

    const report = formData || selectedDailyReport || dailyForm;
    const hasAttendance = recordsForSelectedDate.length > 0;
    const hasDailyReport = Boolean(report?.generalFeedback?.trim()) || Boolean(report?.incidents?.trim()) || Boolean(report?.newStudents?.trim()) || Boolean(report?.materialIssues?.trim());

    if (!hasAttendance && !hasDailyReport) {
      showNotification({ type: 'error', text: 'No hay datos para enviar en esta fecha.' });
      return;
    }

    setIsSendingReport(true);
    const monthlyComputableHours = monthlyPayroll.realHours;
    const dailyComputableHours = getComputableHoursFromRecords(recordsForSelectedDate).toFixed(2);

    try {
      const payload = {
        profesor: getOfficialTeacherName(),
        profesorEmail: user.email,
        fecha: formatDateSpanish(date),
        horas: `${monthlyComputableHours}\nHoras declaradas del día: ${dailyComputableHours}`,
        horasAcumuladasMes: monthlyComputableHours,
        horasDia: dailyComputableHours,
        asistenciaDetallada: await buildAttendanceDetails(),
        observaciones: buildObservations(report),
        enviadoDesde: 'App profesores Escuela Los Mitos'
      };
      await fetch(APPS_SCRIPT_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });

      const submittedAt = new Date().toISOString();
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'dailyReports', date), {
        ...report,
        date,
        submittedAt,
        submittedByEmail: user.email || '',
        submittedByName: getOfficialTeacherName(),
        checklistVersion: closingChecklistApplies ? 1 : 0,
        equipmentAndRoomConfirmedAt: report?.equipmentAndRoomChecked === true ? submittedAt : null,
        closingConfirmedAt: report?.closingDutyRequired === true && report?.closingChecked === true ? submittedAt : null
      }, { merge: true });
      
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid), {
        lastReportSentDate: date
      }, { merge: true });

      showNotification({ type: 'success', text: 'Informe enviado por email.' });
    } catch (error) {
      console.error(error);
      showNotification({ type: 'error', text: 'No se pudo enviar el informe.' });
    } finally {
      setIsSendingReport(false);
    }
  };

  const startSession = (scheduledClass = null) => {
    if (!scheduledClass) return;

    const exceptionsToday = scheduledClass.exceptions?.[date] || {};
    const activeRelocations = getTemporaryRelocationsForDate(date);
    const relocatedOutByStudentId = new Map(
      activeRelocations
        .filter(rel => rel.sourceClassId === scheduledClass.id)
        .map(rel => [rel.studentId, rel])
    );

    const visibleStudents = [];
    const nonComputableStudents = [];
    const hiddenStudents = [];

    const pushNonComputableStudent = (student = {}) => {
      nonComputableStudents.push(student);
      hiddenStudents.push(student);
    };

    (scheduledClass.students || []).forEach(studentEntry => {
      const globalStudentInfo = globalStudents.find(g => g.id === studentEntry.id) || {};
      if (globalStudentInfo?.globalStatus === 'baja') return;
      const enrichedStudent = enrichStudentMaintenanceState(studentEntry, date);
      const relocationOut = relocatedOutByStudentId.get(studentEntry.id);

      if (studentEntry.pendingStart === true || String(studentEntry.enrollmentStatus || '').toLowerCase() === 'pending_start') {
        pushNonComputableStudent({
          ...enrichedStudent,
          status: 'pending_start',
          nonComputableReason: 'pending_start',
          nonComputableLabel: 'Grupo en formación · fecha de inicio pendiente'
        });
        return;
      }

      if (studentEntry.isRecovery && studentEntry.recoveryDate && studentEntry.recoveryDate !== date) {
        pushNonComputableStudent({
          ...enrichedStudent,
          status: 'recovery_other_day',
          nonComputableReason: 'recovery_other_day',
          nonComputableLabel: `Recuperación prevista para ${formatDateSpanish(studentEntry.recoveryDate)}`
        });
        return;
      }

      if (!hasClassStartedForDate(studentEntry, globalStudentInfo, date)) {
        pushNonComputableStudent({
          ...enrichedStudent,
          status: 'future_start',
          isFutureStartHidden: true,
          nonComputableReason: 'future_start',
          nonComputableLabel: getStudentStartInfoLine(studentEntry)
        });
        return;
      }

      if (hasClassEndedBeforeDate(studentEntry, globalStudentInfo, date)) {
        pushNonComputableStudent({
          ...enrichedStudent,
          status: 'ended',
          isEndedHidden: true,
          nonComputableReason: 'ended',
          nonComputableLabel: getStudentEndInfoLine(studentEntry)
        });
        return;
      }

      if (relocationOut) {
        pushNonComputableStudent(buildTemporaryRelocatedOutStudent(enrichedStudent, relocationOut));
        return;
      }

      if (isAttendanceBlockedStudent(enrichedStudent, date)) {
        pushNonComputableStudent({
          ...enrichedStudent,
          status: 'paused',
          nonComputableReason: enrichedStudent.isMaintenance ? 'maintenance' : 'blocked',
          nonComputableLabel: enrichedStudent.maintenanceLabel || 'En mantenimiento'
        });
        return;
      }

      let currentStatus = 'present';
      if (exceptionsToday[studentEntry.id]) {
        currentStatus = exceptionsToday[studentEntry.id] === 'notified_no_ticket' ? 'notified' : exceptionsToday[studentEntry.id];
      }
      visibleStudents.push({
        ...enrichedStudent,
        status: currentStatus,
        originalException: exceptionsToday[studentEntry.id] || null
      });
    });

    activeRelocations
      .filter(rel => rel.targetClassId === scheduledClass.id)
      .filter(rel => !visibleStudents.some(studentEntry => studentEntry.id === rel.studentId))
      .filter(rel => !nonComputableStudents.some(studentEntry => studentEntry.id === rel.studentId && studentEntry.temporaryRelocationId === rel.id))
      .forEach(rel => {
        const relocatedStudent = enrichStudentMaintenanceState(buildTemporaryRelocatedStudent(rel), date);
        const globalStudentInfo = globalStudents.find(g => g.id === relocatedStudent.id) || {};
        if (globalStudentInfo?.globalStatus === 'baja') return;

        if (isAttendanceBlockedStudent(relocatedStudent, date) || !isStudentClassActiveForDate(relocatedStudent, globalStudentInfo, date)) {
          pushNonComputableStudent({
            ...relocatedStudent,
            status: 'paused',
            nonComputableReason: relocatedStudent.isMaintenance ? 'maintenance' : 'blocked',
            nonComputableLabel: relocatedStudent.maintenanceLabel || 'Recolocado temporalmente aquí, pero no computa hoy'
          });
          return;
        }

        let currentStatus = 'present';
        if (exceptionsToday[rel.studentId]) {
          currentStatus = exceptionsToday[rel.studentId] === 'notified_no_ticket' ? 'notified' : exceptionsToday[rel.studentId];
        }

        visibleStudents.push({
          ...relocatedStudent,
          status: currentStatus,
          originalException: exceptionsToday[rel.studentId] || null
        });
      });

    const sessionLocation = getLocationIdentity(
      scheduledClass.centerId || scheduledClass.sede || 'Tarragona',
      scheduledClass.roomId || scheduledClass.sala || 'Sala 1'
    );

    setCurrentSession({
      isAutoCancelled: scheduledClass.autoCancelled?.[date] || false,
      isNew: false,
      classId: scheduledClass.id,
      refPath: scheduledClass.refPath,
      time: scheduledClass.time,
      sede: getClassCenterName(scheduledClass),
      sala: getClassRoomName(scheduledClass),
      centerId: scheduledClass.centerId || sessionLocation.centerId,
      roomId: scheduledClass.roomId || sessionLocation.roomId,
      teacher: scheduledClass.teacher,
      subject: scheduledClass.subject,
      capacity: scheduledClass.capacity || '',
      duration: scheduledClass.duration || 60,
      notes: scheduledClass.notes || '',
      originalNotes: scheduledClass.notes || '',
      resources: Array.isArray(scheduledClass.resources) ? scheduledClass.resources : [],
      notesUpdatedAt: scheduledClass.notesUpdatedAt || null,
      notesUpdatedBy: scheduledClass.notesUpdatedBy || '',
      notesUpdatedByName: scheduledClass.notesUpdatedByName || '',
      dayOfWeek: scheduledClass.dayOfWeek,
      date: scheduledClass.date || null,
      isRecurring: !scheduledClass.date,
      temporaryClassChange: scheduledClass.temporaryClassChange || null,
      officialSchedule: scheduledClass.officialSchedule || null,
      exceptions: scheduledClass.exceptions || {},
      students: visibleStudents,
      nonComputableStudents,
      hiddenStudents,
      formalTemplateStudents: (scheduledClass.students || []).filter(studentEntry => {
        const studentInfo = globalStudents.find(g => g.id === studentEntry.id) || {};
        return studentInfo?.globalStatus !== 'baja';
      }),
      hasTemporaryRelocations: activeRelocations.some(rel => rel.sourceClassId === scheduledClass.id || rel.targetClassId === scheduledClass.id),
      hasMaintenancePeriods: [...visibleStudents, ...nonComputableStudents].some(student => student.isMaintenance),
      pendingPlanningGestiones: getPlanningGestionesForClass(scheduledClass),
      newStudentName: '',
      newStudentEmail: '',
      isAddingRecovery: false,
      cancelledDates: scheduledClass.cancelledDates || []
    });
  };

  const assumeSubstitution = async (sub) => {
    if (!user || !sub?.id) return;

    if (isOwnSubstitution(sub)) {
      showNotification({ type: 'error', text: 'No puedes asumir una sustitución que has abierto tú mismo.' });
      return;
    }

    const stats = getSubstitutionStudentStats(sub);
    if (stats.active <= 0) {
      showNotification({ type: 'error', text: 'Esta sustitución no tiene alumnos activos reales para cubrir.' });
      return;
    }

    if (!window.confirm(`¿Asumir la sustitución de ${sub.subject} el ${formatDateSpanish(sub.date)} a las ${sub.time}h?

Esta clase pasará a tu agenda y serás el profesor responsable.

Alumnos activos reales: ${stats.active}${stats.total !== stats.active ? ` / ${stats.total} en lista` : ''}.`)) return;

    try {
      const newClassId = `assumed-${sub.id}`;
      const targetUid = user.uid;
      const substitutionRef = doc(db, 'artifacts', appId, 'substitutions', sub.id);
      const assumedClassRef = doc(db, 'artifacts', appId, 'users', targetUid, 'recurringClasses', newClassId);
      const assumedClassRefPath = `artifacts/${appId}/users/${targetUid}/recurringClasses/${newClassId}`;
      const now = new Date().toISOString();

      await runTransaction(db, async (transaction) => {
        const subSnap = await transaction.get(substitutionRef);
        if (!subSnap.exists()) {
          throw new Error('Esta sustitución ya no está disponible.');
        }

        const latestSub = { id: subSnap.id, ...subSnap.data() };
        const latestStatus = getSubstitutionStatus(latestSub);
        const latestStats = getSubstitutionStudentStats(latestSub);
        const assumedLocation = getLocationIdentity(
          latestSub.centerId || latestSub.sede || 'Tarragona',
          latestSub.roomId || latestSub.sala || 'Sala 1'
        );

        if (latestStatus !== 'open') {
          throw new Error('Esta sustitución ya ha sido asumida o cerrada.');
        }

        if (isOwnSubstitution(latestSub)) {
          throw new Error('No puedes asumir una sustitución que has abierto tú mismo.');
        }

        if (latestStats.active <= 0) {
          throw new Error('Esta sustitución no tiene alumnos activos reales para cubrir.');
        }

        const exceptionsForDate = latestSub.exceptionsForDate || {};
        const hasExceptionsForDate = Object.keys(exceptionsForDate).length > 0;
        const autoCancelledForDate = Boolean(latestSub.autoCancelledForDate);

        transaction.set(assumedClassRef, {
          id: newClassId,
          isRecurring: false,
          date: latestSub.date,
          dayOfWeek: getDayOfWeek(latestSub.date),
          time: latestSub.time,
          sede: getClassCenterName(latestSub),
          sala: getClassRoomName(latestSub),
          centerId: latestSub.centerId || assumedLocation.centerId,
          roomId: latestSub.roomId || assumedLocation.roomId,
          teacher: getOfficialTeacherName(),
          authorizedTeacherKeys: [normalizeTeacherKey(getOfficialTeacherName())],
          authorizedTeacherEmails: [String(user.email || '').trim().toLowerCase()],
          subject: latestSub.subject,
          capacity: latestSub.capacity || '',
          duration: latestSub.duration || 60,
          notes: latestSub.notes || '',
          originalNotes: latestSub.originalNotes || latestSub.notes || '',
          resources: Array.isArray(latestSub.resources) ? latestSub.resources : [],
          notesUpdatedAt: latestSub.notesUpdatedAt || null,
          notesUpdatedBy: latestSub.notesUpdatedBy || '',
          notesUpdatedByName: latestSub.notesUpdatedByName || '',
          students: latestSub.students || [],
          studentIds: getClassStudentIds(latestSub.students || []),
          exceptions: hasExceptionsForDate ? { [latestSub.date]: exceptionsForDate } : {},
          autoCancelled: autoCancelledForDate ? { [latestSub.date]: true } : {},
          cancelledDates: [],
          isWebVisible: false,
          sourceSubstitutionId: latestSub.id,
          originalClassId: latestSub.originalClassId || '',
          originalTeacherUid: latestSub.originalTeacherUid || '',
          originalTeacherName: latestSub.originalTeacherName || ''
        });

        transaction.update(substitutionRef, {
          status: 'assigned',
          assumedAt: now,
          assumedByUid: user.uid,
          assumedByEmail: user.email || '',
          assumedTeacherName: getOfficialTeacherName(),
          assumedClassId: newClassId,
          assumedClassRefPath
        });
      });

      showNotification({ type: 'success', text: 'Clase añadida a tu agenda. Puedes seleccionarla el día que corresponda.' });
    } catch (e) {
      console.error('Error al asumir sustitución', e);
      showNotification({ type: 'error', text: e.message || 'Error al asumir la clase.' });
    }
  };

  const handleSessionFieldChange = (field, value) => {
    setCurrentSession({ ...currentSession, [field]: value });
  };

  const handleStatusChange = (id, newStatus) => {
    setCurrentSession({
      ...currentSession,
      students: currentSession.students.map(s =>
        s.id === id ? { ...s, status: newStatus } : s
      )
    });
  };

  const addStudent = async () => {
    const studentName = currentSession.newStudentName.trim();
    const studentEmail = (currentSession.newStudentEmail || '').trim().toLowerCase();
    
    if (!studentName) return;

    if (currentSession.capacity) {
      const maxCapacity = parseInt(currentSession.capacity, 10);
      if (currentSession.students.length >= maxCapacity) {
        showNotification({ type: 'error', text: `Aforo completo. El límite es de ${maxCapacity} alumnos.` });
        return;
      }
    }

    let studentId;
    let existingStudent = globalStudents.find(s => 
      s.name.toLowerCase() === studentName.toLowerCase() || 
      (studentEmail && s.email === studentEmail)
    );

    if (existingStudent) {
      studentId = existingStudent.id;
    } else {
      studentId = Date.now().toString();
      try {
        await setDoc(doc(db, 'artifacts', appId, 'students', studentId), { 
          name: studentName,
          email: studentEmail,
          claimed: false,
          instruments: [currentSession.subject],
          classes: [currentSession.classId],
          internalNotes: '',
          classStartDate: '' 
        });
      } catch (error) {
        console.error("Error creando alumno global:", error);
      }
    }

    let matchedRecoveryTicket = null;
    if (currentSession.isAddingRecovery) {
      const selectedClassDate = date; 
      matchedRecoveryTicket = tickets
        .filter(t =>
          t.studentId === studentId &&
          !t.isUsed &&
          !t.voided &&
          (!t.validFrom || selectedClassDate >= t.validFrom) &&
          (!t.validUntil || selectedClassDate <= t.validUntil) &&
          ticketMatchesSubject(t, currentSession.subject)
        )
        .sort((a, b) => String(a.validUntil || '9999-12-31').localeCompare(String(b.validUntil || '9999-12-31')))[0] || null;
      
      if (!matchedRecoveryTicket) {
        showNotification({ type: 'error', text: `Este alumno no tiene tickets de ${currentSession.subject} válidos para la fecha seleccionada.` });
        return; 
      }
    }

    setCurrentSession({
      ...currentSession,
      students: [
        ...currentSession.students,
        {
          id: studentId,
          name: studentName,
          email: existingStudent ? existingStudent.email : studentEmail,
          classStartDate: existingStudent?.classStartDate || '',
          status: 'present',
          isRecovery: currentSession.isAddingRecovery || false,
          recoveryDate: currentSession.isAddingRecovery ? date : null, 
          recoveryTicketId: currentSession.isAddingRecovery ? (matchedRecoveryTicket?.id || '') : '',
          recoveryTicketRefPath: currentSession.isAddingRecovery ? (matchedRecoveryTicket?.refPath || '') : '',
          recoveryTicketSubject: currentSession.isAddingRecovery ? normalizeTicketSubject(matchedRecoveryTicket?.subject || currentSession.subject) : '',
          isPaused: false,
          ...enrichStudentMaintenanceState({ id: studentId }, date)
        }
      ],
      newStudentName: '',
      newStudentEmail: '',
      isAddingRecovery: false
    });
  };

  const saveClassOnly = async () => {
    if (!user) return;
    if (!currentSession.subject || !currentSession.capacity) {
      showNotification({ type: 'error', text: 'El instrumento y la capacidad son obligatorios.' });
      return;
    }
    if (getCapacityCountForSession(currentSession) > parseInt(currentSession.capacity, 10)) {
      showNotification({ type: 'error', text: 'Hay más alumnos que la capacidad permitida.' });
      return;
    }

    const persistedSchedule = currentSession.officialSchedule || currentSession;
    const persistedLocation = getLocationIdentity(
      persistedSchedule.centerId || persistedSchedule.sede || 'Tarragona',
      persistedSchedule.roomId || persistedSchedule.sala || 'Sala 1'
    );

    try {
      const isFutureDate = date > todayISO;
      let finalExceptions = currentSession.exceptions || {};

      if (isFutureDate) {
        const exceptionsForDate = { ...(currentSession.exceptions?.[date] || {}) }; 
        currentSession.students.forEach(s => {
           if (s.status !== 'present' && s.status !== 'paused') {
              exceptionsForDate[s.id] = s.status; 
           }
        });
        finalExceptions[date] = exceptionsForDate;
      }

      const notesChanged = String(currentSession.notes || '') !== String(currentSession.originalNotes || '');
      const notesUpdatePayload = notesChanged ? {
        notesUpdatedAt: new Date().toISOString(),
        notesUpdatedBy: user.email,
        notesUpdatedByName: getOfficialTeacherName()
      } : {};

      const targetPath = doc(db, currentSession.refPath); 
        
      await runTransaction(db, async transaction => {
        const live = await transaction.get(targetPath);
        if (!live.exists()) throw new Error('La clase ya no está disponible.');
        const templateStudents = getTemplateStudentsForSave(currentSession, live.data().students);
        transaction.set(targetPath, {
          dayOfWeek: persistedSchedule.dayOfWeek,
          date: currentSession.date || null,
          time: persistedSchedule.time,
          sede: getClassCenterName(persistedSchedule),
          sala: getClassRoomName(persistedSchedule),
          centerId: persistedSchedule.centerId || persistedLocation.centerId,
          roomId: persistedSchedule.roomId || persistedLocation.roomId,
          teacher: persistedSchedule.teacher,
          subject: currentSession.subject,
          capacity: currentSession.capacity,
          duration: persistedSchedule.duration || 60,
          notes: currentSession.notes,
          ...notesUpdatePayload,
          cancelledDates: currentSession.cancelledDates || [],
          students: templateStudents,
          studentIds: getClassStudentIds(templateStudents),
          exceptions: finalExceptions
        }, { merge: true });
      });

      showNotification({ type: 'success', text: isFutureDate ? 'Previsión guardada para esta fecha.' : 'Plantilla actualizada con éxito.' });
      setCurrentSession(null);
    } catch (error) {
      console.error(error);
      showNotification({ type: 'error', text: 'Hubo un error al guardar la plantilla.' });
    }
  };

  const checkDeadHourAndSave = () => {
    if (attendanceSaveLockRef.current || isSavingAttendance) return;
    if (!currentSession.subject || !currentSession.capacity) {
      showNotification({ type: 'error', text: 'El instrumento y la capacidad son obligatorios.' });
      return;
    }
    if (getCapacityCountForSession(currentSession) > parseInt(currentSession.capacity, 10)) {
      showNotification({ type: 'error', text: 'Hay más alumnos que la capacidad permitida.' });
      return;
    }

    const confirmacion = window.confirm("⚠️ ATENCIÓN: ESTA ACCIÓN NO SE PUEDE DESHACER.\n\nRevisa bien quién está presente, quién avisó y quién ha faltado sin avisar.\n\n¿Estás seguro de que quieres guardar la lista definitivamente?");
    if (!confirmacion) return;

    const activeStudents = currentSession.students.filter(s => !isAttendanceBlockedStudent(s, date));
    const allAbsent = activeStudents.length > 0 && activeStudents.every(s => s.status === 'absent' || s.status === 'notified');
    
    if (allAbsent) {
      if (currentSession.isAutoCancelled) {
        showNotification({ type: 'success', text: "Clase auto-cancelada. Hora no computable registrada." });
        executeSaveRecord(null, true, { nonComputableReason: 'auto_cancelled_all_notified' });
        return;
      }

      const laterPayableClassesToday = dashboardItems.filter(item => {
        const itemTime = item.data?.time || '';
        if (!itemTime || itemTime <= currentSession.time) return false;

        const activeCount = getEffectiveActiveStudentsForClass(item.data, date).length;
        if (activeCount === 0) return false;

        if (isClassBlockedForDate(item.data, date)) return false;

        return true;
      });

      const isLastClass = laterPayableClassesToday.length === 0;

      if (isLastClass) {
        showNotification({ type: 'success', text: "Clase vacía y última hora. Puedes irte a casa. Guardando como hora no computable..." });
        executeSaveRecord(null, true, { nonComputableReason: 'last_hour_all_absent' });
      } else {
        const configuredTasks = Array.isArray(settings.generalTasks) ? settings.generalTasks.filter(Boolean) : [];
        const combinedTasks = configuredTasks.length > 0 ? configuredTasks : DEFAULT_DEAD_HOUR_TASKS;
        setDeadHourModal({ tasks: combinedTasks, subject: currentSession.subject });
      }
    } else {
      executeSaveRecord(null, false);
    }
  };

  const createRepeatedAbsenceAlerts = async (savedRecord) => {
    if (!savedRecord?.classId || isPunctualClass(currentSession)) return;

    const recordsBySession = new Map();
    [...uniqueRecords, savedRecord]
      .filter(record => record.classId === savedRecord.classId)
      .forEach(record => {
        const sessionKey = `${record.classId}|${record.date || ''}|${record.time || ''}`;
        recordsBySession.set(sessionKey, record);
      });

    const classRecords = [...recordsBySession.values()]
      .sort((a, b) => new Date(`${b.date || ''}T${b.time || '00:00'}`) - new Date(`${a.date || ''}T${a.time || '00:00'}`));

    const candidates = (savedRecord.students || []).filter(student =>
      student.status === 'absent' &&
      !student.isRecovery &&
      !student.isMaintenance &&
      !student.isPaused
    );

    for (const student of candidates) {
      const streakRecords = [];

      for (const record of classRecords) {
        const attendance = (record.students || []).find(entry => entry.id === student.id);
        if (!attendance) break;
        if (
          attendance.status !== 'absent' ||
          attendance.isRecovery ||
          attendance.isMaintenance ||
          attendance.isPaused
        ) break;
        streakRecords.push(record);
      }

      if (streakRecords.length < 12) continue;

      const streakStartDate = streakRecords[streakRecords.length - 1]?.date || savedRecord.date;
      const absenceDates = streakRecords.map(record => record.date).filter(Boolean).reverse();
      const safeAlertId = `falta-reiterada-${savedRecord.classId}-${student.id}-${streakStartDate}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      const teacherName = currentSession.teacher || getOfficialTeacherName();
      const teacherEmail = String(user?.email || '').trim().toLowerCase();
      const studentInfo = globalStudents.find(item => item.id === student.id) || {};
      const now = new Date().toISOString();
      const classLine = `${savedRecord.subject || 'Clase'} · ${getDayName(currentSession.dayOfWeek)} · ${savedRecord.time || ''}h · ${getClassCenterName(savedRecord)}${savedRecord.sala || savedRecord.roomId ? ` · ${getClassRoomName(savedRecord)}` : ''}`;
      const details = `${student.name} acumula ${streakRecords.length} clases consecutivas sin asistir ni avisar.\n\nClase: ${classLine}\nFechas de la racha: ${absenceDates.map(formatDateSpanish).join(', ')}\n\nAviso informativo para valorar si conviene ponerse en contacto con el alumno o la familia.`;
      const adminGestionRef = doc(db, 'artifacts', appId, 'gestiones', safeAlertId);

      await runTransaction(db, async transaction => {
        const adminGestionSnap = await transaction.get(adminGestionRef);

        if (!adminGestionSnap.exists()) {
          transaction.set(adminGestionRef, {
            type: 'falta_reiterada',
            status: 'pendiente',
            title: `12 clases sin asistir ni avisar: ${student.name}`,
            details,
            informational: true,
            requiresAction: false,
            keepUntilAdminAcknowledges: true,
            studentId: student.id,
            studentName: student.name,
            studentEmail: studentInfo.email || student.email || '',
            requestedClass: savedRecord.classId,
            requestedClassLine: classLine,
            requestedTeacher: teacherName,
            teacherKeys: [normalizeTeacherKey(teacherName)],
            teacherEmails: [teacherEmail],
            streakStartDate,
            streakCount: streakRecords.length,
            absenceDates,
            date: now,
            source: 'attendance_system',
            createdAt: now,
            createdBy: user?.email || teacherName
          });
        } else {
          transaction.set(adminGestionRef, {
            streakCount: streakRecords.length,
            absenceDates,
            lastAbsenceDate: savedRecord.date,
            updatedAt: now
          }, { merge: true });
        }
      });
    }
  };

  const executeSaveRecord = async (deadHourNote = null, isRenounced = false, options = {}) => {
    if (!user || !currentSession) return false;
    if (attendanceSaveLockRef.current) return false;

    attendanceSaveLockRef.current = true;
    setIsSavingAttendance(true);

    try {
      const recordId = buildAttendanceRecordId(currentSession, date);
      const recordRef = doc(db, 'artifacts', appId, 'users', user.uid, 'records', recordId);
      const alreadySavedLocally = uniqueRecords.some(record => (
        String(record.date || '') === String(date || '')
        && String(record.classId || '') === String(currentSession.classId || '')
      ));

      if (alreadySavedLocally) {
        showNotification({ type: 'success', text: 'Esta asistencia ya estaba guardada. No se ha creado un registro duplicado.' });
        setCurrentSession(null);
        setDeadHourModal(null);
        return false;
      }

      const currentMonth = date.substring(0, 7);
      
      const nonComputableReason = isRenounced
        ? (options.nonComputableReason || 'teacher_renounced_dead_hour')
        : null;
      const nonComputableInfo = nonComputableReason ? getNonComputableInfo(nonComputableReason) : null;

      const finalNotes = currentSession.notes || '';

      const notesChanged = String(currentSession.notes || '') !== String(currentSession.originalNotes || '');
      const notesUpdatePayload = notesChanged ? {
        notesUpdatedAt: new Date().toISOString(),
        notesUpdatedBy: user.email,
        notesUpdatedByName: getOfficialTeacherName()
      } : {};
      const effectiveNotesUpdatedAt = notesUpdatePayload.notesUpdatedAt || currentSession.notesUpdatedAt || null;
      const effectiveNotesUpdatedBy = notesUpdatePayload.notesUpdatedBy || currentSession.notesUpdatedBy || '';
      const effectiveNotesUpdatedByName = notesUpdatePayload.notesUpdatedByName || currentSession.notesUpdatedByName || '';

      const targetUid = user.uid;
      const attendanceSavedAt = new Date().toISOString();
      const stageAbsenceWrites = attendanceBatch => currentSession.students.forEach((s) => {
        const absenceGestiones = getMatchingAbsenceGestiones(gestiones, s.id, currentSession, date);
        const absenceGestion = absenceGestiones[0] || null;
        const settleAbsenceGestion = payload => {
          absenceGestiones.forEach(gestion => attendanceBatch.set(
            doc(db, 'artifacts', appId, 'gestiones', gestion.id),
            getAbsenceAttendanceUpdate(gestion, payload, attendanceSavedAt),
            { merge: true }
          ));
        };

        const relatedAbsenceTickets = getRelatedAbsenceTickets(tickets, absenceGestiones, s.id, currentSession, date);
        const existingAbsenceTicket = relatedAbsenceTickets.find(ticket => !ticket.voided) || null;

        // Si finalmente vino, el aviso se conserva como trazabilidad pero nunca
        // debe producir una recuperación. También anulamos un ticket previo no
        // consumido por si la asistencia se rectificó después de cerrar la lista.
        if (!s.isRecovery && s.status === 'present' && (absenceGestion || relatedAbsenceTickets.length > 0)) {
          const unusedTickets = relatedAbsenceTickets.filter(ticket => !ticket.isUsed && !ticket.voided);
          const alreadyConsumedTickets = relatedAbsenceTickets.filter(ticket => ticket.isUsed && !ticket.voided);

          unusedTickets.forEach(ticket => {
            const ticketRef = ticket.refPath
              ? doc(db, ticket.refPath)
              : doc(db, 'artifacts', appId, 'users', targetUid, 'tickets', ticket.id);
            attendanceBatch.set(ticketRef, {
              isUsed: true,
              voided: true,
              voidReason: 'attendance_confirmed',
              voidedAt: attendanceSavedAt,
              voidedBy: String(user.email || '').trim().toLowerCase(),
              attendanceRecordId: recordId,
              attendanceCorrectedOn: date,
              attendanceClassId: currentSession.classId || ''
            }, { merge: true });
          });

          const hasConsumedConflict = alreadyConsumedTickets.length > 0;
          settleAbsenceGestion({
            ticketOutcome: hasConsumedConflict ? 'attended_ticket_already_used' : 'attended',
            attendanceStatus: 'present',
            invalidatedTicketIds: unusedTickets.map(ticket => ticket.id),
            ticketConflictIds: alreadyConsumedTickets.map(ticket => ticket.id)
          });

          if (hasConsumedConflict) {
            const conflictId = `attendance-ticket-conflict-${normalizeConfigId(date, 'fecha')}-${normalizeConfigId(currentSession.classId, 'clase')}-${normalizeConfigId(s.id, 'alumno')}`;
            attendanceBatch.set(doc(db, 'artifacts', appId, 'gestiones', conflictId), {
              type: 'incidencia_ticket_asistencia',
              title: 'Ticket ya utilizado tras corregir una asistencia',
              details: `${s.name} consta finalmente como asistente en ${currentSession.subject} del ${formatDateSpanish(date)}, pero el ticket relacionado ya había sido utilizado. Requiere revisión administrativa.`,
              studentId: s.id,
              studentName: s.name,
              studentEmail: String(globalStudents.find(student => String(student.id) === String(s.id))?.email || s.email || '').trim().toLowerCase(),
              requestedClass: currentSession.classId || '',
              requestedTeacher: getOfficialTeacherName(),
              teacherKeys: [normalizeTeacherKey(getOfficialTeacherName())],
              teacherEmails: [String(user.email || '').trim().toLowerCase()],
              relatedTicketIds: alreadyConsumedTickets.map(ticket => ticket.id),
              status: 'pendiente',
              source: 'attendance_ticket_reconciliation',
              date: attendanceSavedAt,
              createdAt: attendanceSavedAt,
              createdBy: String(user.email || '').trim().toLowerCase()
            }, { merge: true });
          }
        }

        // 👇 FIX: Solo le damos ticket si el status es 'notified' pero NO era un aviso sin derecho a ticket ('notified_no_ticket')
        else if (s.status === 'notified' && s.originalException !== 'notified_no_ticket' && !s.isRecovery && !isAttendanceBlockedStudent(s, date)) {
          const isSummerTicket = isSummerRecoveryDate(date);
          const monthTickets = tickets.filter(t => (
            String(t.studentId || '') === String(s.id || '')
            && String(t.originalDate || '').startsWith(currentMonth)
            && !t.voided
          ));
          if (existingAbsenceTicket) {
            settleAbsenceGestion({
              ticketOutcome: 'generated',
              generatedTicketId: existingAbsenceTicket.id,
              generatedTicketRefPath: existingAbsenceTicket.refPath || '',
              ticketValidFrom: existingAbsenceTicket.validFrom || '',
              ticketValidUntil: existingAbsenceTicket.validUntil || ''
            });
          } else if (isSummerTicket || monthTickets.length < 2) {
            const { validFrom, validUntil, recoveryPolicy } = generateTicketDates(date);
            const ticketId = `absence-${normalizeConfigId(absenceGestion?.id || `${date}-${currentSession.classId}-${s.id}`, 'ticket')}`;
            const ticketRef = doc(db, 'artifacts', appId, 'users', targetUid, 'tickets', ticketId);
            const studentEmail = String(
              globalStudents.find(student => String(student.id) === String(s.id))?.email || s.email || ''
            ).trim().toLowerCase();
            attendanceBatch.set(ticketRef, {
              studentId: s.id,
              studentEmail,
              studentName: s.name,
              subject: currentSession.subject,
              subjectScope: 'specific',
              teacherKeys: [normalizeTeacherKey(getOfficialTeacherName())],
              recoveryTeacherKeys: [],
              teacherEmails: [String(user.email || '').trim().toLowerCase()],
              recoveryTeacherEmails: [],
              createdByUid: user.uid,
              createdByEmail: String(user.email || '').trim().toLowerCase(),
              originalDate: date,
              originalClassId: currentSession.classId || '',
              originalClassRefPath: currentSession.refPath || '',
              originalMonth: currentMonth,
              validFrom,
              validUntil,
              isUsed: false,
              recoveryPolicy,
              isSummerTicket,
              absenceGestionId: absenceGestion?.id || '',
              createdAt: attendanceSavedAt
            }, { merge: true });
            settleAbsenceGestion({
              ticketOutcome: 'generated',
              generatedTicketId: ticketId,
              generatedTicketRefPath: ticketRef.path,
              ticketValidFrom: validFrom,
              ticketValidUntil: validUntil
            });
          } else {
            settleAbsenceGestion({ ticketOutcome: 'limit_reached' });
          }
        } else if (!s.isRecovery && absenceGestion && s.originalException === 'notified_no_ticket') {
          settleAbsenceGestion({ ticketOutcome: 'not_requested' });
        }
      });

      const currentLocation = getLocationIdentity(
        currentSession.centerId || currentSession.sede || 'Tarragona',
        currentSession.roomId || currentSession.sala || 'Sala 1'
      );

      const savedRecord = {
        id: recordId,
        classId: currentSession.classId,
        classRefPath: currentSession.refPath || '',
        date,
        time: currentSession.time,
        sede: getClassCenterName(currentSession),
        sala: getClassRoomName(currentSession),
        centerId: currentSession.centerId || currentLocation.centerId,
        roomId: currentSession.roomId || currentLocation.roomId,
        teacher: currentSession.teacher,
        subject: currentSession.subject,
        capacity: currentSession.capacity,
        duration: currentSession.duration || 60,
        temporaryClassChangeId: currentSession.temporaryClassChange?.id || '',
        officialSchedule: currentSession.officialSchedule || null,
        notes: finalNotes,
        classNotes: currentSession.notes || '',
        classNotesUpdatedAt: effectiveNotesUpdatedAt,
        classNotesUpdatedBy: effectiveNotesUpdatedBy,
        classNotesUpdatedByName: effectiveNotesUpdatedByName,
        isRenounced: isRenounced,
        isNonComputable: isRenounced,
        nonComputableReason: nonComputableReason || '',
        nonComputableLabel: nonComputableInfo?.label || '',
        nonComputableDetail: nonComputableInfo?.detail || '',
        deadHourNote: !isRenounced && deadHourNote ? deadHourNote : '',
        isDeadHourWorked: Boolean(!isRenounced && deadHourNote),
        savedAt: attendanceSavedAt,
        recordKeyVersion: 2,
        presentStudentIds: currentSession.students.filter(s => s.status === 'present' && !s.isRecovery).map(s => String(s.id)),
        students: currentSession.students.map(s => ({ ...s }))
      };

      const targetPath = doc(db, currentSession.refPath);
      const persistedSchedule = currentSession.officialSchedule || currentSession;
      const persistedLocation = getLocationIdentity(
        persistedSchedule.centerId || persistedSchedule.sede || 'Tarragona',
        persistedSchedule.roomId || persistedSchedule.sala || 'Sala 1'
      );
        
      const templateUpdates = {
        dayOfWeek: persistedSchedule.dayOfWeek,
        date: currentSession.date || null,
        time: persistedSchedule.time,
        sede: getClassCenterName(persistedSchedule),
        sala: getClassRoomName(persistedSchedule),
        centerId: persistedSchedule.centerId || persistedLocation.centerId,
        roomId: persistedSchedule.roomId || persistedLocation.roomId,
        teacher: persistedSchedule.teacher,
        subject: currentSession.subject,
        capacity: currentSession.capacity,
        duration: persistedSchedule.duration || 60,
        notes: currentSession.notes,
        ...notesUpdatePayload,
        cancelledDates: currentSession.cancelledDates || [],
        exceptions: currentSession.exceptions || {}
      };
      const recoveryStudents = currentSession.students.filter(s => s.isRecovery && ['present', 'absent', 'notified'].includes(s.status));
      const result = await runTransaction(db, async transaction => {
        const [existingRecord, liveClass] = await Promise.all([transaction.get(recordRef), transaction.get(targetPath)]);
        if (existingRecord.exists()) return { alreadySaved: true };
        if (!liveClass.exists()) throw new Error('La clase ya no está disponible.');
        const liveClassData = liveClass.data();
        const liveStudents = liveClassData.students || [];
        let recoverySession = { ...currentSession, date };
        if (recoveryStudents.length && liveClassData.sourceSubstitutionId) {
          const substitution = await transaction.get(doc(db, 'artifacts', appId, 'substitutions', liveClassData.sourceSubstitutionId));
          const assignment = substitution.data();
          if (assignment?.status === 'assigned' && assignment.assumedByUid === user.uid && assignment.date === date
            && assignment.assumedClassRefPath === currentSession.refPath && assignment.originalClassRefPath) {
            recoverySession = { ...recoverySession, refPath: assignment.originalClassRefPath,
              classId: assignment.originalClassId, teacher: assignment.originalTeacherName };
          }
        }
        const decisions = await Promise.all((nonComputableReason === 'auto_cancelled_all_notified' ? [] : recoveryStudents).map(async student => {
          const liveEntries = liveStudents.filter(s => s.isRecovery && s.recoveryDate === date && String(s.id) === String(student.id));
          const decision = liveEntries.length > 1
            ? { reason: 'Hay varias recuperaciones de este alumno en la lista de la misma sesión.' }
            : await readRecoveryAttendance({
              transaction, docAt: path => doc(db, path), appId, student, liveEntry: liveEntries[0],
              session: recoverySession, gestiones, teacherEmail: user.email, isAdmin, ticketMatchesSubject
            });
          return { student, ...decision };
        }));

        stageAbsenceWrites(transaction);
        const incidents = decisions.filter(decision => decision.reason);
        incidents.forEach(({ student, reason, gestionId, ticketPath }) => {
          const incidentRef = doc(db, 'artifacts', appId, 'gestiones',
            `recovery-attendance-${encodeURIComponent(currentSession.refPath)}-${date}-${encodeURIComponent(student.id)}`);
          transaction.set(incidentRef, {
            type: 'incidencia_ticket_asistencia', status: 'pendiente', requiresAction: true, studentVisible: false,
            title: `Revisar ticket de recuperación de ${student.name}`,
            details: `${currentSession.subject} · ${formatDateSpanish(date)} · ${currentSession.time}h. ${reason} La lista está guardada.`,
            studentId: student.id, studentName: student.name,
            studentEmail: String(globalStudents.find(item => String(item.id) === String(student.id))?.email || student.email || '').trim().toLowerCase(),
            requestedClass: currentSession.classId || '', requestedClassRefPath: currentSession.refPath,
            requestedTeacher: getOfficialTeacherName(), teacherKeys: [normalizeTeacherKey(getOfficialTeacherName())],
            teacherEmails: [String(user.email || '').trim().toLowerCase()], recoveryDate: date,
            recoveryGestionId: gestionId || '', ticketRefPath: ticketPath || '', attendanceRecordId: recordId,
            source: 'recovery_attendance', date: attendanceSavedAt
          });
        });
        decisions.filter(decision => decision.ticketPath && !decision.reason).forEach(({ ticketPath }) => {
          transaction.update(doc(db, ticketPath), {
            isUsed: true, usedAt: attendanceSavedAt, usedOn: date,
            usedInSubject: currentSession.subject, usedInClassId: currentSession.classId || ''
          });
        });
        const closedRecoveryIds = new Set(recoveryStudents.map(student => String(student.id)));
        const templateStudents = getTemplateStudentsForSave(currentSession, liveStudents, closedRecoveryIds);
        transaction.set(recordRef, savedRecord);
        transaction.set(targetPath, { ...templateUpdates, students: templateStudents, studentIds: getClassStudentIds(templateStudents) }, { merge: true });
        return { incidentCount: incidents.length };
      });

      if (result.alreadySaved) {
        showNotification({ type: 'success', text: 'Esta asistencia ya estaba guardada. No se ha creado un registro duplicado.' });
        setCurrentSession(null);
        setDeadHourModal(null);
        return false;
      }

      try {
        await createRepeatedAbsenceAlerts(savedRecord);
      } catch (alertError) {
        console.error('La asistencia se guardó, pero no se pudo crear el aviso de faltas reiteradas:', alertError);
      }

      showNotification({ type: 'success', text: result.incidentCount
        ? 'Lista guardada. Hay tickets pendientes de revisión en Administración.'
        : isRenounced ? 'Renuncia registrada con éxito.' : 'Lista guardada correctamente.' });
      setCurrentSession(null);
      setDeadHourModal(null);
      return true;
    } catch (error) {
      console.error(error);
      window.alert(`No se ha podido guardar la asistencia. La ventana queda abierta para que no pierdas la información.\n\nError: ${error.message || error}`);
      showNotification({ type: 'error', text: 'Hubo un error al guardar los datos.' });
      return false;
    } finally {
      attendanceSaveLockRef.current = false;
      setIsSavingAttendance(false);
    }
  };

  const cancelClassForToday = async (classData) => {
    if (!user) return;
    const subId = `${classData.id}-${date}`;
    const existingSubstitution = substitutions.find(sub => sub.id === subId && !['cancelled', 'expired'].includes(getSubstitutionStatus(sub)));

    if (existingSubstitution) {
      const existingStatus = getSubstitutionStatus(existingSubstitution);
      showNotification({
        type: 'error',
        text: existingStatus === 'open'
          ? 'Esta clase ya está abierta en la Bolsa de Sustituciones.'
          : 'Esta clase ya fue asumida por otro profesor.'
      });
      return;
    }

    const effectiveStudents = getEffectiveStudentsForClass(classData, date);
    const activeStudents = getEffectiveActiveStudentsForClass(classData, date);
    const maintenanceStudentCount = effectiveStudents.filter(student => student.isMaintenance || student.isPaused).length;
    const exceptionsForDate = classData.exceptions?.[date] || {};
    const autoCancelledForDate = Boolean(classData.autoCancelled?.[date]);

    const isConfirmed = window.confirm(`¿Seguro que quieres cancelar la clase de ${classData.subject} solo por hoy? (Estará libre para sustituciones)

Alumnos activos reales: ${activeStudents.length}${effectiveStudents.length !== activeStudents.length ? ` / ${effectiveStudents.length} en lista` : ''}.`);
    if (!isConfirmed) return;

    const classLocation = getLocationIdentity(
      classData.centerId || classData.sede || 'Tarragona',
      classData.roomId || classData.sala || 'Sala 1'
    );

    try {
      await setDoc(doc(db, 'artifacts', appId, 'substitutions', subId), {
        status: 'open',
        originalClassId: classData.id,
        originalClassRefPath: classData.refPath || '',
        originalTeacherUid: user.uid,
        originalTeacherEmail: user.email || '',
        originalTeacherName: classData.teacher || getTeacherName(),
        date: date,
        time: classData.time,
        sede: getClassCenterName(classData),
        sala: getClassRoomName(classData),
        centerId: classData.centerId || classLocation.centerId,
        roomId: classData.roomId || classLocation.roomId,
        subject: classData.subject,
        capacity: classData.capacity || '',
        duration: classData.duration || 60,
        notes: classData.notes || '',
        originalNotes: classData.originalNotes || classData.notes || '',
        resources: Array.isArray(classData.resources) ? classData.resources : [],
        notesUpdatedAt: classData.notesUpdatedAt || null,
        notesUpdatedBy: classData.notesUpdatedBy || '',
        notesUpdatedByName: classData.notesUpdatedByName || '',
        students: effectiveStudents,
        studentCount: effectiveStudents.length,
        activeStudentCount: activeStudents.length,
        maintenanceStudentCount,
        exceptionsForDate,
        autoCancelledForDate,
        createdAt: new Date().toISOString(),
        createdByUid: user.uid,
        createdByEmail: user.email || '',
        createdByName: getOfficialTeacherName()
      });

      if (classData.date) {
        await deleteDoc(doc(db, classData.refPath));
      } else {
        const updatedCancelledDates = [...new Set([...(classData.cancelledDates || []), date])];
        await setDoc(doc(db, classData.refPath), { cancelledDates: updatedCancelledDates }, { merge: true });
      }

      showNotification({ type: 'success', text: 'Clase enviada a la Bolsa de Sustituciones.' });
    } catch (error) {
      console.error(error);
      showNotification({ type: 'error', text: 'Error al cancelar la clase temporalmente.' });
    }
  };

  const markLastMinuteClassNotTaught = async (classData) => {
    if (!user || !classData?.id) return;

    const today = getTodayLocalString();
    if (date > today) {
      showNotification({ type: 'error', text: 'Esta opción solo puede utilizarse el mismo día o después de la clase.' });
      return;
    }

    const existingRecord = uniqueRecords.find(record => record.date === date && record.classId === classData.id);
    if (existingRecord) {
      showNotification({ type: 'error', text: 'Esta clase ya tiene un registro guardado.' });
      return;
    }

    const cause = window.prompt(
      `Indica brevemente por qué no se ha podido impartir la clase de ${classData.subject} de las ${classData.time}h.\n\nEste motivo aparecerá en el informe diario.`,
      ''
    );
    if (cause === null) return;
    const cleanCause = String(cause || '').trim();
    if (!cleanCause) {
      showNotification({ type: 'error', text: 'Debes indicar la causa de la clase no impartida.' });
      return;
    }

    const affectedStudents = getEffectiveActiveStudentsForClass(classData, date);
    const affectedNames = affectedStudents.map(student => student.name || 'Alumno').join(', ') || 'Ningún alumno activo';
    const confirmed = window.confirm(
      `¿Confirmas que esta clase NO se ha impartido?\n\n${classData.subject} · ${formatDateSpanish(date)} · ${classData.time}h\nCausa: ${cleanCause}\nAlumnos afectados: ${affectedNames}\n\nLa hora quedará como no computable y no se crearán tickets ni sustituciones.`
    );
    if (!confirmed) return;

    const location = getLocationIdentity(
      classData.centerId || classData.sede || 'Tarragona',
      classData.roomId || classData.sala || 'Sala 1'
    );
    const nonComputableInfo = getNonComputableInfo('last_minute_class_not_taught');
    const recordId = buildAttendanceRecordId(classData, date);
    const savedAt = new Date().toISOString();
    const studentsSnapshot = affectedStudents.map(student => ({
      ...student,
      status: 'class_not_taught',
      classNotTaught: true
    }));

    const savedRecord = {
      id: recordId,
      classId: classData.id,
      date,
      time: classData.time,
      sede: getClassCenterName(classData),
      sala: getClassRoomName(classData),
      centerId: classData.centerId || location.centerId,
      roomId: classData.roomId || location.roomId,
      teacher: classData.teacher || getOfficialTeacherName(),
      subject: classData.subject,
      capacity: classData.capacity || '',
      duration: classData.duration || 60,
      temporaryClassChangeId: classData.temporaryClassChange?.id || '',
      officialSchedule: classData.officialSchedule || null,
      notes: '',
      classNotes: classData.notes || '',
      classNotesUpdatedAt: classData.notesUpdatedAt || null,
      classNotesUpdatedBy: classData.notesUpdatedBy || '',
      classNotesUpdatedByName: classData.notesUpdatedByName || '',
      isRenounced: true,
      isNonComputable: true,
      nonComputableReason: 'last_minute_class_not_taught',
      nonComputableLabel: nonComputableInfo.label,
      nonComputableDetail: nonComputableInfo.detail,
      incidentCause: cleanCause,
      incidentReportedAt: savedAt,
      incidentReportedByUid: user.uid,
      incidentReportedByEmail: user.email || '',
      incidentReportedByName: getOfficialTeacherName(),
      savedAt,
      recordKeyVersion: 2,
      schoolOwesClass: true,
      affectedStudentIds: affectedStudents.map(student => student.id).filter(Boolean),
      affectedStudentNames: affectedStudents.map(student => student.name || 'Alumno'),
      students: studentsSnapshot
    };

    try {
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'records', recordId), savedRecord);

      if (classData.refPath) {
        const updatedCancelledDates = [...new Set([...(classData.cancelledDates || []), date])];
        await setDoc(doc(db, classData.refPath), { cancelledDates: updatedCancelledDates }, { merge: true });
      }

      showNotification({ type: 'success', text: 'Clase no impartida registrada. La hora no computa y constará en el informe.' });
    } catch (error) {
      console.error('No se pudo registrar la clase no impartida:', error);
      showNotification({ type: 'error', text: 'No se pudo registrar la incidencia. La clase sigue pendiente.' });
    }
  };

  const saveDailyReport = async (silent = false, extraData = {}) => {
    if (!user) return false;
    
    if (!dailyForm.generalFeedback.trim()) {
      showNotification({ type: 'error', text: 'El campo "Cómo han ido las clases" es obligatorio.' });
      return false;
    }

    try {
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'dailyReports', date), {
        ...dailyForm,
        ...extraData,
        date
      }, { merge: true });
      if (!silent) showNotification({ type: 'success', text: 'Resumen del día guardado con éxito.' });
      return true;
    } catch (error) {
      console.error(error);
      showNotification({ type: 'error', text: 'Error al guardar el resumen diario.' });
      return false;
    }
  };

  const saveAndSendDailyReport = async () => {
    if (closingChecklistApplies && !closingScheduleLoaded) {
      showNotification({ type: 'error', text: 'Espera: todavía se está comprobando si te corresponde el cierre de la sede.' });
      return;
    }

    if (closingChecklistApplies && dailyForm.equipmentAndRoomChecked !== true) {
      showNotification({ type: 'error', text: 'Debes confirmar que has apagado los aparatos y dejado ordenados el aula y el material.' });
      return;
    }

    if (closingChecklistApplies && closingDuty && dailyForm.closingChecked !== true) {
      showNotification({ type: 'error', text: `Como profesor del último turno en ${closingDuty.centerName}, debes confirmar la comprobación final de la sede.` });
      return;
    }

    const submissionData = {
      equipmentAndRoomChecked: closingChecklistApplies ? dailyForm.equipmentAndRoomChecked === true : false,
      closingDutyRequired: closingChecklistApplies && Boolean(closingDuty),
      closingChecked: closingChecklistApplies && Boolean(closingDuty) ? dailyForm.closingChecked === true : false,
      closingDutyCenterId: closingDuty?.centerId || '',
      closingDutyCenterName: closingDuty?.centerName || '',
      closingDutyEndTime: closingDuty?.endTime || ''
    };

    const saved = await saveDailyReport(true, submissionData);
    if (!saved) return;
    await sendReportByEmail({ ...dailyForm, ...submissionData });
  };

  const protectedResourcesEnabled = learningFollowupEnabled && !learningMigrationClassPath;
  const personalResourceClass = protectedResourcesEnabled && currentSession?.refPath && currentSession.subject
    && !isPunctualClass(currentSession);
  const isPilotClass = learningMigrationClasses.has(currentSession?.refPath);
  const canWriteFollowup = session => learningFollowupEnabled && learningPilotAssignmentsEnabled
    && Boolean(session?.refPath && session.subject) && !isPunctualClass(session)
    && (learningSchoolFollowup || (learningMigrationClasses.has(session.refPath) && user?.email?.toLowerCase() === ADMIN_EMAIL));
  const migrationResourceClass = canWriteFollowup(currentSession);
  const canAssignToFollowup = (personalResourceClass || migrationResourceClass) && !resourceForm.id;
  const usePersonalResource = canAssignToFollowup && resourceForm.targetScope !== 'teachers';
  const useLearningTaskForm = usePersonalResource && learningSchoolFollowup;

  const hasCurrentFollowupSeat = (student, studentInfo) => (
    isFixedClassStudent(student) && !['baja', 'impago'].includes(studentInfo.globalStatus)
    && isStudentClassActiveForDate(student, studentInfo, getTodayLocalString())
  );

  const getResourceAssignableStudents = (session = currentSession, personal = false) => {
    const byId = new Map();
    const addStudent = (student = {}) => {
      if (!student?.id) return;
      const studentInfo = globalStudents.find(g => g.id === student.id) || {};
      if (studentInfo?.globalStatus === 'baja') return;
      if (personal && !hasCurrentFollowupSeat(student, studentInfo)) return;
      const displayName = studentInfo?.useAlias && studentInfo?.alias
        ? studentInfo.alias
        : (studentInfo?.name || student.name || 'Alumno');
      byId.set(student.id, { id: student.id, name: displayName });
    };

    (session?.formalTemplateStudents || []).forEach(addStudent);
    if (!personal) {
      (session?.students || []).forEach(addStudent);
      (session?.nonComputableStudents || []).forEach(addStudent);
    }

    return Array.from(byId.values()).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  };

  const getSafeClassResourceUrl = (url = '') => {
    const cleanUrl = String(url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) return '';
    return cleanUrl;
  };

  const getClassResourceAudienceLabel = (resource = {}) => {
    if (resource.targetScope === 'teachers') return 'Solo profesores';
    if (resource.targetScope === 'students') {
      const names = Array.isArray(resource.targetStudentNames) && resource.targetStudentNames.length > 0
        ? resource.targetStudentNames
        : (resource.targetStudentIds || []).map(id => globalStudents.find(s => s.id === id)?.name).filter(Boolean);
      return names.length > 0 ? `Alumnos concretos: ${names.join(', ')}` : 'Alumnos concretos';
    }
    return 'Toda la clase';
  };

  const resetResourceForm = () => {
    setResourceForm(EMPTY_RESOURCE_FORM);
    setShowResourceForm(false);
  };

  const openNewResourceForm = () => {
    setResourceForm({ ...EMPTY_RESOURCE_FORM, requestId: crypto.randomUUID() });
    setShowResourceForm(true);
  };

  const openEditResourceForm = (resource = {}) => {
    setResourceForm({
      id: resource.id || null,
      title: resource.title || '',
      url: resource.url || '',
      type: resource.type || 'pdf',
      targetScope: resource.targetScope || (resource.visibleToStudents === false ? 'teachers' : 'class'),
      targetStudentIds: Array.isArray(resource.targetStudentIds) ? resource.targetStudentIds : [],
      notes: resource.notes || ''
    });
    setShowResourceForm(true);
  };

  const toggleResourceTargetStudent = (studentId) => {
    setResourceForm(prev => {
      const currentIds = new Set(prev.targetStudentIds || []);
      if (currentIds.has(studentId)) currentIds.delete(studentId);
      else currentIds.add(studentId);
      return { ...prev, targetStudentIds: Array.from(currentIds) };
    });
  };

  const saveClassResource = async () => {
    if (!currentSession?.refPath || isSavingResource) return;

    const title = resourceForm.title.trim();
    const url = resourceForm.url.trim();
    const safeUrl = getSafeClassResourceUrl(url);
    const resources = Array.isArray(currentSession.resources) ? currentSession.resources : [];
    const previousResource = resources.find(r => r.id === resourceForm.id) || {};

    if (!title) {
      showNotification({ type: 'error', text: 'Escribe un título para el recurso.' });
      return;
    }
    if (!safeUrl && (url || (!previousResource.protectedFileId && !useLearningTaskForm))) {
      showNotification({ type: 'error', text: 'Pega un enlace válido que empiece por http:// o https://.' });
      return;
    }
    if (resourceForm.targetScope === 'students' && (resourceForm.targetStudentIds || []).length === 0) {
      showNotification({ type: 'error', text: 'Selecciona al menos un alumno destinatario.' });
      return;
    }

    setIsSavingResource(true);
    if (usePersonalResource) {
      try {
        const { count } = await requestFollowup(user, {
          action: 'assignResource', classPath: currentSession.refPath, requestId: resourceForm.requestId,
          title, notes: resourceForm.notes.trim(), url: safeUrl || '',
          ...(!useLearningTaskForm && { type: resourceForm.type }),
          targetScope: resourceForm.targetScope, targetStudentIds: resourceForm.targetStudentIds
        });
        setGroupTasksVersion(current => current + 1);
        resetResourceForm();
        showNotification({ type: 'success', text: count === 1
          ? 'Recurso añadido al seguimiento de 1 alumno.'
          : `Recurso añadido al seguimiento de ${count} alumnos.` });
      } catch (error) {
        showNotification({ type: 'error', text: error.message });
      } finally {
        setIsSavingResource(false);
      }
      return;
    }
    const now = new Date().toISOString();
    const assignableStudents = getResourceAssignableStudents(currentSession);
    const targetStudentIds = resourceForm.targetScope === 'students' ? (resourceForm.targetStudentIds || []) : [];
    const targetStudentNames = targetStudentIds
      .map(id => assignableStudents.find(s => s.id === id)?.name || globalStudents.find(s => s.id === id)?.name || '')
      .filter(Boolean);
    const nextResource = {
      ...previousResource,
      id: resourceForm.id || `resource-${crypto.randomUUID()}`,
      title,
      url: safeUrl,
      type: resourceForm.type || 'link',
      targetScope: resourceForm.targetScope || 'class',
      targetStudentIds,
      targetStudentNames,
      visibleToStudents: resourceForm.targetScope !== 'teachers',
      notes: resourceForm.notes.trim(),
      createdAt: previousResource.createdAt || now,
      createdBy: previousResource.createdBy || user?.email || '',
      createdByName: previousResource.createdByName || getOfficialTeacherName(),
      updatedAt: now,
      updatedBy: user?.email || '',
      updatedByName: getOfficialTeacherName()
    };

    try {
      if (protectedResourcesEnabled && safeUrl && isGoogleDriveLink(safeUrl)) {
        const protectedFile = await requestFollowup(user, { action: 'protectClass', classPath: currentSession.refPath, driveUrl: safeUrl });
        nextResource.protectedFileId = protectedFile.id;
        nextResource.url = '';
      } else if (safeUrl) {
        delete nextResource.protectedFileId;
      }
      const classReference = doc(db, currentSession.refPath);
      const nextResources = await runTransaction(db, async transaction => {
        const live = await transaction.get(classReference);
        if (!live.exists()) throw new Error('La clase ya no está disponible.');
        const currentResources = live.data().resources || [];
        const version = currentResources.find(item => item.id === resourceForm.id);
        if (resourceForm.id && (!version || version.updatedAt !== previousResource.updatedAt)) {
          throw new Error('El recurso ha cambiado. Cierra el formulario y vuelve a abrirlo.');
        }
        const updated = resourceForm.id
          ? currentResources.map(resource => resource.id === resourceForm.id ? nextResource : resource)
          : [...currentResources, nextResource];
        transaction.update(classReference, { resources: updated });
        return updated;
      });
      setCurrentSession(prev => prev?.refPath === currentSession.refPath ? { ...prev, resources: nextResources } : prev);
      resetResourceForm();
      showNotification({ type: 'success', text: resourceForm.id ? 'Recurso actualizado.' : 'Recurso añadido a la clase.' });
    } catch (e) {
      console.error('Error al guardar recurso de clase', e);
      showNotification({ type: 'error', text: protectedResourcesEnabled && isGoogleDriveLink(safeUrl) ? e.message : 'No se pudo guardar el recurso.' });
    } finally {
      setIsSavingResource(false);
    }
  };

  const deleteClassResource = async (resource = {}) => {
    if (!currentSession?.refPath || !resource?.id || isSavingResource) return;
    const ok = window.confirm(`¿Eliminar el recurso "${resource.title || 'sin título'}" de esta clase?`);
    if (!ok) return;

    setIsSavingResource(true);
    const nextResources = (currentSession.resources || []).filter(r => r.id !== resource.id);

    try {
      await updateDoc(doc(db, currentSession.refPath), { resources: nextResources });
      setCurrentSession(prev => prev ? { ...prev, resources: nextResources } : prev);
      if (resourceForm.id === resource.id) resetResourceForm();
      showNotification({ type: 'success', text: 'Recurso eliminado.' });
    } catch (e) {
      console.error('Error al eliminar recurso de clase', e);
      showNotification({ type: 'error', text: 'No se pudo eliminar el recurso.' });
    } finally {
      setIsSavingResource(false);
    }
  };

  const renderClassResourcesSection = () => {
    if (!currentSession) return null;

    const resources = Array.isArray(currentSession.resources) ? currentSession.resources : [];
    const assignableStudents = getResourceAssignableStudents(currentSession, usePersonalResource);
    const recipientFields = showResourceForm && <>
      <label className="block text-sm font-bold">
        Destinatario
        <select value={resourceForm.targetScope} onChange={event => {
          const targetScope = event.target.value;
          setResourceForm(previous => ({ ...previous, targetScope, targetStudentIds: targetScope === 'students' ? previous.targetStudentIds : [] }));
        }} className="w-full rounded-xl border border-zinc-200 bg-white p-3 text-sm text-slate-800">
          <option value="class">{canAssignToFollowup ? 'Toda la clase · Mi seguimiento' : 'Toda la clase · visible para alumnos'}</option>
          <option value="students">{canAssignToFollowup ? 'Alumnos concretos · Mi seguimiento' : 'Alumnos concretos · visible solo para ellos'}</option>
          <option value="teachers">Solo profesores · no visible para alumnos</option>
        </select>
      </label>
      {resourceForm.targetScope === 'students' && (
        <fieldset className="space-y-2 rounded-xl border border-violet-100 bg-violet-50 p-4">
          <legend className="text-sm font-bold">Selecciona destinatarios</legend>
          {assignableStudents.length === 0 ? (
            <p className="text-xs text-zinc-600">No hay alumnos disponibles para esta asignación.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {assignableStudents.map(student => (
                <label key={student.id} className="flex items-center gap-2 text-sm text-slate-800">
                  <input type="checkbox" checked={(resourceForm.targetStudentIds || []).includes(student.id)}
                    onChange={() => toggleResourceTargetStudent(student.id)} className="h-4 w-4 accent-black" />
                  {student.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      )}
    </>;

    return (
      <div className="mt-8 pt-6 border-t border-zinc-100 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-black uppercase tracking-widest text-slate-800 flex items-center gap-2">
              <LinkIcon className="w-4 h-4 text-black" /> Recursos de la clase
            </h3>
            <p className="text-[11px] font-bold text-zinc-400 uppercase tracking-widest mt-1">
              {personalResourceClass || migrationResourceClass ? 'Envía nuevos recursos al seguimiento de tus alumnos.' : 'Enlaces de Drive, PDFs, vídeos o audios asociados a esta clase.'}
            </p>
          </div>
          <button
            type="button"
            onClick={openNewResourceForm}
            className="w-full sm:w-auto bg-black text-white font-black px-4 py-3 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-800 transition-colors flex items-center justify-center gap-2"
          >
            <PlusCircle className="w-4 h-4" /> Añadir recurso
          </button>
        </div>

        {learningSchoolFollowup && migrationResourceClass && (
          <ClassLearningGroupTasks key={currentSession.refPath} user={user} classPath={currentSession.refPath}
            students={getResourceAssignableStudents(currentSession)} version={groupTasksVersion} />
        )}

        {resources.length === 0 ? (
          <div className="p-5 rounded-2xl border-2 border-dashed border-zinc-200 bg-zinc-50 text-center">
            <p className="text-xs font-black text-zinc-400 uppercase tracking-widest">Esta clase aún no tiene recursos añadidos.</p>
            {!personalResourceClass && !migrationResourceClass && <p className="text-[11px] font-medium text-zinc-400 mt-1">Puedes enlazar carpetas o archivos de Google Drive sin subir nada a la plataforma.</p>}
          </div>
        ) : (
          <div className="space-y-3">
            {resources.map(resource => {
              const safeUrl = getSafeClassResourceUrl(resource.url);
              return (
                <div key={resource.id} className="p-4 rounded-2xl border-2 border-zinc-100 bg-zinc-50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <span className="inline-flex items-center px-2 py-1 rounded-lg border border-zinc-200 bg-white text-zinc-600 text-[9px] font-black uppercase tracking-widest">
                        {getClassResourceTypeLabel(resource.type)}
                      </span>
                      <span className={`inline-flex items-center px-2 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest ${resource.targetScope === 'teachers' ? 'border-zinc-200 bg-white text-zinc-500' : resource.targetScope === 'students' ? 'border-violet-200 bg-violet-50 text-violet-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
                        {getClassResourceAudienceLabel(resource)}
                      </span>
                    </div>
                    <p className="font-black text-slate-800 uppercase tracking-tight truncate">{resource.title}</p>
                    {resource.notes && <p className="text-xs font-medium text-zinc-500 mt-1 whitespace-pre-wrap">{resource.notes}</p>}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto shrink-0">
                    {resource.protectedFileId && (
                      <button type="button" className="rounded-xl bg-black px-4 py-3 text-xs font-black text-white"
                        onClick={() => openFollowupFile(user, { source: 'class', classPath: currentSession.refPath, entryId: resource.protectedFileId })
                          .catch(error => showNotification({ type: 'error', text: error.message }))}>Abrir</button>
                    )}
                    {safeUrl && (
                      <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="w-full sm:w-auto text-center bg-white border-2 border-zinc-200 text-black font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:border-black transition-colors">
                        Abrir
                      </a>
                    )}
                    <button type="button" onClick={() => openEditResourceForm(resource)} className="w-full sm:w-auto bg-zinc-100 text-zinc-600 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors">
                      Editar
                    </button>
                    <button type="button" onClick={() => deleteClassResource(resource)} className="w-full sm:w-auto bg-red-50 text-red-600 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-red-100 transition-colors">
                      Eliminar
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {showResourceForm && (
          <div className="p-5 md:p-6 bg-white border-2 border-black rounded-2xl shadow-sm space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="font-black uppercase tracking-widest text-sm text-slate-800">
                  {useLearningTaskForm ? 'Añadir tarea' : resourceForm.id ? 'Editar recurso' : 'Nuevo recurso'}
                </h4>
                {!useLearningTaskForm && <p className="text-[11px] font-bold text-zinc-400 uppercase tracking-widest mt-1">
                  Pega aquí enlaces de Drive o de cualquier recurso online.
                </p>}
              </div>
              <button type="button" aria-label="Cerrar formulario" onClick={resetResourceForm} disabled={isSavingResource} className="p-2 rounded-xl text-zinc-400 hover:text-black hover:bg-zinc-100 disabled:opacity-50">
                <X className="w-5 h-5" />
              </button>
            </div>

            {useLearningTaskForm ? (
              <LearningTaskForm values={resourceForm} busy={isSavingResource} onSave={saveClassResource} onCancel={resetResourceForm}
                onFieldChange={(name, value) => setResourceForm(previous => ({ ...previous, [name]: value }))}>
                {recipientFields}
              </LearningTaskForm>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Título</label>
                    <input value={resourceForm.title} maxLength={usePersonalResource ? 120 : undefined} onChange={e => setResourceForm({ ...resourceForm, title: e.target.value })} placeholder="Ej: Acordes abiertos nivel 1" className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black" />
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Tipo</label>
                    <select value={resourceForm.type} onChange={e => setResourceForm({ ...resourceForm, type: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black">
                      {CLASS_RESOURCE_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Enlace</label>
                  <input value={resourceForm.url} onChange={e => setResourceForm({ ...resourceForm, url: e.target.value })} placeholder="https://drive.google.com/..." className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black" />
                  {migrationResourceClass && usePersonalResource && (
                    <p className="mt-2 text-xs text-zinc-600">Para archivos de Drive, usa un archivo restringido de Profesorado o de la carpeta de Recursos. El portal comprobará el acceso al guardar.</p>
                  )}
                </div>
                {recipientFields}
                <div>
                  <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">{usePersonalResource ? 'Indicaciones para el alumno (opcional)' : 'Notas internas opcionales'}</label>
                  <textarea value={resourceForm.notes} maxLength={usePersonalResource ? 3000 : undefined} onChange={e => setResourceForm({ ...resourceForm, notes: e.target.value })} placeholder="Ej: Usar como tarea de esta semana..." className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-medium text-sm text-slate-800 min-h-[80px] resize-y focus:border-black" />
                </div>
                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <button type="button" onClick={resetResourceForm} disabled={isSavingResource} className="w-full sm:w-1/2 bg-zinc-100 text-zinc-600 font-black py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors disabled:opacity-50">
                    Cancelar
                  </button>
                  <button type="button" onClick={saveClassResource} disabled={isSavingResource} className="w-full sm:w-1/2 bg-black text-white font-black py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-800 transition-colors disabled:opacity-50">
                    {isSavingResource ? 'Guardando...' : (resourceForm.id ? 'Guardar cambios' : 'Añadir recurso')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );
  };


  const renderTaskModal = () => {
    if (!taskModal) return null;
    const isAdminRequest = taskForm.type === 'admin_request';

    return (
      <div className="fixed inset-0 bg-black/90 z-[100] flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto">
        <div className="bg-white rounded-3xl max-w-xl w-full p-8 shadow-2xl relative my-8 animate-in zoom-in-95 duration-200">
          <button onClick={closeTaskModal} disabled={isSavingTask} className="absolute top-4 right-4 text-zinc-400 hover:text-black bg-zinc-100 p-2 rounded-full disabled:opacity-50"><X className="w-5 h-5"/></button>
          <div className="flex items-center gap-3 text-black mb-6">
            {isAdminRequest ? <Send className="w-8 h-8 text-blue-600" /> : <CheckCircle className="w-8 h-8 text-emerald-600" />}
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight leading-none">{isAdminRequest ? 'Petición a coordinación' : 'Nueva tarea interna'}</h2>
              <p className="text-[10px] font-black text-zinc-400 uppercase tracking-widest mt-1">{isAdminRequest ? 'Esto quedará visible para administración' : 'Solo para tu organización personal'}</p>
            </div>
          </div>

          <div className="space-y-4">
            {isAdminRequest && (
              <div>
                <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Tipo de petición</label>
                <select value={taskForm.requestType} onChange={e => setTaskForm({ ...taskForm, requestType: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black">
                  {TEACHER_TASK_REQUEST_TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
                </select>
              </div>
            )}

            <div>
              <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Título</label>
              <input value={taskForm.title} onChange={e => setTaskForm({ ...taskForm, title: e.target.value })} placeholder={isAdminRequest ? 'Ej: Crear clase puntual de refuerzo' : 'Ej: Preparar ejercicio para el grupo de martes'} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black" />
            </div>

            <div>
              <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Detalles</label>
              <textarea value={taskForm.description} onChange={e => setTaskForm({ ...taskForm, description: e.target.value })} placeholder={isAdminRequest ? 'Explica qué necesitas que revise coordinación...' : 'Añade notas internas, materiales, pasos o recordatorios...'} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-medium text-sm text-slate-800 min-h-[120px] resize-y focus:border-black" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Prioridad</label>
                <select value={taskForm.priority} onChange={e => setTaskForm({ ...taskForm, priority: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black">
                  <option value="normal">Normal</option>
                  <option value="alta">Alta</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Fecha límite</label>
                <input type="date" value={taskForm.dueDate} onChange={e => setTaskForm({ ...taskForm, dueDate: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black" />
              </div>
            </div>

            <div>
              <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block mb-1">Clase relacionada</label>
              <select value={taskForm.relatedClassId} onChange={e => setTaskForm({ ...taskForm, relatedClassId: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-xl outline-none font-bold text-sm text-slate-800 focus:border-black">
                <option value="">Sin clase concreta</option>
                {recurringClasses
                  .filter(c => !isPunctualClass(c))
                  .sort((a, b) => String(a.dayOfWeek).localeCompare(String(b.dayOfWeek)) || String(a.time).localeCompare(String(b.time)))
                  .map(c => <option key={c.id} value={c.id}>{formatClassSummary(c)}</option>)}
              </select>
            </div>
          </div>

          <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button onClick={closeTaskModal} disabled={isSavingTask} className="w-full bg-zinc-100 text-zinc-600 font-black py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors disabled:opacity-50">Cancelar</button>
            <button onClick={saveTeacherTask} disabled={isSavingTask || !taskForm.title.trim()} className="w-full bg-black text-white font-black py-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-800 transition-colors disabled:opacity-40 flex items-center justify-center gap-2">
              {isSavingTask ? 'Guardando...' : <>{isAdminRequest ? <Send className="w-4 h-4" /> : <CheckCircle className="w-4 h-4" />} {isAdminRequest ? 'Enviar petición' : 'Crear tarea'}</>}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderTeacherTaskCard = (task = {}) => {
    const isAdminRequest = task.type === 'admin_request';
    const isAdminAssignment = isAdminAssignmentTask(task);
    const status = task.status || 'pendiente';
    const requestLabel = TEACHER_TASK_REQUEST_TYPES.find(t => t.value === task.requestType)?.label || 'Petición';
    const isOpen = isTeacherTaskOpen(task);
    const cardAccentClass = isAdminAssignment
      ? 'border-violet-200 bg-violet-50/20'
      : (task.priority === 'alta' && isOpen ? 'border-amber-300' : 'border-zinc-100');
    const iconBoxClass = isAdminAssignment
      ? 'bg-violet-50 text-violet-600'
      : (isAdminRequest ? 'bg-blue-50 text-blue-600' : 'bg-emerald-50 text-emerald-600');
    const mainIcon = isAdminAssignment
      ? <ClipboardList className="w-6 h-6" />
      : (isAdminRequest ? <Send className="w-6 h-6" /> : <CheckCircle className="w-6 h-6" />);

    return (
      <div key={task.id} className={`bg-white rounded-3xl border-2 p-6 shadow-sm ${cardAccentClass}`}>
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-4">
          <div className="flex items-start gap-4">
            <div className={`p-3 rounded-2xl shrink-0 ${iconBoxClass}`}>
              {mainIcon}
            </div>
            <div>
              <h3 className="font-black text-slate-800 uppercase tracking-tight text-lg leading-tight">{task.title}</h3>
              <div className="flex flex-wrap gap-2 mt-2">
                <span className={`inline-flex items-center px-2 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest ${getTeacherTaskStatusStyle(status)}`}>{getTeacherTaskStatusLabel(status)}</span>
                <span className={`inline-flex items-center px-2 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest ${task.priority === 'alta' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-zinc-50 text-zinc-500 border-zinc-200'}`}>Prioridad {task.priority || 'normal'}</span>
                {isAdminRequest && <span className="inline-flex items-center px-2 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest bg-blue-50 text-blue-700 border-blue-200">{requestLabel}</span>}
                {isAdminAssignment && <span className="inline-flex items-center px-2 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest bg-violet-50 text-violet-700 border-violet-200">Encargo de coordinación</span>}
              </div>
            </div>
          </div>
          {task.dueDate && (
            <div className="bg-zinc-50 border border-zinc-100 rounded-xl px-3 py-2 text-right shrink-0">
              <p className="text-[9px] font-black text-zinc-400 uppercase tracking-widest">Fecha límite</p>
              <p className="text-xs font-black text-slate-700">{formatDateSpanish(task.dueDate)}</p>
            </div>
          )}
        </div>

        {isAdminAssignment && (
          <div className="mb-4 p-4 bg-violet-50 border border-violet-100 rounded-xl">
            <p className="text-[10px] font-black uppercase tracking-widest text-violet-700 mb-1">Encargo recibido de coordinación</p>
            <p className="text-xs font-bold text-violet-950 leading-relaxed">Esta tarea te la ha asignado administración. Puedes ponerla en curso, marcarla como completada o rechazarla explicando el motivo.</p>
            {(task.createdBy || task.createdByName) && (
              <p className="text-[10px] font-black uppercase tracking-widest text-violet-500 mt-2">Asignado por: {task.createdByName || task.createdBy}</p>
            )}
          </div>
        )}

        {task.relatedClassLine && (
          <div className="mb-4 p-3 bg-zinc-50 border border-zinc-100 rounded-xl text-xs font-bold text-zinc-600 flex items-start gap-2">
            <Calendar className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
            <span>{task.relatedClassLine}</span>
          </div>
        )}

        {task.description && <p className="text-sm font-medium text-zinc-600 leading-relaxed whitespace-pre-wrap mb-4">{task.description}</p>}

        {task.adminResponse && !isAdminAssignment && (
          <div className="mb-4 p-4 bg-blue-50 border border-blue-100 rounded-xl">
            <p className="text-[10px] font-black uppercase tracking-widest text-blue-700 mb-1">Respuesta de coordinación</p>
            <p className="text-sm font-bold text-blue-950 whitespace-pre-wrap">{task.adminResponse}</p>
          </div>
        )}

        {isAdminAssignment && (task.teacherResponse || task.completionNote || task.rejectionReason) && (
          <div className={`mb-4 p-4 rounded-xl border ${status === 'rechazada' ? 'bg-red-50 border-red-100' : 'bg-emerald-50 border-emerald-100'}`}>
            <p className={`text-[10px] font-black uppercase tracking-widest mb-1 ${status === 'rechazada' ? 'text-red-700' : 'text-emerald-700'}`}>{status === 'rechazada' ? 'Motivo enviado a coordinación' : 'Respuesta enviada a coordinación'}</p>
            <p className={`text-sm font-bold whitespace-pre-wrap ${status === 'rechazada' ? 'text-red-950' : 'text-emerald-950'}`}>{task.rejectionReason || task.teacherResponse || task.completionNote}</p>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2 pt-4 border-t border-zinc-100">
          {task.type === 'self_task' && isOpen && (
            <button onClick={() => updateTeacherTaskStatus(task, 'completada')} className="w-full sm:w-auto bg-emerald-600 text-white font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-emerald-700 transition-colors flex items-center justify-center gap-2">
              <Check className="w-4 h-4" /> Completar
            </button>
          )}
          {task.type === 'self_task' && !isOpen && (
            <button onClick={() => updateTeacherTaskStatus(task, 'pendiente')} className="w-full sm:w-auto bg-zinc-100 text-zinc-600 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4" /> Reabrir
            </button>
          )}
          {task.type === 'admin_request' && isOpen && (
            <button onClick={() => updateTeacherTaskStatus(task, 'cancelada')} className="w-full sm:w-auto bg-zinc-100 text-zinc-600 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors flex items-center justify-center gap-2">
              <X className="w-4 h-4" /> Cancelar petición
            </button>
          )}
          {isAdminAssignment && isOpen && status !== 'en_curso' && (
            <button onClick={() => updateTeacherTaskStatus(task, 'en_curso')} className="w-full sm:w-auto bg-violet-600 text-white font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-violet-700 transition-colors flex items-center justify-center gap-2">
              <Play className="w-4 h-4" /> En curso
            </button>
          )}
          {isAdminAssignment && isOpen && (
            <button onClick={() => updateTeacherTaskStatus(task, 'completada')} className="w-full sm:w-auto bg-emerald-600 text-white font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-emerald-700 transition-colors flex items-center justify-center gap-2">
              <Check className="w-4 h-4" /> Completar encargo
            </button>
          )}
          {isAdminAssignment && isOpen && (
            <button onClick={() => updateTeacherTaskStatus(task, 'rechazada')} className="w-full sm:w-auto bg-red-50 text-red-700 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-red-100 transition-colors flex items-center justify-center gap-2">
              <X className="w-4 h-4" /> Rechazar
            </button>
          )}
          {isAdminAssignment && !isOpen && (
            <button onClick={() => updateTeacherTaskStatus(task, 'pendiente')} className="w-full sm:w-auto bg-zinc-100 text-zinc-600 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-zinc-200 transition-colors flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4" /> Reabrir
            </button>
          )}
          {!isAdminAssignment && (
            <button onClick={() => deleteTeacherTask(task)} className="w-full sm:w-auto bg-red-50 text-red-600 font-black py-3 px-4 rounded-xl uppercase text-[10px] tracking-widest hover:bg-red-100 transition-colors flex items-center justify-center gap-2">
              <Trash2 className="w-4 h-4" /> Eliminar
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderTasksTab = () => {
    const visibleList = tasksView === 'requests'
      ? pendingAdminRequests
      : tasksView === 'assignments'
        ? pendingAdminAssignments
        : tasksView === 'done'
          ? completedTeacherTasks
          : pendingSelfTasks;

    const emptyMessage = tasksView === 'assignments'
      ? 'No tienes encargos pendientes de coordinación.'
      : tasksView === 'requests'
        ? 'No tienes peticiones pendientes enviadas a coordinación.'
        : tasksView === 'done'
          ? 'No hay tareas finalizadas.'
          : 'Crea una tarea interna o envía una petición a coordinación.';

    return (
      <div className="space-y-6 animate-in fade-in">
        <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 p-6 md:p-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-5 mb-6">
            <div>
              <h2 className="text-2xl font-black text-slate-800 uppercase tracking-tight">Tareas</h2>
              <p className="text-sm font-medium text-zinc-500 mt-1">Organización interna, peticiones a coordinación y encargos recibidos.</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
              <button onClick={() => openTaskModal('self_task')} className="w-full sm:w-auto bg-black text-white font-black px-5 py-3 rounded-xl uppercase text-[10px] tracking-widest flex items-center justify-center gap-2 hover:bg-zinc-800 transition-colors">
                <PlusCircle className="w-4 h-4" /> Nueva tarea
              </button>
              <button onClick={() => openTaskModal('admin_request')} className="w-full sm:w-auto bg-blue-600 text-white font-black px-5 py-3 rounded-xl uppercase text-[10px] tracking-widest flex items-center justify-center gap-2 hover:bg-blue-700 transition-colors">
                <Send className="w-4 h-4" /> Pedir a coordinación
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 bg-zinc-50 border border-zinc-100 rounded-2xl p-2">
            {[
              { id: 'pending', label: `Mis tareas (${pendingSelfTasks.length})` },
              { id: 'requests', label: `Peticiones (${pendingAdminRequests.length})` },
              { id: 'assignments', label: `Encargos (${pendingAdminAssignments.length})` },
              { id: 'done', label: `Finalizadas (${completedTeacherTasks.length})` }
            ].map(view => (
              <button key={view.id} onClick={() => setTasksView(view.id)} className={`py-3 px-3 rounded-xl font-black uppercase text-[10px] tracking-widest transition-all ${tasksView === view.id ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-white'}`}>
                {view.label}
              </button>
            ))}
          </div>
        </div>

        {visibleList.length === 0 ? (
          <div className="text-center py-16 bg-white rounded-3xl border border-zinc-200 shadow-sm">
            <CheckCircle className="w-16 h-16 text-zinc-200 mx-auto mb-4" />
            <h3 className="text-lg font-bold uppercase tracking-widest text-zinc-400">No hay tareas en esta sección</h3>
            <p className="text-sm font-medium text-zinc-400 mt-2">{emptyMessage}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleList.map(renderTeacherTaskCard)}
          </div>
        )}
      </div>
    );
  };

  const renderStudentCardActions = (student, mobile) => {
    const button = mobile ? 'p-2 rounded-lg' : 'p-3 rounded-xl';
    const showFollowup = personalResourceClass || (learningFollowupEnabled && (
      isPilotClass || (learningSchoolFollowup && currentSession?.refPath && !isPunctualClass(currentSession))
    ));
    const formalSeat = showFollowup && isFixedClassStudent(student)
      && currentSession.formalTemplateStudents?.find(item => item.id === student.id);
    const canOpenFollowup = formalSeat && hasCurrentFollowupSeat(formalSeat, globalStudents.find(item => item.id === student.id) || {});
    return (
      <div className={mobile ? 'flex shrink-0 gap-1 sm:hidden' : 'hidden sm:flex shrink-0 items-center gap-1'}>
        {canOpenFollowup && <button type="button" title="Seguimiento individual" aria-label="Seguimiento individual"
          onClick={() => setFollowupStudent({ student, session: currentSession })}
          className={`${button} text-emerald-700 hover:bg-emerald-50 transition-colors`}>
          <BookOpen className="w-5 h-5" />
        </button>}
        <button type="button" onClick={() => setNotesModal(student)} title="Ficha interna del alumno" aria-label="Ficha interna del alumno"
          className={`${button} text-indigo-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors`}>
          <FileText className="w-5 h-5" />
        </button>
      </div>
    );
  };

  const renderAttendanceStudentCard = (student) => {
    const globalSt = globalStudents.find(g => g.id === student.id);
    const displayEmail = globalSt?.email || student.email;
    const hasOpenAdminIncident = globalSt?.globalStatus === 'impago';
    const pendingPlanningForStudent = getPlanningGestionesForStudent(student.id, currentSession);
    const hasPendingPlanning = pendingPlanningForStudent.length > 0;
    const isBlockedStudent = isAttendanceBlockedStudent(student, date);
    const hasAnnouncedAbsence = student.status === 'notified' || student.originalException === 'notified' || student.originalException === 'notified_no_ticket';
    const announcedEndDate = getStudentClassEndDate(student, globalSt || {});
    const hasAnnouncedEnd = Boolean(announcedEndDate && announcedEndDate >= date);

    return (
      <div key={`${student.id}-${student.isRecovery ? student.recoveryDate || 'recovery' : 'fixed'}-${student.temporaryRelocationId || 'base'}`} className={`flex flex-col sm:flex-row sm:items-center justify-between p-4 md:p-5 border-2 rounded-2xl gap-4 transition-colors ${isBlockedStudent ? 'bg-blue-50/50 border-blue-100' : hasOpenAdminIncident ? 'bg-red-50/40 border-red-100' : hasPendingPlanning ? 'bg-orange-50/40 border-orange-200' : hasAnnouncedAbsence ? 'bg-amber-50/40 border-amber-200' : 'bg-zinc-50 border-zinc-100 hover:border-zinc-300'}`}>
        <div className="flex items-center justify-between sm:justify-start gap-3 w-full sm:w-auto">
          <div className="flex flex-col">
            <span className={`font-bold text-lg ${isBlockedStudent ? 'text-zinc-400 line-through' : 'text-slate-800'}`}>
              {student.name}
            </span>
            <span className="text-[10px] text-zinc-400 font-bold uppercase tracking-widest">
              {displayEmail || 'Sin email'}
            </span>

            <div className="flex flex-wrap gap-1.5 mt-2">
              {student.isRecovery && !isBlockedStudent && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-700 text-[9px] font-black uppercase tracking-widest">
                  <CornerDownRight className="w-3 h-3" /> Recuperación
                </span>
              )}
              {student.isTemporaryRelocation && !isBlockedStudent && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 text-[9px] font-black uppercase tracking-widest">
                  <Clock className="w-3 h-3" /> Recolocado temporalmente aquí
                </span>
              )}
              {hasAnnouncedAbsence && !isBlockedStudent && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-[9px] font-black uppercase tracking-widest">
                  <AlertCircle className="w-3 h-3" /> Ausencia anunciada
                </span>
              )}
              {hasAnnouncedEnd && !isBlockedStudent && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-orange-200 bg-orange-50 text-orange-800 text-[9px] font-black uppercase tracking-widest">
                  <CalendarOff className="w-3 h-3" /> Final anunciado · {formatDateSpanish(announcedEndDate)}
                </span>
              )}
              {hasOpenAdminIncident && !isBlockedStudent && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[9px] font-black uppercase tracking-widest" title="Incidencia de pago abierta. Recordatorio privado y discreto.">
                  <AlertCircle className="w-3 h-3" /> Pago pendiente
                </span>
              )}
              {pendingPlanningForStudent.map(g => renderPlanningBadge(g, currentSession))}
            </div>

            {student.isTemporaryRelocation && student.sourceClassLine && (
              <p className="text-[10px] font-bold text-violet-700 mt-2 uppercase tracking-widest">
                Origen formal: {student.sourceClassLine}
              </p>
            )}
          </div>

          {renderStudentCardActions(student, true)}
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          {isBlockedStudent ? (
            <div className="w-full sm:w-auto px-4 py-3 rounded-xl text-xs font-black uppercase tracking-wider bg-blue-100 text-blue-700 border border-blue-200 text-center flex items-center justify-center gap-2">
              <Snowflake className="w-4 h-4"/> {student.isMaintenance ? 'Mantenimiento temporal' : 'En mantenimiento'}
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:flex w-full bg-white p-1.5 rounded-xl border border-zinc-200">
              <button onClick={() => handleStatusChange(student.id, 'present')} className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${student.status === 'present' ? 'bg-emerald-500 text-white shadow-md' : 'bg-white text-zinc-500 hover:bg-zinc-100'}`}>
                <Check className="w-4 h-4" /> <span className="hidden md:inline">Presente</span>
              </button>
              <button onClick={() => handleStatusChange(student.id, 'notified')} className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${student.status === 'notified' ? 'bg-amber-400 text-amber-900 shadow-md' : 'bg-white text-zinc-500 hover:bg-zinc-100'}`}>
                <AlertCircle className="w-4 h-4" /> <span className="hidden md:inline">Avisó</span>
              </button>
              <button onClick={() => handleStatusChange(student.id, 'absent')} className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${student.status === 'absent' ? 'bg-rose-500 text-white shadow-md' : 'bg-white text-zinc-500 hover:bg-zinc-100'}`}>
                <X className="w-4 h-4" /> <span className="hidden md:inline">Faltó</span>
              </button>
            </div>
          )}
        </div>

        {renderStudentCardActions(student, false)}
      </div>
    );
  };

  const renderNonComputableStudentCard = (student) => {
    const globalSt = globalStudents.find(g => g.id === student.id);
    const displayEmail = globalSt?.email || student.email;
    const hasOpenAdminIncident = globalSt?.globalStatus === 'impago';
    const pendingPlanningForStudent = getPlanningGestionesForStudent(student.id, currentSession);
    const destinationLine = student.targetClassLine || student.relocationTargetLine || '';
    const sourceLine = student.sourceClassLine || '';

    return (
      <div key={`no-computa-${student.id}-${student.temporaryRelocationId || student.nonComputableReason || 'base'}`} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 md:p-5 border-2 rounded-2xl gap-4 bg-zinc-50/80 border-zinc-200 opacity-90">
        <div className="flex items-center justify-between sm:justify-start gap-3 w-full sm:w-auto">
          <div className="flex flex-col">
            <span className="font-bold text-lg text-zinc-500">
              {student.name}
            </span>
            <span className="text-[10px] text-zinc-400 font-bold uppercase tracking-widest">
              {displayEmail || 'Sin email'}
            </span>

            <div className="flex flex-wrap gap-1.5 mt-2">
              {student.isTemporarilyRelocatedOut && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 text-[9px] font-black uppercase tracking-widest">
                  <Clock className="w-3 h-3" /> Fuera temporalmente
                </span>
              )}
              {student.isTemporaryRelocation && !student.isTemporarilyRelocatedOut && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 text-[9px] font-black uppercase tracking-widest">
                  <Clock className="w-3 h-3" /> Recolocado temporalmente aquí
                </span>
              )}
              {student.isMaintenance && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-[9px] font-black uppercase tracking-widest">
                  <Snowflake className="w-3 h-3" /> {student.maintenanceLabel || 'Mantenimiento temporal'}
                </span>
              )}
              {student.isFutureStartHidden && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-sky-200 bg-sky-50 text-sky-700 text-[9px] font-black uppercase tracking-widest">
                  <Calendar className="w-3 h-3" /> {student.nonComputableLabel || 'Inicio futuro'}
                </span>
              )}
              {student.isEndedHidden && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-200 bg-white text-zinc-600 text-[9px] font-black uppercase tracking-widest">
                  <CalendarOff className="w-3 h-3" /> {student.nonComputableLabel || 'Fin programado'}
                </span>
              )}
              {student.nonComputableReason === 'recovery_other_day' && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-700 text-[9px] font-black uppercase tracking-widest">
                  <CornerDownRight className="w-3 h-3" /> {student.nonComputableLabel || 'Recuperación otro día'}
                </span>
              )}
              {hasOpenAdminIncident && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[9px] font-black uppercase tracking-widest" title="Incidencia de pago abierta. Recordatorio privado y discreto.">
                  <AlertCircle className="w-3 h-3" /> Pago pendiente
                </span>
              )}
              {pendingPlanningForStudent.map(g => renderPlanningBadge(g, currentSession))}
            </div>

            {student.isTemporarilyRelocatedOut && destinationLine && (
              <p className="text-[10px] font-bold text-violet-700 mt-2 uppercase tracking-widest">
                Destino temporal: {destinationLine}
              </p>
            )}
            {student.isTemporaryRelocation && !student.isTemporarilyRelocatedOut && sourceLine && (
              <p className="text-[10px] font-bold text-violet-700 mt-2 uppercase tracking-widest">
                Origen formal: {sourceLine}
              </p>
            )}
          </div>

          {renderStudentCardActions(student, true)}
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="w-full sm:w-auto px-4 py-3 rounded-xl text-xs font-black uppercase tracking-wider bg-zinc-100 text-zinc-500 border border-zinc-200 text-center flex items-center justify-center gap-2">
            <Ghost className="w-4 h-4"/> No computa hoy
          </div>
        </div>

        {renderStudentCardActions(student, false)}
      </div>
    );
  };

  const renderRulesModal = () => {
    if (!showRulesModal) return null;
    return (
      <div className="fixed inset-0 bg-black/90 z-[100] flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200">
        <div className="bg-white rounded-3xl max-w-2xl w-full p-8 shadow-2xl relative flex flex-col max-h-[85vh] animate-in zoom-in-95 duration-200">
          <button onClick={() => setShowRulesModal(false)} className="absolute top-4 right-4 text-zinc-400 hover:text-black bg-zinc-100 p-2 rounded-full z-10"><X className="w-5 h-5"/></button>
          <div className="flex items-center gap-3 text-indigo-600 mb-6 shrink-0">
            <FileText className="w-8 h-8" />
            <h2 className="text-xl font-black uppercase tracking-tight leading-none">Normativa Interna</h2>
          </div>
          <div className="overflow-y-auto pr-2 text-sm text-slate-600 font-medium leading-relaxed flex-1 space-y-4 whitespace-pre-wrap">
            {settings.teacherRules || 'La normativa interna aún no está disponible.'}
          </div>
          <button onClick={() => setShowRulesModal(false)} className="w-full mt-6 bg-indigo-600 text-white font-black py-4 rounded-xl uppercase text-xs tracking-widest shrink-0 shadow-lg hover:bg-indigo-700 transition-colors">Cerrar</button>
        </div>
      </div>
    );
  };

  if (loadingData) {
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center font-sans">
        <div className="flex flex-col items-center gap-4 p-8 bg-white rounded-3xl shadow-lg border border-zinc-100">
          <RefreshCw className="w-10 h-10 text-black animate-spin" />
          <h2 className="text-xl font-black text-slate-800 uppercase tracking-wide">Cargando datos</h2>
          <p className="text-zinc-400 font-medium">Sincronizando con la nube...</p>
        </div>
      </div>
    );
  }

  const isCapacityMissing = !currentSession?.capacity;
  const maxCap = parseInt(currentSession?.capacity, 10) || 0;
  const currentCount = getCapacityCountForSession(currentSession);
  const isCapacityReached = !isCapacityMissing && currentCount >= maxCap;
  const isOverCapacity = !isCapacityMissing && currentCount > maxCap;
  const isDisabledAdd = isCapacityMissing || isCapacityReached;

  const todayISO = new Date().toISOString().split('T')[0];
  const isFutureDate = date > todayISO;
  
  const isGlobalFestivo = settings.festivos?.includes(date);
  const isVacacion = settings.vacaciones?.includes(date);
  const isSpecialDay = isGlobalFestivo || isVacacion;

  const upcomingSubs = substitutions
    .filter(s => s.date >= todayISO && getSubstitutionStatus(s) === 'open')
    .sort((a,b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

  return (
    <div className="min-h-screen bg-zinc-50 font-sans text-slate-800 pb-24 md:pb-0">
      {renderTaskModal()}

      {deadHourModal && (
        <DeadHourModalComponent
          tasks={deadHourModal.tasks}
          onCancel={() => setDeadHourModal(null)}
          onRenounce={() => executeSaveRecord(null, true, { nonComputableReason: 'teacher_renounced_dead_hour' })}
          onConfirm={(task, note) => executeSaveRecord(`${task}: ${note}`, false)}
        />
      )}
      
      {notesModal && (
        <NotesModalComponent 
          notesModal={notesModal}
          globalStudents={globalStudents}
          db={db}
          appId={appId}
          onClose={() => setNotesModal(null)}
          showNotification={showNotification}
        />
      )}
      {followupStudent && (
        <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label={`Seguimiento individual de ${followupStudent.student.name}`}
            onKeyDown={event => { if (event.key === 'Escape') setFollowupStudent(null); }}
            className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl relative max-h-[90dvh] overflow-y-auto">
            <button type="button" autoFocus aria-label="Cerrar seguimiento" onClick={() => setFollowupStudent(null)}
              className="absolute top-4 right-4 text-zinc-500 hover:text-black bg-zinc-100 p-2 rounded-full">
              <X className="w-5 h-5" />
            </button>
            <p className="text-sm font-bold text-slate-800 mb-4 pr-10 uppercase tracking-widest">{followupStudent.student.name} · {followupStudent.session.subject}</p>
            <StudentLearningFollowup user={user} studentId={followupStudent.student.id}
              classPath={followupStudent.session.refPath} subject={followupStudent.session.subject}
              readOnly={Boolean(learningMigrationClassPath)}
              allowArchive={canWriteFollowup(followupStudent.session)}
              allowAdd={learningSchoolFollowup && canWriteFollowup(followupStudent.session)}
              onTasksChange={() => setGroupTasksVersion(current => current + 1)}
              resources={(followupStudent.session.resources || []).filter(resource => (resource.protectedFileId || isGoogleDriveLink(resource.url))
                && resource.targetScope !== 'teachers' && resource.visibleToStudents !== false
                && (resource.targetScope !== 'students' || resource.targetStudentIds?.includes(followupStudent.student.id)))} />
          </div>
        </div>
      )}

      {renderRulesModal()}

      <header className="bg-black text-white p-5 sticky top-0 z-50 shadow-md border-b border-zinc-800">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-white p-1.5 rounded-lg">
              <Music className="w-5 h-5 text-black" />
            </div>
            <h1 className="text-xl font-black hidden sm:block uppercase tracking-tighter">Escuela Los Mitos</h1>
          </div>
          <div className="flex items-center gap-4">
            {isAdmin && (
              <button onClick={switchToAdmin} className="hidden sm:flex items-center gap-2 bg-red-600 hover:bg-red-700 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-colors">
                <ShieldAlert className="w-4 h-4"/> Modo Admin
              </button>
            )}
            <span className="text-zinc-300 text-sm flex items-center gap-2 bg-zinc-800 px-4 py-2 rounded-xl font-medium">
              <User className="w-4 h-4" />
              <span className="max-w-[100px] sm:max-w-xs truncate">{user.email}</span>
            </span>
            <button onClick={logout} className="text-zinc-400 hover:text-white transition-colors" title="Cerrar Sesión">
              <LogOut className="w-6 h-6" />
            </button>
          </div>
        </div>
      </header>

      {notification && (
        <div className="fixed top-24 left-1/2 transform -translate-x-1/2 z-[60] animate-in slide-in-from-top-4 duration-300">
          <div className={`px-6 py-3 rounded-full shadow-2xl text-white font-bold text-sm uppercase tracking-widest flex items-center gap-3 ${notification.type === 'error' ? 'bg-red-600' : 'bg-black'}`}>
            {notification.type === 'error' ? <X className="w-5 h-5" /> : <Check className="w-5 h-5" />}
            {notification.text}
          </div>
        </div>
      )}

      <main className="max-w-5xl mx-auto p-4 md:p-8 mt-2">
        <div className="flex gap-2 mb-8 bg-white p-2 rounded-2xl shadow-sm border border-zinc-200 overflow-x-auto no-scrollbar">
          {[
            { id: 'attendance', label: 'Listas', icon: ClipboardList },
            { id: 'availability', label: 'Horario', icon: Clock },
            { id: 'notifications', label: 'Avisos', icon: Bell }, 
            { id: 'tasks', label: 'Tareas', icon: CheckCircle },
            { id: 'daily', label: 'Diario', icon: MessageSquare },
            { id: 'history', label: 'Historial', icon: History },
            { id: 'reports', label: 'Reportes', icon: BarChart3 }
          ].map(tab => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)} className={`relative flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl font-bold uppercase text-xs tracking-wider transition-all whitespace-nowrap ${activeTab === tab.id ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
              <tab.icon className="w-4 h-4"/> {tab.label}
              {tab.id === 'notifications' && (notifications.length > 0 || pendingInternalTeacherNotifications.length > 0 || hasUnreadTeacherTablon) && (
                <span className="bg-red-500 w-2 h-2 rounded-full absolute top-2 right-2 animate-pulse"></span>
              )}
              {tab.id === 'tasks' && openTeacherTasksCount > 0 && (
                <span className="bg-amber-400 w-2 h-2 rounded-full absolute top-2 right-2 animate-pulse"></span>
              )}
            </button>
          ))}
          {isAdmin && (
            <button onClick={switchToAdmin} className={`sm:hidden flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl font-bold uppercase text-xs tracking-wider transition-all whitespace-nowrap bg-red-600 text-white shadow-md`}>
              <ShieldAlert className="w-4 h-4"/> Admin
            </button>
          )}
        </div>

        {/* --- PESTAÑA 1: LISTAS --- */}
        {activeTab === 'attendance' && (
          <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 overflow-hidden">
            {!currentSession && (
              <>
                {upcomingSubs.length > 0 && (
                  <div className="m-6 md:m-8 p-6 md:p-8 bg-zinc-900 rounded-3xl shadow-xl relative overflow-hidden">
                    <div className="relative z-10">
                      <h4 className="font-black text-white uppercase tracking-widest text-sm mb-6 flex items-center gap-2">
                        <AlertCircle className="w-5 h-5 text-amber-400"/> Tablón de Sustituciones
                      </h4>
                      <div className="space-y-3">
                        {upcomingSubs.map(sub => {
                          const subStats = getSubstitutionStudentStats(sub);
                          const ownSubstitution = isOwnSubstitution(sub);
                          const canAssumeSubstitution = !ownSubstitution && subStats.active > 0;

                          return (
                          <div key={sub.id} className="flex flex-col sm:flex-row justify-between items-start sm:items-center p-4 bg-zinc-800/80 backdrop-blur rounded-2xl border border-zinc-700 hover:border-amber-400 transition-colors">
                            <div>
                              <p className="font-black uppercase text-sm text-white">{sub.subject} <span className="text-zinc-400 font-bold ml-2">{formatDateSpanish(sub.date)} a las {sub.time}</span></p>
                              <p className="text-xs font-bold text-zinc-400 mt-1 uppercase tracking-widest">
                                Falta: {sub.originalTeacherName} • {subStats.active} activos{subStats.total !== subStats.active ? ` / ${subStats.total} en lista` : ''}{subStats.maintenance > 0 ? ` • ${subStats.maintenance} mantenimiento` : ''}
                              </p>
                              {ownSubstitution && (
                                <p className="text-[10px] font-black uppercase tracking-widest text-amber-300 mt-2">Cancelada por ti</p>
                              )}
                            </div>
                            {canAssumeSubstitution ? (
                              <button 
                                onClick={() => assumeSubstitution(sub)} 
                                className="mt-3 sm:mt-0 w-full sm:w-auto bg-amber-400 text-amber-950 font-black py-3 px-6 rounded-xl text-[10px] uppercase tracking-widest hover:bg-amber-300 transition-all shadow-md active:scale-95"
                              >
                                Asumir Clase
                              </button>
                            ) : (
                              <span className="mt-3 sm:mt-0 w-full sm:w-auto text-center bg-zinc-700 text-zinc-300 font-black py-3 px-6 rounded-xl text-[10px] uppercase tracking-widest border border-zinc-600">
                                {ownSubstitution ? 'No asumible por ti' : 'Sin alumnos activos'}
                              </span>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    </div>
                    <Music className="absolute -bottom-10 -right-10 w-48 h-48 text-zinc-800/50 rotate-12 pointer-events-none" />
                  </div>
                )}

                <div className="p-6 md:p-8 border-b border-zinc-100 bg-zinc-50 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                  <div className="space-y-1 w-full sm:w-auto">
                    <label className="text-xs font-black text-zinc-400 flex items-center gap-1 uppercase tracking-widest">
                      <Calendar className="w-3 h-3" /> Agenda del día
                    </label>
                    <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full sm:w-auto p-3 bg-white border-2 border-zinc-200 rounded-xl focus:border-black outline-none font-bold text-slate-700 transition-colors" />
                  </div>
                </div>
              </>
            )}

            {!currentSession ? (
              <div className="p-6 md:p-8">
                <h3 className="text-lg font-black text-slate-800 mb-6 flex items-center gap-2 uppercase tracking-wide">
                  {getDayName(getDayOfWeek(date))}, {formatDateSpanish(date)}
                </h3>

                {isSpecialDay && (
                  <div className={`p-6 rounded-2xl mb-8 flex items-center gap-4 ${isGlobalFestivo ? 'bg-amber-100 text-amber-900 border-2 border-amber-200' : 'bg-emerald-100 text-emerald-900 border-2 border-emerald-200'}`}>
                    {isGlobalFestivo ? <PartyPopper className="w-10 h-10 shrink-0"/> : <Palmtree className="w-10 h-10 shrink-0"/>}
                    <div>
                      <h4 className="font-black uppercase tracking-widest text-lg">{isGlobalFestivo ? 'Día Festivo (Global)' : 'Día de Vacaciones'}</h4>
                      <p className="text-sm font-medium mt-1">El centro está cerrado hoy. No es necesario pasar lista ni enviar el reporte diario.</p>
                    </div>
                  </div>
                )}

                <GymusikTeacher db={db} appId={appId} user={user} date={date} onSessionsCountChange={setGymusikSessionsOnDate} showNotification={showNotification}/>

                {dashboardItems.length === 0 && gymusikSessionsOnDate === 0 ? (
                  <div className="text-center py-16 bg-zinc-50 rounded-2xl border-2 border-dashed border-zinc-200">
                    <p className="text-zinc-400 font-bold uppercase tracking-widest">No hay clases programadas.</p>
                    <p className="text-xs font-medium text-zinc-400 mt-2">Si deberías tener clase, contacta con coordinación.</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {dashboardItems.map((item, idx) => {
                      const studentsForDate = getEffectiveStudentsForClass(item.data, date);
                      const visibleCount = studentsForDate.filter(s => {
                        const studentInfo = globalStudents.find(g => g.id === s.id);
                        return !isAttendanceBlockedStudent(s, date) && isStudentClassActiveForDate(s, studentInfo, date) && (!s.isRecovery || s.recoveryDate === date);
                      }).length;
                      const activeCount = getEffectiveActiveStudentsForClass(item.data, date).length;
                      const planningGestionesForClass = getPlanningGestionesForClass(item.data);
                      const isHibernated = item.type === 'pending' && activeCount === 0;

                      const isLocalHoliday = isClassOnLocalHoliday(item.data, date);
                      const isThisClassBlocked = isSpecialDay || isLocalHoliday;

                      return (
                      <div key={idx} className={`group flex flex-col sm:flex-row justify-between items-start sm:items-center p-5 rounded-2xl border-2 transition-all ${item.type === 'completed' || isThisClassBlocked || isHibernated ? 'bg-zinc-50 border-zinc-100 opacity-70' : 'bg-white border-zinc-100 hover:border-black shadow-sm hover:shadow-md'}`}>
                        <div className="flex items-center gap-4">
                          <div className={`w-12 h-12 rounded-xl flex flex-col items-center justify-center font-black ${item.type === 'completed' || isThisClassBlocked || isHibernated ? 'bg-zinc-200 text-zinc-500' : 'bg-black text-white'}`}>
                           <span className="text-sm leading-none">{(item.data.time || '00:00').split(':')[0]}</span>
                            <span className="text-[10px] opacity-70">{(item.data.time || '00:00').split(':')[1]}</span>
                          </div>
                          <div>
                            <p className={`font-black uppercase tracking-wide text-sm ${item.type === 'completed' || isThisClassBlocked || isHibernated ? 'text-zinc-500' : 'text-slate-800'}`}>
                              {item.data.subject}
                            </p>
                            <p className="text-xs font-bold text-zinc-400 flex items-center gap-1 mt-1 uppercase">
                              <MapPin className="w-3 h-3" /> {getClassCenterName(item.data)} ({getClassRoomName(item.data)})
                              <span className="mx-1">•</span> 
                              <User className="w-3 h-3" /> Prof: {item.data.teacher} 
                              {!isHibernated && (
                                <>
                                  <span className="mx-1">•</span> 
                                  {visibleCount} {item.data.capacity ? `/ ${item.data.capacity}` : ''} alumnos
                                </>
                              )}
                            </p>
                            {item.data.temporaryClassChange && (
                              <div className="mt-2 inline-flex flex-col gap-0.5 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2">
                                <span className="text-[9px] font-black uppercase tracking-widest text-violet-800">Cambio temporal · hasta {formatDateSpanish(normalizeTemporaryClassChangeDate(item.data.temporaryClassChange.until))}</span>
                                <span className="text-[9px] font-bold text-violet-600">Después vuelve a {getDayName(item.data.officialSchedule?.dayOfWeek)} {item.data.officialSchedule?.time}h · {getClassCenterName(item.data.officialSchedule || item.data)} · {getClassRoomName(item.data.officialSchedule || item.data)}</span>
                              </div>
                            )}
                            {planningGestionesForClass.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {planningGestionesForClass.slice(0, 3).map(g => renderPlanningBadge(g, item.data))}
                                {planningGestionesForClass.length > 3 && (
                                  <span className="inline-flex items-center px-2 py-1 rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-500 text-[9px] font-black uppercase tracking-widest">
                                    +{planningGestionesForClass.length - 3} más
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="w-full sm:w-auto text-right mt-4 sm:mt-0 flex items-center justify-end gap-2">
                          
                          {isThisClassBlocked ? (
                            <span className="bg-zinc-200 text-zinc-500 px-4 py-2 rounded-lg font-black text-[10px] uppercase border border-zinc-300">
                              {isLocalHoliday ? 'Festivo Local' : 'No Laborable'}
                            </span>
                          ) : isHibernated ? (
                            <div className="w-full sm:w-auto bg-zinc-100 text-zinc-400 py-2.5 px-5 rounded-xl font-black text-[10px] uppercase tracking-widest border-2 border-dashed border-zinc-200 flex items-center justify-center gap-2 cursor-not-allowed">
                               <Ghost className="w-4 h-4"/> Clase Hibernada
                            </div>
                          ) : item.type === 'completed' ? (
                            <span className="inline-flex w-full justify-center sm:w-auto items-center gap-1 bg-emerald-100 text-emerald-700 text-xs px-4 py-2 rounded-lg font-black border border-emerald-200 uppercase tracking-widest">
                              <Check className="w-4 h-4" /> Completado
                            </span>
                          ) : isExpiredDate ? (
                            <div className="w-full sm:w-auto bg-rose-50 text-rose-500 py-2.5 px-5 rounded-xl font-black text-[10px] uppercase tracking-widest border border-rose-100 flex items-center justify-center gap-2 cursor-not-allowed">
                              <AlertCircle className="w-4 h-4"/> Plazo Expirado
                            </div>
                          ) : (
                            <>
                              <button onClick={() => startSession(item.data)} className="w-full sm:w-auto bg-zinc-100 hover:bg-black hover:text-white text-black font-bold py-2.5 px-5 rounded-xl inline-flex items-center justify-center gap-2 transition-all text-xs uppercase tracking-widest">
                                <Play className="w-4 h-4" /> Pasar Lista
                              </button>

                              {!isFutureDate && (
                                <button
                                  onClick={() => markLastMinuteClassNotTaught(item.data)}
                                  className="p-2.5 text-rose-500 hover:text-white hover:bg-rose-600 rounded-xl transition-colors shrink-0 border border-rose-100 bg-rose-50"
                                  title="Marcar como no impartida por una incidencia de última hora"
                                  aria-label="Marcar clase como no impartida"
                                >
                                  <AlertCircle className="w-5 h-5" />
                                </button>
                              )}
                              
                              <button onClick={() => cancelClassForToday(item.data)} className="p-2.5 text-zinc-400 hover:text-amber-600 hover:bg-amber-50 rounded-xl transition-colors shrink-0" title="Cancelar solo por hoy (Sustitución)">
                                <CalendarOff className="w-5 h-5" />
                              </button>
                            </>
                          )}

                        </div>
                      </div>
                    )})}
                  </div>
                )}

                <div className="text-center mt-8 pt-6 border-t border-zinc-100">
                  <button onClick={() => setShowRulesModal(true)} className="text-[10px] font-bold text-indigo-400 hover:text-indigo-600 uppercase tracking-widest flex items-center justify-center gap-1.5 mx-auto transition-colors">
                     <FileText className="w-3.5 h-3.5"/> Consultar Normativa de la Escuela
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* CABECERA DENTRO DE LA CLASE */}
                <div className="p-6 md:p-8 border-b border-zinc-100 bg-white relative">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8 gap-4">
                    <div className="flex flex-col">
                      <h2 className="text-2xl font-black text-slate-800 uppercase tracking-tight">Pasando lista</h2>
                      <span className="text-sm font-bold text-zinc-400 flex items-center gap-1 mt-1 uppercase tracking-widest">
                        <Calendar className="w-4 h-4" /> {getDayName(getDayOfWeek(date))}, {formatDateSpanish(date)}
                      </span>
                    </div>
                    <button onClick={() => setCurrentSession(null)} className="text-zinc-500 hover:text-black hover:bg-zinc-100 text-xs font-black uppercase tracking-widest px-5 py-2.5 rounded-xl border-2 border-zinc-200 transition-colors w-full sm:w-auto text-center">
                      Cerrar Vista
                    </button>
                  </div>

                  {!currentSession.isRecurring && (
                    <div className="mb-6 p-4 bg-zinc-100 border-2 border-zinc-300 rounded-xl flex items-center gap-3">
                      <AlertCircle className="text-black w-6 h-6 shrink-0"/>
                      <p className="text-xs font-bold text-slate-800">Esta es una <b>clase puntual</b>. Solo existe en tu agenda para la fecha de hoy. Si le das a "Cancelar solo por hoy", se devolverá al tablón de sustituciones.</p>
                    </div>
                  )}

                  {isFutureDate && (
                    <div className="mb-6 p-4 bg-purple-50 border-2 border-purple-200 rounded-xl flex items-center gap-3">
                      <Calendar className="text-purple-600 w-6 h-6 shrink-0"/>
                      <p className="text-xs font-bold text-purple-900">Estás viendo una fecha futura. El botón de pasar lista está bloqueado, pero puedes marcar alumnos que ya te han avisado y darle a <b>"Guardar Previsión"</b>.</p>
                    </div>
                  )}

                  {getPlanningGestionesForClass(currentSession).length > 0 && (
                    <div className="mb-6 p-4 bg-orange-50 border-2 border-orange-200 rounded-xl">
                      <div className="flex items-center gap-2 text-orange-900 mb-3">
                        <Bell className="w-5 h-5" />
                        <p className="text-xs font-black uppercase tracking-widest">Cambios previstos para el mes que viene</p>
                      </div>
                      <div className="space-y-2">
                        {getPlanningGestionesForClass(currentSession).map(g => (
                          <div key={g.id} className="bg-white/80 border border-orange-100 rounded-xl p-3">
                            <div className="flex flex-wrap gap-2 items-center mb-1">{renderPlanningBadge(g, currentSession)}</div>
                            <p className="text-xs font-bold text-orange-900">{g.studentName || 'Alumno'} · {getPlanningGestionClassContext(g, currentSession)}</p>
                            {g.details && <p className="text-[11px] font-medium text-orange-800/80 mt-1 italic">"{g.details}"</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* AVISO DE AUTO-CANCELACIÓN (+2 HORAS) */}
                  {currentSession.isAutoCancelled && (
                    <div className="mb-6 p-4 bg-red-50 border-2 border-red-200 rounded-xl flex items-center gap-3">
                      <AlertCircle className="text-red-600 w-6 h-6 shrink-0"/>
                      <p className="text-xs font-bold text-red-900">🚨 CLASE CANCELADA. Todos los alumnos avisaron con más de 2h de antelación. Esta hora no se cobra ni requiere tareas. Dale a "Guardar Asistencia" para archivarla.</p>
                    </div>
                  )}
                  
                  {currentSession.hasTemporaryRelocations && (
                    <div className="mb-6 p-4 bg-violet-50 border-2 border-violet-200 rounded-xl flex items-center gap-3">
                      <Clock className="text-violet-600 w-6 h-6 shrink-0"/>
                      <p className="text-xs font-bold text-violet-900">Hay recolocaciones temporales activas en esta clase. La lista de hoy puede no coincidir con las plazas formales del grupo.</p>
                    </div>
                  )}
                  
                  {currentSession.hasMaintenancePeriods && (
                    <div className="mb-6 p-4 bg-blue-50 border-2 border-blue-200 rounded-xl flex items-center gap-3">
                      <Snowflake className="text-blue-600 w-6 h-6 shrink-0"/>
                      <p className="text-xs font-bold text-blue-900">Hay alumnos con mantenimiento temporal activo. Conservan la plaza, pero no computan para asistencia ni hora muerta durante su periodo.</p>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-6">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><Clock className="w-3 h-3" /> Horario</label>
                      <input 
                        type="time" 
                        value={currentSession.time} 
                        disabled
                        className="w-full p-4 rounded-xl font-bold bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed" 
                      />
                    </div>

                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><MapPin className="w-3 h-3" /> Sede</label>
                      <input 
                        type="text" 
                        value={getClassCenterName(currentSession)} 
                        disabled
                        className="w-full p-4 rounded-xl font-bold bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed" 
                      />
                    </div>

                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><LayoutGrid className="w-3 h-3" /> Sala</label>
                      <input 
                        type="text" 
                        value={getClassRoomName(currentSession)} 
                        disabled
                        className="w-full p-4 rounded-xl font-bold bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed" 
                      />
                    </div>

                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><Music className="w-3 h-3" /> Instrumento</label>
                      <input 
                        type="text" 
                        value={currentSession.subject} 
                        disabled
                        className="w-full p-4 rounded-xl font-bold bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed" 
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><User className="w-3 h-3" /> Aforo Máximo</label>
                      <input 
                        type="text" 
                        value={currentSession.capacity} 
                        disabled
                        className="w-full p-4 rounded-xl font-bold bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed" 
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><Timer className="w-3 h-3" /> Duración (min)</label>
                      <input 
                        type="text" 
                        value={currentSession.duration} 
                        disabled
                        className="w-full p-4 rounded-xl font-bold bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed" 
                      />
                    </div>
                  </div>

                  <div className="space-y-2 mt-2">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                      <label className="text-[10px] font-black text-zinc-400 uppercase tracking-widest flex items-center gap-1"><BookOpen className="w-3 h-3" /> Cuaderno de Bitácora (Pasa a la sig. semana)</label>
                      <span className={`text-[10px] font-black uppercase tracking-widest ${daysSince(currentSession.notesUpdatedAt) > 30 ? 'text-amber-600' : 'text-zinc-400'}`}>
                        {currentSession.notesUpdatedAt
                          ? `Última actualización: ${formatDateTimeSpanish(currentSession.notesUpdatedAt)}`
                          : 'Sin fecha de actualización registrada'}
                      </span>
                    </div>
                    {daysSince(currentSession.notesUpdatedAt) > 30 && (
                      <p className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                        ⚠️ Este cuaderno lleva más de 30 días sin actualizarse. Revísalo si la clase ha avanzado o se han mandado nuevos deberes.
                      </p>
                    )}
                    <textarea 
                      placeholder="Ejercicios, tareas, estado de los alumnos..." 
                      value={currentSession.notes} 
                      onChange={(e) => handleSessionFieldChange('notes', e.target.value)} 
                      className="w-full p-4 bg-amber-50/40 border-2 border-amber-100 rounded-xl focus:border-amber-400 outline-none text-slate-800 font-medium text-sm min-h-[100px] resize-y transition-colors" 
                    />
                  </div>

                  {renderClassResourcesSection()}
                </div>

                {/* ZONA DE ALUMNOS */}
                <div className="p-6 md:p-8">
                  <div className="space-y-6">
                    <div>
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
                        <div>
                          <h3 className="text-sm uppercase tracking-widest font-black text-slate-800 flex items-center gap-2">
                            <ClipboardList className="w-5 h-5 text-black" /> Alumnos para pasar lista
                          </h3>
                          <p className="text-[11px] font-bold text-zinc-400 uppercase tracking-widest mt-1">
                            {currentSession.students.length} alumnos computables hoy
                          </p>
                        </div>
                      </div>

                      {currentSession.students.length === 0 ? (
                        <div className="text-center py-10 bg-zinc-50 rounded-2xl border-2 border-dashed border-zinc-200">
                          <p className="text-zinc-400 font-bold uppercase tracking-widest">No hay alumnos para pasar lista hoy.</p>
                          <p className="text-xs font-medium text-zinc-400 mt-2">Revisa el bloque “No computan hoy” para ver si hay mantenimientos, inicios futuros o recolocaciones fuera.</p>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {currentSession.students.map(renderAttendanceStudentCard)}
                        </div>
                      )}
                    </div>

                    {(currentSession.nonComputableStudents || []).length > 0 && (
                      <div className="pt-6 border-t border-zinc-100">
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
                          <div>
                            <h3 className="text-sm uppercase tracking-widest font-black text-zinc-500 flex items-center gap-2">
                              <Ghost className="w-5 h-5 text-zinc-400" /> No computan hoy
                            </h3>
                            <p className="text-[11px] font-bold text-zinc-400 uppercase tracking-widest mt-1">
                              {(currentSession.nonComputableStudents || []).length} alumnos informativos, sin botones de asistencia
                            </p>
                          </div>
                        </div>
                        <div className="space-y-4">
                          {(currentSession.nonComputableStudents || []).map(renderNonComputableStudentCard)}
                        </div>
                      </div>
                    )}
                  </div>

                  {isOverCapacity && (
                    <div className="mt-8 p-5 bg-red-50 border-2 border-red-200 rounded-2xl flex items-start gap-4">
                      <AlertCircle className="w-8 h-8 text-red-500 shrink-0" />
                      <div>
                        <h4 className="font-black text-red-800 uppercase tracking-widest text-sm">Aforo superado</h4>
                        <p className="text-red-700 text-sm mt-1 font-medium leading-relaxed">El límite es de {currentSession.capacity} pero hay {currentCount} alumnos. Elimina alumnos o habla con coordinación para poder guardar.</p>
                      </div>
                    </div>
                  )}

                  <div className="mt-10 flex flex-col sm:flex-row gap-4 pt-8 border-t border-zinc-100">
                    {isFutureDate && (
                      <button onClick={saveClassOnly} disabled={isOverCapacity} className={`w-full sm:w-1/2 font-black uppercase tracking-widest text-xs py-4 px-6 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-sm ${isOverCapacity ? 'bg-zinc-100 text-zinc-400 border-2 border-zinc-200 cursor-not-allowed' : 'bg-white border-2 border-zinc-200 hover:bg-zinc-50 text-black active:scale-95'}`}>
                        <Calendar className="w-5 h-5" /> 
                        Guardar Previsión
                      </button>
                    )}
                    <button onClick={checkDeadHourAndSave} disabled={isOverCapacity || isFutureDate || isSavingAttendance} className={`${!isFutureDate ? 'w-full' : 'w-full sm:w-1/2'} font-black uppercase tracking-widest text-xs py-4 px-6 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-lg ${(isOverCapacity || isFutureDate || isSavingAttendance) ? 'bg-zinc-300 text-zinc-500 cursor-not-allowed' : 'bg-black hover:bg-zinc-800 text-white active:scale-95'}`}>
                      {isSavingAttendance ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />} {isSavingAttendance ? 'Guardando asistencia...' : 'Guardar Asistencia'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* --- PESTAÑA 2: HORARIO Y DISPONIBILIDAD --- */}
        {activeTab === 'availability' && (
          <div className="space-y-6 animate-in fade-in">
            <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div>
                <h2 className="text-2xl font-black text-slate-800 uppercase tracking-tight">Horario</h2>
                <p className="text-zinc-500 font-medium text-sm">Consulta tus clases semanales o modifica las franjas que ofreces a la escuela.</p>
              </div>
            </header>

            <div className="bg-white rounded-2xl shadow-sm border border-zinc-200 p-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button onClick={() => setScheduleView('schedule')} className={`py-3 px-4 rounded-xl font-black uppercase text-xs tracking-widest transition-all flex items-center justify-center gap-2 ${scheduleView === 'schedule' ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
                <LayoutGrid className="w-4 h-4" /> Mi horario
              </button>
              <button onClick={() => setScheduleView('availability')} className={`py-3 px-4 rounded-xl font-black uppercase text-xs tracking-widest transition-all flex items-center justify-center gap-2 ${scheduleView === 'availability' ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
                <Clock className="w-4 h-4" /> Mi disponibilidad
              </button>
              <button onClick={() => setScheduleView('calendar')} className={`py-3 px-4 rounded-xl font-black uppercase text-xs tracking-widest transition-all flex items-center justify-center gap-2 ${scheduleView === 'calendar' ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
                <Calendar className="w-4 h-4" /> Calendario
              </button>
            </div>

            {scheduleView === 'schedule' && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-slate-900 text-white rounded-2xl p-4"><p className="text-2xl font-black">{teacherScheduleModel.summary.activeClasses}</p><p className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Clases activas</p></div>
                  <div className="bg-amber-50 text-amber-800 rounded-2xl p-4"><p className="text-2xl font-black">{teacherScheduleModel.summary.reservedClasses}</p><p className="text-[9px] font-black uppercase tracking-widest text-amber-600">Reservadas</p></div>
                </div>

                {teacherScheduleModel.upcomingChanges.length > 0 && (
                  <div className="bg-violet-50 border border-violet-100 rounded-2xl overflow-hidden">
                    <div className="p-4 border-b border-violet-100"><h3 className="text-xs font-black uppercase tracking-widest text-violet-900 flex items-center gap-2"><Calendar className="w-4 h-4"/> Cambios temporales programados</h3></div>
                    <div className="divide-y divide-violet-100">
                      {teacherScheduleModel.upcomingChanges.map(({ change, officialClass }) => {
                        const isTemporaryTeacher = isSameTeacher(change.teacher, getTeacherName()) && !isSameTeacher(officialClass.teacher, getTeacherName());
                        return (
                          <div key={change.id} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-2">
                            <div>
                              <p className="text-sm font-black text-violet-950">{officialClass.subject || change.classSubject || 'Clase'} · {formatDateSpanish(normalizeTemporaryClassChangeDate(change.from))}–{formatDateSpanish(normalizeTemporaryClassChangeDate(change.until))}</p>
                              <p className="text-[10px] font-bold text-violet-700 mt-1">{getDayName(change.dayOfWeek)} {change.time}h · {getClassCenterName({ ...officialClass, sede: change.sede || officialClass.sede, centerId: change.centerId || officialClass.centerId })} · {getClassRoomName({ ...officialClass, sede: change.sede || officialClass.sede, centerId: change.centerId || officialClass.centerId, sala: change.sala || officialClass.sala, roomId: change.roomId || officialClass.roomId })} · {getOfficialTeacherName(change.teacher)}</p>
                            </div>
                            <span className="px-2.5 py-1 rounded-lg bg-white border border-violet-200 text-violet-700 text-[9px] font-black uppercase tracking-widest">{isTemporaryTeacher ? 'La asumirás temporalmente' : 'Cambio programado'}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 overflow-hidden">
                  <div className="p-4 md:p-5 border-b border-zinc-100"><h3 className="text-sm font-black uppercase tracking-widest text-slate-900">Semana habitual</h3><p className="text-xs text-zinc-500 mt-1">Solo se muestran las clases activas o reservadas. No se muestran nombres de alumnos.</p></div>
                  {teacherScheduleModel.weeklyRows.length === 0 ? (
                    <div className="p-12 text-center text-zinc-400"><Clock className="w-10 h-10 mx-auto mb-3 text-zinc-200"/><p className="text-xs font-black uppercase tracking-widest">No hay clases registradas</p></div>
                  ) : (
                    <div className="divide-y divide-zinc-100">
                      {teacherScheduleModel.weeklyRows.map(row => {
                        const statusConfig = {
                          active: { label: 'Activa', style: 'bg-slate-900 text-white border-slate-900' },
                          reserved: { label: 'Reservada hasta regreso', style: 'bg-amber-50 text-amber-800 border-amber-200' },
                          temporary_active: { label: 'Cambio temporal', style: 'bg-violet-100 text-violet-800 border-violet-200' }
                        }[row.status];
                        const showOutsideAvailabilityWarning = row.outsideAvailability && ['active', 'temporary_active'].includes(row.status);
                        return (
                          <div key={row.key} className="p-3 md:p-4 grid grid-cols-1 md:grid-cols-[150px_190px_1fr] gap-3 md:items-center hover:bg-zinc-50 transition-colors">
                            <div><p className="font-black text-sm text-slate-900">{getDayName(row.dayOfWeek)}</p><p className="text-xs font-bold text-zinc-400">{row.time}–{row.endTime}h</p></div>
                            <div><span className={`inline-flex px-2.5 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest ${statusConfig.style}`}>{statusConfig.label}</span></div>
                            <div className="min-w-0">
                              {row.classData ? (
                                <>
                                  <p className="text-sm font-black text-slate-900">{row.classData.subject || 'Clase'} · {getClassCenterName(row.classData)} · {getClassRoomName(row.classData)}</p>
                                  <p className="text-[10px] font-bold text-zinc-400 mt-0.5">Aforo {row.classData.capacity || '—'}{row.status !== 'reserved' ? ` · ${row.activeCount} activos` : ''}</p>
                                  {showOutsideAvailabilityWarning && <p className="text-[10px] font-bold text-amber-700 mt-1 flex items-center gap-1"><AlertCircle className="w-3 h-3 shrink-0"/> Esta clase está fuera de tu disponibilidad declarada.</p>}
                                  {row.detail && <p className="text-[10px] font-bold text-violet-700 mt-1">{row.detail}</p>}
                                  {row.upcomingChange && <p className="text-[10px] font-bold text-violet-700 mt-1">Cambio programado del {formatDateSpanish(normalizeTemporaryClassChangeDate(row.upcomingChange.from))} al {formatDateSpanish(normalizeTemporaryClassChangeDate(row.upcomingChange.until))}</p>}
                                </>
                              ) : <p className="text-xs font-bold text-zinc-400">Disponible para que coordinación asigne una clase.</p>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {teacherScheduleModel.punctualRows.length > 0 && (
                  <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 overflow-hidden">
                    <div className="p-4 md:p-5 border-b border-zinc-100"><h3 className="text-sm font-black uppercase tracking-widest text-slate-900">Próximas clases puntuales</h3><p className="text-xs text-zinc-500 mt-1">No ocupan esa franja todas las semanas.</p></div>
                    <div className="divide-y divide-zinc-100">
                      {teacherScheduleModel.punctualRows.map(row => (
                        <div key={row.key} className="p-3 md:p-4 grid grid-cols-1 md:grid-cols-[150px_190px_1fr] gap-3 md:items-center">
                          <div><p className="font-black text-sm text-slate-900">{formatDateSpanish(row.date)}</p><p className="text-xs font-bold text-zinc-400">{row.time}–{row.endTime}h</p></div>
                          <div><span className={`inline-flex px-2.5 py-1 rounded-lg border text-[9px] font-black uppercase tracking-widest ${row.status === 'punctual' ? 'bg-blue-50 text-blue-700 border-blue-100' : 'bg-zinc-100 text-zinc-500 border-zinc-200'}`}>Clase puntual</span></div>
                          <div><p className="text-sm font-black text-slate-900">{row.classData.subject || 'Clase'} · {getClassCenterName(row.classData)} · {getClassRoomName(row.classData)}</p><p className="text-[10px] font-bold text-zinc-400 mt-0.5">Aforo {row.classData.capacity || '—'} · {row.activeCount} activos</p>{row.status === 'punctual' && row.outsideAvailability && <p className="text-[10px] font-bold text-amber-700 mt-1 flex items-center gap-1"><AlertCircle className="w-3 h-3 shrink-0"/> Esta clase está fuera de tu disponibilidad declarada.</p>}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {scheduleView === 'availability' && (
              <div className="space-y-6">
                <div className="bg-blue-50 border-2 border-blue-100 text-blue-900 rounded-3xl p-5 md:p-6 shadow-sm">
                  <h3 className="text-sm font-black uppercase tracking-widest mb-2 flex items-center gap-2"><Clock className="w-5 h-5" /> Mi disponibilidad total</h3>
                  <p className="text-xs md:text-sm font-bold leading-relaxed">Este no es el listado de huecos que te quedan libres. Es tu disponibilidad total para trabajar en la escuela. Si ya tienes una clase dentro de una franja, esa franja también debe figurar aquí. Coordinación cruzará esta disponibilidad con tu agenda real antes de asignarte nuevas clases.</p>
                  <p className="text-[11px] font-black uppercase tracking-widest text-blue-700 mt-3">Puedes borrar o reorganizar franjas sin que se eliminen ni se muevan tus clases ya asignadas.</p>
                </div>

                {teacherScheduleModel.outsideRows.length > 0 && (
                  <div className="bg-rose-50 border border-rose-100 rounded-2xl p-4 flex items-start gap-3"><AlertCircle className="w-5 h-5 text-rose-600 shrink-0"/><p className="text-xs font-bold text-rose-800">Tienes clases asignadas fuera de estas franjas. Modificar la disponibilidad no elimina ninguna clase, pero conviene mantenerla actualizada.</p></div>
                )}

                <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 overflow-hidden">
                  <div className="p-6 md:p-8 space-y-8">
                    {[1, 2, 3, 4, 5, 6].map(day => (
                      <div key={day} className="border-b border-zinc-100 pb-6 last:border-0 last:pb-0">
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                          <div className="w-full md:w-1/4"><h3 className="font-black text-lg uppercase tracking-tight text-slate-800">{getDayName(day)}</h3><p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mt-1">{(availability[day] || []).length} franjas</p></div>
                          <div className="w-full md:w-3/4 space-y-3">
                            {(availability[day] || []).map((slot, idx) => (
                              <div key={`${slot.start}-${slot.end}-${idx}`} className="flex items-center justify-between p-4 bg-zinc-50 rounded-2xl border border-zinc-100">
                                <div className="flex items-center gap-3"><Clock className="w-5 h-5 text-zinc-400"/><span className="font-black text-slate-700">{slot.start}h - {slot.end}h</span></div>
                                <button onClick={() => handleDeleteSlot(day, idx)} className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors" title="Eliminar franja"><Trash2 className="w-5 h-5" /></button>
                              </div>
                            ))}

                            {newSlot.day === day ? (
                              <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 bg-blue-50 rounded-2xl border border-blue-100 shadow-sm animate-in fade-in zoom-in-95">
                                <input type="time" value={newSlot.start} onChange={e => setNewSlot({...newSlot, start: e.target.value})} className="p-2 rounded-xl border border-blue-200 text-sm font-bold outline-none text-slate-700 bg-white" />
                                <span className="hidden sm:inline font-black text-blue-300">-</span>
                                <input type="time" value={newSlot.end} onChange={e => setNewSlot({...newSlot, end: e.target.value})} className="p-2 rounded-xl border border-blue-200 text-sm font-bold outline-none text-slate-700 bg-white" />
                                <button onClick={() => handleAddSlot(day)} className="sm:ml-auto bg-blue-600 text-white p-3 rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-blue-700 transition-all shadow-md active:scale-95">Guardar</button>
                                <button onClick={() => setNewSlot({day: null, start:'', end:''})} className="p-3 text-zinc-400 hover:text-black rounded-xl hover:bg-blue-100 transition-colors"><X className="w-5 h-5 mx-auto"/></button>
                              </div>
                            ) : (
                              <button onClick={() => setNewSlot({day, start:'', end:''})} className="w-full p-4 border-2 border-dashed border-zinc-200 rounded-2xl text-zinc-400 hover:text-black hover:border-black hover:bg-zinc-50 font-bold text-[10px] uppercase tracking-widest transition-all flex items-center justify-center gap-2"><PlusCircle className="w-4 h-4" /> Añadir franja disponible</button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {scheduleView === 'calendar' && (
              <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6">
                <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 overflow-hidden">
                  <div className="p-5 border-b border-zinc-100 flex items-center justify-between gap-3">
                    <button type="button" onClick={() => {
                      const [year, month] = calendarMonth.split('-').map(Number);
                      const previous = new Date(year, month - 2, 1);
                      const nextMonth = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
                      setCalendarMonth(nextMonth);
                      setSelectedCalendarDate(`${nextMonth}-01`);
                    }} className="p-2.5 rounded-xl bg-zinc-100 text-zinc-600 hover:bg-black hover:text-white"><ChevronLeft className="w-4 h-4"/></button>
                    <div className="text-center"><h3 className="font-black uppercase tracking-tight text-slate-900 capitalize">{teacherCalendarModel.monthLabel}</h3><p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400 mt-1">Calendario escolar</p></div>
                    <button type="button" onClick={() => {
                      const [year, month] = calendarMonth.split('-').map(Number);
                      const following = new Date(year, month, 1);
                      const nextMonth = `${following.getFullYear()}-${String(following.getMonth() + 1).padStart(2, '0')}`;
                      setCalendarMonth(nextMonth);
                      setSelectedCalendarDate(`${nextMonth}-01`);
                    }} className="p-2.5 rounded-xl bg-zinc-100 text-zinc-600 hover:bg-black hover:text-white"><ChevronRight className="w-4 h-4"/></button>
                  </div>
                  <div className="p-3 sm:p-5">
                    <div className="grid grid-cols-7 gap-1 mb-2">{['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(dayLabel => <div key={dayLabel} className="py-2 text-center text-[9px] font-black uppercase tracking-widest text-zinc-400">{dayLabel}</div>)}</div>
                    <div className="grid grid-cols-7 gap-1.5">
                      {teacherCalendarModel.cells.map((calendarDate, index) => {
                        if (!calendarDate) return <div key={`empty-${index}`} className="aspect-square"/>;
                        const events = teacherCalendarModel.eventsByDate[calendarDate] || [];
                        const isSelected = selectedCalendarDate === calendarDate;
                        const isToday = calendarDate === getTodayLocalString();
                        return (
                          <button key={calendarDate} type="button" onClick={() => setSelectedCalendarDate(calendarDate)} className={`aspect-square rounded-xl border flex flex-col items-center justify-center gap-1 transition-all ${isSelected ? 'bg-black text-white border-black shadow-md' : isToday ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-white text-slate-800 border-zinc-100 hover:border-zinc-300'}`}>
                            <span className="text-xs sm:text-sm font-black">{Number(calendarDate.slice(-2))}</span>
                            <span className="flex items-center gap-0.5 min-h-[5px]">
                              {events.slice(0, 3).map((event, eventIndex) => <span key={`${event.type}-${eventIndex}`} className={`w-1.5 h-1.5 rounded-full ${event.type === 'vacation' ? 'bg-purple-500' : event.type === 'holiday' ? 'bg-amber-500' : 'bg-blue-500'} ${isSelected ? 'ring-1 ring-white' : ''}`}/>) }
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <aside className="bg-white rounded-3xl shadow-sm border border-zinc-200 p-5 h-fit">
                  <p className="text-[10px] font-black uppercase tracking-widest text-zinc-400">Día seleccionado</p>
                  <h3 className="text-lg font-black text-slate-900 mt-1">{formatDateSpanish(selectedCalendarDate)}</h3>
                  <div className="space-y-2 mt-5">
                    {teacherCalendarModel.selectedEvents.length === 0 ? (
                      <p className="text-xs font-bold text-zinc-400 bg-zinc-50 rounded-xl p-4">No hay vacaciones ni festivos registrados para este día.</p>
                    ) : teacherCalendarModel.selectedEvents.map((event, index) => (
                      <div key={`${event.type}-${index}`} className={`rounded-xl border p-3 text-xs font-black ${event.type === 'vacation' ? 'bg-purple-50 border-purple-100 text-purple-800' : event.type === 'holiday' ? 'bg-amber-50 border-amber-100 text-amber-800' : 'bg-blue-50 border-blue-100 text-blue-800'}`}>{event.label}</div>
                    ))}
                  </div>
                  <div className="border-t border-zinc-100 mt-5 pt-5">
                    <p className="text-[10px] font-black uppercase tracking-widest text-zinc-400 mb-2">Sedes de tu horario</p>
                    <p className="text-xs font-bold text-zinc-600">{teacherCalendarModel.assignedCenters.length > 0 ? teacherCalendarModel.assignedCenters.map(center => center.name).join(' · ') : 'Sin sede asignada'}</p>
                  </div>
                </aside>
              </div>
            )}
          </div>
        )}

        {/* --- PESTAÑA NOTIFICACIONES (Avisos) --- */}
        {activeTab === 'notifications' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
              <div>
                <h2 className="text-2xl font-black text-slate-800 uppercase tracking-tight">Avisos</h2>
                <p className="text-sm font-medium text-zinc-500 mt-1">Notificaciones operativas y tablón general de la escuela.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <span className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest ${(notifications.length + pendingInternalTeacherNotifications.length) > 0 ? 'bg-red-500 text-white animate-pulse' : 'bg-zinc-200 text-zinc-500'}`}>
                  {notifications.length + pendingInternalTeacherNotifications.length} Notificaciones
                </span>
                <span className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest ${hasUnreadTeacherTablon ? 'bg-amber-400 text-amber-950 animate-pulse' : 'bg-zinc-200 text-zinc-500'}`}>
                  {visibleTeacherAnnouncements.length} Anuncios
                </span>
              </div>
            </div>

            <div className="bg-white rounded-2xl shadow-sm border border-zinc-200 p-2 grid grid-cols-3 gap-2">
              <button onClick={() => setNotificationsView('notifications')} className={`py-3 px-4 rounded-xl font-black uppercase text-xs tracking-widest transition-all flex items-center justify-center gap-2 ${notificationsView === 'notifications' ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
                <Bell className="w-4 h-4" /> Notificaciones
                {(notifications.length + pendingInternalTeacherNotifications.length) > 0 && <span className="bg-red-500 text-white rounded-full px-2 py-0.5 text-[9px]">{notifications.length + pendingInternalTeacherNotifications.length}</span>}
              </button>
              <button onClick={() => setNotificationsView('read')} className={`py-3 px-4 rounded-xl font-black uppercase text-xs tracking-widest transition-all flex items-center justify-center gap-2 ${notificationsView === 'read' ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
                <History className="w-4 h-4" /> Leídos
                {readInternalTeacherNotifications.length > 0 && <span className="bg-zinc-200 text-zinc-700 rounded-full px-2 py-0.5 text-[9px]">{readInternalTeacherNotifications.length}</span>}
              </button>
              <button onClick={() => setNotificationsView('tablon')} className={`py-3 px-4 rounded-xl font-black uppercase text-xs tracking-widest transition-all flex items-center justify-center gap-2 ${notificationsView === 'tablon' ? 'bg-black text-white shadow-md' : 'text-zinc-400 hover:text-black hover:bg-zinc-50'}`}>
                <Megaphone className="w-4 h-4" /> Tablón
                {hasUnreadTeacherTablon && <span className="bg-amber-400 text-amber-950 rounded-full px-2 py-0.5 text-[9px]">Nuevo</span>}
              </button>
            </div>

            {notificationsView === 'notifications' && (
              <>
                {notifications.length === 0 && pendingInternalTeacherNotifications.length === 0 ? (
                  <div className="text-center py-16 bg-white rounded-3xl border border-zinc-200 shadow-sm">
                    <CheckCircle className="w-16 h-16 text-zinc-200 mx-auto mb-4" />
                    <h3 className="text-lg font-bold uppercase tracking-widest text-zinc-400">No hay avisos pendientes</h3>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {pendingInternalTeacherNotifications.map(notificationItem => (
                      <div key={notificationItem.id} className="bg-white border-2 border-blue-100 p-6 rounded-3xl shadow-sm flex items-start gap-4">
                        <div className={`p-3 rounded-2xl shrink-0 ${notificationItem.type === 'falta_reiterada' ? 'bg-orange-50 text-orange-600' : 'bg-blue-50 text-blue-600'}`}>
                          {notificationItem.type === 'falta_reiterada' ? <AlertCircle className="w-6 h-6"/> : <Bell className="w-6 h-6"/>}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-1">{notificationItem.type === 'falta_reiterada' ? 'Seguimiento de asistencia' : 'Aviso de coordinación'}</p>
                          <h3 className="font-black text-lg uppercase tracking-tight text-slate-900">{notificationItem.title || 'Aviso para el profesor'}</h3>
                          <p className="text-sm font-medium text-zinc-600 whitespace-pre-wrap leading-relaxed mt-3">{notificationItem.body || 'Sin detalles adicionales.'}</p>
                          {notificationItem.createdAt && <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mt-3">{new Date(notificationItem.createdAt).toLocaleString('es-ES')}</p>}
                          <div className="mt-4 pt-4 border-t border-zinc-100">
                            <button onClick={() => markInternalTeacherNotificationRead(notificationItem)} className="w-full sm:w-auto text-[10px] font-black uppercase tracking-widest bg-blue-600 hover:bg-blue-700 text-white px-4 py-3 rounded-xl transition-colors flex items-center justify-center gap-2">
                              <Check className="w-4 h-4"/> Enterado
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                    {notifications.map(n => {
                      const isRecoveryRequest = n.type === 'recuperacion';
                      const isPlanningRequest = PLANNING_GESTION_TYPES.has(n.type);
                      const targetClass = (isRecoveryRequest || n.requestedClass) ? getRecoveryClass(n) : null;
                      const ticketInfo = isRecoveryRequest ? getRecoveryTicketInfo(n) : null;
                      const recoveryClassLine = n.requestedClassLine || (targetClass ? formatClassSummary(targetClass) : 'Clase no localizada');
                      const canApproveRecovery = isRecoveryRequest && targetClass?.refPath && ticketInfo?.free > 0;
                      const affectedClasses = isPlanningRequest ? recurringClasses.filter(c => isPlanningGestionRelevantForClass(n, c)) : [];

                      return (
                      <div key={n.id} className="bg-white border-2 border-zinc-100 p-6 rounded-3xl shadow-sm flex items-start gap-4">
                        <div className={`p-3 rounded-2xl shrink-0 ${n.type === 'baja' ? 'bg-red-50 text-red-500' : n.type === 'mantenimiento' ? 'bg-blue-50 text-blue-600' : n.type === 'cambio_horario' ? 'bg-violet-50 text-violet-600' : n.type === 'aviso_ausencia' ? 'bg-amber-50 text-amber-500' : isRecoveryRequest ? 'bg-blue-50 text-blue-600' : 'bg-emerald-50 text-emerald-500'}`}>
                          {n.type === 'baja' ? <UserMinus className="w-6 h-6"/> : n.type === 'mantenimiento' ? <Snowflake className="w-6 h-6"/> : n.type === 'cambio_horario' ? <RefreshCcw className="w-6 h-6"/> : n.type === 'aviso_ausencia' ? <AlertCircle className="w-6 h-6"/> : isRecoveryRequest ? <Ticket className="w-6 h-6"/> : <PlusCircle className="w-6 h-6"/>}
                        </div>
                        <div className="flex-1">
                          <h3 className="font-black text-lg uppercase tracking-tight">{n.studentName}</h3>
                          <p className="text-xs font-black text-zinc-400 uppercase tracking-widest mb-3">
                            {isPlanningRequest ? `Planificación: ${getPlanningGestionLabel(n)}` : (isRecoveryRequest ? 'Solicita recuperación' : (n.type === 'aviso_ausencia' ? n.title : `Solicita: ${n.title}`))}
                          </p>

                          {isPlanningRequest ? (
                            <div className="bg-orange-50 p-4 rounded-xl border border-orange-100 space-y-3">
                              <div className="flex flex-wrap gap-2">{renderPlanningBadge(n, targetClass || affectedClasses[0] || null)}</div>
                              <p className="text-sm font-bold text-orange-950">{getPlanningGestionClassContext(n, targetClass || affectedClasses[0] || null)}</p>
                              {affectedClasses.length > 0 && (
                                <div>
                                  <p className="text-[10px] font-black text-orange-800 uppercase tracking-widest mb-1">Clases afectadas</p>
                                  <ul className="space-y-1">
                                    {affectedClasses.map(c => <li key={c.id} className="text-xs font-bold text-slate-800">· {formatClassSummary(c)}</li>)}
                                  </ul>
                                </div>
                              )}
                              {targetClass && !affectedClasses.some(c => c.id === targetClass.id) && (
                                <p className="text-xs font-bold text-slate-800">Clase destino: {formatClassSummary(targetClass)}</p>
                              )}
                              {n.details && <p className="text-xs font-medium text-zinc-600 italic pt-1">"{n.details}"</p>}
                              <p className="text-[10px] font-black uppercase tracking-widest text-orange-700 pt-2 border-t border-orange-100">Admin debe gestionar Tadosi y ejecutar el trámite. Esta tarjeta solo es previsión.</p>
                            </div>
                          ) : isRecoveryRequest ? (
                            <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 space-y-2">
                              <p className="text-xs font-black text-blue-900 uppercase tracking-widest">Clase solicitada</p>
                              <p className="text-sm font-bold text-slate-800">{recoveryClassLine}</p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                                <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Fecha: <span className="text-slate-800">{formatDateSpanish(n.recoveryDate)}</span></p>
                                <p className={`text-[10px] font-black uppercase tracking-widest ${ticketInfo?.free > 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                  Tickets libres: {ticketInfo?.free || 0} / válidos: {ticketInfo?.valid || 0}
                                </p>
                              </div>
                              {n.details && <p className="text-xs font-medium text-zinc-600 italic pt-2">"{n.details}"</p>}
                              {!targetClass && <p className="text-[10px] font-black text-red-600 uppercase tracking-widest pt-2">No se ha localizado la clase en tu agenda.</p>}
                            </div>
                          ) : (
                            <div className="bg-zinc-50 p-4 rounded-xl border border-zinc-100">
                              <p className="text-sm font-medium text-zinc-600 italic">"{n.details || 'Sin detalles adicionales'}"</p>
                            </div>
                          )}

                          {n.targetMonth && (
                            <p className="text-xs font-bold text-amber-600 uppercase tracking-widest mt-3">Para el mes de: {n.targetMonth}</p>
                          )}
                          
                          <div className="mt-4 pt-4 border-t border-zinc-100 flex flex-col sm:flex-row gap-2">
                            {isPlanningRequest ? (
                              <div className="w-full bg-zinc-50 border border-zinc-200 text-zinc-500 px-4 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2">
                                <Bell className="w-4 h-4"/> Pendiente de coordinación
                              </div>
                            ) : isRecoveryRequest ? (
                              <>
                                <button
                                  onClick={() => approveRecoveryRequest(n)}
                                  disabled={!canApproveRecovery}
                                  className={`w-full sm:w-auto text-[10px] font-black uppercase tracking-widest px-4 py-3 rounded-xl transition-colors flex items-center justify-center gap-2 ${canApproveRecovery ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : 'bg-zinc-100 text-zinc-400 cursor-not-allowed'}`}
                                >
                                  <Check className="w-4 h-4"/> Aceptar recuperación
                                </button>
                                <button onClick={() => rejectRecoveryRequest(n)} className="w-full sm:w-auto text-[10px] font-black uppercase tracking-widest bg-red-50 hover:bg-red-100 text-red-700 px-4 py-3 rounded-xl transition-colors flex items-center justify-center gap-2">
                                  <X className="w-4 h-4"/> Rechazar
                                </button>
                              </>
                            ) : (
                              <button onClick={() => dismissNotification(n.id)} className="w-full sm:w-auto text-[10px] font-black uppercase tracking-widest bg-zinc-100 hover:bg-zinc-200 text-zinc-600 px-4 py-3 rounded-xl transition-colors flex items-center justify-center gap-2">
                                <Check className="w-4 h-4"/> Enterado / Ocultar
                              </button>
                            )}
                          </div>

                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {notificationsView === 'read' && (
              readInternalTeacherNotifications.length === 0 ? (
                <div className="text-center py-16 bg-white rounded-3xl border border-zinc-200 shadow-sm">
                  <History className="w-16 h-16 text-zinc-200 mx-auto mb-4" />
                  <h3 className="text-lg font-bold uppercase tracking-widest text-zinc-400">No hay avisos leídos</h3>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {readInternalTeacherNotifications.map(notificationItem => (
                    <div key={notificationItem.id} className="bg-white border border-zinc-200 p-6 rounded-3xl shadow-sm opacity-80">
                      <div className="flex items-start gap-3">
                        <div className="p-3 rounded-2xl bg-emerald-50 text-emerald-600 shrink-0"><CheckCircle className="w-5 h-5"/></div>
                        <div className="min-w-0">
                          <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Enterado</p>
                          <h3 className="font-black text-base uppercase tracking-tight text-slate-800 mt-1">{notificationItem.title || 'Aviso para el profesor'}</h3>
                          <p className="text-sm font-medium text-zinc-500 whitespace-pre-wrap leading-relaxed mt-3">{notificationItem.body || 'Sin detalles adicionales.'}</p>
                          <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest mt-3">Leído: {notificationItem.readAt ? new Date(notificationItem.readAt).toLocaleString('es-ES') : 'Sin fecha'}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}

            {notificationsView === 'tablon' && (
              <div className="space-y-4">
                {visibleTeacherAnnouncements.length === 0 ? (
                  <div className="text-center py-16 bg-white rounded-3xl border border-zinc-200 shadow-sm">
                    <Megaphone className="w-16 h-16 text-zinc-200 mx-auto mb-4" />
                    <h3 className="text-lg font-bold uppercase tracking-widest text-zinc-400">El tablón está vacío</h3>
                    <p className="text-sm font-medium text-zinc-400 mt-2">Cuando coordinación publique avisos para tu sede, instrumento o profesor, aparecerán aquí.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {visibleTeacherAnnouncements.map(ann => (
                      <div key={ann.id} className="bg-white rounded-3xl p-6 shadow-sm border-2 border-zinc-200">
                        <div className="flex items-start gap-3 mb-4">
                          <div className="bg-black text-white p-3 rounded-2xl shrink-0">
                            <Megaphone className="w-5 h-5" />
                          </div>
                          <div className="flex-1">
                            <h3 className="font-black text-slate-800 uppercase tracking-tight text-lg leading-none mb-1">{ann.title}</h3>
                            <p className="text-[10px] font-black text-zinc-400 uppercase tracking-widest">{formatDateSpanish(ann.date)}</p>
                          </div>
                        </div>
                        <p className="text-sm font-medium text-slate-600 leading-relaxed whitespace-pre-wrap">{ann.content}</p>
                        {getSafeAnnouncementUrl(ann.url) && (
                          <a href={getSafeAnnouncementUrl(ann.url)} target="_blank" rel="noopener noreferrer" className="mt-5 inline-flex items-center justify-center gap-2 bg-black text-white px-4 py-3 rounded-2xl font-black uppercase tracking-widest text-[10px] hover:bg-zinc-800 transition-colors shadow-sm">
                            <LinkIcon className="w-4 h-4"/> Abrir enlace
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* --- PESTAÑA TAREAS --- */}
        {activeTab === 'tasks' && renderTasksTab()}

        {/* --- PESTAÑA DIARIO DEL PROFESOR --- */}
        {activeTab === 'daily' && (
          <div className="bg-white rounded-3xl shadow-sm border border-zinc-200 overflow-hidden">
            <div className="p-6 md:p-8 border-b border-zinc-100 bg-zinc-50 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div className="space-y-1 w-full sm:w-auto">
                <label className="text-xs font-black text-zinc-400 flex items-center gap-1 uppercase tracking-widest">
                  <Calendar className="w-3 h-3" /> Fecha del reporte
                </label>
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full sm:w-auto p-3 bg-white border-2 border-zinc-200 rounded-xl focus:border-black outline-none font-bold text-slate-700 transition-colors" />
              </div>
            </div>

            {isSpecialDay ? (
              <div className="p-16 text-center">
                {isGlobalFestivo ? <PartyPopper className="w-20 h-20 text-amber-300 mx-auto mb-6"/> : <Palmtree className="w-20 h-20 text-emerald-300 mx-auto mb-6"/>}
                <h3 className="text-2xl font-black uppercase tracking-widest text-slate-800">Día No Laborable</h3>
                <p className="text-zinc-500 font-bold mt-2">Hoy es un día especial marcado en el calendario de la escuela. <br/>No es necesario que rellenes ni envíes el reporte diario.</p>
              </div>
            ) : (
              <div className="p-6 md:p-8 space-y-8">
                <div>
                  <h2 className="text-2xl font-black text-slate-800 mb-2 uppercase tracking-tight">Diario de Trabajo</h2>
                  <p className="text-sm font-medium text-zinc-500">Documenta tu jornada para enviarla a coordinación.</p>
                </div>

                <div className="space-y-6">
                  <div className="space-y-3">
                    <label className="block text-sm font-black uppercase tracking-wide text-slate-800">1. ¿Cómo han ido las clases hoy? <span className="text-red-500">*</span></label>
                    <textarea required value={dailyForm.generalFeedback} onChange={(e) => setDailyForm({ ...dailyForm, generalFeedback: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-2xl focus:border-black outline-none min-h-[100px] resize-y text-slate-700 font-medium transition-colors" placeholder="Ej: Muy bien, hemos trabajado las escalas..." />
                  </div>
                  <div className="space-y-3">
                    <label className="block text-sm font-black uppercase tracking-wide text-slate-800">2. Incidencias o fuera de lo común</label>
                    <textarea value={dailyForm.incidents} onChange={(e) => setDailyForm({ ...dailyForm, incidents: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-2xl focus:border-black outline-none min-h-[80px] resize-y text-slate-700 font-medium transition-colors" placeholder="Llegadas tarde, interrupciones..." />
                  </div>
                  <div className="space-y-3">
                    <label className="block text-sm font-black uppercase tracking-wide text-slate-800">3. Alumnos nuevos</label>
                    <textarea value={dailyForm.newStudents} onChange={(e) => setDailyForm({ ...dailyForm, newStudents: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-2xl focus:border-black outline-none min-h-[80px] resize-y text-slate-700 font-medium transition-colors" placeholder="Nombres de altas nuevas, primeras impresiones del alumno..." />
                  </div>
                  <div className="space-y-3">
                    <label className="block text-sm font-black uppercase tracking-wide text-slate-800">4. Estado del material</label>
                    <textarea value={dailyForm.materialIssues} onChange={(e) => setDailyForm({ ...dailyForm, materialIssues: e.target.value })} className="w-full p-4 bg-zinc-50 border-2 border-zinc-200 rounded-2xl focus:border-black outline-none min-h-[80px] resize-y text-slate-700 font-medium transition-colors" placeholder="Atriles rotos, cables fallando..." />
                  </div>

                  {closingChecklistApplies && (
                    <div className="rounded-2xl border-2 border-amber-200 bg-amber-50 p-5 md:p-6 space-y-4">
                      <div>
                        <h3 className="text-sm font-black uppercase tracking-widest text-amber-950 flex items-center gap-2">
                          <CheckCircle className="w-5 h-5" /> Comprobaciones obligatorias
                        </h3>
                        <p className="text-xs font-bold text-amber-800 mt-2 leading-relaxed">Realiza estas comprobaciones físicamente antes de enviar el informe a Coordinación.</p>
                      </div>

                      <label className={`flex items-start gap-3 rounded-xl border p-4 transition-colors ${dailyForm.equipmentAndRoomChecked ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-amber-200'} ${isDailyReportSubmitted ? 'cursor-default' : 'cursor-pointer'}`}>
                        <input
                          type="checkbox"
                          required
                          checked={dailyForm.equipmentAndRoomChecked}
                          disabled={isDailyReportSubmitted}
                          onChange={event => setDailyForm({ ...dailyForm, equipmentAndRoomChecked: event.target.checked })}
                          className="mt-0.5 w-5 h-5 accent-emerald-600 disabled:opacity-70"
                        />
                        <span className="text-sm font-bold text-slate-800 leading-relaxed">He dejado apagados los aparatos que he utilizado, he ordenado el aula y he colocado el material en su sitio. <span className="text-red-500">*</span></span>
                      </label>

                      {!closingScheduleLoaded && (
                        <div className="flex items-center gap-2 text-xs font-bold text-amber-800">
                          <RefreshCw className="w-4 h-4 animate-spin shrink-0" /> Comprobando quién tiene el último turno de cada sede…
                        </div>
                      )}

                      {closingDuty && (
                        <label className={`flex items-start gap-3 rounded-xl border p-4 transition-colors ${dailyForm.closingChecked ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-orange-300'} ${isDailyReportSubmitted ? 'cursor-default' : 'cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            required
                            checked={dailyForm.closingChecked}
                            disabled={isDailyReportSubmitted}
                            onChange={event => setDailyForm({ ...dailyForm, closingChecked: event.target.checked })}
                            className="mt-0.5 w-5 h-5 accent-emerald-600 disabled:opacity-70"
                          />
                          <span className="text-sm font-bold text-slate-800 leading-relaxed">Como profesor del último turno de hoy en {closingDuty.centerName}, confirmo que he realizado la comprobación final de la sede: climatización, luces, equipos comunes y cierre de puertas. <span className="text-red-500">*</span></span>
                        </label>
                      )}

                      {isDailyReportSubmitted && (
                        <p className="text-xs font-black uppercase tracking-widest text-emerald-700 flex items-center gap-2"><CheckCircle className="w-4 h-4" /> Comprobaciones registradas con el informe</p>
                      )}
                    </div>
                  )}
                </div>

                <div className="pt-8 grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-zinc-100">
                  <button onClick={() => saveDailyReport(false)} className="w-full bg-white border-2 border-zinc-200 text-black hover:bg-zinc-50 font-black uppercase tracking-widest text-xs py-4 px-6 rounded-2xl flex items-center justify-center gap-2 transition-all active:scale-95 shadow-sm">
                    <Save className="w-5 h-5" /> Guardar Borrador
                  </button>
                  
                  {isDailyReportSubmitted ? (
                    <div className="w-full bg-emerald-50 text-emerald-600 border-2 border-emerald-200 font-black uppercase tracking-widest text-xs py-4 px-6 rounded-2xl flex items-center justify-center gap-2 shadow-sm text-center">
                      <CheckCircle className="w-5 h-5 shrink-0" /> Ya enviado a coordinación
                    </div>
                  ) : (
                    <button onClick={saveAndSendDailyReport} disabled={isSendingReport} className="w-full bg-black hover:bg-zinc-800 text-white font-black uppercase tracking-widest text-xs py-4 px-6 rounded-2xl flex items-center justify-center gap-2 transition-all active:scale-95 shadow-xl disabled:opacity-60">
                      {isSendingReport ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Mail className="w-5 h-5" />} Enviar a Coordinación
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* --- PESTAÑA HISTORIAL CON PAGINACIÓN --- */}
        {activeTab === 'history' && (
          <div className="space-y-6">
            <h2 className="text-2xl font-black text-slate-800 mb-8 uppercase tracking-tight">Historial de Clases</h2>
            {uniqueRecords.length === 0 ? (
              <div className="text-center py-16 bg-white rounded-3xl border border-zinc-200 shadow-sm">
                <History className="w-16 h-16 text-zinc-200 mx-auto mb-4" />
                <h3 className="text-lg font-bold uppercase tracking-widest text-zinc-400">No hay registros aún</h3>
              </div>
            ) : (
              <>
                {uniqueRecords.slice(0, historyLimit).map((record) => (
                  <div key={record.id} className={`bg-white rounded-3xl shadow-sm border p-6 md:p-8 ${record.isRenounced ? 'border-amber-200 opacity-80' : 'border-zinc-200'}`}>
                    <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 pb-6 border-b border-zinc-100 gap-4">
                      <div>
                        <h3 className="font-black uppercase tracking-wide text-black text-xl">
                          {record.subject}
                          {record.isRenounced && <span className="text-amber-600 text-xs font-black uppercase tracking-widest ml-3 bg-amber-50 px-2 py-1 rounded-lg">(RENUNCIADA)</span>}
                        </h3>
                        <p className="text-xs font-bold uppercase tracking-widest text-zinc-400 flex items-center gap-1.5 mt-2">
                          <MapPin className="w-4 h-4" /> {getClassCenterName(record)} ({getClassRoomName(record)})
                          <span className="mx-1">•</span> 
                          <User className="w-4 h-4" /> {record.teacher}
                        </p>
                      </div>
                      <div className="text-left md:text-right">
                        <p className="font-black text-slate-800 flex items-center md:justify-end gap-1.5">
                          <Calendar className="w-4 h-4 text-zinc-400" /> {formatDateSpanish(record.date)}
                        </p>
                        <p className="text-sm font-bold uppercase tracking-widest text-zinc-500 flex items-center md:justify-end gap-1.5 mt-1">
                          <Clock className="w-4 h-4" /> {record.time}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                      {record.students.map(student => (
                        <div key={student.id} className="flex flex-col gap-1 p-3 bg-zinc-50 rounded-xl border border-zinc-100">
                          <div className="flex items-center gap-2.5">
                            {student.status === 'present' && <Check className="w-5 h-5 text-emerald-500 bg-emerald-100 rounded-md p-0.5" />}
                            {student.status === 'absent' && <X className="w-5 h-5 text-rose-500 bg-rose-100 rounded-md p-0.5" />}
                            {student.status === 'notified' && <AlertCircle className="w-5 h-5 text-amber-500 bg-amber-100 rounded-md p-0.5" />}
                            <span className={`text-sm ${student.status === 'present' ? 'text-slate-700 font-bold' : student.status === 'absent' ? 'text-rose-600 font-black' : 'text-amber-700 font-black'}`}>
                              {student.name}
                            </span>
                          </div>
                          {student.isRecovery && (
                            <span className="text-[10px] text-amber-600 font-black uppercase tracking-widest ml-8">Recuperación</span>
                          )}
                          {student.isTemporaryRelocation && (
                            <span className="text-[10px] text-violet-600 font-black uppercase tracking-widest ml-8">Recolocado temporalmente</span>
                          )}
                          {student.isMaintenance && (
                            <span className="text-[10px] text-blue-600 font-black uppercase tracking-widest ml-8">Mantenimiento temporal</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                
                {historyLimit < uniqueRecords.length && (
                  <div className="text-center pt-4 pb-8">
                    <button 
                      onClick={() => setHistoryLimit(prev => prev + 10)}
                      className="bg-zinc-200 hover:bg-zinc-300 text-zinc-600 font-black uppercase tracking-widest text-xs px-6 py-3 rounded-xl transition-colors"
                    >
                      Cargar más clases antiguas
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* --- PESTAÑA REPORTES Y NÓMINA --- */}
        {activeTab === 'reports' && (
          <div className="space-y-8 animate-in fade-in">
            <div className="bg-black text-white p-8 md:p-10 rounded-3xl shadow-2xl relative overflow-hidden">
               <div className="relative z-10">
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-10 gap-4">
                    <div>
                      <h2 className="text-3xl font-black uppercase tracking-tighter">Mi Nómina</h2>
                      <select 
                        value={selectedPayrollMonth} 
                        onChange={(e) => setSelectedPayrollMonth(e.target.value)}
                        className="mt-2 bg-zinc-800 text-white border-2 border-zinc-700 p-2 rounded-xl text-xs font-bold uppercase tracking-widest outline-none focus:border-white transition-colors cursor-pointer"
                      >
                        {availableMonths.map(m => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="bg-zinc-800/80 backdrop-blur border border-zinc-700 px-5 py-3 rounded-2xl text-xs font-black uppercase tracking-widest text-zinc-300 shadow-inner">
                      Tarifa Convenio: <span className="text-white">{settings.hourlyRate}€/h</span>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-6">
                    <div className="bg-zinc-900/80 p-6 rounded-3xl border border-zinc-800 backdrop-blur hover:bg-zinc-800 transition-colors">
                      <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-2 flex items-center gap-2"><Clock className="w-4 h-4"/> Horas Reales</p>
                      <p className="text-4xl font-black tracking-tighter">{monthlyPayroll.realHours}<span className="text-lg text-zinc-600 ml-1 font-bold">h</span></p>
                    </div>
                    <div className="bg-zinc-900/80 p-6 rounded-3xl border border-zinc-800 backdrop-blur hover:border-blue-500/30 transition-colors">
                      <p className="text-[10px] font-black text-blue-500/80 uppercase tracking-widest mb-2 flex items-center gap-2"><Palmtree className="w-4 h-4"/> Vacaciones ({monthlyPayroll.vacationDays}d)</p>
                      <p className="text-4xl font-black tracking-tighter text-blue-400">{monthlyPayroll.projectedHours}<span className="text-lg text-zinc-600 ml-1 font-bold">h</span></p>
                    </div>
                    <div className="bg-zinc-900/80 p-6 rounded-3xl border border-zinc-800 backdrop-blur hover:border-amber-500/30 transition-colors">
                      <p className="text-[10px] font-black text-amber-500/80 uppercase tracking-widest mb-2 flex items-center gap-2"><RefreshCcw className="w-4 h-4"/> Ajustes Admin</p>
                      <p className={`text-4xl font-black tracking-tighter ${Number(monthlyPayroll.adjustmentHours) < 0 ? 'text-rose-400' : Number(monthlyPayroll.adjustmentHours) > 0 ? 'text-amber-300' : 'text-zinc-500'}`}>
                        {Number(monthlyPayroll.adjustmentHours) > 0 ? '+' : ''}{monthlyPayroll.adjustmentHours}<span className="text-lg text-zinc-600 ml-1 font-bold">h</span>
                      </p>
                    </div>
                    <div className="bg-zinc-900/80 p-6 rounded-3xl border border-zinc-800 backdrop-blur hover:border-emerald-500/30 transition-colors">
                      <p className="text-[10px] font-black text-emerald-600/50 uppercase tracking-widest mb-2 flex items-center gap-2"><BarChart3 className="w-4 h-4"/> Total Ajustado</p>
                      <p className="text-4xl font-black tracking-tighter text-emerald-400">{monthlyPayroll.totalHours}<span className="text-lg text-zinc-600 ml-1 font-bold">h</span></p>
                      <p className="text-xl font-black tracking-tighter text-emerald-300 mt-1">{monthlyPayroll.earnings}<span className="text-sm ml-1 font-bold">€</span></p>
                    </div>
                  </div>

                  <div className="mt-6 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5">
                    <h3 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-3 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4"/> Correcciones administrativas del mes
                    </h3>
                    {monthlyPayroll.adjustmentItems.length === 0 ? (
                      <p className="text-xs font-bold text-zinc-600 uppercase tracking-widest">No hay ajustes manuales aplicados a este mes.</p>
                    ) : (
                      <div className="space-y-2">
                        {monthlyPayroll.adjustmentItems.map(adj => (
                          <div key={adj.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-black/30 border border-zinc-800 rounded-xl p-3">
                            <div>
                              <p className="text-xs font-black text-white uppercase tracking-widest">{adj.reason || 'Ajuste sin motivo indicado'}</p>
                              <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mt-1">
                                {adj.createdAt ? formatDateSpanish(adj.createdAt.substring(0, 10)) : 'Sin fecha'} · Coordinación
                              </p>
                            </div>
                            <span className={`text-sm font-black ${Number(adj.hours) < 0 ? 'text-rose-400' : 'text-amber-300'}`}>
                              {Number(adj.hours) > 0 ? '+' : ''}{normalizeNumber(adj.hours).toFixed(2)} h
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <p className="text-[10px] font-bold text-zinc-500 text-center mt-6 leading-relaxed">Las vacaciones solo computan cuando coinciden con tus días habituales de trabajo, conforme al artículo 22 del II Convenio colectivo autonómico de enseñanza y formación no reglada de Cataluña. Las horas se calculan según la media de tu jornada durante los últimos 11 meses disponibles, de acuerdo con la doctrina del Tribunal Supremo (STS 394/2020, de 22 de mayo). Los ajustes administrativos se aplican al total final visible.</p>
               </div>
               <Music className="absolute -bottom-12 -right-12 w-80 h-80 text-zinc-900/40 rotate-12 pointer-events-none" />
            </div>
          </div>
        )}
      </main>

      <nav className="md:hidden fixed bottom-0 w-full bg-white border-t border-zinc-200 pb-safe z-40">
        <div className="flex justify-around p-2">
          {[{id:'attendance', i:ClipboardList}, {id:'availability', i:Clock}, {id:'notifications', i:Bell}, {id:'tasks', i:CheckCircle}, {id:'daily', i:MessageSquare}, {id:'reports', i:BarChart3}].map(t => (
            <button key={t.id} onClick={() => setActiveTab(t.id)} className={`p-4 rounded-xl transition-all relative ${activeTab === t.id ? 'bg-black text-white shadow-lg' : 'text-zinc-400'}`}>
              <t.i className="w-6 h-6"/>
              {t.id === 'notifications' && (notifications.length > 0 || pendingInternalTeacherNotifications.length > 0 || hasUnreadTeacherTablon) && <span className="bg-red-500 w-3 h-3 rounded-full absolute top-2 right-2 animate-pulse border-2 border-white"></span>}
              {t.id === 'tasks' && openTeacherTasksCount > 0 && <span className="bg-amber-400 w-3 h-3 rounded-full absolute top-2 right-2 animate-pulse border-2 border-white"></span>}
            </button>
          ))}
          {isAdmin && <button onClick={switchToAdmin} className={`p-4 rounded-xl transition-all bg-red-50 text-red-600`}><ShieldAlert className="w-6 h-6"/></button>}
        </div>
      </nav>

      <nav className="hidden md:flex fixed top-1/2 -translate-y-1/2 left-6 flex-col gap-4 z-40">
        {[{id:'attendance', i:ClipboardList, t:'Listas'}, {id:'availability', i:Clock, t:'Horario'}, {id:'notifications', i:Bell, t:'Avisos'}, {id:'tasks', i:CheckCircle, t:'Tareas'}, {id:'daily', i:MessageSquare, t:'Diario'}, {id:'history', i:History, t:'Historial'}, {id:'reports', i:BarChart3, t:'Nómina'}].map(t => (
          <button key={t.id} onClick={() => setActiveTab(t.id)} className={`p-5 rounded-2xl shadow-sm flex items-center justify-center transition-all relative ${activeTab === t.id ? 'bg-black text-white scale-110 shadow-xl' : 'bg-white text-zinc-400 hover:text-black border-2'}`} title={t.t}>
            <t.i/>
            {t.id === 'notifications' && (notifications.length > 0 || pendingInternalTeacherNotifications.length > 0 || hasUnreadTeacherTablon) && <span className="bg-red-500 w-3 h-3 rounded-full absolute top-2 right-2 animate-pulse border-2 border-white"></span>}
            {t.id === 'tasks' && openTeacherTasksCount > 0 && <span className="bg-amber-400 w-3 h-3 rounded-full absolute top-2 right-2 animate-pulse border-2 border-white"></span>}
          </button>
        ))}
      </nav>
    </div>
  );
}
