import { learningPilotClassPaths } from './learningPilotScope.js';

export const learningFollowupEnabled = import.meta.env.VITE_LEARNING_FOLLOWUP === 'true';
export const learningMigrationClassPath = import.meta.env.VITE_LEARNING_MIGRATION_CLASS_PATH || '';
export const learningMigrationClasses = learningPilotClassPaths(learningMigrationClassPath);
export const learningSchoolFollowup = import.meta.env.VITE_LEARNING_SCHOOL_FOLLOWUP === 'true';
export const learningPilotAssignmentsEnabled = import.meta.env.VITE_LEARNING_PILOT_ASSIGNMENTS === 'true';
const endpoint = '/api/seguimiento';

export function closeFollowupFileSession() {
  return fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'closeSession' }), keepalive: true
  });
}

export async function requestFollowup(user, params, signal) {
  const token = await user.getIdToken();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(params), signal
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.error || 'No se ha podido cargar el seguimiento.'), { status: response.status });
  }
  return data;
}

export function followupFileUrl(params) {
  const url = new URL(endpoint, window.location.origin);
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  return url.href;
}

export async function openFollowupFile(user, params) {
  const preview = window.open('about:blank', '_blank');
  if (!preview) throw new Error('Permite que el navegador abra la ventana del recurso.');
  preview.opener = null;
  try {
    await requestFollowup(user, { action: 'session' });
    preview.location.replace(followupFileUrl(params));
  } catch (error) {
    preview.close();
    throw error;
  }
}

export function isGoogleDriveLink(value) {
  try {
    return ['drive.google.com', 'docs.google.com'].includes(new URL(value).hostname);
  } catch {
    return false;
  }
}
