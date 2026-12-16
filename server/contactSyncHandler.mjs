import { getVercelOidcToken } from '@vercel/oidc';
import { ExternalAccountClient, GoogleAuth } from 'google-auth-library';
import { Firestore } from '@google-cloud/firestore';
import { firebaseTokenVerifier } from './learningFollowupGoogle.mjs';
import { runContactSync } from './contactSync.mjs';
import { createPeopleContacts } from './googlePeopleContacts.mjs';

const headers = { 'Cache-Control': 'private, no-store' };
const reply = (data, status = 200) => Response.json(data, { headers, status });
const firestoreScope = 'https://www.googleapis.com/auth/datastore';
const projectId = 'escuela-musica-app';
const id = /^[\w-]+$/;

export function createContactSyncHandler({ db, google, verifyToken, now = Date.now }) {
  return async request => {
    if (request.method !== 'POST') return reply({ error: 'Método no permitido.' }, 405);
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return reply({ error: 'Inicia sesión en Administración.' }, 401);
    let user;
    try { user = await verifyToken(token); }
    catch { return reply({ error: 'Inicia sesión en Administración.' }, 401); }
    if (user?.email !== 'paco@escuelalosmitos.com') {
      return reply({ error: 'La agenda solo se sincroniza desde Administración.' }, 403);
    }
    try {
      return reply(await runContactSync(db, google, { now }));
    } catch {
      // Evita enviar códigos de Google, teléfonos o detalles de credenciales al cliente.
      return reply({ error: 'No se pudo completar la comprobación. Vuelve a pulsar para continuar.' }, 503);
    }
  };
}

export function productionContactSyncHandler(env) {
  if (env.VERCEL_ENV !== 'production' || env.GOOGLE_CONTACTS_SYNC_ENABLED !== 'true') return null;
  const { LEARNING_GCP_PROJECT_ID, LEARNING_GCP_PROJECT_NUMBER: projectNumber,
    LEARNING_GCP_POOL: pool, LEARNING_GCP_PROVIDER: provider, LEARNING_SERVICE_ACCOUNT } = env;
  const identity = env.GOOGLE_CONTACTS_FIRESTORE_ACCOUNT || LEARNING_SERVICE_ACCOUNT;
  if (LEARNING_GCP_PROJECT_ID !== projectId || ![projectNumber, pool, provider].every(value => value && id.test(value))
    || !/^[\w-]+@[\w.-]+\.iam\.gserviceaccount\.com$/.test(identity || '')) return null;
  let credentials;
  try { credentials = JSON.parse(env.GOOGLE_CONTACTS_OAUTH); }
  catch { return null; }
  if (!['clientId', 'clientSecret', 'refreshToken', 'accountSub'].every(key => typeof credentials?.[key] === 'string' && credentials[key])) return null;

  const scopes = [firestoreScope];
  const authClient = ExternalAccountClient.fromJSON({
    type: 'external_account',
    audience: `//iam.googleapis.com/projects/${projectNumber}/locations/global/workloadIdentityPools/${pool}/providers/${provider}`,
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    token_url: 'https://sts.googleapis.com/v1/token',
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${identity}:generateAccessToken`,
    subject_token_supplier: { getSubjectToken: () => getVercelOidcToken() },
    scopes
  });
  const auth = new GoogleAuth({ authClient, projectId, scopes });
  const db = new Firestore({ projectId, auth, preferRest: true });
  return createContactSyncHandler({ db, google: createPeopleContacts(credentials), verifyToken: firebaseTokenVerifier(projectId) });
}
