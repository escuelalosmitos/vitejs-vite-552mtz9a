import { useEffect, useState } from 'react';
import { limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { personalMessagesRef } from './personalMessagesStore.js';
import { formatSchoolTimestamp } from './schoolWorkflowUtils.js';

const PAGE_SIZE = 25;

export default function AdminStudentCommunication({ db, appId, studentId }) {
  const [messages, setMessages] = useState(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const history = query(personalMessagesRef(db, appId, studentId), orderBy('createdAt', 'desc'), limit(visibleCount + 1));
    return onSnapshot(history, snapshot => {
      setMessages(snapshot.docs.map(item => ({ ...item.data(), id: item.id })));
      setLoadError(false);
    }, () => setLoadError(true));
  }, [db, appId, studentId, visibleCount, retry]);

  return (
    <section aria-label="Mensajes personales enviados" className="space-y-3">
      <h3 className="text-xs font-black uppercase tracking-widest text-slate-900">Mensajes personales enviados</h3>
      {loadError && (
        <div role="alert" className="rounded-2xl bg-red-50 p-4 text-sm text-red-800">
          No se pudieron consultar los mensajes.
          <button type="button" className="mt-2 block font-bold underline" onClick={() => {
            setLoadError(false);
            setRetry(value => value + 1);
          }}>Reintentar</button>
        </div>
      )}
      {!messages && !loadError && <p role="status" className="text-sm text-zinc-500">Cargando mensajes…</p>}
      {messages?.length === 0 && !loadError && (
        <p className="rounded-2xl border border-dashed border-zinc-300 p-5 text-sm text-zinc-600">Todavía no hay mensajes personales enviados a este alumno.</p>
      )}
      {messages?.slice(0, visibleCount).map(message => {
        const sentAt = formatSchoolTimestamp(message.createdAt);
        const readAt = formatSchoolTimestamp(message.readAt);
        const sentLabel = [sentAt && `Enviado el ${sentAt}`, message.createdBy].filter(Boolean).join(' · ');
        return (
          <article key={message.id} className="rounded-2xl border border-zinc-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h4 className="min-w-0 break-words text-sm font-black text-slate-900">{message.title}</h4>
              <span className={`rounded-lg px-2 py-1 text-[10px] font-bold ${message.readAt ? 'bg-emerald-50 text-emerald-800' : 'bg-zinc-100 text-zinc-600'}`}>
                {readAt ? `Leído el ${readAt}` : message.readAt ? 'Leído' : 'Sin leer'}
              </span>
            </div>
            {sentLabel && <p className="mt-1 break-words text-xs text-zinc-500">{sentLabel}</p>}
            <p className="mt-3 whitespace-pre-wrap break-words text-sm text-slate-700">{message.body}</p>
          </article>
        );
      })}
      {!loadError && messages?.length > visibleCount && (
        <button type="button" className="rounded-xl border border-zinc-300 px-4 py-2 text-sm font-bold text-slate-800 hover:bg-zinc-100"
          onClick={() => setVisibleCount(value => value + PAGE_SIZE)}>Ver mensajes anteriores</button>
      )}
    </section>
  );
}
