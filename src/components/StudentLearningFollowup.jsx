import { useCallback, useEffect, useState } from 'react';
import { learningMigrationClassPath, openFollowupFile, requestFollowup } from './learningFollowupClient.js';
import FollowupVideo from './FollowupVideo.jsx';
import LearningTaskForm from './LearningTaskForm.jsx';
import { adminStudentLearningPage } from './adminStudentLearningData.js';

const button = 'rounded-xl border border-zinc-200 px-3 py-2 text-sm font-bold text-slate-800 hover:bg-zinc-100 disabled:opacity-50';
const statusButton = 'min-h-11 rounded-lg px-3 py-2 text-sm font-bold text-slate-600 hover:bg-white hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700 aria-pressed:bg-slate-900 aria-pressed:text-white aria-pressed:shadow-sm aria-pressed:hover:bg-slate-800 aria-pressed:hover:text-white disabled:cursor-wait';
const field = 'w-full rounded-xl border border-zinc-200 bg-white p-3 text-sm text-slate-800';
const panel = 'space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 text-left text-slate-800';
const formatDate = value => Number.isFinite(Date.parse(value))
  ? new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'Europe/Madrid' }).format(new Date(value)) : '';
const isPilotVideo = entry => Boolean(learningMigrationClassPath && entry.resourceType?.startsWith('video/'));

export default function StudentLearningFollowup({ user, studentId, classPath, enrollmentPath, subject, resources = [], readOnly = false, allowArchive = false, allowAdd = false, onTasksChange, crm = false, crmEntries, hideWhenEmpty = false, emptyMessage = '' }) {
  const [params, setParams] = useState(null);
  const [entries, setEntries] = useState([]);
  const [cursor, setCursor] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [writing, setWriting] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [videoId, setVideoId] = useState('');
  const [hasTasks, setHasTasks] = useState(null);

  const load = useCallback(async (archived, pageCursor = '', signal) => {
    if (!pageCursor) setVideoId('');
    if (hideWhenEmpty && signal) setHasTasks(null);
    setBusy(true);
    setWriting(false);
    setError('');
    const next = { studentId, classPath, enrollmentPath, subject, archived };
    const list = (state, cursor) => requestFollowup(user, {
      ...next, archived: state, action: crm ? 'crmList' : 'list', cursor,
    }, signal);
    try {
      let data = crmEntries ? adminStudentLearningPage(crmEntries, subject, archived, pageCursor)
        : await list(archived, pageCursor);
      if (hideWhenEmpty && signal) {
        const findVisiblePage = async (state, page) => {
          while (!page.entries.length && page.cursor && !signal.aborted) {
            const previousCursor = page.cursor;
            page = await list(state, previousCursor);
            if (page.cursor === previousCursor) throw new Error('No se pudo completar la consulta de seguimiento.');
          }
          return page;
        };
        data = await findVisiblePage(false, data);
        if (!data.entries.length && !signal.aborted) {
          next.archived = true;
          data = await findVisiblePage(true, await list(true, ''));
        }
        if (!signal.aborted) setHasTasks(data.entries.length > 0);
      }
      if (signal?.aborted) return;
      setParams(next);
      setEntries(items => pageCursor ? [...items, ...data.entries] : data.entries);
      setCursor(data.cursor);
    } catch (err) {
      if (!signal?.aborted) setError(err.message);
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, [user, studentId, classPath, enrollmentPath, subject, crm, crmEntries, hideWhenEmpty]);

  useEffect(() => {
    const controller = new AbortController();
    load(false, '', controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save(values) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await requestFollowup(user, allowAdd ? {
        action: 'assignResource', classPath, requestId, title: values.title, notes: values.notes,
        url: values.url, targetScope: 'students', targetStudentIds: [studentId]
      } : { ...params, ...values, action: 'add', requestId });
      onTasksChange?.();
      await load(false);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  function closeForm() {
    setWriting(false);
    setError('');
  }

  async function archive(entry) {
    setBusy(true);
    setError('');
    try {
      await requestFollowup(user, { ...params, action: 'archive', entryId: entry.id, archived: !entry.archivedAt });
      onTasksChange?.();
      await load(params.archived);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (hideWhenEmpty && hasTasks !== true) {
    if (error) return <p role="alert" className="text-sm">{error}</p>;
    if (hasTasks === null) return <p role="status" className="text-sm">Comprobando tareas…</p>;
    return emptyMessage ? <p className="text-sm">{emptyMessage}</p> : null;
  }

  if (writing) return (
    <section className={panel}>
      <h3 className="font-black">{allowAdd ? 'Añadir tarea' : 'Añadir anotación'}</h3>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {allowAdd ? <LearningTaskForm onSave={save} onCancel={closeForm} busy={busy} /> : (
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          save(Object.fromEntries(new FormData(event.currentTarget)));
        }}>
          <label className="block text-sm font-bold">Título<input className={field} name="title" required maxLength={120} /></label>
          <label className="block text-sm font-bold">Indicaciones para el alumno<textarea className={field} name="notes" rows={3} maxLength={3000} /></label>
          {resources.length > 0 && <label className="block text-sm font-bold">Reutilizar un recurso de la clase
            <select name="classResourceId" className={field}>
              <option value="">Selecciona un recurso</option>
              {resources.map(resource => <option key={resource.id} value={resource.id}>{resource.title}</option>)}
            </select>
          </label>}
          <label className="block text-sm font-bold">Enlace al archivo restringido de Drive
            <input className={field} name="driveUrl" type="url" maxLength={500} placeholder="Opcional si eliges un recurso de la clase" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={button} disabled={busy}>{busy ? 'Guardando…' : 'Guardar anotación'}</button>
            <button type="button" className={button} disabled={busy} onClick={closeForm}>Cancelar</button>
          </div>
        </form>
      )}
    </section>
  );

  return (
    <section className={panel}>
      {!crm && <h3 className="font-black">{classPath ? 'Seguimiento individual' : 'Mi seguimiento'}</h3>}
      <div className="flex flex-wrap gap-2">
        <div role="group" aria-label="Estado de las tareas" className="grid w-full max-w-sm grid-cols-2 gap-1 rounded-xl bg-zinc-100 p-1">
          <button type="button" className={statusButton} disabled={busy} aria-pressed={params?.archived === false} onClick={() => load(false)}>Pendientes</button>
          <button type="button" className={statusButton} disabled={busy} aria-pressed={params?.archived === true} onClick={() => load(true)}>Repaso</button>
        </div>
        {classPath && (!readOnly || allowAdd) && params && <button type="button" className={button} disabled={busy} onClick={() => {
          setRequestId(crypto.randomUUID());
          setVideoId('');
          setError('');
          setWriting(true);
        }}>{allowAdd ? 'Añadir tarea' : 'Añadir anotación'}</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {busy && <p role="status" className="text-sm text-zinc-600">Cargando seguimiento…</p>}
      {params && entries.length === 0 && !busy && <p className="text-sm">
        {params.archived ? 'Todavía no hay tareas en Repaso.' : 'Todavía no hay tareas pendientes.'}
      </p>}
      <ul className="divide-y divide-zinc-200">
        {entries.map(entry => <li key={entry.id} className="space-y-2 py-3">
          <p className="font-bold">{entry.title}</p>
          <p className="text-xs text-zinc-600">{[entry.author, formatDate(entry.createdAt)].filter(Boolean).join(' · ')}</p>
          {entry.notes && <p className="whitespace-pre-wrap break-words text-sm">{entry.notes}</p>}
          {!crm && <div className="flex flex-wrap gap-2">
            {entry.resourceType && entry.id !== videoId && <button type="button" className={button} onClick={() => {
              setError('');
              if (isPilotVideo(entry)) {
                setVideoId(entry.id);
                return;
              }
              openFollowupFile(user, { studentId, classPath, enrollmentPath, subject, entryId: entry.id }).catch(err => setError(err.message));
            }}>{isPilotVideo(entry) ? 'Reproducir vídeo' : 'Abrir recurso'}</button>}
            {entry.externalUrl && <a className={button} href={entry.externalUrl} target="_blank" rel="noopener noreferrer">Abrir enlace externo</a>}
            {classPath && (!readOnly || allowArchive) && <button type="button" className={button} disabled={busy} onClick={() => archive(entry)}>
              {entry.archivedAt ? 'Volver a pendientes' : 'Pasar a Repaso'}
            </button>}
          </div>}
          {entry.id === videoId && <FollowupVideo key={entry.id} user={user} studentId={studentId} classPath={classPath}
            enrollmentPath={enrollmentPath} subject={subject} entry={entry} onClose={() => setVideoId('')} />}
        </li>)}
      </ul>
      {cursor && <button type="button" className={button} disabled={busy} onClick={() => load(params.archived, cursor)}>Ver más</button>}
    </section>
  );
}
