import { useState } from 'react';
import { RefreshCw } from 'lucide-react';

export default function AdminContactSyncButton({ user }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  async function synchronize() {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/agenda-contactos', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error || 'No se ha podido sincronizar la agenda.');
      if (result.busy) {
        setFeedback({ message: 'Ya hay una sincronización en curso.' });
        return;
      }
      const lines = [
        result.synced > 0 && `Contactos sincronizados: ${result.synced}.`,
        result.review > 0 && `Fichas pendientes de revisión: ${result.review}.`,
        (result.retry > 0 || result.waiting > 0) && 'Hay operaciones por confirmar. Vuelve a pulsar dentro de unos minutos.',
        result.more && 'Quedan cambios para otra pasada.'
      ].filter(Boolean);
      setFeedback({ message: lines.join(' ') || 'No hay cambios de teléfono por sincronizar.' });
    } catch (error) {
      setFeedback({ message: error.message || 'No se ha podido sincronizar la agenda.', error: true });
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-3">
    <button type="button" onClick={synchronize} disabled={busy}
      className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-800 hover:bg-zinc-50 disabled:opacity-50">
      <RefreshCw className="h-4 w-4" aria-hidden="true"/>
      {busy ? 'Sincronizando agenda…' : 'Sincronizar con Google Contactos'}
    </button>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}
      className={`mt-2 text-xs font-medium ${feedback.error ? 'text-red-700' : 'text-slate-600'}`}>
      {feedback.message}
    </p>}
  </div>;
}
