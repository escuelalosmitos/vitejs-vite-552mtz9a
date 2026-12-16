import { useEffect, useState } from 'react';

const size = 12688146;
const chunkSize = 4000000;
const checksum = 'e6d1e2a23c6fa0e48453050de3145d6a5aa7f348bdda324e580655e5581a57f2';

export default function HeartachePractice({ user, fileId }) {
  const [playerUrl, setPlayerUrl] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    let url = '';

    async function openPractice() {
      try {
        const token = await user.getIdToken();
        const bytes = new Uint8Array(size);
        for (let offset = 0; offset < size; offset += chunkSize) {
          const query = new URLSearchParams({ file: fileId, part: String(offset / chunkSize) });
          const response = await fetch(`/api/prueba-heartache?${query}`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
            signal: request.signal
          });
          if (!response.ok) {
            const details = await response.json().catch(() => null);
            throw new Error(details?.error || 'No se pudo cargar la ficha de Drive.');
          }
          const part = new Uint8Array(await response.arrayBuffer());
          if (part.length !== Math.min(chunkSize, size - offset)) throw new Error('La ficha de Drive está incompleta.');
          bytes.set(part, offset);
        }
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        const actual = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
        if (actual !== checksum) throw new Error('La ficha de Drive cambió desde que se preparó la prueba.');
        if (request.signal.aborted) return;
        url = URL.createObjectURL(new Blob([bytes], { type: 'text/html;charset=utf-8' }));
        setPlayerUrl(url);
      } catch (problem) {
        if (!request.signal.aborted) setError(problem.message);
      }
    }

    openPractice();
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [user, fileId]);

  return (
    <main className="flex min-h-screen flex-col bg-zinc-50 text-zinc-950">
      <header className="flex items-center justify-between gap-4 border-b border-zinc-200 bg-white px-4 py-3">
        <h1 className="text-sm font-bold">Prueba de MitosChords</h1>
        <a className="text-sm font-semibold underline" href="/">Volver al portal</a>
      </header>
      {playerUrl ? (
        <iframe title="Practicar It’s a Heartache" src={playerUrl} sandbox="allow-scripts" className="h-[calc(100dvh-3rem)] w-full border-0" />
      ) : (
        <p role={error ? 'alert' : 'status'} className="mx-auto my-10 max-w-md px-4 text-sm">
          {error || 'Cargando It’s a Heartache desde Drive…'}
        </p>
      )}
    </main>
  );
}
