import { X } from 'lucide-react';

function studentSituation(student, formatDate, dayAfter) {
  if (student.isPastEnd) return `Baja desde ${formatDate(dayAfter(student.endDate))}`;
  if (student.status === 'baja') return 'Baja';
  const status = student.isPendingStart ? 'Inicio pendiente'
    : student.isFutureStart ? `Alta prevista el ${formatDate(student.startDate)}`
    : student.isMaintenance ? 'En mantenimiento'
    : student.isRelocatedOut ? 'Fuera temporalmente'
    : student.isRelocated ? 'Recolocado aquí' : 'Con plaza activa';
  return student.endDate ? `${status} · baja prevista el ${formatDate(dayAfter(student.endDate))}` : status;
}

export default function ClassProjectionDetail({ row, classLabel, referenceDate, students, movements, formatDate, dayAfter, onClose }) {
  return <div className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:p-8">
    <section role="dialog" aria-modal="true" aria-labelledby="bi-class-title"
      onKeyDown={event => { if (event.key === 'Escape') onClose(); }}
      className="relative my-2 w-full max-w-2xl space-y-5 rounded-2xl bg-white p-5 shadow-xl sm:p-6">
      <button type="button" onClick={onClose} aria-label="Cerrar detalle de clase" autoFocus
        className="absolute right-4 top-4 rounded-lg bg-zinc-100 p-2 text-slate-700">
        <X className="h-5 w-5" />
      </button>
      <header className="pr-10">
        <h3 id="bi-class-title" className="text-xl font-black text-slate-900">{row.subject} · {row.teacher}</h3>
        <p className="text-sm text-slate-600">{classLabel}</p>
        <p className="mt-1 text-sm font-bold text-slate-800">{formatDate(referenceDate)} · {row.numAlumnos} cuotas activas</p>
      </header>
      <section>
        <h4 className="mb-2 text-sm font-black text-slate-800">Alumnos en la fecha elegida</h4>
        {students.length ? <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 px-3">
          {students.map((student, index) => <li key={`${student.id}-${index}`} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2 text-sm">
            <span className="font-bold text-slate-900">{student.displayName}</span>
            <span className="text-xs text-slate-600">{studentSituation(student, formatDate, dayAfter)}</span>
          </li>)}
        </ul> : <p className="text-sm text-slate-600">No hay alumnos en esta fecha.</p>}
      </section>
      {movements.length > 0 && <section>
        <h4 className="mb-2 text-sm font-black text-slate-800">Movimientos del mes siguiente</h4>
        <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 px-3">
          {movements.map(movement => <li key={movement.key} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2 text-sm">
            <span className="font-bold text-slate-900">{movement.name}</span>
            <span className="text-xs text-slate-600">
              {movement.type} · {formatDate(movement.date)}{movement.until && ` al ${formatDate(movement.until)}`} · {movement.pending ? 'Pendiente' : 'Confirmado'}
            </span>
          </li>)}
        </ul>
      </section>}
    </section>
  </div>;
}
