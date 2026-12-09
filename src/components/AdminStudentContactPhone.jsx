import { useEffect, useState } from 'react';
import { doc, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';
import { MessageCircle, Pencil } from 'lucide-react';
import { buildContactWhatsAppUrl, normalizeContactPhone, studentContactPhonePath } from './studentContactPhoneUtils.js';

export default function AdminStudentContactPhone({ db, appId, studentId }) {
  const [phone, setPhone] = useState('');
  const [ready, setReady] = useState(false);
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => onSnapshot(doc(db, studentContactPhonePath(appId, studentId)), snapshot => {
    setPhone(snapshot.data()?.phone || '');
    setReady(true);
  }, () => {
    setReady(false);
    setError('No se pudo consultar el teléfono.');
  }), [db, appId, studentId]);

  const save = async event => {
    event.preventDefault();
    if (!ready || !editor || saving) return;
    const number = normalizeContactPhone(editor.value);
    if (number === null) {
      setError('Introduce un número válido. Para números extranjeros, incluye el prefijo del país.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      const ref = doc(db, studentContactPhonePath(appId, studentId));
      await runTransaction(db, async tx => {
        const current = await tx.get(ref);
        if ((current.data()?.phone || '') !== editor.original) {
          throw new Error('El teléfono ha cambiado. Cierra el editor y vuelve a abrirlo.');
        }
        tx.set(ref, { phone: number, updatedAt: serverTimestamp() }, { merge: true });
      });
      setEditor(null);
    } catch (saveError) {
      setError(saveError.message || 'No se pudo guardar el teléfono.');
    } finally { setSaving(false); }
  };

  const whatsappUrl = buildContactWhatsAppUrl(phone);
  return (
    <div className="mt-2 text-xs">
      {ready && !editor && <div className="flex flex-wrap items-center gap-2">
        {whatsappUrl
          ? <a href={whatsappUrl} target="_blank" rel="noopener noreferrer" aria-label={`Abrir WhatsApp con ${phone}`} className="inline-flex items-center gap-1.5 font-bold text-emerald-300 hover:underline">
              <MessageCircle className="h-4 w-4" aria-hidden="true"/>{phone}
            </a>
          : <span className="text-zinc-400">Sin teléfono de contacto</span>}
        <button type="button" onClick={() => { setError(''); setEditor({ original: phone, value: phone }); }} aria-label={phone ? 'Editar teléfono de contacto' : 'Añadir teléfono de contacto'} className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 font-bold hover:bg-zinc-800">
          <Pencil className="h-3 w-3" aria-hidden="true"/>{phone ? 'Editar' : 'Añadir'}
        </button>
      </div>}
      {editor && <form onSubmit={save} className="space-y-2">
        <label className="block font-bold">Teléfono de contacto (opcional)
          <input type="tel" autoComplete="off" maxLength={32} value={editor.value} onChange={event => setEditor({ ...editor, value: event.target.value })} className="mt-1 block w-full min-w-0 rounded-lg bg-white p-2 text-slate-900"/>
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={!ready || saving} className="rounded-lg bg-white px-3 py-1.5 font-bold text-black disabled:opacity-50">{saving ? 'Guardando…' : 'Guardar'}</button>
          <button type="button" disabled={saving} onClick={() => { setEditor(null); setError(''); }} className="px-2 py-1.5 font-bold">Cancelar</button>
        </div>
      </form>}
      {error && <p role="alert" className="mt-1 text-amber-300">{error}</p>}
    </div>
  );
}
