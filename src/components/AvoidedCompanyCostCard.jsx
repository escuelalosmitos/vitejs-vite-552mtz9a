import { useRef, useState } from 'react';
import { collection, doc, setDoc } from 'firebase/firestore';
import { Timer } from 'lucide-react';
import { formatSchoolTimestamp } from './schoolWorkflowUtils.js';

const formatHours = value => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(value);
const formatEuros = value => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(value);
const sign = value => value > 0 ? '+' : '';

export default function AvoidedCompanyCostCard({ db, appId, email, month, value, adjustments, status }) {
  const [direction, setDirection] = useState('subtract');
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef('');

  async function save(event) {
    event.preventDefault();
    if (saving || status !== 'ready') return;
    const quantity = hours.trim();
    const minutes = /^\d+(?:[.,]\d+)?$/.test(quantity) ? Math.round(Number(quantity.replace(',', '.')) * 60) : 0;
    if (!Number.isSafeInteger(minutes) || minutes < 1 || !reason.trim()) {
      setError('Indica una duración de al menos un minuto y el motivo del ajuste.');
      return;
    }

    setSaving(true);
    setError('');
    requestId.current ||= crypto.randomUUID();
    try {
      const row = doc(collection(db, 'artifacts', appId, 'biMonthlySnapshots', month, 'avoidedCostAdjustments'), requestId.current);
      await setDoc(row, {
        minutes: direction === 'subtract' ? -minutes : minutes,
        reason: reason.trim(),
        createdAt: new Date().toISOString(),
        createdBy: email || 'admin'
      });
      requestId.current = '';
      setHours('');
      setReason('');
    } catch (failure) {
      console.error('Error al registrar un ajuste de coste evitado', failure);
      setError('No se pudo guardar el ajuste. Vuelve a intentarlo.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="admin-bi-avoided bg-amber-50 border border-amber-200 p-6 rounded-3xl shadow-sm flex flex-col gap-3">
      <div className="flex items-center gap-2 text-amber-700"><Timer className="w-5 h-5"/><h3 className="text-xs font-black uppercase tracking-widest">Coste empresarial evitado</h3></div>
      <p className="text-4xl font-black text-amber-900 tracking-tighter">{formatEuros(value.amount)}</p>
      <p className="text-xs font-bold text-amber-900">
        {formatHours(value.automaticHours)} h automáticas · {sign(value.adjustmentHours)}{formatHours(value.adjustmentHours)} h de ajustes · {formatHours(value.hours)} h netas
      </p>
      {value.holidayHours > 0 && <p className="text-xs text-amber-800">
        {formatHours(value.holidayHours)} h incluidas por festivos · {value.holidaySessions} {value.holidaySessions === 1 ? 'clase' : 'clases'}
      </p>}
      <p className="text-xs text-amber-800">{value.records || 0} registros de asistencia · {formatEuros(value.companyHourlyCost)} por hora</p>
      {status === 'loading' && <p role="status" className="text-xs text-amber-900">Cargando ajustes del mes…</p>}
      {status === 'error' && <p role="alert" className="text-xs text-red-700">No se han podido comprobar los ajustes del mes.</p>}
      {month && <details className="border-t border-amber-200 pt-3">
        <summary className="cursor-pointer text-sm font-bold text-amber-950">Ajustes del mes</summary>
        <form className="mt-4 grid gap-2 text-sm" onSubmit={save}>
          <div className="grid grid-cols-2 gap-2">
            <label className="font-bold">Operación
              <select className="block w-full rounded-lg border p-2" value={direction} disabled={saving}
                onChange={event => { requestId.current = ''; setDirection(event.target.value); }}>
                <option value="subtract">Restar horas</option><option value="add">Sumar horas</option>
              </select>
            </label>
            <label className="font-bold">Horas
              <input className="block w-full rounded-lg border p-2" inputMode="decimal" value={hours}
                onChange={event => { requestId.current = ''; setHours(event.target.value); }}
                placeholder="Ej. 1,5" required disabled={saving} />
            </label>
          </div>
          <label className="font-bold">Motivo
            <input className="block w-full rounded-lg border p-2" value={reason} maxLength={300}
              onChange={event => { requestId.current = ''; setReason(event.target.value); }}
              required disabled={saving} />
          </label>
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <button type="submit" className="rounded-lg bg-amber-900 px-4 py-2 font-bold text-white disabled:opacity-50" disabled={saving || status !== 'ready'}>
            {saving ? 'Guardando…' : 'Registrar ajuste'}
          </button>
        </form>
        {adjustments.length > 0 && <ul className="mt-4 divide-y divide-amber-200 text-xs">
          {adjustments.map(item => <li key={item.id} className="py-2">
            <p className="font-bold">{sign(item.minutes)}{formatHours(item.minutes / 60)} h · {item.reason}</p>
            <p className="mt-1 text-amber-800">{formatSchoolTimestamp(item.createdAt)}</p>
          </li>)}
        </ul>}
      </details>}
    </div>
  );
}
