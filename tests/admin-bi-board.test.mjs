import test from 'node:test';
import { getProfitabilityFollowups, getRoomCollisionDate, formatSchoolTimestamp } from '../src/components/schoolWorkflowUtils.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'espree';
import { matchesBoardView, matchesBoardClass, normalizeBoardFilters } from '../src/components/announcementAudienceUtils.js';
import { buildPublicClassSelectionId, getExpansionStartDate, isExpansionDate } from '../src/components/classExpansionUtils.js';
import { calculateHolidaySavings, calculateVacationPayroll, getLocalDayOfWeekFromDate } from '../src/components/payrollVacationUtils.js';

const source = await readFile('src/components/AdminPortal.jsx', 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, range: true });
const declarations = new Map();
const walk = value => {
  if (!value || typeof value !== 'object') return;
  if (value.type === 'VariableDeclarator' && value.id.type === 'Identifier') declarations.set(value.id.name, value.init);
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'range') Array.isArray(child) ? child.forEach(walk) : walk(child);
  }
};
walk(ast);
// Read the real portal calculations rather than maintaining a test implementation.
const evaluate = (name, context) => vm.runInNewContext(`(${source.slice(...declarations.get(name).range)})`, context);
const teachers = {};
for (const name of ['cleanTeacherDisplayName', 'normalizeTeacherKey', 'isSameTeacher', 'getAttendanceRecordVersion', 'dedupeAttendanceRecords',
  'normalizeConfigId', 'findCenterByValue', 'getLegacyCenterHolidays', 'uniqueStrings', 'isPunctualClass']) {
  // teachersPayroll has a separate local normalizer; use the portal-level declaration.
  const declaration = ast.body.flatMap(node => node.declarations || []).find(node => node.id.name === name);
  assert.ok(declaration, name);
  teachers[name] = vm.runInNewContext(`(${source.slice(...declaration.init.range)})`, teachers);
}
const payrollContext = (records, rate = 23.84, biMonthlySnapshots = [], options = {}) => {
  const { centers = [], calendar = {}, classes = [], getSchedule = classData => classData,
    students = [], maintenancePeriods = [], temporaryRelocations = [] } = options;
  const context = {
    useMemo: callback => callback(),
    uniqueAttendanceRecords: teachers.dedupeAttendanceRecords(records),
    currentMonthStartStr: '2026-11-01', settings: { costeEmpresa: rate, ...calendar }, centers, biMonthlySnapshots,
    allClasses: classes, students, maintenancePeriods, temporaryRelocations, temporaryClassChanges: [], officialTeacherNameMap: new Map(),
    calculateHolidaySavings, getEffectiveClassForDate: getSchedule, ...teachers
  };
  context.payrollHolidays = evaluate('payrollHolidays', context);
  context.attendanceOutsideHolidays = evaluate('attendanceOutsideHolidays', context);
  return context;
};
const calculate = (...args) => evaluate('currentMonthAvoidedCompanyCost', payrollContext(...args));

test('el detalle de clase incluye las recuperaciones del día y respeta bajas, mantenimientos y recolocaciones', () => {
  const classPath = 'users/uno/recurringClasses/repetida';
  const otherPath = 'users/dos/recurringClasses/repetida';
  const clase = { id: 'repetida', refPath: classPath, subject: 'Canto', students: [
    { id: 'alta', classStartDate: '2027-01-21' },
    { id: 'baja', classEndDate: '2027-01-18' },
    { id: 'mant' },
    { id: 'fuera' },
    { id: 'rec1', isRecovery: true, recoveryDate: '2027-01-20' },
    { id: 'rec2', type: 'recovery', recoveryDate: '2027-01-21' },
  ] };
  const context = {
    todayStr: '2027-01-20', nextMonthEndStr: '2027-02-28',
    students: ['alta', 'baja', 'mant', 'fuera', 'dentro', 'rec1', 'rec2'].map(id => ({ id, name: id })),
    maintenancePeriods: [{ studentId: 'mant', from: '2027-01-15', until: '2027-01-30', status: 'active' }],
    temporaryRelocations: [
      { studentId: 'fuera', sourceClassId: clase.id, sourceClassRefPath: classPath, targetClassRefPath: otherPath, from: '2027-01-19', until: '2027-01-22' },
      { studentId: 'dentro', sourceClassRefPath: otherPath, targetClassId: clase.id, targetClassRefPath: classPath, from: '2027-01-19', until: '2027-01-22' },
    ],
    recurringClassesOnly: [clase, { ...clase, refPath: otherPath, students: [] }],
    gestiones: [
      { id: 'aviso-otra-clase', status: 'pendiente', type: 'aviso_ausencia', requestedClass: clase.id, requestedClassRefPath: otherPath, studentId: 'fuera', absenceDate: '2027-01-20' },
    ],
    getStudentClassStartDate: entry => entry.classStartDate || '',
    getStudentClassEndDate: entry => entry.classEndDate || '',
    hasStudentClassEndedBeforeDate: (entry, _, date) => Boolean(entry.classEndDate && entry.classEndDate < date),
    getMonthStartStringFromDate: date => `${date.slice(0, 7)}-01`,
    addDaysToLocalDateString: () => '2027-01-19',
    isTemporaryRelocationActiveForDate: (item, date) => item.from <= date && date <= item.until,
    isAbsenceGestion: item => item.type === 'aviso_ausencia',
    getAbsenceGestionDate: item => item.absenceDate,
    formatDateSpanish: date => date,
    isPunctualClass: teachers.isPunctualClass,
  };
  for (const name of ['getArchitectReferenceDate', 'isProjectedMaintenanceActiveForArchitectDate', 'isPendingClassStartEntry',
    'isArchitectPlanningStudent', 'buildArchitectStudentPlanningRow', 'getGestionClassReferenceIds', 'doesAbsenceGestionMatchClass',
    'getStudentAbsenceGestionForClassDate', 'isClassRecovery', 'classRecoveriesOnDate', 'matchesRelocationClass', 'getClassStudentModalData']) {
    context[name] = evaluate(name, context);
  }
  const rows = new Map(context.getClassStudentModalData(clase, false, '2027-01-20').map(row => [row.id, row]));
  assert.equal(rows.get('alta').isFutureStart, true);
  assert.equal(rows.get('baja').isPastEnd, true);
  assert.equal(rows.get('mant').maintenance.until, '2027-01-30');
  assert.equal(rows.get('fuera').isRelocatedOut, true);
  assert.equal(rows.get('fuera').isActive, false);
  assert.equal(rows.get('fuera').absenceAnnounced, false);
  assert.equal(rows.get('dentro').isRelocated, true);
  assert.equal(rows.get('rec1').isRecovery, true);
  assert.equal(rows.has('rec2'), false);
  const tomorrow = context.getClassStudentModalData(clase, false, '2027-01-21');
  assert.equal(tomorrow.find(row => row.id === 'alta').isActive, true);
  assert.deepEqual(Array.from(tomorrow.filter(row => row.isRecovery), row => row.id), ['rec2']);
});

test('ocupación agrupa plazas por docente y excluye individuales, hibernadas y grupos sin capacidad', () => {
  const capacity = [4, 4, 4, 1, 8, null, 2, 1];
  const occupied = [1, 2, 3, 1, 0, 3, 2, 1];
  const recurringClassesOnly = capacity.map((seats, index) => ({ id: 'mismo-id', refPath: `classes/${index}`, capacity: seats }));
  const currentBusinessIntelligence = { clasesRentabilidad: occupied.map((seats, index) => ({
    refPath: `classes/${index}`, teacher: index === 1 ? 'SÁRA' : index < 6 ? 'Sara' : index === 6 ? 'Elia' : 'Paco',
    isClassOperative: index !== 4, numAlumnos: seats
  })) };
  const result = evaluate('teacherGroupOccupancy', {
    useMemo: callback => callback(), recurringClassesOnly, currentBusinessIntelligence, ...teachers,
  });
  assert.equal(result.get('sara').occupied, 6);
  assert.equal(result.get('sara').offered, 12);
  assert.equal(result.get('elia').offered, 2);
  assert.equal(result.has('paco'), false);
});

test('BI excluye horas, importe y motivos de Paco sin perder registros de otros docentes', () => {
  const result = calculate([
    { classId: 'p1', date: '2026-11-02', teacher: 'Paco', isRenounced: true, duration: 60 },
    { classId: 'p2', date: '2026-11-03', teacher: '  PÁCO  ', isNonComputable: true, duration: 90, nonComputableReason: 'solo_paco' },
    { classId: 's1', date: '2026-11-02', teacher: 'Sara', isNonComputable: true, duration: 60, nonComputableReason: 'sin_alumnos' },
    { classId: 's1', date: '2026-11-02', teacher: 'Sara', isNonComputable: true, duration: 45, nonComputableReason: 'sin_alumnos', savedAt: '2026-11-02T20:00:00Z' },
    { classId: 's2', date: '2026-11-03', teacher: 'Laura', isRenounced: true, isNonComputable: true, duration: '90,0' },
    { classId: 's3', date: '2026-11-04', teacher: 'Sara', duration: 60 },
    { classId: 's4', date: '2026-10-31', teacher: 'Sara', isRenounced: true, duration: 60 }
  ]);
  assert.equal(result.records, 2);
  assert.equal(result.hours, 2.25);
  assert.equal(result.amount, 2.25 * 23.84);
  assert.equal(result.byReason.solo_paco, undefined);
  assert.equal(result.byReason.sin_alumnos, 1);
  assert.equal(result.byReason.sin_motivo, 1);
});

test('BI muestra cero si solo hay horas de Paco y conserva el coste por hora configurado', () => {
  const onlyPaco = calculate([{ classId: 'p1', date: '2026-11-02', teacher: 'paco', isRenounced: true, duration: 60 }]);
  assert.equal(onlyPaco.hours, 0); assert.equal(onlyPaco.amount, 0); assert.equal(onlyPaco.records, 0);
  const records = [{ classId: 's1', date: '2026-11-02', teacher: 'Sara', isRenounced: true, duration: 30 }];
  assert.equal(calculate(records, 30).amount, 15);
  assert.equal(calculate(records, 0).amount, 0);
  assert.equal(calculate(records, 40, [{ month: '2026-11', avoidedCompanyCost: { companyHourlyCost: 30 } }]).amount, 15);
});

test('el ahorro suma las horas programadas por festivo del mes una sola vez, aunque no haya parte de asistencia', () => {
  const result = calculate([
    { classId: 'generalg', date: '2026-11-02', teacher: 'Sara', centerId: 'reus', isRenounced: true, duration: 60 },
    { classId: 'general2', date: '2026-11-02', teacher: 'Sara', isNonComputable: true, duration: 90 },
    { classId: 'reus1', date: '2026-11-03', teacher: 'Sara', centerId: 'reus', isRenounced: true, duration: 60 },
    { classId: 'reus2', date: '2026-11-03', teacher: 'Sara', sede: 'Reus Centre', isNonComputable: true, duration: 60 },
    { classId: 'tarragona1', date: '2026-11-03', teacher: 'Sara', sede: 'Tarragona', isNonComputable: true,
      nonComputableReason: 'sin_alumnos', duration: 45 },
    { classId: 'legacy', date: '2026-11-04', teacher: 'Sara', sede: 'Vila-seca', isRenounced: true, duration: 60 }
  ], 24, [], {
    centers: [{ id: 'reus', name: 'Reus', aliases: ['Reus Centre'], holidays: ['2026-11-03'] }],
    calendar: { festivos: ['2026-10-26', '2026-11-02', '2026-12-07'], centerHolidays: { 'vila-seca': ['2026-11-04'] } },
    classes: [
      { id: 'generalg', teacher: 'Sara', centerId: 'reus', dayOfWeek: 1, duration: 60, students: [{ id: 'a' }, { id: 'b' }] },
      { id: 'reus2', teacher: 'Sara', sede: 'Reus Centre', dayOfWeek: 2, duration: '45,0', students: [{ id: 'c' }] },
      { id: 'tarragona1', teacher: 'Sara', sede: 'Tarragona', dayOfWeek: 2, duration: 90, students: [{ id: 'd' }] },
      { id: 'legacy', teacher: 'Sara', sede: 'Vila-seca', dayOfWeek: 3, duration: 90, students: [{ id: 'e' }] },
      { id: 'no-record', teacher: 'Sara', sede: 'Tarragona', dayOfWeek: 1, duration: 30, students: [{ id: 'f' }] }
    ]
  });
  assert.equal(result.records, 1);
  assert.equal(result.holidaySessions, 4);
  assert.equal(result.holidayHours, 3.75);
  assert.equal(result.hours, 4.5);
  assert.equal(result.amount, 108);
  assert.deepEqual(Object.entries(result.byReason), [['sin_alumnos', 1], ['festivo', 4]]);
});

test('la previsión de festivos usa el horario efectivo y solo incluye sesiones que iban a generar coste', () => {
  const date = '2026-11-23';
  const active = { teacher: 'Sara', centerId: 'reus', dayOfWeek: 1, duration: 60, students: [{ id: 'a' }] };
  const firstClass = { ...active, id: 'coincide', refPath: 'profesores/sara/clases/coincide' };
  const result = calculate([], 40, [{ month: '2026-11', avoidedCompanyCost: { companyHourlyCost: 24 } }], {
    centers: [{ id: 'reus', name: 'Reus', aliases: [], holidays: [date] }],
    calendar: { festivos: [date] },
    students: [{ id: 'baja', globalStatus: 'baja' }],
    maintenancePeriods: [{ studentId: 'pausa', from: '2026-11-15', until: '2026-11-29' }],
    temporaryRelocations: [
      { studentId: 'only-relocated', from: date, until: date, sourceClassRefPath: 'profesores/sara/clases/traslado', targetClassId: 'entrada' }
    ],
    classes: [
      firstClass, firstClass,
      { ...active, id: 'coincide', refPath: 'profesores/elia/clases/coincide', duration: 45 },
      { ...active, id: 'modificada', teacher: 'Paco', dayOfWeek: 2 },
      { ...active, id: 'pausa', students: [{ id: 'pausa' }] },
      { ...active, id: 'baja', students: [{ id: 'baja' }] },
      { ...active, id: 'futura', students: [{ id: 'futura', classStartDate: '2026-11-30' }] },
      { ...active, id: 'pendiente', students: [{ id: 'pendiente', pendingStart: true }] },
      { ...active, id: 'pausada', students: [] },
      { ...active, id: 'cancelada', cancelledDates: [date] },
      { ...active, id: 'socio', teacher: '  PÁCO  ' },
      { ...active, id: 'vacia', teacher: 'Sin asignar' },
      { ...active, id: 'traslado', refPath: 'profesores/sara/clases/traslado', students: [{ id: 'only-relocated' }] },
      { ...active, id: 'entrada', students: [] },
      { ...active, id: 'puntual', isRecurring: false, date, duration: 30 }
    ],
    getSchedule: classData => classData.id === 'modificada'
      ? { ...classData, teacher: 'Elia', dayOfWeek: 1, duration: 90 } : classData
  });
  assert.equal(result.holidaySessions, 5);
  assert.equal(result.holidayHours, 4.75);
  assert.equal(result.amount, 114);
});

test('nóminas excluye horas efectivas de festivos de su sede y conserva las vacaciones retribuidas restantes', () => {
  const context = payrollContext([
    { classId: 'generalg', date: '2026-11-02', teacher: 'Sara', sede: 'Tarragona', duration: 60 },
    { classId: 'reus1', date: '2026-11-03', teacher: 'Sara', centerId: 'reus', duration: 90 },
    { classId: 'tarragona1', date: '2026-11-03', teacher: 'Sara', sede: 'Tarragona', duration: 30 },
    { classId: 'reus2', date: '2026-11-04', teacher: 'Sara', centerId: 'reus', duration: 60 }
  ], 24, [], {
    centers: [{ id: 'reus', name: 'Reus', aliases: [], holidays: ['2026-11-03'] }],
    calendar: { festivos: ['2026-11-02'], vacaciones: ['2026-11-02', '2026-11-03', '2026-11-09'], hourlyRate: 16 }
  });
  const recurringClass = { teacher: 'Sara', centerId: 'reus', duration: 60, students: [{ id: 'a' }] };
  Object.assign(context, {
    selectedPayrollMonth: '2026-11', payrollAdjustments: [],
    recurringClassesOnly: [{ ...recurringClass, dayOfWeek: 1 }, { ...recurringClass, dayOfWeek: 2 }],
    getLocalDayOfWeek: getLocalDayOfWeekFromDate, calculateVacationPayroll,
    isFixedClassStudent: () => true, isStudentClassActiveOnDate: () => true, isStudentInMaintenance: () => false,
    getActiveStudentTemporaryRelocations: () => []
  });
  const [teacher] = evaluate('teachersPayroll', context);
  assert.equal(teacher.realHours, 1.5);
  assert.equal(teacher.vacationHours, 1);
  assert.equal(teacher.vacationCalculation.vacationDays, 1);
  assert.equal(teacher.earnings, '40.00');
});

test('el ahorro del mes conserva el cálculo automático y refleja los ajustes positivos y negativos', () => {
  const context = {
    baseAvoidedCompanyCost: { amount: 240, hours: 10, companyHourlyCost: 24 },
    visibleAvoidedAdjustments: [{ minutes: -165 }, { minutes: 45 }],
    automaticHours: 10
  };
  context.adjustmentHours = evaluate('adjustmentHours', context);
  const result = evaluate('displayedAvoidedCompanyCost', context);
  assert.equal(result.automaticHours, 10);
  assert.equal(result.adjustmentHours, -2);
  assert.equal(result.hours, 8);
  assert.equal(result.amount, 192);
  assert.equal(context.baseAvoidedCompanyCost.hours, 10);
});

test('los filtros CRM combinan criterios en una misma clase y solo envían a seleccionados visibles', () => {
  const students = [{ id: 'one', name: 'Primero', email: 'family@example.com' },
    { id: 'two', name: 'Segundo', email: 'other@example.com' }, { id: 'sibling', name: 'Hermano', email: 'family@example.com' }];
  const classes = [
    { id: 'guitar', sede: 'Reus', subject: 'Guitarra', teacher: 'Sara', dayOfWeek: 1, students: [{ id: 'one' }] },
    { id: 'piano', sede: 'Tarragona', subject: 'Piano', teacher: 'Paco', dayOfWeek: 2, students: [{ id: 'one' }] },
    { id: 'second', sede: 'Tarragona', subject: 'Guitarra', teacher: 'Paco', dayOfWeek: 1, students: [{ id: 'two' }, { id: 'sibling', isRecovery: true }] },
    { id: 'violin', sede: 'Reus', subject: 'Violín', teacher: 'Sara', dayOfWeek: 1, students: [{ id: 'sibling' }] }
  ];
  const context = { students, recurringClassesOnly: classes, todayStr: '2026-11-17',
    matchesBoardClass, isSameCenter: (a, b) => a === b, isSameTeacher: (a, b) => a === b,
    normalizeEmail: value => String(value || '').toLowerCase(), getEffectiveClassForDate: value => value,
    searchStudent: '', filterStatus: 'activo', getStudentOperationalStatus: () => 'activo',
    useMemo: callback => callback(), activeTab: 'students', temporaryClassChanges: [], centers: [], officialTeacherNameMap: new Map(),
    unreadVacationStudentIds: new Set(), getStudentAssignedClasses: id => classes.filter(c => c.students.some(entry => entry.id === id)),
    crmSelectedIds: new Set(['one', 'sibling'])
  };
  for (const name of ['isFixedClassStudent', 'normalizeStudentClassStartDate', 'normalizeStudentClassEndDate',
    'getStudentClassStartDate', 'getStudentClassEndDate', 'hasStudentClassEndedBeforeDate', 'isPendingClassStartEntry',
    'isStudentClassActiveOnDate', 'matchesAnnouncementTarget', 'getAnnouncementStudentTargets']) context[name] = evaluate(name, context);
  const filter = filters => {
    context.crmAudienceFilters = normalizeBoardFilters(filters);
    context.hasCrmAudienceFilters = evaluate('hasCrmAudienceFilters', context);
    context.crmFilteredTargetIds = evaluate('crmFilteredTargetIds', context);
    context.filteredCrmStudents = evaluate('filteredCrmStudents', context);
    return context.filteredCrmStudents.map(student => student.id);
  };
  assert.deepEqual(filter({ centers: ['Reus'], instruments: ['Piano'] }), []);
  assert.deepEqual(filter({ centers: ['Reus', 'Tarragona'], instruments: ['Guitarra'], weekdays: [1] }), ['one', 'two']);
  assert.deepEqual(filter({ centers: ['Reus'], instruments: ['Guitarra'], teachers: ['Sara'] }), ['one']);
  assert.deepEqual(evaluate('selectedCrmRecipients', context).map(student => student.id), ['one']);
  assert.deepEqual(filter({}), ['one', 'two', 'sibling']);
});

test('los cinco filtros de tipo se cruzan con Vigentes, Historial y Con novedades', () => {
  const announcements = [
    { id: 'legacy' }, { id: 'notice', type: 'notice' },
    { id: 'poll', type: 'poll' }, { id: 'call', type: 'call' },
    { id: 'notice-old', type: 'notice', archived: true },
    { id: 'poll-old', type: 'poll', pollStatus: 'closed' },
    { id: 'call-old', type: 'call', callStatus: 'archived' }
  ];
  const trayNotifications = [
    { id: 'brief', type: 'tray_notice' },
    { id: 'brief-old', type: 'tray_notice', expiresAt: '2026-11-01T10:00' }
  ];
  const unreadBoardIds = new Set(['poll', 'call-old']);
  const expected = {
    current: { all: ['legacy', 'notice', 'poll', 'call', 'brief'], notice: ['legacy', 'notice'], poll: ['poll'], call: ['call'], tray_notice: ['brief'] },
    history: { all: ['notice-old', 'poll-old', 'call-old', 'brief-old'], notice: ['notice-old'], poll: ['poll-old'], call: ['call-old'], tray_notice: ['brief-old'] },
    unread: { all: ['poll', 'call-old'], notice: [], poll: ['poll'], call: ['call-old'], tray_notice: [] }
  };
  const before = JSON.stringify({ announcements, trayNotifications });
  for (const [boardView, filters] of Object.entries(expected)) {
    for (const [boardTypeFilter, ids] of Object.entries(filters)) {
      const context = { announcements, trayNotifications, boardView, boardTypeFilter, unreadBoardIds, matchesBoardView, pollClock: Date.parse('2026-11-02T12:00:00Z') };
      const actual = [...evaluate('boardAnnouncements', context), ...evaluate('boardTrayNotifications', context)];
      assert.deepEqual(actual.map(item => item.id), ids, `${boardView} / ${boardTypeFilter}`);
    }
  }
  assert.equal(JSON.stringify({ announcements, trayNotifications }), before);
  assert.deepEqual([...unreadBoardIds], ['poll', 'call-old']);
});

test('Redes distingue plazas iniciadas y aperturas futuras con texto limpio y fecha de primera sesión', () => {
  const todayStr = '2026-11-08';
  const clase = (path, subject, dayOfWeek, time, students = []) => ({
    id: 'same-id', refPath: `artifacts/app/users/${path}/recurringClasses/same-id`,
    sede: 'Reus', subject, dayOfWeek, time, capacity: 4, students
  });
  const active = clase('active', 'Guitarra', 1, '18:00', [{ id: 'active' }]);
  const another = clase('another', 'Guitarra', 0, '09:30', [{ id: 'active' }]);
  const recovery = clase('recovery', 'Batería', 3, '19:00', [{ id: 'active', isRecovery: true }]);
  const future = clase('future', 'Canto', 5, '17:00');
  const pending = clase('pending', 'Bajo', 2, '16:00', [{ id: 'active', pendingStart: true }]);
  const maintenance = clase('maintenance', 'Violín', 4, '18:00', [{ id: 'maintenance' }]);
  const futureStudent = clase('student-future', 'Teclado', 2, '18:00', [{ id: 'active', classStartDate: '2026-12-01' }]);
  const noOpening = clase('no-opening', 'Sin fecha', 2, '18:00');
  const pastOpening = clase('past-opening', 'Inicio vencido', 2, '18:00');
  const hidden = clase('hidden', 'No publicado', 2, '18:00', [{ id: 'active' }]);
  const full = clase('full', 'Completo', 2, '18:00', [{ id: 'active' }]);
  const inactiveCenter = { ...active, refPath: 'inactive', sede: 'Cerrada', subject: 'Sede cerrada' };
  const all = [another, future, recovery, pending, maintenance, futureStudent, noOpening, pastOpening, active, hidden, full, inactiveCenter];
  const offer = (c, inicio = null) => ({ selectionId: buildPublicClassSelectionId(c.refPath), escuela: c.sede,
    instrumento: c.subject, dayNum: c.dayOfWeek, timeStr: c.time, plazas: 2, maxCap: c.capacity, inicio });
  const offers = [offer(another), offer(active), offer(recovery, '2026-12-01'), offer(future, '2026-12-01'),
    { ...offer(pending, '2026-12-01'), autoAdvanceStartDate: true }, offer(maintenance, '2026-12-01'),
    offer(futureStudent, '2026-12-01'), offer(noOpening), offer(pastOpening, '2026-10-01'), offer(inactiveCenter)];
  const context = { todayStr, students: [], recurringClassesOnly: all, publicAvailabilityPublication: { classes: offers },
    activeCenterNames: ['Reus'], isSameCenter: (a, b) => a === b, buildPublicClassSelectionId, isExpansionDate, getExpansionStartDate,
    isStudentInMaintenance: id => id === 'maintenance',
    getDayName: day => ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'][day],
    formatDateSpanish: date => date, profitabilityFollowups: [],
    getClassCenterName: clase => clase.sede, centers: [], isCenterOpenForEnrollment: (_, sede) => sede === 'Reus',
    setSocialListMode: mode => { context.mode = mode; }, setSocialModalText: text => { context.text = text; }
  };
  for (const name of ['isFixedClassStudent', 'normalizeStudentClassStartDate', 'normalizeStudentClassEndDate',
    'getStudentClassStartDate', 'getStudentClassEndDate', 'hasStudentClassEndedBeforeDate', 'isPendingClassStartEntry', 'getCommercialSeatDataForClass']) {
    context[name] = evaluate(name, context);
  }
  const generate = evaluate('handleGenerateSocialText', context);
  generate();
  assert.equal(context.mode, 'started');
  assert.equal(context.text, 'SEDE REUS\n\nGUITARRA\nLunes 18h\nDomingo 9:30h');

  generate('future');
  const futureText = context.text;
  for (const instrument of ['CANTO', 'BAJO', 'BATERÍA', 'VIOLÍN', 'TECLADO']) assert.ok(futureText.includes(instrument));
  assert.match(futureText, /Viernes 17h · Inicio 2026-12-04/);
  assert.match(futureText, /Miércoles 19h · Inicio 2026-12-02/);
  assert.doesNotMatch(futureText, /GUITARRA/);

  generate('both');
  assert.match(context.text, /GUITARRA/);
  assert.match(context.text, /CANTO/);
  assert.doesNotMatch(context.text, /SIN FECHA|INICIO VENCIDO|NO PUBLICADO|COMPLETO|SEDE CERRADA|\*|🔹|iniciad|hibernad|formación|Última plaza/i);
  assert.equal(all.length, 12);
  context.currentBusinessIntelligence = { clasesRentabilidad: [
    { ...active, isClassOperative: true, beneficio: -10 },
    { ...another, isClassOperative: true, beneficio: 10 },
    { ...future, isClassOperative: false, beneficio: -10 },
    { ...hidden, isClassOperative: true, beneficio: -10 },
    { ...full, isClassOperative: true, beneficio: -20 }
  ] };
  context.publicAvailabilityPublication = { classes: [...offers, { ...offer(full), plazas: 0 }] };
  generate('negative');
  assert.equal(context.text, 'SEDE REUS\n\nGUITARRA\nLunes 18h');
  const promoted = { ...full, isWebVisible: true, students: [
    { id: 'a', classEndDate: '2026-11-30' }, { id: 'b' }, { id: 'c' }, { id: 'd' }
  ] };
  context.profitabilityFollowups = [
    { clase: promoted, date: '2026-12-01', margin: -20 },
    { clase: promoted, date: '2026-12-02', margin: -20 },
    { clase: hidden, date: '2026-12-01', margin: -10 }
  ];
  generate('negative');
  assert.match(context.text, /COMPLETO\nMartes 18h · Plaza desde 2026-12-01/);
  assert.equal((context.text.match(/COMPLETO/g) || []).length, 1);
  assert.doesNotMatch(context.text, /NO PUBLICADO/);
  context.publicAvailabilityPublication = { classes: [] };
  generate('future');
  assert.equal(context.mode, 'future');
  assert.equal(context.text, '');
});
test('un seguimiento de rentabilidad requiere una baja con pérdida, actividad y alumnos que se quedan', () => {
  const sameId = { id: 'mismo-id', students: [{ end: '2027-01-11' }, { end: '2027-01-11' }] };
  const classes = [
    { ...sameId, refPath: 'teacher/a/classes/mismo-id', margin: -25, members: ['s'] },
    { ...sameId, refPath: 'teacher/b/classes/mismo-id', margin: -50, members: ['otro'] },
    { ...sameId, refPath: 'teacher/c/classes/mismo-id', margin: 0, members: ['c'] },
    { ...sameId, refPath: 'teacher/d/classes/mismo-id', margin: -25, members: [] },
    { ...sameId, refPath: 'teacher/e/classes/mismo-id', margin: -25, previousMargin: -10, members: ['e'] }
  ];
  const results = getProfitabilityFollowups(classes, {
    today: '2026-12-09', endDateFor: entry => entry.end,
    estimate: (clase, _date, after) => ({ isClassOperative: true, beneficio: after ? clase.margin : clase.previousMargin || 0 }),
    membersFor: clase => clase.members
  });
  assert.equal(results.length, 2);
  assert.notEqual(results[0].id, results[1].id);
  assert.deepEqual(results.map(({ date, margin, members }) => ({ date, margin, members })), [
    { date: '2027-01-11', margin: -25, members: ['s'] },
    { date: '2027-01-11', margin: -50, members: ['otro'] }
  ]);
});

test('la sala comprueba la fecha real de una puntual y la hora del aviso se convierte a Madrid', () => {
  const weekly = { isRecurring: true, dayOfWeek: 3 };
  const punctual = { isRecurring: false, specificDate: '2026-12-16' };
  assert.equal(getRoomCollisionDate(weekly, punctual, '2026-12-09'), '2026-12-16');
  assert.equal(getRoomCollisionDate({ isRecurring: false, date: '2026-12-09' }, punctual, '2026-12-09'), '');
  assert.equal(getRoomCollisionDate({ isRecurring: false, date: '2026-12-02' }, weekly, '2026-12-09'), '');
  assert.match(formatSchoolTimestamp('2026-12-09T14:42:00Z'), /15:42/);
  assert.doesNotMatch(formatSchoolTimestamp('2026-12-09'), /\d:\d/);
});
