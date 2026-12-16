import { useEffect, useState } from 'react';
import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { StickyNote } from 'lucide-react';

const maxLength = 4000;

export default function ClassInternalNotes({ db, classPath }) {
  const [open, setOpen] = useState(false);
  const [savedText, setSavedText] = useState(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    getDoc(doc(db, classPath, 'privateNotes', 'internal'))
      .then(snapshot => {
        if (!active) return;
        const value = snapshot.data()?.text || '';
        setSavedText(value);
        setText(value);
      })
      .catch(() => {
        if (active) setError('No se pudieron cargar las anotaciones. Vuelve a abrir la clase para reintentar.');
      });
    return () => { active = false; };
  }, [db, classPath]);

  async function save(event) {
    event.preventDefault();
    const value = text.trim();
    if (savedText === null || saving || value === savedText) return;
    const ref = doc(db, classPath, 'privateNotes', 'internal');
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      await runTransaction(db, async transaction => {
        const currentText = (await transaction.get(ref)).data()?.text || '';
        if (currentText === value) return;
        if (currentText !== savedText) {
          throw new Error('Otra persona ha actualizado la anotación. Copia tu borrador y vuelve a abrir la clase.');
        }
        transaction.set(ref, { text: value, updatedAt: serverTimestamp() });
      });
      setSavedText(value);
      setText(value);
      setSaved(true);
    } catch (cause) {
      setError(cause?.code ? 'No se pudo guardar la anotación. Vuelve a intentarlo.' : cause.message);
    } finally {
      setSaving(false);
    }
  }

  return <div className="relative shrink-0">
    <button type="button" aria-label="Anotaciones internas de la clase" title="Anotaciones internas de la clase"
      aria-expanded={open} onClick={() => setOpen(value => !value)}
      className="relative grid h-10 w-10 place-items-center rounded-lg border border-zinc-200 bg-white text-slate-700 hover:bg-zinc-100 aria-expanded:bg-zinc-100">
      <StickyNote className="h-4 w-4" aria-hidden="true" />
      {savedText && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-indigo-500" aria-hidden="true" />}
    </button>
    {open && <form onSubmit={save} className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-3rem)] space-y-3 rounded-xl border border-zinc-200 bg-white p-3 shadow-xl">
      <label className="block text-sm font-bold text-slate-800">
        Anotaciones internas de la clase
        <textarea rows={4} maxLength={maxLength} value={text} disabled={savedText === null || saving}
          onChange={event => { setText(event.target.value); setSaved(false); }}
          className="mt-2 block w-full resize-y rounded-lg border border-zinc-300 p-2 text-sm font-normal text-slate-800" />
      </label>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {savedText === null && !error && <p role="status" className="text-xs text-slate-600">Cargando anotaciones…</p>}
      {saved && <p role="status" className="text-xs text-emerald-700">Anotación guardada.</p>}
      <button type="submit" disabled={savedText === null || saving || text.trim() === savedText}
        className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
        {saving ? 'Guardando…' : 'Guardar'}
      </button>
    </form>}
  </div>;
}
