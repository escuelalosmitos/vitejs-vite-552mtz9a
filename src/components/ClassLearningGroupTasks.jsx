import { useEffect, useState } from 'react';
import { requestFollowup } from './learningFollowupClient.js';

const assignmentDate = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', dateStyle: 'medium', timeStyle: 'short' });

export default function ClassLearningGroupTasks({ user, classPath, students, version }) {
  const [open, setOpen] = useState(false);
  const [tasks, setTasks] = useState(null);
  const [eligibleStudentIds, setEligibleStudentIds] = useState([]);
  const [selection, setSelection] = useState(null);
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const names = new Map(students.map(student => [student.id, student.name]));

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    requestFollowup(user, { action: 'listGroupTasks', classPath }, controller.signal)
      .then(({ tasks: result, eligibleStudentIds: eligible }) => {
        if (controller.signal.aborted) return;
        setSelection(null);
        setEditor(null);
        setEligibleStudentIds(eligible);
        setTasks(result);
      })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [open, user, classPath, version, refresh]);

  function choose(task) {
    setError('');
    setNotice('');
    setEditor(null);
    setSelection({ id: task.id, students: task.students.filter(student => !student.archived).map(student => student.id) });
  }

  function edit(task) {
    setError('');
    setNotice('');
    setSelection(null);
    setEditor({ id: task.id, version: task.edit.version, students: task.students.map(student => student.id) });
  }

  function toggleRecipient(studentId) {
    setEditor(current => ({ ...current, students: current.students.includes(studentId)
      ? current.students.filter(id => id !== studentId) : [...current.students, studentId] }));
  }

  async function saveAssignment(action, values = {}) {
    if (saving || !editor) return;
    setSaving(true);
    setError('');
    try {
      await requestFollowup(user, {
        action, classPath, entryId: editor.id, version: editor.version, ...values
      });
      setEditor(null);
      setTasks(null);
      setNotice(action === 'withdrawAssignment' ? 'Asignación retirada del seguimiento.' : 'Asignación actualizada.');
      setRefresh(current => current + 1);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSaving(false);
    }
  }

  function toggle(studentId) {
    setSelection(current => ({ ...current, students: current.students.includes(studentId)
      ? current.students.filter(id => id !== studentId) : [...current.students, studentId] }));
  }

  async function archive() {
    if (saving || !selection?.students.length) return;
    setSaving(true);
    setError('');
    try {
      const { count } = await requestFollowup(user, {
        action: 'archiveGroupTask', classPath, entryId: selection.id, targetStudentIds: selection.students
      });
      setSelection(null);
      setTasks(null);
      setNotice(count === 1 ? 'Tarea en Repaso para 1 alumno.' : `Tarea en Repaso para ${count} alumnos.`);
      setRefresh(current => current + 1);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSaving(false);
    }
  }

  function reload() {
    setTasks(null);
    setSelection(null);
    setEditor(null);
    setError('');
    setRefresh(current => current + 1);
  }

  function renderTask(task) {
    const pending = task.students.filter(student => !student.archived);
    const choosing = selection?.id === task.id;
    const editing = editor?.id === task.id;
    return <article key={task.id} className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="break-words text-sm font-black">{task.title}</h4>
          <p className="text-xs font-medium text-zinc-600">
            {Number.isFinite(Date.parse(task.createdAt)) && `${assignmentDate.format(new Date(task.createdAt))} · `}
            {pending.length} pendientes · {task.students.length - pending.length} conseguidas
          </p>
        </div>
        {!choosing && !editing && <div className="flex flex-wrap gap-2">
          {pending.length > 0 && <button type="button" disabled={saving} onClick={() => choose(task)}
            className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-bold disabled:opacity-50">Marcar como conseguida</button>}
          {task.edit && <button type="button" disabled={saving} onClick={() => edit(task)}
            className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-bold disabled:opacity-50">Editar asignación</button>}
        </div>}
      </div>
      {choosing && <fieldset className="space-y-2" disabled={saving}>
        <legend className="mb-1 text-sm font-bold">Alumnos que han conseguido la tarea</legend>
        {pending.map(student => <label key={student.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={selection.students.includes(student.id)}
            className="h-4 w-4 accent-black" onChange={() => toggle(student.id)} />
          {names.get(student.id) || 'Alumno'}
        </label>)}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!selection.students.length || saving} onClick={archive}
            className="rounded-lg bg-black px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {saving ? 'Pasando a Repaso…' : `Pasar a Repaso (${selection.students.length})`}
          </button>
          <button type="button" className="rounded-lg px-3 py-2 text-xs font-bold" onClick={() => setSelection(null)}>Cancelar</button>
        </div>
      </fieldset>}
      {editing && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!editor.students.length) return;
        const values = Object.fromEntries(new FormData(event.currentTarget));
        saveAssignment('editAssignment', {
          title: values.title, notes: values.notes, url: values.url, targetStudentIds: editor.students
        });
      }}>
        <fieldset disabled={saving} className="space-y-3">
          <label className="block text-sm font-bold">Título
            <input name="title" defaultValue={task.title} required maxLength={120} className="block w-full rounded-lg border border-zinc-300 bg-white p-2" />
          </label>
          <label className="block text-sm font-bold">Indicaciones
            <textarea name="notes" defaultValue={task.edit.notes} rows={3} maxLength={3000} className="block w-full rounded-lg border border-zinc-300 bg-white p-2" />
          </label>
          <label className="block text-sm font-bold">Enlace de sustitución
            <input name="url" type="url" maxLength={2048} className="block w-full rounded-lg border border-zinc-300 bg-white p-2" />
            <span className="block text-xs font-normal text-zinc-600">Déjalo vacío para conservar el recurso actual.</span>
          </label>
          <fieldset className="space-y-2 border-t border-zinc-200 pt-2">
            <legend className="text-sm font-bold">Destinatarios de la clase</legend>
            {eligibleStudentIds.map(id => <label key={id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={editor.students.includes(id)} className="h-4 w-4 accent-black" onChange={() => toggleRecipient(id)} />
              {names.get(id) || 'Alumno'}
            </label>)}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={!editor.students.length} className="rounded-lg bg-black px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
              {saving ? 'Guardando…' : 'Guardar cambios'}
            </button>
            <button type="button" className="rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-800" onClick={() => {
              if (window.confirm('¿Retirar la asignación del seguimiento de los alumnos actuales de esta clase?')) {
                saveAssignment('withdrawAssignment');
              }
            }}>Retirar asignación</button>
            <button type="button" className="rounded-lg px-3 py-2 text-xs font-bold" onClick={() => setEditor(null)}>Cancelar</button>
          </div>
        </fieldset>
      </form>}
    </article>;
  }

  const pendingTasks = [];
  const completedTasks = [];
  for (const task of tasks || []) {
    if (task.students.length && task.students.every(student => student.archived)) {
      completedTasks.push(task);
    } else {
      pendingTasks.push(task);
    }
  }

  return <section className="space-y-3 rounded-2xl border border-zinc-200 p-4">
    <button type="button" className="flex w-full items-center justify-between gap-2 text-left text-sm font-black"
      aria-expanded={open} disabled={saving} onClick={() => {
        if (open) {
          setTasks(null);
          setSelection(null);
          setEditor(null);
          setError('');
          setNotice('');
        }
        setOpen(!open);
      }}>
      Tareas asignadas <span aria-hidden="true">{open ? '−' : '+'}</span>
    </button>
    {open && <div className="space-y-3">
      {notice && <p role="status" className="text-sm font-bold text-emerald-800">{notice}</p>}
      {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-700">
        <p>{error}</p>
        <button type="button" className="font-bold underline" disabled={saving} onClick={reload}>Actualizar lista</button>
      </div>}
      {!tasks && !error && <p role="status" className="text-sm text-zinc-600">Cargando tareas…</p>}
      {tasks?.length === 0 && <p className="text-sm text-zinc-600">Todavía no hay tareas para gestionar en esta clase.</p>}
      {pendingTasks.map(renderTask)}
      {completedTasks.length > 0 && <details className="rounded-xl border border-zinc-200 bg-white">
        <summary className="cursor-pointer rounded-xl px-3 py-2 text-sm font-bold text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700">
          Conseguidas ({completedTasks.length})
        </summary>
        <div className="space-y-3 px-3 pb-3">{completedTasks.map(renderTask)}</div>
      </details>}
    </div>}
  </section>;
}
