import { useEffect, useState } from 'react';
import StudentLearningFollowup from './StudentLearningFollowup.jsx';
import { learningSchoolFollowup, requestFollowup } from './learningFollowupClient.js';
import { loadAdminStudentLearning } from './adminStudentLearningData.js';

export default function AdminStudentLearningFollowup({ user, studentId, db, appId }) {
  const [discovery, setDiscovery] = useState(null);
  const [subject, setSubject] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const read = learningSchoolFollowup
      ? loadAdminStudentLearning(db, appId, studentId)
      : requestFollowup(user, { action: 'crmSubjects', studentId }, controller.signal);
    read
      .then(data => {
        if (!controller.signal.aborted) setDiscovery(data);
      })
      .catch(error => {
        if (!controller.signal.aborted) setDiscovery({ error: error.message });
      });
    return () => controller.abort();
  }, [user, studentId, db, appId, attempt]);

  const subjects = discovery?.subjects || [];
  const selectedSubject = subject || subjects[0];
  return (
    <section aria-label="Seguimiento docente" className="space-y-4">
      <h3 className="text-lg font-black text-slate-900">Seguimiento docente</h3>
      {!discovery && <p role="status" className="text-sm text-zinc-600">Cargando seguimiento…</p>}
      {discovery?.error && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-red-700">{discovery.error}</p>
          <button type="button" className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-bold" onClick={() => {
            setDiscovery(null);
            setAttempt(value => value + 1);
          }}>Reintentar</button>
        </div>
      )}
      {discovery?.subjects && !subjects.length && <p className="text-sm text-zinc-600">Este alumno todavía no tiene tareas de seguimiento.</p>}
      {selectedSubject && (
        <>
          {subjects.length > 1 ? (
            <label className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-800">
              Instrumento
              <select value={selectedSubject} onChange={event => setSubject(event.target.value)} className="rounded-xl border border-zinc-200 bg-white px-3 py-2 capitalize">
                {subjects.map(instrument => <option key={instrument} value={instrument}>{instrument}</option>)}
              </select>
            </label>
          ) : <p className="text-sm font-bold text-slate-700 capitalize">{selectedSubject}</p>}
          <StudentLearningFollowup key={selectedSubject} user={user} studentId={studentId} subject={selectedSubject}
            crm readOnly crmEntries={discovery?.entries} />
        </>
      )}
    </section>
  );
}
