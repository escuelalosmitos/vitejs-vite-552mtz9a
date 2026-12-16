import { createHash, randomUUID } from 'node:crypto';
import { FieldPath, FieldValue } from '@google-cloud/firestore';
import { contactSyncCollection, normalizeContactPhone, studentContactPhonePath } from '../shared/studentContactPhone.mjs';
import { googleContactResource, googlePhone, PeopleApiError } from './googlePeopleContacts.mjs';

export const contactsAppId = 'default-app-id';
const controlDocument = 'googleContactSyncControl/account';
const leaseMs = 5 * 60_000;
const maxAttempts = 8;
const maxReconcileAttempts = 4;
const accountReview = new Set(['authorization', 'account_mismatch']);
const cleared = () => FieldValue.delete();

function requestKey(snapshot) {
  const timestamp = snapshot?.data()?.crmSyncRequestedAt;
  return timestamp && Number.isInteger(timestamp.seconds) && Number.isInteger(timestamp.nanoseconds)
    ? `${timestamp.seconds}:${timestamp.nanoseconds}` : '';
}

function nameKey(value) {
  const canonical = String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
  return createHash('sha256').update(canonical).digest('hex');
}

function contactMatches(person, key, phone) {
  const name = person?.names?.[0];
  return Boolean(googleContactResource(person?.resourceName) && name && person.phoneNumbers?.length === 1
    && nameKey(name.displayName || name.givenName) === key && googlePhone(person.phoneNumbers[0]) === phone);
}

async function prepareContact(db, contactRef, jobRef, now) {
  return db.runTransaction(async tx => {
    const [current, savedJob] = await tx.getAll(contactRef, jobRef);
    const key = requestKey(current);
    if (current.data()?.crmAgendaChecked !== false || !key) return 'skipped';
    const phone = normalizeContactPhone(current.data()?.phone);
    const latest = savedJob.data();
    if (latest?.requestKey === key) {
      if (latest.requestedPhone !== phone) return 'skipped';
      if (latest.status === 'review' && accountReview.has(latest.reason)) {
        tx.update(jobRef, { status: 'pending', dueAt: now(), reason: cleared() });
        return 'ready';
      }
      return latest.dueAt > now() ? 'waiting' : 'ready';
    }
    if (!phone) {
      tx.update(contactRef, { crmAgendaChecked: true });
      if (savedJob.exists) tx.update(jobRef, {
        requestKey: key, requestedPhone: '', status: 'no_phone', dueAt: cleared(), reason: cleared()
      });
      return 'skipped';
    }
    tx.set(jobRef, {
      requestKey: key, requestedPhone: phone,
      status: 'pending', dueAt: now(),
      attempts: 0, reason: cleared(), updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return 'ready';
  });
}

async function finish(db, ref, job, outcome, link = {}) {
  return db.runTransaction(async tx => {
    const contactRef = db.doc(studentContactPhonePath(contactsAppId, ref.id));
    const [saved, contact] = await tx.getAll(ref, contactRef);
    const latest = saved.data();
    if (!latest) return;
    const patch = latest.requestKey === job.requestKey
      ? { ...outcome, ...link, updatedAt: FieldValue.serverTimestamp() } : link;
    if (Object.keys(patch).length) tx.set(ref, patch, { merge: true });
    if (requestKey(contact) !== job.requestKey || normalizeContactPhone(contact.data()?.phone) !== job.requestedPhone) return;
    if (outcome.status && outcome.status !== 'pending' && !accountReview.has(outcome.reason)) {
      tx.update(contactRef, { crmAgendaChecked: true });
    }
    return outcome.status;
  });
}

async function markCreateIntent(db, ref, contactRef, job, phone, key) {
  return db.runTransaction(async tx => {
    const [saved, contact] = await tx.getAll(ref, contactRef);
    if (saved.data()?.requestKey !== job.requestKey || requestKey(contact) !== job.requestKey
      || normalizeContactPhone(contact.data()?.phone) !== phone) return false;
    tx.update(ref, { createIntent: { phone, nameKey: key } });
    return true;
  });
}

const review = reason => ({ status: 'review', reason, dueAt: cleared() });
const done = () => ({ status: 'synced', reason: cleared(), dueAt: cleared(), attempts: 0 });
const link = (person, phone, key) => ({
  resourceName: person.resourceName, lastPhone: phone, contactNameKey: key, createIntent: cleared()
});

function retry(job, reason, now, cap = maxAttempts) {
  const attempts = (job.attempts || 0) + 1;
  if (attempts >= cap) return { ...review(reason === 'uncertain_create' ? reason : 'retry_exhausted'), attempts };
  const minutes = Math.min(5 * 2 ** (attempts - 1), 360);
  return { status: 'pending', attempts, reason, dueAt: now() + minutes * 60_000 };
}

async function processContact(db, ref, google, checkAccount, now) {
  const contactRef = db.doc(studentContactPhonePath(contactsAppId, ref.id));
  const studentRef = db.doc(`artifacts/${contactsAppId}/students/${ref.id}`);
  const [snapshot, contact, student] = await db.getAll(ref, contactRef, studentRef);
  const job = snapshot.data();
  if (job?.status !== 'pending' || job.dueAt > now()) return;
  if (!contact.exists) {
    await finish(db, ref, job, { status: 'no_phone', dueAt: cleared(), reason: cleared() });
    return;
  }
  const phone = normalizeContactPhone(contact.data()?.phone);
  if (requestKey(contact) !== job.requestKey || phone !== job.requestedPhone) {
    // La próxima pulsación leerá la edición más reciente. Una importación sin marcador se deja intacta.
    if (requestKey(contact) === job.requestKey) await finish(db, ref, job, review('source_changed'));
    return;
  }
  if (!phone) return;

  const name = String(student.data()?.name || '').trim();
  const key = nameKey(name);
  const complete = (outcome, binding) => finish(db, ref, job, outcome, binding);
  const shared = async number => {
    const matches = await db.collection(contactRef.parent.path).where('phone', '==', number).limit(2).get();
    return matches.docs.some(doc => doc.id !== ref.id);
  };
  const claimed = async person => {
    const matches = await ref.parent.where('resourceName', '==', person.resourceName).limit(2).get();
    return matches.docs.some(doc => doc.id !== ref.id);
  };
  const matchesAt = new Map();
  async function find(number) {
    if (!matchesAt.has(number)) matchesAt.set(number, await google.findByPhone(number));
    return matchesAt.get(number);
  }

  try {
    if (!name || student.data()?.globalStatus === 'baja') return await complete(review('student_unavailable'));
    if (await shared(phone)) return await complete(review('shared_phone'));
    await checkAccount();

    let { resourceName, lastPhone, contactNameKey } = job;
    if (job.createIntent) {
      const { phone: original, nameKey: originalName } = job.createIntent;
      const matches = await find(original);
      if (!matches.length) return await complete(retry(job, 'uncertain_create', now, maxReconcileAttempts));
      const [person] = matches;
      if (matches.length !== 1 || !contactMatches(person, originalName, original)
        || await shared(original) || await claimed(person)) return await complete(review('uncertain_create'));
      const binding = link(person, original, originalName);
      if (original === phone) return await complete(done(), binding);
      await complete({}, binding);
      ({ resourceName, lastPhone, contactNameKey } = binding);
    }

    const contacts = await find(phone);
    if (resourceName) {
      if (lastPhone !== phone && await shared(lastPhone)) return await complete(review('shared_phone'));
      if (contacts.some(person => person.resourceName !== resourceName)) return await complete(review('existing_contact'));
      const person = await google.get(resourceName);
      // Si Google guardó la corrección antes de un fallo, basta confirmar el resultado.
      if (contactMatches(person, contactNameKey, phone)) return await complete(done(), link(person, phone, contactNameKey));
      if (!contactMatches(person, contactNameKey, lastPhone)) return await complete(review('contact_changed'));
      const live = await contactRef.get();
      if (requestKey(live) !== job.requestKey || normalizeContactPhone(live.data()?.phone) !== phone) return;
      const updated = await google.updatePhone(person, phone);
      if (!contactMatches(updated, contactNameKey, phone) || updated.resourceName !== resourceName) {
        return await complete(retry(job, 'google_retry', now));
      }
      return await complete(done(), link(updated, phone, contactNameKey));
    }

    if (contacts.length) {
      const [person] = contacts;
      if (contacts.length !== 1 || !contactMatches(person, key, phone) || await claimed(person)) {
        return await complete(review('existing_contact'));
      }
      return await complete(done(), link(person, phone, key));
    }

    if (!await markCreateIntent(db, ref, contactRef, job, phone, key)) return;
    let created;
    try {
      created = await google.create(name, phone);
    } catch (error) {
      if (error instanceof PeopleApiError && !error.uncertain) {
        await complete({}, { createIntent: cleared() });
        throw error;
      }
      return await complete(retry(job, 'uncertain_create', now, maxReconcileAttempts));
    }
    if (!contactMatches(created, key, phone)) return await complete(retry(job, 'uncertain_create', now, maxReconcileAttempts));
    return await complete(done(), link(created, phone, key));
  } catch (error) {
    if (!(error instanceof PeopleApiError)) throw error;
    if (error.reason) return await complete(review(error.reason));
    if ([401, 403].includes(error.status)) return await complete(review('authorization'));
    if (error.status === 400) return await complete(review('contact_changed'));
    return await complete(retry(job, 'google_retry', now));
  }
}

export async function runContactSync(db, google, { now = Date.now } = {}) {
  const jobs = db.collection(contactSyncCollection);
  const contacts = db.doc(studentContactPhonePath(contactsAppId, '_')).parent;
  const query = contacts.where('crmAgendaChecked', '==', false).orderBy(FieldPath.documentId()).limit(25);
  let candidates = await query.get();
  const result = { synced: 0, review: 0, retry: 0, waiting: 0, more: false, busy: false };
  if (candidates.empty) return result;
  const control = db.doc(controlDocument);
  const token = randomUUID();
  const acquired = await db.runTransaction(async tx => {
    const data = (await tx.get(control)).data();
    if (data?.lockUntil > now()) return false;
    tx.set(control, { token, lockUntil: now() + leaseMs }, { merge: true });
    return true;
  });
  if (!acquired) return { ...result, busy: true };

  let verified = false;
  async function checkAccount() {
    if (verified) return;
    const subject = await google.account();
    await db.runTransaction(async tx => {
      const data = (await tx.get(control)).data();
      if (data?.accountSub && data.accountSub !== subject) {
        throw new PeopleApiError(403, { reason: 'account_mismatch' });
      }
      if (!data?.accountSub) tx.update(control, { accountSub: subject });
    });
    verified = true;
  }

  const start = now();
  try {
    while (!candidates.empty) {
      for (const contact of candidates.docs) {
        if (now() - start > 15_000) return { ...result, more: true };
        const job = jobs.doc(contact.id);
        const preparation = await prepareContact(db, contact.ref, job, now);
        if (preparation === 'waiting') result.waiting += 1;
        if (preparation !== 'ready') continue;
        const status = await processContact(db, job, google, checkAccount, now);
        if (status === 'synced') result.synced += 1;
        else if (status === 'review') result.review += 1;
        else if (status === 'pending') result.retry += 1;
      }
      if (candidates.size < 25) break;
      candidates = await query.startAfter(candidates.docs.at(-1)).get();
    }
    return result;
  } finally {
    await db.runTransaction(async tx => {
      if ((await tx.get(control)).data()?.token === token) {
        tx.update(control, { token: cleared(), lockUntil: cleared() });
      }
    });
  }
}
