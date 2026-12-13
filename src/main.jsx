import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import StudentLearningFollowup from './components/StudentLearningFollowup.jsx';
import { followupFileUrl, requestFollowup } from './components/learningFollowupClient.js';

const studentId = 'edea-prueba';
const token = 'edea.preview.aislado';
const user = { getIdToken: async () => token };
const subject = 'Guitarra';
const origin = 'artifacts/default-app-id/users/profe-origen/recurringClasses/guitarra-origen';
const destination = 'artifacts/default-app-id/users/profe-destino/recurringClasses/guitarra-destino';
const stages = [
  ['original', 'Clase original'], ['traslado', 'Cambio a otra clase de Guitarra'], ['baja', 'Baja efectiva']
];
const button = 'rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold focus-visible:outline focus-visible:outline-2 aria-pressed:bg-slate-900 aria-pressed:text-white disabled:opacity-50';

function Preview() {
  const [scenario, setScenario] = useState('');
  const [result, setResult] = useState('');
  const [savedLink, setSavedLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function change(next) {
    setBusy(true);
    setError('');
    setResult('');
    try {
      const res = await fetch('/api/seguimiento', {
        method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario: next })
      });
      if (!res.ok) throw new Error('El escenario no está disponible en este despliegue.');
      setScenario(next);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveLink() {
    try {
      await requestFollowup(user, { action: 'session' });
      setSavedLink(followupFileUrl({ studentId, enrollmentPath: origin, subject, entryId: 'profe-origen~guitarra-origen~hoja-prueba' }));
    } catch (err) {
      setError(err.message);
    }
  }

  async function retry() {
    try {
      const response = await fetch(savedLink, { cache: 'no-store' });
      const opened = response.ok && response.headers.get('content-type')?.startsWith('application/pdf')
        && (await response.text()).startsWith('%PDF');
      setResult(opened ? 'PDF disponible (200)' : response.status === 403 ? 'Acceso al PDF denegado (403)' : `Respuesta ${response.status}`);
    } catch (err) {
      setError(err.message);
    }
  }

  return <main className="mx-auto max-w-3xl space-y-5 px-4 py-10 text-slate-900">
    <header>
      <h1 className="text-2xl font-black">Mi seguimiento de Edea</h1>
      <p className="mt-1 text-sm text-slate-600">Preview aislado con dos tareas y un PDF de prueba.</p>
    </header>
    <div role="group" aria-label="Escenario de prueba" className="flex flex-wrap gap-2">
      {stages.map(([value, name]) => <button key={value} type="button" className={button} disabled={busy}
        aria-pressed={scenario === value} onClick={() => change(value)}>{name}</button>)}
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {scenario && <StudentLearningFollowup key={scenario} user={user} studentId={studentId}
      enrollmentPath={scenario === 'original' ? origin : destination} subject={subject} readOnly />}
    {scenario && <section aria-label="Acceso al archivo" className="flex flex-wrap items-center gap-2">
      {!savedLink && <button type="button" className={button} onClick={saveLink}>Guardar enlace de prueba</button>}
      {savedLink && <button type="button" className={button} onClick={retry}>Comprobar el enlace guardado</button>}
      {result && <p role="status" className="font-bold">{result}</p>}
    </section>}
  </main>;
}

createRoot(document.getElementById('root')).render(<Preview />);
