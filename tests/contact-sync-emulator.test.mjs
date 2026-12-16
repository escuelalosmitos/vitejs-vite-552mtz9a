import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { Firestore } from '@google-cloud/firestore';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { saveNewStudentWithPhone, contactPhoneData } from '../src/components/adminStudentContactStore.js';
import { contactsAppId } from '../server/contactSync.mjs';
import { createContactSyncHandler, productionContactSyncHandler } from '../server/contactSyncHandler.mjs';
import { createPeopleContacts } from '../server/googlePeopleContacts.mjs';
import { normalizeContactPhone, studentContactPhonePath } from '../shared/studentContactPhone.mjs';

const projectId = 'demo-escuela-seguridad';
const preventProduction = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(preventProduction || '', /^(?:127\.0\.0\.1|localhost):\d+$/);
const firstPhone = '+12025550101';
const secondPhone = '+12025550102';
const thirdPhone = '+12025550103';

function fakePeopleApi(subject = 'agenda-ficticia') {
  const contacts = new Map();
  const creates = [];
  const updates = [];
  let fault = '';
  let invisible = false;
  const makePerson = (name, phone, resourceName) => ({
    resourceName, names: [{ displayName: name }],
    phoneNumbers: [{ value: phone }],
    metadata: { sources: [{ id: resourceName.slice(7), type: 'CONTACT', etag: 'etag-1' }] }
  });
  const json = (body, status) => Response.json(body, { status });
  const request = async (value, { method, body, headers }) => {
    const url = new URL(value);
    if (url.hostname === 'oauth2.googleapis.com') {
      assert.equal(body.get('grant_type'), 'refresh_token');
      return json({ access_token: 'token-ficticio', expires_in: 3600 });
    }
    assert.equal(headers.Authorization, 'Bearer token-ficticio');
    if (url.hostname === 'openidconnect.googleapis.com') return json({ sub: subject });
    assert.equal(url.hostname, 'people.googleapis.com');
    if (url.pathname === '/v1/people/me/connections') {
      assert.equal(url.searchParams.get('personFields'), 'metadata,names,phoneNumbers');
      assert.equal(url.searchParams.get('sources'), 'READ_SOURCE_TYPE_CONTACT');
      if (!url.searchParams.get('pageToken')) return json({ nextPageToken: 'segunda-pagina' });
      assert.equal(url.searchParams.get('pageToken'), 'segunda-pagina');
      return json({ connections: invisible ? [] : [...contacts.values()] });
    }
    if (method === 'POST' && url.pathname === '/v1/people:createContact') {
      const data = JSON.parse(body);
      assert.deepEqual(Object.keys(data).sort(), ['names', 'phoneNumbers']);
      assert.deepEqual(Object.keys(data.names[0]), ['givenName']);
      assert.deepEqual(Object.keys(data.phoneNumbers[0]), ['value']);
      creates.push(data);
      if (fault === 'quota') {
        fault = '';
        return json({}, 429);
      }
      const resource = `people/c${contacts.size + 1}`;
      const person = makePerson(data.names[0].givenName, data.phoneNumbers[0].value, resource);
      contacts.set(resource, person);
      if (fault === 'response_lost') {
        fault = '';
        throw new Error('Respuesta ficticia perdida después de guardar');
      }
      return json(person);
    }
    const resource = url.pathname.slice(4).replace(/:updateContact$/, '');
    const current = contacts.get(resource);
    if (method === 'GET') return current ? json(current) : json({}, 404);
    assert.equal(method, 'PATCH');
    assert.equal(url.searchParams.get('updatePersonFields'), 'phoneNumbers');
    const data = JSON.parse(body);
    assert.equal(data.resourceName, resource);
    assert.equal(data.metadata.sources[0].etag, current.metadata.sources[0].etag);
    assert.deepEqual(Object.keys(data).sort(), ['metadata', 'phoneNumbers', 'resourceName']);
    updates.push(data);
    current.phoneNumbers = data.phoneNumbers;
    current.metadata.sources[0].etag = 'etag-2';
    if (fault === 'update_response_lost') {
      fault = '';
      throw new Error('Respuesta ficticia perdida después de corregir');
    }
    return json(current);
  };
  return {
    client: createPeopleContacts({ clientId: 'cliente', clientSecret: 'secreto', refreshToken: 'renovación', accountSub: subject }, { request }),
    contacts, creates, updates,
    add(name, phone, id) { contacts.set(`people/${id}`, makePerson(name, phone, `people/${id}`)); },
    failOnce(value) { fault = value; },
    hideResults(value) { invisible = value; }
  };
}

test('sincronización del CRM con la agenda sobre Firestore emulado', async t => {
  const env = await initializeTestEnvironment({ projectId, firestore: { rules: await readFile('firestore.rules', 'utf8') } });
  const emulatorAuth = new OAuth2Client();
  emulatorAuth.setCredentials({ access_token: 'owner' });
  const auth = new GoogleAuth({ authClient: emulatorAuth, projectId });
  const db = new Firestore({ projectId, auth, preferRest: true });
  const admin = env.authenticatedContext('admin-ficticio', { email: 'paco@escuelalosmitos.com' }).firestore();
  const ref = id => db.doc(studentContactPhonePath(contactsAppId, id));
  const job = async id => (await db.doc(`googleContactSync/${id}`).get()).data();
  let clock = 1760000000000;
  const now = () => clock;
  const edit = (id, value) => setDoc(doc(admin, ref(id).path), contactPhoneData(normalizeContactPhone(value)), { merge: true });
  const newStudent = (id, name, phone = '') => saveNewStudentWithPhone(admin, contactsAppId, id,
    { name, email: 'ficticio@example.com', globalStatus: 'activo' }, normalizeContactPhone(phone));
  const role = { admin: 'paco@escuelalosmitos.com', teacher: 'docente@example.com' };
  function callApi(fake, token) {
    const handler = createContactSyncHandler({
      db, google: fake.client, now, verifyToken: async value => ({ email: role[value] })
    });
    return handler(new Request('https://portal.example/api/agenda-contactos', {
      method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}
    }));
  }
  const click = async fake => {
    const response = await callApi(fake, 'admin');
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    return result;
  };
  const reset = async () => { await env.clearFirestore(); return fakePeopleApi(); };

  try {
    await t.test('el alta con teléfono solo sincroniza al pulsar el botón y la segunda pulsación no duplica el contacto', async () => {
      const fake = await reset();
      await newStudent('a', 'Alumna ficticia', '+1 (202) 555-0101');
      assert.equal(await job('a'), undefined);
      assert.equal(fake.contacts.size, 0);
      assert.equal((await click(fake)).synced, 1);
      assert.equal((await click(fake)).synced, 0);
      assert.equal(fake.creates.length, 1);
      assert.deepEqual(fake.creates[0], { names: [{ givenName: 'Alumna ficticia' }], phoneNumbers: [{ value: firstPhone }] });
      const profile = (await db.doc(`artifacts/${contactsAppId}/students/a`).get()).data();
      assert.equal(profile.phone, undefined);
      assert.equal((await ref('a').get()).data().phone, firstPhone);
      assert.equal((await job('a')).resourceName, 'people/c1');
      assert.equal((await job('a')).status, 'synced');
    });

    await t.test('una matrícula nueva con teléfono se guarda como unidad junto con la plaza', async () => {
      await reset();
      const classPath = `artifacts/${contactsAppId}/users/docente/recurringClasses/guitarra`;
      const target = doc(admin, classPath);
      const payload = { name: 'Alumno ficticio', classes: ['guitarra'] };
      const classUpdate = { ref: target, data: { studentIds: ['a'] } };
      await assert.rejects(saveNewStudentWithPhone(admin, contactsAppId, 'a', payload, firstPhone, classUpdate), { code: 'not-found' });
      assert.equal((await ref('a').get()).exists, false);
      assert.equal((await db.doc(`artifacts/${contactsAppId}/students/a`).get()).exists, false);
      await db.doc(classPath).set({ studentIds: [] });
      await saveNewStudentWithPhone(admin, contactsAppId, 'a', payload, firstPhone, classUpdate);
      assert.equal((await ref('a').get()).data().phone, firstPhone);
      assert.deepEqual((await db.doc(classPath).get()).data().studentIds, ['a']);
    });

    await t.test('alta sin teléfono, incorporación posterior, corrección y retirada sin borrar en Google', async () => {
      const fake = await reset();
      await newStudent('b', 'Alumno ficticio');
      assert.equal((await click(fake)).synced, 0);
      assert.equal(await job('b'), undefined);
      assert.equal(fake.contacts.size, 0);
      await edit('b', firstPhone);
      await click(fake);
      const binding = (await job('b')).resourceName;
      await edit('b', secondPhone);
      assert.equal(fake.contacts.get(binding).phoneNumbers[0].value, firstPhone);
      await click(fake);
      assert.equal((await job('b')).resourceName, binding);
      assert.equal(fake.contacts.get(binding).phoneNumbers[0].value, secondPhone);
      assert.equal(fake.updates.length, 1);
      await edit('b', '');
      await click(fake);
      assert.equal((await job('b')).status, 'no_phone');
      assert.equal(fake.contacts.get(binding).phoneNumbers[0].value, secondPhone);
    });

    await t.test('un límite de Google deja pendiente un siguiente intento manual', async () => {
      const fake = await reset();
      fake.failOnce('quota');
      await newStudent('c', 'Alumno con reintento', firstPhone);
      assert.equal((await click(fake)).retry, 1);
      const pending = await job('c');
      assert.equal(pending.status, 'pending');
      assert.equal(pending.createIntent, undefined);
      assert.equal((await click(fake)).waiting, 1);
      clock = pending.dueAt;
      await click(fake);
      assert.equal((await job('c')).status, 'synced');
      assert.equal(fake.contacts.size, 1);
    });

    await t.test('si el alta llegó a Google y se perdió la respuesta, se recupera el vínculo sin repetir el POST', async () => {
      const fake = await reset();
      fake.failOnce('response_lost');
      await newStudent('d', 'Alumna con respuesta perdida', firstPhone);
      await click(fake);
      fake.hideResults(true);
      clock = (await job('d')).dueAt;
      await click(fake);
      assert.equal((await job('d')).status, 'pending');
      assert.equal(fake.creates.length, 1);
      fake.hideResults(false);
      clock = (await job('d')).dueAt;
      await click(fake);
      assert.equal((await job('d')).resourceName, 'people/c1');
      assert.equal((await job('d')).status, 'synced');
      assert.equal(fake.creates.length, 1);
    });

    await t.test('si Google guardó la corrección antes del fallo, el reintento confirma el mismo contacto', async () => {
      const fake = await reset();
      await newStudent('a', 'Alumna con corrección', firstPhone);
      await click(fake);
      const binding = (await job('a')).resourceName;
      fake.failOnce('update_response_lost');
      await edit('a', secondPhone);
      await click(fake);
      const pending = await job('a');
      assert.equal(pending.status, 'pending');
      assert.equal(pending.lastPhone, firstPhone);
      clock = pending.dueAt;
      await click(fake);
      assert.equal((await job('a')).status, 'synced');
      assert.equal((await job('a')).lastPhone, secondPhone);
      assert.equal((await job('a')).resourceName, binding);
      assert.equal(fake.updates.length, 1);
    });

    await t.test('dos hermanos con un número familiar se quedan en revisión y no se mezclan', async () => {
      const fake = await reset();
      await newStudent('hermana-a', 'Hermana ficticia A', firstPhone);
      await newStudent('hermano-b', 'Hermano ficticio B', firstPhone);
      await Promise.all([click(fake), click(fake)]);
      assert.equal((await job('hermana-a')).reason, 'shared_phone');
      assert.equal((await job('hermano-b')).reason, 'shared_phone');
      assert.equal(fake.contacts.size, 0);
      assert.equal(fake.creates.length, 0);
    });

    await t.test('un hermano añadido después protege el número previamente vinculado', async () => {
      const fake = await reset();
      await newStudent('a', 'Hermana ficticia A', firstPhone);
      await click(fake);
      await newStudent('b', 'Hermano ficticio B', firstPhone);
      await click(fake);
      await edit('a', secondPhone);
      await click(fake);
      assert.equal((await job('a')).reason, 'shared_phone');
      assert.equal((await job('b')).reason, 'shared_phone');
      assert.equal(fake.updates.length, 0);
      assert.equal(fake.contacts.get('people/c1').phoneNumbers[0].value, firstPhone);
    });

    await t.test('una ficha de agenda inequívoca se reutiliza y las coincidencias dudosas se dejan intactas', async () => {
      const fake = await reset();
      fake.add('Alumna ya en agenda', firstPhone, 'existente');
      await newStudent('a', 'Alumna ya en agenda', firstPhone);
      await click(fake);
      assert.equal((await job('a')).resourceName, 'people/existente');
      assert.equal(fake.creates.length, 0);
      fake.add('Familiar uno', secondPhone, 'familiar1');
      fake.add('Familiar dos', secondPhone, 'familiar2');
      await edit('a', secondPhone);
      await click(fake);
      assert.equal((await job('a')).reason, 'existing_contact');
      assert.equal(fake.updates.length, 0);
      await edit('a', thirdPhone);
      await click(fake);
      assert.equal(fake.updates.length, 1);
      assert.equal(fake.contacts.get('people/existente').phoneNumbers[0].value, thirdPhone);
    });

    await t.test('solo se sincroniza el último cambio del CRM y se protege la agenda frente a otra cuenta', async () => {
      const fake = await reset();
      await newStudent('a', 'Alumna con ediciones', firstPhone);
      await edit('a', secondPhone);
      await ref('legado').set({ phone: thirdPhone });
      await click(fake);
      assert.equal((await job('a')).lastPhone, secondPhone);
      assert.equal(fake.creates.length, 1);
      assert.equal(await job('legado'), undefined);
      await ref('a').update({ phone: thirdPhone });
      await click(fake);
      assert.equal((await job('a')).lastPhone, secondPhone);
      const otherAccount = fakePeopleApi('otra-agenda-ficticia');
      await newStudent('b', 'Alumno de otra agenda', firstPhone);
      await click(otherAccount);
      assert.equal((await job('b')).reason, 'account_mismatch');
      assert.equal(otherAccount.creates.length, 0);
    });
    await t.test('la API exige sesión de Administración y el Preview no activa Google', async () => {
      const fake = await reset();
      await newStudent('a', 'Alumno ficticio', firstPhone);
      assert.equal((await callApi(fake)).status, 401);
      assert.equal((await callApi(fake, 'teacher')).status, 403);
      assert.equal(await job('a'), undefined);
      assert.equal(productionContactSyncHandler({ VERCEL_ENV: 'preview', GOOGLE_CONTACTS_SYNC_ENABLED: 'true' }), null);
      assert.equal(fake.creates.length, 0);
    });
  } finally {
    await db.terminate();
    await env.cleanup();
  }
});
