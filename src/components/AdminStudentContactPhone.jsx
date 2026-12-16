import { useEffect, useState } from 'react';
import { doc, onSnapshot, runTransaction } from 'firebase/firestore';
import { MessageCircle, Pencil } from 'lucide-react';
import { buildContactWhatsAppUrl, contactSyncCollection, normalizeContactPhone, studentContactPhonePath } from './studentContactPhoneUtils.js';
import { contactPhoneData, invalidContactPhoneMessage } from './adminStudentContactStore.js';

const reviewLabels = {
  shared_phone: 'El número se usa en otra ficha.',
  existing_contact: 'Hay una coincidencia en la agenda que requiere comprobar el titular.',
  contact_changed: 'El contacto vinculado ha cambiado en Google.',
  uncertain_create: 'Google no confirmó el alta. Revisa si el contacto ya existe.',
  agenda_incomplete: 'No se pudo comprobar toda la agenda.',
  source_changed: 'El teléfono cambió fuera del editor del CRM.',
  student_unavailable: 'Comprueba que la ficha tenga nombre y esté activa.',
  account_mismatch: 'Comprueba la cuenta de Google vinculada.',
  authorization: 'Comprueba la autorización de Google.',
  retry_exhausted: 'Se agotaron los intentos automáticos.'
};

export function StudentContactPhoneField({ value, onChange }) {
  return <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500">
    Teléfono de contacto (opcional)
    <input type="tel" autoComplete="off" maxLength={32} value={value}
      onChange={event => onChange(event.target.value)}
      className="mt-1 block w-full rounded-xl border border-zinc-200 bg-white p-3 text-sm font-bold text-slate-900 focus:border-indigo-500" />
  </label>;
}

export default function AdminStudentContactPhone({ db, appId, studentId }) {
  const [contact, setContact] = useState(null);
  const [ready, setReady] = useState(false);
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [agenda, setAgenda] = useState(null);
  const phone = contact?.phone || '';
  const hasAgendaHistory = Boolean(phone && contact?.crmSyncRequestedAt);
  const agendaForPhone = hasAgendaHistory && agenda?.requestedPhone === phone ? agenda : null;

  useEffect(() => onSnapshot(doc(db, studentContactPhonePath(appId, studentId)), snapshot => {
    setContact(snapshot.data() || null);
    setReady(true);
  }, () => {
    setReady(false);
    setError('No se pudo consultar el teléfono.');
  }), [db, appId, studentId]);
  useEffect(() => {
    if (!hasAgendaHistory) return undefined;
    return onSnapshot(doc(db, contactSyncCollection, studentId), snapshot => {
      setAgenda(snapshot.data() || null);
    }, () => setAgenda(null));
  }, [db, studentId, hasAgendaHistory]);

  const save = async event => {
    event.preventDefault();
    if (!ready || !editor || saving) return;
    const number = normalizeContactPhone(editor.value);
    if (number === null) {
      setError(invalidContactPhoneMessage);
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
        if (number !== editor.original) tx.set(ref, contactPhoneData(number), { merge: true });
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
      {agendaForPhone?.status === 'synced' && <p className="mt-1 text-zinc-400">Sincronizado con Google Contactos.</p>}
      {agendaForPhone?.status === 'pending' && <p className="mt-1 text-zinc-400">Sincronización con Google Contactos por confirmar.</p>}
      {agendaForPhone?.status === 'review' && <p className="mt-1 text-amber-300">
        Google Contactos pendiente de revisión. {reviewLabels[agendaForPhone.reason] || 'Comprueba la ficha y el contacto en la agenda.'}
      </p>}
    </div>
  );
}
