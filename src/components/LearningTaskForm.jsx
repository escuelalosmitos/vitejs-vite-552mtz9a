const field = 'w-full rounded-xl border border-zinc-200 bg-white p-3 text-sm text-slate-800';
const button = 'rounded-xl border border-zinc-200 px-3 py-2 text-sm font-bold text-slate-800 hover:bg-zinc-100 disabled:opacity-50';

export default function LearningTaskForm({ values, onFieldChange, onSave, onCancel, busy, children }) {
  const bind = name => values ? {
    name, value: values[name], onChange: event => onFieldChange(name, event.target.value)
  } : { name };

  return (
    <form onSubmit={event => {
      event.preventDefault();
      if (!busy) onSave(Object.fromEntries(new FormData(event.currentTarget)));
    }}>
      <fieldset className="space-y-3" disabled={busy}>
        <label className="block text-sm font-bold">Título
          <input className={field} {...bind('title')} required maxLength={120} />
        </label>
        <label className="block text-sm font-bold">Indicaciones para el alumno (opcional)
          <textarea className={field} {...bind('notes')} rows={3} maxLength={3000} />
        </label>
        <label className="block text-sm font-bold">Enlace (opcional)
          <input className={field} {...bind('url')} type="url" maxLength={2048} placeholder="https://…" />
          <span className="mt-1 block text-xs font-normal text-zinc-600">Para Drive, usa un archivo restringido de Profesorado o de la carpeta de Recursos.</span>
        </label>
        {children}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={button}>{busy ? 'Guardando…' : 'Guardar tarea'}</button>
          <button type="button" className={button} onClick={onCancel}>Cancelar</button>
        </div>
      </fieldset>
    </form>
  );
}
