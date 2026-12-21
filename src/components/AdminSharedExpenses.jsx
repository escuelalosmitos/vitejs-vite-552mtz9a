import { useState } from 'react';
import { doc, runTransaction } from 'firebase/firestore';
import { Activity, Save } from 'lucide-react';
import { formatBiMoney, getSharedExpenseAllocation } from './biExpenses.js';

export default function AdminSharedExpenses({ db, appId, allocation, legacySettings, loading, loadError }) {
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const saved = getSharedExpenseAllocation(allocation, legacySettings);
  const inputs = draft?.inputs ?? saved;

  function edit(field, value) {
    setMessage(null);
    setDraft(previous => {
      const current = previous ?? { baseline: saved, fromLegacy: !allocation, otherEdited: false, inputs: saved };
      const next = { ...current.inputs, [field]: value };
      if (current.fromLegacy && !current.otherEdited && field === 'pacoMonthlySalary') {
        const salary = Math.max(0, Number(value) || 0);
        const previouslyIncluded = Math.min(salary, Math.max(0, current.baseline.otherMonthlyAmount));
        next.otherMonthlyAmount = Math.round((current.baseline.otherMonthlyAmount - previouslyIncluded) * 100) / 100;
      }
      return { ...current, inputs: next, otherEdited: current.otherEdited || field === 'otherMonthlyAmount' };
    });
  }

  async function save(event) {
    event.preventDefault();
    if (!draft || saving || loading || loadError) return;
    const otherCents = Math.round(Number(inputs.otherMonthlyAmount) * 100);
    const salaryCents = Math.round(Number(inputs.pacoMonthlySalary) * 100);
    if (!Number.isSafeInteger(otherCents) || !Number.isSafeInteger(salaryCents) || salaryCents < 0
      || !Number.isSafeInteger(otherCents + salaryCents)) {
      setMessage({ error: true, text: 'Introduce importes válidos y un sueldo mayor o igual a cero.' });
      return;
    }

    setSaving(true);
    setMessage(null);
    try {
      const reference = doc(db, 'artifacts', appId, 'roleData', 'centerExpenses');
      const settingsRef = doc(db, 'artifacts', appId, 'settings', 'global');
      const next = { otherMonthlyAmount: otherCents / 100, pacoMonthlySalary: salaryCents / 100, notes: inputs.notes };
      const written = await runTransaction(db, async transaction => {
        const current = (await transaction.get(reference)).data()?.sharedAllocation;
        const currentFromLegacy = !current;
        if (currentFromLegacy !== draft.fromLegacy) return false;
        const legacy = draft.fromLegacy ? (await transaction.get(settingsRef)).data() : undefined;
        const currentAllocation = getSharedExpenseAllocation(current, legacy);
        if (JSON.stringify(currentAllocation) !== JSON.stringify(draft.baseline)) return false;
        transaction.set(reference, { sharedAllocation: next }, { mergeFields: ['sharedAllocation'] });
        return true;
      });
      if (written) {
        setDraft(null);
        setMessage({ error: false, text: 'Gastos compartidos guardados.' });
      } else {
        setMessage({ error: true, text: 'Otra sesión ha cambiado estos gastos. Descarta los cambios y revisa los importes actuales.' });
      }
    } catch (error) {
      console.error('Error al guardar los gastos compartidos:', error);
      setMessage({ error: true, text: 'No se han podido guardar los gastos compartidos. Puedes volver a intentarlo.' });
    } finally {
      setSaving(false);
    }
  }

  const amountClass = 'w-24 rounded-lg border border-zinc-200 p-2 text-right text-sm font-bold focus:border-black';
  return (
    <form onSubmit={save} className="bg-white p-6 rounded-3xl border border-zinc-200 space-y-4">
      <h3 className="text-sm font-black uppercase tracking-widest text-slate-800 flex items-center gap-2">
        <Activity className="w-5 h-5" /> Gastos compartidos
      </h3>
      {loadError ? <p role="alert" className="text-sm text-rose-700">No se han podido consultar los gastos compartidos.</p>
        : loading ? <p role="status" className="text-sm text-zinc-600">Cargando los gastos compartidos…</p>
        : (
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            {!allocation && <p className="text-sm text-zinc-600">Si el sueldo ya está incluido en el importe anterior, al introducirlo se descontará de Otros gastos compartidos.</p>}
            <label className="flex flex-wrap gap-2 items-center justify-between bg-zinc-50 p-3 rounded-xl">
              <span>
                <span className="block text-sm font-bold">Sueldo mensual de Paco</span>
                <span className="block text-xs text-zinc-600">Se reparte por horas de docencia en cada sede.</span>
              </span>
              <span className="flex items-center gap-1">
                <input type="number" step="0.01" min="0" aria-label="Sueldo mensual de Paco" className={amountClass}
                  value={inputs.pacoMonthlySalary} onChange={event => edit('pacoMonthlySalary', event.target.value)} />
                <span aria-hidden="true">€</span>
              </span>
            </label>
            <label className="flex flex-wrap gap-2 items-center justify-between bg-zinc-50 p-3 rounded-xl">
              <span>
                <span className="block text-sm font-bold">Otros gastos compartidos</span>
                <span className="block text-xs text-zinc-600">Se reparten por ingresos de cada sede.</span>
              </span>
              <span className="flex items-center gap-1">
                <input type="number" step="0.01" aria-label="Otros gastos compartidos" className={amountClass}
                  value={inputs.otherMonthlyAmount} onChange={event => edit('otherMonthlyAmount', event.target.value)} />
                <span aria-hidden="true">€</span>
              </span>
            </label>
            <p className="flex flex-wrap justify-between gap-2 text-sm font-bold" aria-live="polite">
              <span>Total mensual</span>
              <span>{formatBiMoney(Number(inputs.otherMonthlyAmount) + Number(inputs.pacoMonthlySalary))}</span>
            </p>
            <label className="block text-xs font-bold text-zinc-600">
              Detalle de los gastos incluidos
              <textarea rows={3} value={inputs.notes} onChange={event => edit('notes', event.target.value)}
                className="block w-full mt-2 p-3 bg-zinc-50 border border-zinc-200 rounded-xl text-sm" />
            </label>
            {draft && <div className="flex flex-wrap gap-2">
              <button type="submit" className="inline-flex items-center gap-2 bg-black text-white rounded-xl px-4 py-2 text-sm font-bold">
                <Save className="w-4 h-4" /> {saving ? 'Guardando…' : 'Guardar gastos compartidos'}
              </button>
              <button type="button" className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-bold"
                onClick={() => { setDraft(null); setMessage(null); }}>Descartar cambios</button>
            </div>}
          </fieldset>
        )}
      {message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-700'}>{message.text}</p>}
    </form>
  );
}
