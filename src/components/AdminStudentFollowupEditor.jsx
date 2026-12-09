import { useEffect, useState } from 'react';
import { doc, getDocFromServer, runTransaction } from 'firebase/firestore';

export const isEditableStudentFollowup = (task = {}) => task.source === 'manual_admin'
  && Boolean(task.relatedStudentId)
  && ['seguimiento', 'incidencia_manual'].includes(task.type);

function readDraft(task, notes) {
  return {
    title: task.title || '',
    notes: notes?.details ?? task.details ?? '',
    studentVisible: Boolean(task.studentVisible),
    studentPortalTitle: task.studentPortalTitle || '',
    studentPortalMessage: task.studentPortalMessage || ''
  };
}

export default function AdminStudentFollowupEditor({ db, appId, gestionId, editorEmail, onClose, onSaved }) {
  const [original, setOriginal] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      getDocFromServer(doc(db, 'artifacts', appId, 'gestiones', gestionId)),
      getDocFromServer(doc(db, 'artifacts', appId, 'gestionPrivateNotes', gestionId))
    ]).then(([task, notes]) => {
      if (!active) return;
      if (!isEditableStudentFollowup(task.data())) throw new Error('Esta tarea ya no se puede editar.');
      const current = readDraft(task.data(), notes.data());
      setOriginal(current);
      setDraft(current);
    }).catch(loadError => { if (active) setError(loadError.message); });
    return () => { active = false; };
  }, [db, appId, gestionId]);

  const save = async event => {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setError('');
    try {
      const taskRef = doc(db, 'artifacts', appId, 'gestiones', gestionId);
      const notesRef = doc(db, 'artifacts', appId, 'gestionPrivateNotes', gestionId);
      const revisionRef = doc(notesRef, 'revisions', crypto.randomUUID());
      await runTransaction(db, async tx => {
        const [taskSnap, notesSnap] = await Promise.all([tx.get(taskRef), tx.get(notesRef)]);
        const task = taskSnap.data();
        if (!isEditableStudentFollowup(task)) throw new Error('Esta tarea ya no se puede editar.');
        const previous = readDraft(task, notesSnap.data());
        if (JSON.stringify(previous) !== JSON.stringify(original)) throw new Error('Otra persona editó esta tarea. Cierra y vuelve a abrir el editor.');

        const student = draft.studentVisible
          ? (await tx.get(doc(db, 'artifacts', appId, 'students', task.relatedStudentId))).data()
          : null;
        const studentEmail = String(student?.email || '').trim().toLowerCase();
        const title = draft.title.trim();
        const notes = draft.notes.trim();
        const studentPortalTitle = draft.studentVisible ? draft.studentPortalTitle.trim() : '';
        const studentPortalMessage = draft.studentVisible ? draft.studentPortalMessage.trim() : '';
        if (!title) throw new Error('Escribe un título interno.');
        if (draft.studentVisible && (!studentEmail || !studentPortalTitle)) {
          throw new Error('Para mostrar la tarea, el alumno debe tener correo de acceso y la tarea debe tener un título para su portal.');
        }
        const updatedAt = new Date().toISOString();
        const updatedBy = editorEmail || 'admin';
        tx.set(revisionRef, { ...previous, supersededAt: updatedAt, supersededBy: updatedBy });
        tx.set(notesRef, { gestionId, details: notes, updatedAt, updatedBy }, { merge: true });
        tx.update(taskRef, {
          title, details: '', hasPrivateDetails: Boolean(notes),
          studentVisible: draft.studentVisible,
          studentId: draft.studentVisible ? task.relatedStudentId : null,
          studentEmail, studentPortalTitle, studentPortalMessage, updatedAt, updatedBy
        });
      });
      onSaved();
    } catch (saveError) {
      setError(saveError.message);
    } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-[120] overflow-y-auto bg-black/70 p-4">
      <form onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="student-followup-title" className="mx-auto my-2 max-w-lg space-y-4 rounded-3xl bg-white p-5 sm:my-8 sm:p-7">
        <h2 id="student-followup-title" className="text-xl font-black">Editar incidencia o seguimiento</h2>
        {!draft && !error && <p role="status">Cargando tarea…</p>}
        {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
        {draft && <>
          <label className="block text-sm font-bold">Título de la tarea<input required value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} className="mt-1 block w-full rounded-xl border p-3"/></label>
          <label className="block text-sm font-bold">Notas internas<textarea rows={3} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} className="mt-1 block w-full rounded-xl border p-3"/></label>
          <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={draft.studentVisible} onChange={event => setDraft({ ...draft, studentVisible: event.target.checked })}/> Mostrar esta gestión al alumno</label>
          {draft.studentVisible && <>
            <label className="block text-sm font-bold">Título que verá el alumno<input required value={draft.studentPortalTitle} onChange={event => setDraft({ ...draft, studentPortalTitle: event.target.value })} className="mt-1 block w-full rounded-xl border p-3"/></label>
            <label className="block text-sm font-bold">Texto que verá el alumno<textarea rows={4} value={draft.studentPortalMessage} onChange={event => setDraft({ ...draft, studentPortalMessage: event.target.value })} className="mt-1 block w-full rounded-xl border p-3"/></label>
          </>}
        </>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={saving} onClick={onClose} className="rounded-xl border px-4 py-2 font-bold">Cerrar</button>
          <button type="submit" disabled={!draft || saving} className="rounded-xl bg-black px-4 py-2 font-bold text-white disabled:opacity-50">{saving ? 'Guardando…' : 'Guardar cambios'}</button>
        </div>
      </form>
    </div>
  );
}
