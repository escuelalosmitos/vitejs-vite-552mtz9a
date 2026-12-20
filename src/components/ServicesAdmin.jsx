import { initializeGymusikCredits, cancelGymusik, gymusikCreditRef } from './gymusikCreditStore.js';
import { useEffect, useMemo, useState } from 'react';
import { MITOLOCKER_MODES, mitolockerPatch } from './fixedServicesUtils.js';
import MitolockerDeliveryDialog from './MitolockerDeliveryDialog.jsx';
import {
  AlertCircle, Calendar, ChevronDown, ChevronUp,
  Edit3, MapPin, Music, Plus, Save, Search, Trash2, UserCheck,
  Users, X
} from 'lucide-react';
import {
  collection, deleteDoc, doc, onSnapshot, runTransaction, setDoc, updateDoc, writeBatch, arrayRemove
} from 'firebase/firestore';
import {
  buildGymusikSessionId, GYMUSIK_MEMBER_STATUSES, GYMUSIK_SESSION_STATUSES,
  normalizeGymusikConfig, sortGymusikSessions, getGymusikInstruments
} from './gymusikUtils';

const nowIso = () => new Date().toISOString();
const todayLocal = () => {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
};
const displayDate = value => String(value || '').slice(0, 10).split('-').reverse().join('/');
const addDaysToDate = (value, days = 0) => {
  const [year, month, day] = String(value || '').slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return '';
  return new Date(Date.UTC(year, month - 1, day + Number(days || 0))).toISOString().slice(0, 10);
};
const normalizeEmail = value => String(value || '').trim().toLowerCase();
const normalizeTextKey = value => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .trim()
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-');
const getLocalWeekday = value => {
  const [year, month, day] = String(value || '').slice(0, 10).split('-').map(Number);
  return year && month && day ? new Date(year, month - 1, day).getDay() : -1;
};
const parseTimeMinutes = value => {
  const [hours, minutes] = String(value || '').slice(0, 5).split(':').map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : null;
};
const timeRangesOverlap = (left = {}, right = {}) => {
  const leftStart = parseTimeMinutes(left.time);
  const rightStart = parseTimeMinutes(right.time);
  if (leftStart === null || rightStart === null) return false;
  const leftEnd = leftStart + Math.max(15, Number(left.duration || 60));
  const rightEnd = rightStart + Math.max(15, Number(right.duration || 60));
  return leftStart < rightEnd && rightStart < leftEnd;
};
const classOccursOnDate = (classData = {}, date = '') => {
  if (!date || ['cancelled', 'canceled', 'inactive', 'deleted'].includes(String(classData.status || '').toLowerCase())) return false;
  if ((classData.cancelledDates || []).includes(date) || classData.exceptions?.[date]?.cancelled === true) return false;
  const specificDate = String(classData.specificDate || classData.date || '').slice(0, 10);
  if (classData.isRecurring === false || specificDate) return specificDate === date;
  return Number(classData.dayOfWeek) === getLocalWeekday(date);
};
const sameConfiguredValue = (leftId, leftName, rightId, rightName) => (
  (leftId && rightId && String(leftId) === String(rightId))
  || Boolean(normalizeTextKey(leftName) && normalizeTextKey(leftName) === normalizeTextKey(rightName))
);
const teacherOperationalEmail = value => {
  const localPart = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  return localPart ? `${localPart}@escuelalosmitos.com` : '';
};
const memberName = (member, students) => member.studentName || students.find(student => String(student.id) === String(member.studentId))?.name || 'Usuario';

const statusStyle = {
  preenrolled: 'bg-amber-100 text-amber-800 border-amber-200',
  active: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  paused: 'bg-blue-100 text-blue-800 border-blue-200',
  cancelled: 'bg-zinc-100 text-zinc-500 border-zinc-200',
  draft: 'bg-zinc-100 text-zinc-600 border-zinc-200',
  published: 'bg-violet-100 text-violet-800 border-violet-200',
  completed: 'bg-emerald-100 text-emerald-800 border-emerald-200'
};

const emptySession = (centers = [], config = {}) => {
  const center = centers.find(item => item.status === 'active') || centers[0] || {};
  const room = (center.rooms || []).find(item => item.active !== false) || center.rooms?.[0] || {};
  return {
    instrument: config.instruments?.[0] || 'Guitarra',
    date: todayLocal(),
    time: '12:00',
    duration: 60,
    centerId: center.id || '',
    sede: center.name || '',
    roomId: room.id || '',
    sala: room.name || '',
    teacherName: '',
    teacherEmail: '',
    capacity: Math.max(1, Number(room.capacity || 8)),
    level: 'Todos los niveles',
    title: 'Entrenamiento Gymusik',
    content: '',
    requirements: '',
    material: '',
    teacherNotes: '',
    status: 'draft'
  };
};

export function ExtraServiceRoster({ service, students, onChangeService }) {
  const name = service === 'mitobox' ? 'Mitobox' : 'Mitoverso';
  const flag = service === 'mitobox' ? 'hasMitobox' : 'hasMitoverso';
  const [search, setSearch] = useState('');
  const [studentId, setStudentId] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [message, setMessage] = useState(null);
  const { active, available } = useMemo(() => {
    const eligible = students.filter(student => student.globalStatus !== 'baja')
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
    return { active: eligible.filter(student => student[flag] === true), available: eligible.filter(student => student[flag] !== true) };
  }, [students, flag]);
  const needle = search.trim().toLocaleLowerCase('es');
  const visible = active.filter(student => `${student.name || ''} ${student.alias || ''} ${student.email || ''}`.toLocaleLowerCase('es').includes(needle));

  async function change(id, enabled) {
    if (!id || pendingId) return;
    setPendingId(id);
    setMessage(null);
    try {
      if (await onChangeService(id, service, enabled)) {
        setStudentId('');
        setMessage({ text: `${name} ${enabled ? 'activado' : 'desactivado'}.` });
      }
    } catch (error) {
      setMessage({ error: true, text: error.message || 'No se ha podido actualizar el servicio.' });
    } finally {
      setPendingId('');
    }
  }

  return <section className="space-y-4 rounded-3xl border border-zinc-200 bg-white p-5 shadow-sm" aria-label={`Usuarios de ${name}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-xl font-black text-slate-900">Usuarios de {name}</h3>
      <span className="text-sm font-bold text-indigo-800">{active.length} activos</span>
    </div>
    {message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-700'}>{message.text}</p>}
    <div className="flex flex-col gap-2 sm:flex-row">
      <select aria-label={`Usuario para activar ${name}`} value={studentId} onChange={event => setStudentId(event.target.value)} className="min-w-0 flex-1 rounded-xl border p-3">
        <option value="">Selecciona un usuario para activar</option>
        {available.map(student => <option key={student.id} value={student.id}>{student.name || 'Sin nombre'} · {student.email || 'Sin correo'}</option>)}
      </select>
      <button type="button" disabled={!studentId || Boolean(pendingId)} onClick={() => change(studentId, true)} className="rounded-xl bg-black px-4 py-3 font-bold text-white disabled:opacity-50">Activar</button>
    </div>
    <div className="relative">
      <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"/>
      <input type="search" aria-label={`Buscar usuarios de ${name}`} value={search} onChange={event => setSearch(event.target.value)}
        placeholder="Buscar por nombre, alias o correo" className="w-full rounded-xl border bg-zinc-50 py-3 pl-11 pr-4 text-sm"/>
    </div>
    <div className="divide-y divide-zinc-100">
      {visible.length === 0 && <p className="py-3 text-sm text-zinc-500">No hay usuarios activos con este filtro.</p>}
      {visible.map(student => (
        <div key={student.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0"><p className="font-bold text-slate-900">{student.name || 'Sin nombre'}</p><p className="break-all text-xs text-zinc-500">{student.email || 'Sin correo'}</p></div>
          <button type="button" disabled={Boolean(pendingId)} onClick={() => change(student.id, false)} className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-bold text-rose-700 disabled:opacity-50">Desactivar</button>
        </div>
      ))}
    </div>
  </section>;
}

function MitolockerRoster({ students = [], db, appId, canUseMitolocker }) {
  const [deliveryStudent, setDeliveryStudent] = useState(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [studentId, setStudentId] = useState('');
  const [mode, setMode] = useState('compartido');
  const [inventory, setInventory] = useState({});
  const [instrument, setInstrument] = useState('');
  const [editingInstrument, setEditingInstrument] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const active = students.filter(student => student.hasMitolocker && student.globalStatus !== 'baja');
  const inventoryIdFor = student => student.mitolockerInventoryId || student.mitolockerContractGestionId || `legacy-${student.id}`;
  useEffect(() => onSnapshot(collection(db, 'artifacts', appId, 'roleData', 'mitolockerInventory', 'entries'), snapshot => {
    setInventory(Object.fromEntries(snapshot.docs.map(entry => [entry.id, entry.data()])));
  }, () => setMessage('No se pudo cargar el inventario de Mitolocker.')), [db, appId]);
  const visible = active.filter(student => (filter === 'all' || student.mitolockerMode === filter)
    && `${student.name || ''} ${student.email || ''} ${inventory[inventoryIdFor(student)]?.instrument || ''}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
  const update = async (id, value) => {
    if (!id || saving) return;
    if (value && !canUseMitolocker(id)) { setMessage('Mitolocker requiere una plaza de clases.'); return; }
    if (!window.confirm(`¿${value ? `Activar ${MITOLOCKER_MODES[value]?.name}` : 'Desactivar Mitolocker'}? Revisa la cuota en Tadosi si corresponde.`)) return;
    setSaving(true); setMessage('');
    try {
      const studentRef = doc(db, 'artifacts', appId, 'students', id);
      const inventoryId = crypto.randomUUID();
      await runTransaction(db, async tx => {
        const snapshot = await tx.get(studentRef);
        const current = snapshot.data();
        if (!current) throw new Error('El alumno ya no existe.');
        if (id === studentId && current.hasMitolocker) throw new Error('Esta alta ya se ha activado.');
        if (value && !current.hasMitolocker) {
          tx.set(doc(db, 'artifacts', appId, 'roleData', 'mitolockerInventory', 'entries', inventoryId), {
            studentId: id, instrument: instrument.trim(), updatedAt: nowIso()
          });
          tx.update(studentRef, { ...mitolockerPatch(value), mitolockerInventoryId: inventoryId });
        } else {
          tx.update(studentRef, mitolockerPatch(value));
        }
      });
      setMessage('Mitolocker actualizado.'); setStudentId('');
      setInstrument('');
    } catch (error) { setMessage(`No se ha podido guardar: ${error.message}`); }
    finally { setSaving(false); }
  };
  const saveInstrument = async student => {
    if (saving || editingInstrument?.studentId !== student.id) return;
    setSaving(true);
    setMessage('');
    try {
      await setDoc(doc(db, 'artifacts', appId, 'roleData', 'mitolockerInventory', 'entries', inventoryIdFor(student)), {
        studentId: student.id, instrument: editingInstrument.value.trim(), updatedAt: nowIso()
      }, { merge: true });
      setEditingInstrument(null);
      setMessage('Instrumento guardado.');
    } catch (error) {
      setMessage(`No se pudo guardar el instrumento: ${error.message}`);
    } finally { setSaving(false); }
  };
  return <div className="space-y-5">
    <div className="bg-white p-6 border rounded-3xl space-y-4">
      <h3 className="text-xl font-black uppercase">Mitolocker · Tu instrumento siempre en la escuela</h3>
      <p className="text-sm text-zinc-500">Vinculado a una plaza de clases en la escuela. Se cancela al dejar la última plaza. Compartido: gratis, con permiso de uso por otros alumnos. Exclusivo: 5 €/mes, reservado solo a su propietario.</p>
      <p className="font-bold text-amber-800">{active.filter(student => student.mitolockerMode === 'compartido').length} compartidos · {active.filter(student => student.mitolockerMode === 'exclusivo').length} exclusivos · {active.filter(student => student.mitolockerMode === 'exclusivo').length * 5} €/mes</p>
      {message && <p role="status" className="text-sm font-bold">{message}</p>}
      <div className="flex flex-col sm:flex-row gap-3">
        <select aria-label="Alumno para alta en Mitolocker" value={studentId} onChange={event => setStudentId(event.target.value)} className="p-3 border rounded-xl flex-1 min-w-0"><option value="">Selecciona alumno para dar de alta</option>{students.filter(student => student.globalStatus !== 'baja' && !student.hasMitolocker && canUseMitolocker(student.id)).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es')).map(student => <option key={student.id} value={student.id}>{student.name} · {student.email}</option>)}</select>
        <select aria-label="Modalidad para alta en Mitolocker" value={mode} onChange={event => setMode(event.target.value)} className="p-3 border rounded-xl"><option value="compartido">Compartido · gratis</option><option value="exclusivo">Exclusivo · 5 €/mes</option></select>
        <button type="button" disabled={!studentId || saving} onClick={() => update(studentId, mode)} className="p-3 bg-black text-white rounded-xl font-bold disabled:opacity-50">Activar</button>
      </div>
      {studentId && <label className="block text-sm font-bold">Instrumento depositado (uso interno)
        <input value={instrument} onChange={event => setInstrument(event.target.value)} maxLength={300} placeholder="Marca, modelo y señas identificativas" className="block w-full mt-1 p-3 border rounded-xl font-normal"/>
      </label>}
      <div className="flex flex-col sm:flex-row gap-3"><input aria-label="Buscar usuario de Mitolocker" placeholder="Buscar por nombre, correo o instrumento" value={search} onChange={event => setSearch(event.target.value)} className="p-3 border rounded-xl flex-1"/><select aria-label="Filtrar Mitolocker por modalidad" value={filter} onChange={event => setFilter(event.target.value)} className="p-3 border rounded-xl"><option value="all">Todas las modalidades</option><option value="compartido">Compartido</option><option value="exclusivo">Exclusivo</option></select></div>
    </div>
    <div className="bg-white border rounded-3xl overflow-hidden">
      {visible.length === 0 ? <p className="p-6 text-zinc-500">No hay alumnos con este filtro.</p> : visible.map(student => (
        <div key={student.id} className="p-4 border-b last:border-b-0 flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
          <div className="min-w-0">
            <p className="font-black">{student.name}</p><p className="text-xs text-zinc-500">{student.email}</p>
            {editingInstrument?.studentId === student.id
              ? <form onSubmit={event => { event.preventDefault(); saveInstrument(student); }} className="mt-2 flex flex-wrap items-center gap-2">
                  <input aria-label="Instrumento depositado" value={editingInstrument.value} onChange={event => setEditingInstrument({ studentId: student.id, value: event.target.value })} maxLength={300} className="min-w-0 border rounded-xl p-2"/>
                  <button disabled={saving} className="font-bold text-sm underline">Guardar</button>
                  <button type="button" disabled={saving} onClick={() => setEditingInstrument(null)} className="text-sm">Cancelar</button>
                </form>
              : <button type="button" className="mt-2 text-sm text-left font-bold underline break-words" onClick={() => setEditingInstrument({ studentId: student.id, value: inventory[inventoryIdFor(student)]?.instrument || '' })}>
                  {inventory[inventoryIdFor(student)]?.instrument || 'Anotar instrumento depositado'}
                </button>}
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            {student.mitolockerContractGestionId && <button type="button" onClick={() => setDeliveryStudent(student)} className="text-sm font-bold text-amber-900 underline">Contrato y entrega</button>}
            <select aria-label={`Modalidad de ${student.name}`} disabled={saving} value={student.mitolockerMode || ''} onChange={event => update(student.id, event.target.value)} className="p-3 border rounded-xl">
              <option value="">Desactivado</option><option value="compartido">Compartido · gratis</option><option value="exclusivo">Exclusivo · 5 €/mes</option>
            </select>
          </div>
        </div>
      ))}
    </div>
    {deliveryStudent && <MitolockerDeliveryDialog key={deliveryStudent.id} student={deliveryStudent} db={db} appId={appId} onClose={() => setDeliveryStudent(null)}/>}
  </div>;
}

export default function ServicesAdmin({
  service = 'gymusik', db, appId, user, students = [], centers = [], settings = {},
  classes = [], canUseMitolocker = () => false, onChangeService, availabilities = {}, availabilityStatus = 'ready', resolveClassForDate = classData => classData
}) {
  const [config, setConfig] = useState(normalizeGymusikConfig());
  const [configDraft, setConfigDraft] = useState(normalizeGymusikConfig());
  const [members, setMembers] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [memberStudentId, setMemberStudentId] = useState('');
  const [memberInstrument, setMemberInstrument] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [sessionDraft, setSessionDraft] = useState(() => emptySession(centers, normalizeGymusikConfig()));
  const [editingSessionId, setEditingSessionId] = useState('');
  const [repeatWeekly, setRepeatWeekly] = useState(false);
  const [repeatCount, setRepeatCount] = useState(4);
  const [publishRepeatedSessions, setPublishRepeatedSessions] = useState(false);
  const [expandedSessionId, setExpandedSessionId] = useState('');
  const [memberFilter, setMemberFilter] = useState('all');

  const configuredInstruments = getGymusikInstruments(
    Array.isArray(settings.instrumentos) ? settings.instrumentos : config.instruments,
    settings.gymusikExcludedInstruments
  );

  useEffect(() => {
    if (service !== 'gymusik') return undefined;
    let ready = 0;
    const markReady = () => { ready += 1; if (ready >= 4) setLoading(false); };
    const configRef = doc(db, 'artifacts', appId, 'gymusikSettings', 'main');
    const unsubs = [
      onSnapshot(configRef, snapshot => {
        const normalized = normalizeGymusikConfig(snapshot.exists() ? snapshot.data() : {});
        setConfig(normalized); setConfigDraft(normalized); markReady();
      }, error => { console.error('No se pudo cargar Gymusik', error); markReady(); }),
      onSnapshot(collection(db, 'artifacts', appId, 'gymusikMembers'), snapshot => { setMembers(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))); markReady(); }, error => { console.error(error); markReady(); }),
      onSnapshot(collection(db, 'artifacts', appId, 'gymusikSessions'), snapshot => { setSessions(sortGymusikSessions(snapshot.docs.map(item => ({ id: item.id, ...item.data() })))); markReady(); }, error => { console.error(error); markReady(); }),
      onSnapshot(collection(db, 'artifacts', appId, 'gymusikReservations'), snapshot => { setReservations(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))); markReady(); }, error => { console.error(error); markReady(); })
    ];
    return () => unsubs.forEach(unsub => unsub());
  }, [service, db, appId]);

  useEffect(() => {
    if (service !== 'gymusik' || loading) return;
    const realFormationCount = members.filter(member => ['preenrolled', 'active'].includes(member.status)).length;
    if (Number(config.formationCount || 0) === realFormationCount) return;
    setDoc(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), {
      formationCount: realFormationCount,
      updatedAt: nowIso(),
      updatedBy: user?.email || 'admin'
    }, { merge: true }).catch(error => console.error('No se pudo sincronizar el contador de Gymusik:', error));
  }, [service, loading, members, config.formationCount, db, appId, user?.email]);

  useEffect(() => {
    if (service !== 'gymusik' || editingSessionId || configuredInstruments.length === 0) return;
    setSessionDraft(previous => configuredInstruments.includes(previous.instrument)
      ? previous
      : { ...previous, instrument: configuredInstruments[0] });
  }, [service, editingSessionId, settings.instrumentos, settings.gymusikExcludedInstruments]);

  useEffect(() => {
    if (service !== 'gymusik' || loading) return;
    const pending = members.filter(member => member.creditLedgerVersion !== 1);
    Promise.all(pending.map(member => initializeGymusikCredits({ db, appId, member }))).catch(error => {
      console.error('No se pudieron preparar los créditos de Gymusik', error);
      setMessage('No se pudieron sincronizar los créditos. Reabre Servicios para reintentar.');
    });
  }, [service, loading, members, db, appId]);

  if (service === 'mitolocker') return <MitolockerRoster students={students} db={db} appId={appId} canUseMitolocker={canUseMitolocker}/>;
  if (service === 'mitoverso') return <ExtraServiceRoster key={service} service={service} students={students} onChangeService={onChangeService}/>;
  if (service !== 'gymusik') return null;

  const notify = text => { setMessage(text); window.setTimeout(() => setMessage(''), 3500); };
  const activeMembers = members.filter(member => member.status === 'active');
  const formationMembers = members.filter(member => ['preenrolled', 'active'].includes(member.status));
  const missingMembers = Math.max(0, config.minimumMembers - formationMembers.length);
  const conservativeMonthlyIncome = activeMembers.length * Math.max(0, Number(config.studentPrice || 0));
  const estimatedTeacherCost = Math.max(0, Number(config.monthlyCredits || 0)) * Math.max(0, Number(settings.costeEmpresa || 0));
  const conservativeMargin = conservativeMonthlyIncome - estimatedTeacherCost;
  const economicMinimum = Number(config.studentPrice || 0) > 0
    ? Math.ceil(estimatedTeacherCost / Number(config.studentPrice)) + 1
    : 0;
  const selectableStudents = students
    .filter(student => !members.some(member => String(member.studentId || member.id) === String(student.id)))
    .filter(student => `${student.name || ''} ${student.email || ''}`.toLowerCase().includes(memberSearch.toLowerCase()))
    .sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'es'));
  const visibleMembers = members
    .filter(member => memberFilter === 'all' || member.status === memberFilter)
    .sort((left, right) => memberName(left, students).localeCompare(memberName(right, students), 'es'));
  const activeCenters = centers.filter(center => center.status === 'active');
  const selectedCenter = centers.find(center => String(center.id) === String(sessionDraft.centerId)) || activeCenters[0] || centers[0] || {};
  const availableRooms = (selectedCenter.rooms || []).filter(room => room.active !== false);
  const configuredTeachers = [...new Set((settings.teachersList || []).map(item => String(item || '').trim()).filter(Boolean))];

  const getInactiveResourceIssues = (session, keepExistingInstrument = false) => {
    const issues = [];
    if (!keepExistingInstrument && !configuredInstruments.includes(session.instrument)) issues.push(`El instrumento ${session.instrument || 'seleccionado'} no está habilitado para Gymusik.`);
    const teacherIsActive = configuredTeachers.some(name => normalizeTextKey(name) === normalizeTextKey(session.teacherName));
    const center = centers.find(item => String(item.id) === String(session.centerId))
      || centers.find(item => normalizeTextKey(item.name) === normalizeTextKey(session.sede));
    const room = (center?.rooms || []).find(item => String(item.id) === String(session.roomId))
      || (center?.rooms || []).find(item => normalizeTextKey(item.name) === normalizeTextKey(session.sala));
    if (!teacherIsActive) issues.push(`El profesor ${session.teacherName || 'asignado'} ya no figura activo en Configuración.`);
    if (!center || center.status !== 'active') issues.push(`La sede ${session.sede || 'asignada'} ya no está activa.`);
    if (!room || room.active === false) issues.push(`La sala ${session.sala || 'asignada'} ya no está activa.`);
    return issues;
  };

  const saveConfig = async () => {
    setSaving(true);
    try {
      const normalized = normalizeGymusikConfig({ ...configDraft, instruments: configuredInstruments });
      await setDoc(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), { ...normalized, updatedAt: nowIso(), updatedBy: user?.email || 'admin' }, { merge: true });
      notify('Configuración de Gymusik guardada.');
    } catch (error) { console.error(error); alert(`No se pudo guardar: ${error.message}`); } finally { setSaving(false); }
  };

  const setPreenrollmentOpen = async preenrollmentOpen => {
    if (!preenrollmentOpen && !window.confirm('¿Cerrar las preinscripciones? Quienes ya estén preinscritos conservarán su estado y seguirán viendo Gymusik.')) return;
    await setDoc(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), {
      preenrollmentOpen,
      preenrollmentUpdatedAt: nowIso(),
      updatedAt: nowIso(),
      updatedBy: user?.email || 'admin'
    }, { merge: true });
    notify(preenrollmentOpen ? 'Preinscripciones de Gymusik abiertas.' : 'Preinscripciones de Gymusik cerradas.');
  };

  const setServiceActive = async active => {
    if (active && formationMembers.length < config.minimumMembers && !window.confirm(`Todavía faltan ${missingMembers} personas para alcanzar el mínimo. ¿Activar igualmente?`)) return;
    await setDoc(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), { active, activatedAt: active ? nowIso() : '', updatedAt: nowIso(), updatedBy: user?.email || 'admin' }, { merge: true });
  };

  const addMember = async () => {
    const student = students.find(item => String(item.id) === String(memberStudentId));
    if (!student) return alert('Selecciona un usuario.');
    const now = nowIso();
    await setDoc(doc(db, 'artifacts', appId, 'gymusikMembers', String(student.id)), {
      studentId: String(student.id), studentName: student.name || '', studentEmail: normalizeEmail(student.email),
      instrument: memberInstrument || 'Acceso libre', status: 'preenrolled',
      isCurrentStudent: Array.isArray(student.classes) && student.classes.length > 0,
      createdAt: now, updatedAt: now, createdBy: user?.email || 'admin'
    }, { merge: true });
    await setDoc(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), {
      formationCount: formationMembers.length + 1, updatedAt: nowIso()
    }, { merge: true });
    setMemberStudentId(''); setMemberSearch(''); setMemberInstrument(''); notify('Usuario añadido a la preinscripción general de Gymusik.');
  };

  const changeMemberStatus = async (member, status) => {
    if (!member.studentId) return;
    const batch = writeBatch(db);
    batch.set(doc(db, 'artifacts', appId, 'gymusikMembers', member.id), {
      status, updatedAt: nowIso(), updatedBy: user?.email || 'admin',
      ...(status === 'active' ? { activatedAt: nowIso() } : {}),
      ...(status === 'cancelled' ? { cancelledAt: nowIso() } : {})
    }, { merge: true });
    batch.update(doc(db, 'artifacts', appId, 'students', String(member.studentId)), {
      hasGymusik: ['active', 'paused'].includes(status), gymusikStatus: status, updatedAt: nowIso()
    });
    const wasCounted = ['preenrolled', 'active'].includes(member.status);
    const willBeCounted = ['preenrolled', 'active'].includes(status);
    if (wasCounted !== willBeCounted) batch.set(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), {
      formationCount: Math.max(0, formationMembers.length + (willBeCounted ? 1 : -1)), updatedAt: nowIso()
    }, { merge: true });
    await batch.commit();
  };

  const removeMember = async member => {
    if (!window.confirm(`¿Eliminar la ficha Gymusik de ${memberName(member, students)}?`)) return;
    await updateDoc(doc(db, 'artifacts', appId, 'students', String(member.studentId)), { hasGymusik: false, gymusikStatus: 'cancelled', updatedAt: nowIso() });
    await deleteDoc(doc(db, 'artifacts', appId, 'gymusikMembers', member.id));
    if (['preenrolled', 'active'].includes(member.status)) await setDoc(doc(db, 'artifacts', appId, 'gymusikSettings', 'main'), { formationCount: Math.max(0, formationMembers.length - 1), updatedAt: nowIso() }, { merge: true });
  };

  const updateSessionLocation = centerId => {
    const center = centers.find(item => String(item.id) === String(centerId)) || {};
    const room = (center.rooms || []).find(item => item.active !== false) || center.rooms?.[0] || {};
    setSessionDraft(previous => ({ ...previous, centerId: center.id || '', sede: center.name || '', roomId: room.id || '', sala: room.name || '', capacity: Math.max(1, Number(room.capacity || previous.capacity || 1)) }));
  };
  const updateSessionRoom = roomId => {
    const room = availableRooms.find(item => String(item.id) === String(roomId)) || {};
    setSessionDraft(previous => ({ ...previous, roomId: room.id || '', sala: room.name || '', capacity: Math.max(1, Number(room.capacity || previous.capacity || 1)) }));
  };
  const updateSessionTeacher = teacherName => setSessionDraft(previous => ({ ...previous, teacherName, teacherEmail: normalizeEmail(settings.teacherEmails?.[teacherName] || teacherOperationalEmail(teacherName)) }));

  const getSessionConflicts = (candidate, ignoredSessionId = '') => {
    const conflicts = [];
    const weekday = getLocalWeekday(candidate.date);
    const teacherKey = normalizeTextKey(candidate.teacherName);
    const candidateTeacherEmail = normalizeEmail(candidate.teacherEmail);
    const teacherSlots = availabilities?.[teacherKey]?.[String(weekday)] || [];
    const candidateStart = parseTimeMinutes(candidate.time);
    const candidateEnd = candidateStart === null ? null : candidateStart + Math.max(15, Number(candidate.duration || 60));
    const availabilityCovered = teacherSlots.some(slot => {
      const start = parseTimeMinutes(slot.start);
      const end = parseTimeMinutes(slot.end);
      return start !== null && end !== null && candidateStart !== null && candidateEnd !== null && candidateStart >= start && candidateEnd <= end;
    });

    if (!availabilityCovered) conflicts.push(`Disponibilidad: ${candidate.teacherName} no ha declarado disponibilidad completa de ${candidate.time}h a ${String(Math.floor(candidateEnd / 60)).padStart(2, '0')}:${String(candidateEnd % 60).padStart(2, '0')}h.`);

    const center = centers.find(item => String(item.id) === String(candidate.centerId));
    if ((settings.festivos || []).includes(candidate.date) || (settings.vacaciones || []).includes(candidate.date) || (center?.holidays || []).includes(candidate.date)) {
      conflicts.push(`Calendario: ${displayDate(candidate.date)} figura como festivo o periodo sin actividad en ${candidate.sede}.`);
    }

    classes.forEach(classData => {
      const effectiveClass = resolveClassForDate(classData, candidate.date) || classData;
      if (!classOccursOnDate(effectiveClass, candidate.date) || !timeRangesOverlap(effectiveClass, candidate)) return;
      const classLabel = `${effectiveClass.subject || 'Clase habitual'} · ${effectiveClass.time || ''}h`;
      if (sameConfiguredValue(effectiveClass.centerId, effectiveClass.sede, candidate.centerId, candidate.sede)
        && sameConfiguredValue(effectiveClass.roomId, effectiveClass.sala, candidate.roomId, candidate.sala)) {
        conflicts.push(`Sala ocupada: ${candidate.sala} coincide con ${classLabel}.`);
      }
      const sameTeacher = candidateTeacherEmail
        ? (effectiveClass.authorizedTeacherEmails || effectiveClass.teacherEmails || []).map(normalizeEmail).includes(candidateTeacherEmail)
          || normalizeEmail(settings.teacherEmails?.[effectiveClass.teacher]) === candidateTeacherEmail
        : normalizeTextKey(effectiveClass.teacher) === teacherKey;
      if (sameTeacher || normalizeTextKey(effectiveClass.teacher) === teacherKey) {
        conflicts.push(`Profesor ocupado: ${candidate.teacherName} coincide con ${classLabel}.`);
      }
    });

    sessions.forEach(existing => {
      if (existing.id === ignoredSessionId || ['cancelled', 'completed'].includes(existing.status) || existing.date !== candidate.date || !timeRangesOverlap(existing, candidate)) return;
      const sessionLabel = `${existing.title || `Gymusik · ${existing.instrument}`} · ${existing.time || ''}h`;
      if (sameConfiguredValue(existing.centerId, existing.sede, candidate.centerId, candidate.sede)
        && sameConfiguredValue(existing.roomId, existing.sala, candidate.roomId, candidate.sala)) {
        conflicts.push(`Sala ocupada por Gymusik: ${candidate.sala} coincide con ${sessionLabel}.`);
      }
      if (normalizeEmail(existing.teacherEmail) === candidateTeacherEmail || normalizeTextKey(existing.teacherName) === teacherKey) {
        conflicts.push(`Profesor ocupado en Gymusik: ${candidate.teacherName} coincide con ${sessionLabel}.`);
      }
    });

    return [...new Set(conflicts)];
  };

  const confirmSessionConflicts = candidates => {
    const datedConflicts = candidates.flatMap(candidate => getSessionConflicts(candidate, editingSessionId)
      .map(conflict => `${displayDate(candidate.date)} · ${conflict}`));
    if (datedConflicts.length === 0) return true;
    const visible = datedConflicts.slice(0, 12);
    const remaining = datedConflicts.length - visible.length;
    return window.confirm(`AVISOS DE PLANIFICACIÓN:\n\n${visible.join('\n')}\n${remaining > 0 ? `\n…y ${remaining} conflicto(s) más.` : ''}\n\n¿Quieres guardar igualmente?`);
  };

  const saveSession = async event => {
    event.preventDefault();
    if (!sessionDraft.date || !sessionDraft.time || !sessionDraft.instrument || !sessionDraft.teacherName || !sessionDraft.centerId || !sessionDraft.roomId) return alert('Completa fecha, hora, instrumento, profesor, sede y sala.');
    if (!String(sessionDraft.content || '').trim()) return alert('Describe el contenido del entrenamiento.');
    const keepExistingInstrument = Boolean(editingSessionId && sessions.some(session => session.id === editingSessionId && session.instrument === sessionDraft.instrument));
    const inactiveResources = getInactiveResourceIssues(sessionDraft, keepExistingInstrument);
    if (inactiveResources.length > 0) return alert(`Revisa los recursos de la sesión:\n\n${inactiveResources.join('\n')}`);
    if (availabilityStatus !== 'ready') return alert(availabilityStatus === 'error'
      ? 'No se ha podido cargar la disponibilidad docente. Reintenta antes de guardar para evitar solapamientos.'
      : 'La disponibilidad docente todavía se está cargando. Espera unos segundos y vuelve a guardar.');
    setSaving(true);
    try {
      const capacity = Math.max(1, Math.trunc(Number(sessionDraft.capacity) || 1));
      const duration = Math.max(15, Math.trunc(Number(sessionDraft.duration) || 60));
      const total = editingSessionId ? 1 : (repeatWeekly ? Math.min(12, Math.max(2, Math.trunc(Number(repeatCount) || 4))) : 1);
      const candidateSessions = Array.from({ length: total }, (_, index) => ({
        ...sessionDraft,
        date: addDaysToDate(sessionDraft.date, index * 7),
        capacity,
        duration
      }));
      if (!confirmSessionConflicts(candidateSessions)) return;

      if (editingSessionId) {
        const existing = sessions.find(session => session.id === editingSessionId);
        await setDoc(doc(db, 'artifacts', appId, 'gymusikSessions', editingSessionId), {
          ...sessionDraft, capacity, duration,
          reservedCount: Number(existing?.reservedCount || 0), waitlistCount: Number(existing?.waitlistCount || 0),
          createdAt: existing?.createdAt || nowIso(), updatedAt: nowIso(), updatedBy: user?.email || 'admin'
        }, { merge: true });
        notify('Sesión Gymusik actualizada.');
      } else {
        const seriesId = total > 1 ? `gymusik_${Date.now().toString(36)}` : '';
        const batch = writeBatch(db);
        const createdAt = nowIso();

        for (let index = 0; index < total; index += 1) {
          const date = candidateSessions[index].date;
          const repeatedSession = {
            ...sessionDraft,
            date,
            status: total > 1 && publishRepeatedSessions ? 'published' : sessionDraft.status,
            capacity,
            duration,
            reservedCount: 0,
            waitlistCount: 0,
            createdAt,
            updatedAt: createdAt,
            updatedBy: user?.email || 'admin',
            ...(total > 1 ? { recurrence: 'weekly', seriesId, seriesIndex: index + 1, seriesTotal: total } : {})
          };
          const id = buildGymusikSessionId(repeatedSession);
          batch.set(doc(db, 'artifacts', appId, 'gymusikSessions', id), repeatedSession);
        }

        await batch.commit();
        notify(total > 1 ? `${total} sesiones semanales creadas.` : 'Sesión Gymusik guardada.');
      }

      setEditingSessionId('');
      setRepeatWeekly(false);
      setRepeatCount(4);
      setPublishRepeatedSessions(false);
      setSessionDraft(emptySession(centers, { ...config, instruments: configuredInstruments }));
    } catch (error) {
      console.error(error);
      alert(`No se pudo guardar: ${error.message}`);
    } finally {
      setSaving(false);
    }
  };

  const editSession = session => { setEditingSessionId(session.id); setRepeatWeekly(false); setSessionDraft({ ...emptySession(centers, { ...config, instruments: configuredInstruments }), ...session }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const deleteSession = async session => {
    const linked = reservations.filter(item => item.sessionId === session.id && !['cancelled'].includes(item.status));
    if (linked.length > 0) return alert('No puedes borrar una sesión con reservas. Cancélala para conservar el historial.');
    if (window.confirm('¿Eliminar este borrador de sesión?')) await deleteDoc(doc(db, 'artifacts', appId, 'gymusikSessions', session.id));
  };
  const changeSessionStatus = async (session, status) => {
    const sessionRef = doc(db, 'artifacts', appId, 'gymusikSessions', session.id);
    if (status === 'published') {
      const inactiveResources = getInactiveResourceIssues(session);
      if (inactiveResources.length > 0) return alert(`No se puede publicar hasta corregir estos datos:\n\n${inactiveResources.join('\n')}`);
    }
    if (status !== 'cancelled') {
      await updateDoc(sessionRef, { status, updatedAt: nowIso(), updatedBy: user?.email || 'admin' });
      return;
    }
    if (!window.confirm('Al cancelar la sesión se devolverá el crédito a todas las personas inscritas. ¿Continuar?')) return;
    const linked = reservations.filter(item => item.sessionId === session.id && ['confirmed', 'waitlist'].includes(item.status));
    const batch = writeBatch(db);
    batch.update(sessionRef, { status: 'cancelled', reservedCount: 0, waitlistCount: 0, promotionPending: false, cancelledAt: nowIso(), updatedAt: nowIso(), updatedBy: user?.email || 'admin' });
    linked.forEach(reservation => {
      batch.update(doc(db, 'artifacts', appId, 'gymusikReservations', reservation.id), { status: 'cancelled', cancelledAt: nowIso(), cancelledBy: 'admin_session_cancelled', creditConsumed: false, creditReturned: true, updatedAt: nowIso() });
      batch.set(gymusikCreditRef(db, appId, reservation.studentId, String(reservation.sessionDate).slice(0,7)), { reservationIds: arrayRemove(reservation.id) }, { merge: true });
    });
    await batch.commit();
  };



  const promoteReservation = async reservation => {
    const sessionRef = doc(db, 'artifacts', appId, 'gymusikSessions', reservation.sessionId);
    const reservationRef = doc(db, 'artifacts', appId, 'gymusikReservations', reservation.id);
    await runTransaction(db, async transaction => {
      const [sessionSnapshot, reservationSnapshot] = await Promise.all([transaction.get(sessionRef), transaction.get(reservationRef)]);
      if (!sessionSnapshot.exists() || !reservationSnapshot.exists()) throw new Error('La sesión o la reserva ya no existe.');
      const session = sessionSnapshot.data(); const current = reservationSnapshot.data();
      if (current.status !== 'waitlist') throw new Error('La persona ya no está en espera.');
      if (Number(session.reservedCount || 0) >= Number(session.capacity || 1)) throw new Error('La sesión continúa completa.');
      transaction.update(sessionRef, { reservedCount: Number(session.reservedCount || 0) + 1, waitlistCount: Math.max(0, Number(session.waitlistCount || 0) - 1), updatedAt: nowIso() });
      transaction.update(reservationRef, { status: 'confirmed', promotedAt: nowIso(), promotedBy: user?.email || 'admin', updatedAt: nowIso() });
    });
  };

  const cancelReservation = async reservation => {
    if (!['confirmed', 'waitlist'].includes(reservation.status)) return;
    if (!window.confirm('¿Cancelar esta reserva desde Administración?')) return;
    await cancelGymusik({ db, appId, reservation, admin: true });
  };

  if (loading) return <div className="bg-white rounded-3xl border border-zinc-200 p-10 text-center font-black uppercase tracking-widest text-zinc-400">Cargando Gymusik…</div>;

  return (
    <div className="space-y-6">
      {message && <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[200] bg-black text-white px-6 py-3 rounded-full shadow-2xl text-xs font-black uppercase tracking-widest">{message}</div>}
      <div className={`rounded-3xl p-6 md:p-8 border-2 ${config.active ? 'bg-emerald-950 border-emerald-800 text-white' : 'bg-zinc-950 border-zinc-800 text-white'}`}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div><p className="text-[10px] font-black uppercase tracking-[.25em] text-emerald-400">Estado general del servicio</p><h2 className="text-3xl font-black uppercase tracking-tight mt-1">Gymusik</h2><p className="text-sm font-medium text-zinc-300 mt-2 max-w-2xl">Estos controles afectan a todo Gymusik. La publicación de cada fecha se gestiona individualmente en su sesión.</p></div>
          <div className="flex flex-col sm:flex-row gap-2">
            <button onClick={() => setPreenrollmentOpen(!config.preenrollmentOpen)} className={`px-6 py-4 rounded-2xl text-xs font-black uppercase tracking-widest ${config.preenrollmentOpen ? 'bg-amber-300 text-amber-950' : 'bg-white/10 text-white hover:bg-white/20'}`}>{config.preenrollmentOpen ? 'Preinscripciones abiertas · cerrar' : 'Abrir preinscripciones'}</button>
            <button onClick={() => setServiceActive(!config.active)} className={`px-6 py-4 rounded-2xl text-xs font-black uppercase tracking-widest ${config.active ? 'bg-white text-emerald-900' : 'bg-emerald-500 text-emerald-950'}`}>{config.active ? 'Servicio activo · pausar' : 'Activar servicio'}</button>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mt-6">
          <div className="bg-white/10 p-4 rounded-2xl"><span className="block text-2xl font-black">{activeMembers.length}</span><span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Miembros activos</span></div>
          <div className="bg-white/10 p-4 rounded-2xl"><span className="block text-2xl font-black">{formationMembers.length}/{config.minimumMembers}</span><span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Para apertura</span></div>
          <div className="bg-white/10 p-4 rounded-2xl"><span className="block text-2xl font-black">{sessions.filter(item => item.status === 'published').length}</span><span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Sesiones publicadas</span></div>
          <div className="bg-white/10 p-4 rounded-2xl"><span className="block text-2xl font-black">{config.monthlyCredits}</span><span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Créditos al mes</span></div>
          <div className="bg-white/10 p-4 rounded-2xl"><span className="block text-2xl font-black">{conservativeMonthlyIncome.toFixed(0)} €</span><span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Ingreso conservador</span></div>
          <div className={`p-4 rounded-2xl ${conservativeMargin >= 0 ? 'bg-emerald-400/20' : 'bg-red-400/20'}`}><span className="block text-2xl font-black">{conservativeMargin.toFixed(0)} €</span><span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">Margen sobre profesor</span></div>
        </div>
        <p className="mt-3 text-[10px] font-bold text-zinc-400 leading-relaxed">Estimación prudente: todos los miembros a {config.studentPrice} €, {config.monthlyCredits} sesiones mensuales y coste docente de {Number(settings.costeEmpresa || 0).toFixed(2)} €/h. Umbral económico recomendado: {economicMinimum || '—'} miembros (coste del profesor cubierto y una cuota adicional).</p>
        {missingMembers === 0 && !config.active && <div className="mt-5 p-4 bg-amber-300 text-amber-950 rounded-2xl flex items-center gap-3 font-black text-xs uppercase tracking-widest"><AlertCircle className="w-5 h-5"/> Ya se ha alcanzado el mínimo. Puedes gestionar el cobro en Tadosi y activar el servicio.</div>}
      </div>

      <details className="bg-white border border-zinc-200 rounded-3xl p-6 shadow-sm">
        <summary className="cursor-pointer list-none flex items-center justify-between"><div><h3 className="font-black uppercase tracking-tight text-lg">Configuración</h3><p className="text-xs font-bold text-zinc-400 mt-1">Precios, créditos y umbral de activación</p></div><ChevronDown className="w-5 h-5 text-zinc-400"/></summary>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 mt-6">
          {[['Precio alumno', 'studentPrice'], ['Precio externo', 'externalPrice'], ['Créditos mensuales', 'monthlyCredits'], ['Mínimo de miembros', 'minimumMembers'], ['Cancelación gratuita (h)', 'cancellationHours']].map(([label, field]) => <label key={field} className="text-[10px] font-black uppercase tracking-widest text-zinc-500">{label}<input type="number" min="0" value={configDraft[field]} onChange={event => setConfigDraft(previous => ({ ...previous, [field]: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl text-sm font-black outline-none focus:border-emerald-500"/></label>)}
        </div>
        <div className="mt-4 p-4 bg-emerald-50 border border-emerald-100 rounded-2xl"><p className="text-[10px] font-black uppercase tracking-widest text-emerald-800">Instrumentos sincronizados con Configuración</p><p className="text-xs font-bold text-emerald-700 mt-2">{configuredInstruments.join(' · ') || 'No hay instrumentos configurados'}</p><p className="text-[10px] font-medium text-emerald-700 mt-2">Para añadir o retirar instrumentos, utiliza Admin → Configuración → Oferta de instrumentos.</p></div>
        <button disabled={saving} onClick={saveConfig} className="mt-5 px-5 py-3 bg-black text-white rounded-xl text-[10px] font-black uppercase tracking-widest inline-flex items-center gap-2"><Save className="w-4 h-4"/> Guardar configuración</button>
      </details>

      <div className="grid xl:grid-cols-5 gap-6">
        <section className="xl:col-span-2 bg-white border border-zinc-200 rounded-3xl p-6 shadow-sm">
          <h3 className="text-lg font-black uppercase tracking-tight">Añadir preinscripción manual</h3><p className="text-xs font-bold text-zinc-400 mt-1">Para solicitudes recibidas fuera del área de alumno. El cobro y la activación se confirman después manualmente.</p>
          <input value={memberSearch} onChange={event => { setMemberSearch(event.target.value); setMemberStudentId(''); }} placeholder="Buscar alumno o usuario" className="mt-5 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold outline-none"/>
          <select value={memberStudentId} onChange={event => setMemberStudentId(event.target.value)} className="mt-3 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"><option value="">Seleccionar usuario…</option>{selectableStudents.slice(0, 80).map(student => <option key={student.id} value={student.id}>{student.name} · {student.email}</option>)}</select>
          <label className="block mt-3 text-[10px] font-black uppercase tracking-widest text-zinc-500">Interés principal (opcional)<select value={memberInstrument} onChange={event => setMemberInstrument(event.target.value)} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold normal-case tracking-normal"><option value="">Sin preferencia · acceso libre</option>{configuredInstruments.map(instrument => <option key={instrument}>{instrument}</option>)}</select></label>
          <button onClick={addMember} className="mt-4 w-full py-3 bg-emerald-600 text-white rounded-xl text-[10px] font-black uppercase tracking-widest inline-flex justify-center items-center gap-2"><Plus className="w-4 h-4"/> Añadir</button>
          <p className="mt-4 text-[10px] font-bold text-zinc-400 leading-relaxed">Para una persona externa, crea primero su ficha con «Alta solo servicios» en el CRM y después añádela aquí.</p>
        </section>
        <section className="xl:col-span-3 bg-white border border-zinc-200 rounded-3xl overflow-hidden shadow-sm">
          <div className="p-5 border-b border-zinc-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div><h3 className="text-lg font-black uppercase tracking-tight">Miembros</h3><p className="text-xs font-bold text-zinc-400 mt-1">Activa únicamente después de confirmar el cobro.</p></div><select value={memberFilter} onChange={event => setMemberFilter(event.target.value)} className="p-2.5 bg-zinc-50 border border-zinc-200 rounded-xl text-[10px] font-black uppercase"><option value="all">Todos</option>{Object.entries(GYMUSIK_MEMBER_STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
          <div className="max-h-[520px] overflow-y-auto">{visibleMembers.length === 0 ? <p className="p-10 text-center text-xs font-black uppercase tracking-widest text-zinc-400">Sin miembros todavía.</p> : visibleMembers.map(member => <div key={member.id} className="p-4 border-b last:border-0 border-zinc-100"><div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div><p className="font-black">{memberName(member, students)}</p><p className="text-xs font-bold text-zinc-400 mt-1">{member.studentEmail} · {member.instrument && member.instrument !== 'Acceso libre' ? `Interés: ${member.instrument}` : 'Acceso a todos los instrumentos'} · {member.isCurrentStudent !== false ? `${config.studentPrice} € alumno` : `${config.externalPrice} € externo`}</p></div><div className="flex items-center gap-2"><select value={member.status || 'preenrolled'} onChange={event => changeMemberStatus(member, event.target.value)} className={`px-3 py-2 rounded-xl border text-[9px] font-black uppercase tracking-widest ${statusStyle[member.status] || statusStyle.preenrolled}`}>{Object.entries(GYMUSIK_MEMBER_STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button onClick={() => removeMember(member)} className="p-2.5 rounded-xl bg-red-50 text-red-600 hover:bg-red-600 hover:text-white"><Trash2 className="w-4 h-4"/></button></div></div></div>)}</div>
        </section>
      </div>

      <form onSubmit={saveSession} className="bg-white border border-zinc-200 rounded-3xl p-6 shadow-sm">
        <div className="flex items-center justify-between gap-4"><div><h3 className="text-xl font-black uppercase tracking-tight">{editingSessionId ? 'Editar sesión' : 'Nueva sesión'}</h3><p className="text-xs font-bold text-zinc-400 mt-1">La capacidad parte del aforo de la sala. Al guardar se comprobarán disponibilidad, profesor y espacio.</p></div>{editingSessionId && <button type="button" onClick={() => { setEditingSessionId(''); setRepeatWeekly(false); setSessionDraft(emptySession(centers, { ...config, instruments: configuredInstruments })); }} className="p-2 bg-zinc-100 rounded-full"><X className="w-4 h-4"/></button>}</div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Instrumento<select value={sessionDraft.instrument} onChange={event => setSessionDraft(previous => ({ ...previous, instrument: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold">{editingSessionId && !configuredInstruments.includes(sessionDraft.instrument) && <option value={sessionDraft.instrument} disabled>{sessionDraft.instrument} (sesión existente)</option>}{configuredInstruments.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Fecha<input type="date" value={sessionDraft.date} onChange={event => setSessionDraft(previous => ({ ...previous, date: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"/></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Hora<input type="time" value={sessionDraft.time} onChange={event => setSessionDraft(previous => ({ ...previous, time: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"/></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Duración<input type="number" min="15" step="15" value={sessionDraft.duration} onChange={event => setSessionDraft(previous => ({ ...previous, duration: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"/></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Sede<select value={sessionDraft.centerId} onChange={event => updateSessionLocation(event.target.value)} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold">{activeCenters.map(center => <option key={center.id} value={center.id}>{center.name}</option>)}</select></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Sala<select value={sessionDraft.roomId} onChange={event => updateSessionRoom(event.target.value)} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold">{availableRooms.map(room => <option key={room.id} value={room.id}>{room.name} · aforo {room.capacity || '—'}</option>)}</select></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Aforo Gymusik<input type="number" min="1" value={sessionDraft.capacity} onChange={event => setSessionDraft(previous => ({ ...previous, capacity: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"/></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Profesor<select value={sessionDraft.teacherName} onChange={event => updateSessionTeacher(event.target.value)} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"><option value="">Seleccionar…</option>{(settings.teachersList || []).map(name => <option key={name}>{name}</option>)}</select></label>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Nivel<select value={sessionDraft.level || 'Todos los niveles'} onChange={event => setSessionDraft(previous => ({ ...previous, level: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"><option>Todos los niveles</option><option>Iniciación</option><option>Básico</option><option>Intermedio</option><option>Avanzado</option></select></label>
        </div>
        <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mt-4">Título<input value={sessionDraft.title} onChange={event => setSessionDraft(previous => ({ ...previous, title: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-bold"/></label>
        <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mt-4">Contenido y objetivos<textarea rows="4" value={sessionDraft.content} onChange={event => setSessionDraft(previous => ({ ...previous, content: event.target.value }))} placeholder="Ej.: cambios entre acordes abiertos, ritmo de corcheas y repetición por bloques" className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-medium resize-y"/></label>
        <div className="grid sm:grid-cols-2 gap-4 mt-4"><label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Material necesario<input value={sessionDraft.material || ''} onChange={event => setSessionDraft(previous => ({ ...previous, material: event.target.value }))} placeholder="Ej.: traer guitarra; baquetas disponibles" className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-medium normal-case tracking-normal"/></label><label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Requisitos previos<input value={sessionDraft.requirements || ''} onChange={event => setSessionDraft(previous => ({ ...previous, requirements: event.target.value }))} placeholder="Ej.: ninguno; conocer acordes abiertos" className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-medium normal-case tracking-normal"/></label></div>
        <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mt-4">Indicaciones internas para el profesor<textarea rows="2" value={sessionDraft.teacherNotes} onChange={event => setSessionDraft(previous => ({ ...previous, teacherNotes: event.target.value }))} className="mt-1 w-full p-3 bg-zinc-50 border-2 border-zinc-200 rounded-xl font-medium resize-y"/></label>
        {!editingSessionId && <div className="mt-5 p-4 bg-violet-50 border border-violet-200 rounded-2xl">
          <label className="flex items-center gap-3 cursor-pointer"><input type="checkbox" checked={repeatWeekly} onChange={event => setRepeatWeekly(event.target.checked)} className="w-4 h-4 accent-violet-600"/><span className="text-xs font-black uppercase tracking-widest text-violet-900">Repetir semanalmente</span></label>
          {repeatWeekly && <div className="grid sm:grid-cols-2 gap-4 mt-4">
            <label className="text-[10px] font-black uppercase tracking-widest text-violet-800">Número de sesiones<input type="number" min="2" max="12" value={repeatCount} onChange={event => setRepeatCount(event.target.value)} className="mt-1 w-full p-3 bg-white border-2 border-violet-200 rounded-xl font-bold"/></label>
            <label className="flex items-center gap-3 sm:mt-5 cursor-pointer"><input type="checkbox" checked={publishRepeatedSessions} onChange={event => setPublishRepeatedSessions(event.target.checked)} className="w-4 h-4 accent-violet-600"/><span className="text-[10px] font-black uppercase tracking-widest text-violet-800">Publicarlas directamente</span></label>
            <p className="sm:col-span-2 text-[10px] font-bold text-violet-700">Se crearán {Math.min(12, Math.max(2, Math.trunc(Number(repeatCount) || 4)))} sesiones independientes, empezando el {displayDate(sessionDraft.date)} y manteniendo el mismo día de la semana y la misma hora.</p>
          </div>}
        </div>}
        <button type="submit" disabled={saving} className="mt-5 px-6 py-3 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest inline-flex items-center gap-2 disabled:opacity-50"><Save className="w-4 h-4"/> {saving ? 'Guardando…' : repeatWeekly && !editingSessionId ? 'Crear sesiones' : 'Guardar sesión'}</button>
      </form>

      <section className="space-y-4">
        <div className="flex items-center justify-between"><div><h3 className="text-xl font-black uppercase tracking-tight">Sesiones</h3><p className="text-xs font-bold text-zinc-400 mt-1">Publica las fechas que quieras ofrecer; cada reserva consume un crédito del mes correspondiente.</p></div><span className="bg-violet-100 text-violet-800 px-3 py-1.5 rounded-xl text-xs font-black">{sessions.length}</span></div>
        {sessions.length === 0 ? <div className="bg-white border-2 border-dashed border-zinc-200 rounded-3xl p-10 text-center text-xs font-black uppercase tracking-widest text-zinc-400">Todavía no hay sesiones.</div> : sessions.map(session => {
          const sessionReservations = reservations.filter(item => item.sessionId === session.id && item.status !== 'cancelled');
          const confirmed = sessionReservations.filter(item => ['confirmed', 'attended', 'no_show'].includes(item.status));
          const waitlist = sessionReservations.filter(item => item.status === 'waitlist').sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
          const expanded = expandedSessionId === session.id;
          const resourceIssues = getInactiveResourceIssues(session);
          return <article key={session.id} className="bg-white border border-zinc-200 rounded-3xl shadow-sm overflow-hidden"><div className="p-5"><div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4"><div><div className="flex flex-wrap gap-2"><span className={`px-2.5 py-1 border rounded-lg text-[9px] font-black uppercase tracking-widest ${statusStyle[session.status] || statusStyle.draft}`}>{GYMUSIK_SESSION_STATUSES[session.status] || session.status}</span><span className="px-2.5 py-1 bg-black text-white rounded-lg text-[9px] font-black uppercase tracking-widest">Gymusik · {session.instrument}</span><span className="px-2.5 py-1 bg-violet-100 text-violet-800 rounded-lg text-[9px] font-black uppercase tracking-widest">{session.level || 'Todos los niveles'}</span>{session.promotionPending && <span className="px-2.5 py-1 bg-amber-100 text-amber-800 rounded-lg text-[9px] font-black uppercase tracking-widest">Plaza libre con espera</span>}{resourceIssues.length > 0 && <span className="px-2.5 py-1 bg-red-100 text-red-700 border border-red-200 rounded-lg text-[9px] font-black uppercase tracking-widest">Reasignación necesaria</span>}</div><h4 className="font-black text-lg mt-2">{session.title || 'Sesión Gymusik'}</h4><p className="text-sm font-medium text-zinc-500 mt-1">{session.content}</p>{resourceIssues.length > 0 && <div className="mt-3 p-3 bg-red-50 border border-red-100 rounded-xl text-xs font-bold text-red-700">{resourceIssues.join(' ')}</div>}{(session.material || session.requirements) && <p className="text-xs font-bold text-zinc-400 mt-2">{session.material ? `Material: ${session.material}` : ''}{session.material && session.requirements ? ' · ' : ''}{session.requirements ? `Requisitos: ${session.requirements}` : ''}</p>}<div className="flex flex-wrap gap-4 mt-4 text-[10px] font-black uppercase tracking-widest text-zinc-500"><span className="flex items-center gap-1"><Calendar className="w-4 h-4"/>{displayDate(session.date)} · {session.time}h</span><span className="flex items-center gap-1"><MapPin className="w-4 h-4"/>{session.sede} · {session.sala}</span><span className="flex items-center gap-1"><Users className="w-4 h-4"/>{confirmed.length}/{session.capacity} · espera {waitlist.length}</span><span className="flex items-center gap-1"><Music className="w-4 h-4"/>{session.teacherName}</span></div></div><div className="flex flex-wrap gap-2"><select value={session.status || 'draft'} onChange={event => changeSessionStatus(session, event.target.value)} className="px-3 py-2 bg-zinc-50 border border-zinc-200 rounded-xl text-[9px] font-black uppercase">{Object.entries(GYMUSIK_SESSION_STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button onClick={() => editSession(session)} className="p-2.5 bg-violet-50 text-violet-700 rounded-xl"><Edit3 className="w-4 h-4"/></button><button onClick={() => deleteSession(session)} className="p-2.5 bg-red-50 text-red-600 rounded-xl"><Trash2 className="w-4 h-4"/></button></div></div><button onClick={() => setExpandedSessionId(expanded ? '' : session.id)} className="w-full border-t border-zinc-100 mt-5 pt-4 flex items-center justify-center gap-2 text-[10px] font-black uppercase tracking-widest text-zinc-500">Asistentes y espera ({sessionReservations.length}) {expanded ? <ChevronUp className="w-4 h-4"/> : <ChevronDown className="w-4 h-4"/>}</button></div>{expanded && <div className="bg-zinc-50 border-t border-zinc-200 p-4 space-y-2">{sessionReservations.length === 0 ? <p className="py-5 text-center text-xs font-black uppercase tracking-widest text-zinc-400">Sin reservas.</p> : sessionReservations.map(reservation => <div key={reservation.id} className="bg-white border border-zinc-200 rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div><p className="font-black text-sm">{reservation.studentName || 'Usuario'}</p><p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">{reservation.status === 'waitlist' ? 'Lista de espera' : reservation.status} · {reservation.studentEmail}</p></div><div className="flex gap-2">{reservation.status === 'waitlist' && <button onClick={() => promoteReservation(reservation).catch(error => alert(error.message))} className="px-3 py-2 bg-emerald-50 text-emerald-700 rounded-lg text-[9px] font-black uppercase"><UserCheck className="w-3 h-3 inline"/> Promocionar</button>}{['confirmed', 'waitlist'].includes(reservation.status) && <button onClick={() => cancelReservation(reservation)} className="px-3 py-2 bg-red-50 text-red-600 rounded-lg text-[9px] font-black uppercase">Cancelar</button>}</div></div>)}</div>}</article>;
        })}
      </section>
    </div>
  );
}
