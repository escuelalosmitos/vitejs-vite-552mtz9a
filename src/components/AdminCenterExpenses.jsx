import { useState } from 'react';
import { doc, runTransaction } from 'firebase/firestore';
import { MapPin, Plus, Save, Trash2 } from 'lucide-react';
import { formatBiMoney, getCenterExpenseLines, getExpenseLinesTotal, sameCenterExpenseLines } from './biExpenses.js';

export default function AdminCenterExpenses({ db, appId, centers, expensesByCenter }) {
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  function edit(center, change) {
    setMessage(null);
    setDrafts(previous => {
      const baseline = expensesByCenter[center.id] ?? null;
      const current = previous[center.id] || { baseline, lines: getCenterExpenseLines(center, expensesByCenter) };
      return { ...previous, [center.id]: { ...current, lines: change(current.lines) } };
    });
  }

  async function save(event) {
    event.preventDefault();
    const changes = Object.entries(drafts);
    if (!changes.length || saving) return;

    const updates = {};
    for (const [id, { lines }] of changes) {
      updates[id] = [];
      for (const line of lines) {
        const name = line.name.trim();
        const value = Number(line.amount);
        if (!name || line.amount === '' || !Number.isSafeInteger(Math.round(value * 100)) || value <= 0) {
          setMessage({ error: true, text: 'Introduce un concepto y un importe mayor de cero en cada gasto.' });
          return;
        }
        updates[id].push({ id: line.id, name, amount: Math.round(value * 100) / 100 });
      }
    }

    setSaving(true);
    setMessage(null);
    try {
      const reference = doc(db, 'artifacts', appId, 'roleData', 'centerExpenses');
      const saved = await runTransaction(db, async transaction => {
        const current = (await transaction.get(reference)).data()?.byCenter || {};
        for (const [id, draft] of changes) {
          if (!sameCenterExpenseLines(current[id] ?? null, draft.baseline)) return false;
        }
        transaction.set(reference, { byCenter: { ...current, ...updates } }, { mergeFields: ['byCenter'] });
        return true;
      });
      if (saved) {
        setDrafts({});
        setMessage({ error: false, text: 'Gastos por sede guardados.' });
      } else {
        setMessage({ error: true, text: 'Estos gastos han cambiado en otra sesión. Revisa los importes antes de guardar.' });
      }
    } catch (error) {
      console.error('Error al guardar los gastos por sede:', error);
      setMessage({ error: true, text: 'No se han podido guardar los gastos. Puedes volver a intentarlo.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="bg-white p-6 rounded-3xl border border-zinc-200 shadow-sm mt-6 space-y-4">
      <div>
        <h3 className="text-sm font-black uppercase tracking-widest text-slate-800 flex items-center gap-2"><MapPin className="w-5 h-5" /> Gastos por sede</h3>
        <p className="text-xs text-zinc-600 mt-2">Añade los gastos mensuales de cada local, como el alquiler y los suministros.</p>
      </div>
      {expensesByCenter === null ? (
        <p className="text-sm text-zinc-600">Cargando la configuración de gastos por sede…</p>
      ) : (
        <fieldset disabled={saving} className="space-y-4 min-w-0">
          <div className="grid gap-4 xl:grid-cols-2">
            {centers.map(center => {
              const lines = drafts[center.id]?.lines ?? getCenterExpenseLines(center, expensesByCenter);
              return (
                <section key={center.id} className="min-w-0 bg-zinc-50 border border-zinc-200 rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h4 className="font-black text-slate-800">{center.name}</h4>
                    <p className="text-sm font-bold text-slate-700">{formatBiMoney(getExpenseLinesTotal(lines))}/mes</p>
                  </div>
                  {center.status !== 'active' && <p className="text-xs text-zinc-600">El BI incorpora estos gastos cuando la sede está activa.</p>}
                  {lines.map(line => (
                    <div key={line.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
                      <input type="text" aria-label={`Concepto del gasto de ${center.name}`} placeholder="Concepto"
                        value={line.name} required
                        onChange={event => {
                          const name = event.target.value;
                          edit(center, current => current.map(item => item.id === line.id ? { ...item, name } : item));
                        }}
                        className="col-span-2 sm:col-span-1 w-full min-w-0 border border-zinc-300 rounded-lg bg-white px-3 py-2 text-sm" />
                      <input type="number" step="0.01" min="0.01" aria-label={`Importe mensual en euros de ${line.name || center.name}`} placeholder="€/mes"
                        value={line.amount} required
                        onChange={event => {
                          const amount = event.target.value;
                          edit(center, current => current.map(item => item.id === line.id ? { ...item, amount } : item));
                        }}
                        className="w-full min-w-0 border border-zinc-300 rounded-lg bg-white px-3 py-2 text-sm text-right" />
                      <button type="button" aria-label={`Quitar ${line.name || 'gasto'} de ${center.name}`}
                        className="p-2 rounded-lg text-rose-700 hover:bg-rose-100"
                        onClick={() => edit(center, current => current.filter(item => item.id !== line.id))}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <button type="button" className="inline-flex items-center gap-1 text-sm font-bold text-slate-800 hover:underline"
                    onClick={() => {
                      const id = crypto.randomUUID();
                      edit(center, current => [...current, { id, name: '', amount: '' }]);
                    }}>
                    <Plus className="w-4 h-4" /> Añadir gasto
                  </button>
                </section>
              );
            })}
          </div>
          {Object.keys(drafts).length > 0 && (
            <div className="flex flex-wrap gap-3">
              <button type="submit" className="inline-flex items-center gap-2 bg-black text-white rounded-xl px-4 py-2 text-sm font-bold">
                <Save className="w-4 h-4" /> {saving ? 'Guardando…' : 'Guardar gastos por sede'}
              </button>
              <button type="button" onClick={() => { setDrafts({}); setMessage(null); }} className="rounded-xl border border-zinc-200 px-4 py-2 text-sm font-bold">Descartar cambios</button>
            </div>
          )}
        </fieldset>
      )}
      {message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-700'}>{message.text}</p>}
    </form>
  );
}
