import { useEffect, useRef, useState } from 'react';
import { followupFileUrl, requestFollowup } from './learningFollowupClient.js';

const refreshInterval = 2 * 60 * 1000;
const retryInterval = 15 * 1000;

export default function FollowupVideo({ user, studentId, classPath, enrollmentPath, subject, entry, onClose }) {
  const player = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const params = { studentId, classPath, enrollmentPath, subject, entryId: entry.id };

  useEffect(() => {
    const video = player.current;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    let renewal;
    let renewAfter = 0;
    let reloadAttempted = false;
    let resumeAt;
    let wasPlaying = false;

    function renew() {
      if (signal.aborted) return Promise.resolve(false);
      if (renewal) return renewal;
      clearTimeout(timer);
      renewal = requestFollowup(user, { action: 'session', studentId, classPath, subject, entryId: entry.id }, signal)
        .then(() => {
          if (signal.aborted) return false;
          renewAfter = Date.now() + refreshInterval;
          timer = setTimeout(renew, refreshInterval);
          setReady(true);
          setError('');
          if (resumeAt !== undefined && video.error) video.load();
          return true;
        }).catch(err => {
          if (signal.aborted) return false;
          if ([401, 403, 404].includes(err.status)) {
            video.pause();
            setReady(false);
            setError(err.message);
            controller.abort();
          } else {
            if (!renewAfter || Date.now() >= renewAfter + refreshInterval) {
              setError('No se ha podido renovar el acceso al vídeo. Volveremos a intentarlo.');
            }
            timer = setTimeout(renew, retryInterval);
          }
          return false;
        }).finally(() => { renewal = undefined; });
      return renewal;
    }

    function refreshAfterInterruption() {
      if (!document.hidden && Date.now() >= renewAfter) renew();
    }

    function recoverPlayback() {
      if (signal.aborted) return;
      if (reloadAttempted) {
        setError('No se ha podido reproducir el vídeo. Cierra el visor y vuelve a abrirlo.');
        return;
      }
      reloadAttempted = true;
      resumeAt = video.currentTime;
      wasPlaying = !video.paused;
      renew();
    }

    function restorePosition() {
      if (resumeAt === undefined) return;
      video.currentTime = resumeAt;
      resumeAt = undefined;
      if (wasPlaying) video.play().catch(() => {});
    }

    renew();
    document.addEventListener('visibilitychange', refreshAfterInterruption);
    window.addEventListener('online', refreshAfterInterruption);
    video.addEventListener('error', recoverPlayback);
    video.addEventListener('loadedmetadata', restorePosition);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshAfterInterruption);
      window.removeEventListener('online', refreshAfterInterruption);
      video.removeEventListener('error', recoverPlayback);
      video.removeEventListener('loadedmetadata', restorePosition);
    };
  }, [user, studentId, classPath, enrollmentPath, subject, entry.id]);

  return (
    <div className="space-y-2">
      <button type="button" className="text-sm font-bold text-slate-800 underline" onClick={onClose}>Cerrar vídeo</button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!ready && !error && <p role="status" className="text-sm text-zinc-600">Preparando vídeo…</p>}
      <video ref={player} hidden={!ready} className="w-full max-w-3xl rounded-xl bg-black" aria-label={entry.title}
        src={ready ? followupFileUrl(params) : undefined} preload="metadata" controls playsInline />
    </div>
  );
}
