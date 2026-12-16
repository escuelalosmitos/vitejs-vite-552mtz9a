import { normalizeContactPhone } from '../shared/studentContactPhone.mjs';

export const contactsScope = 'https://www.googleapis.com/auth/contacts';
export const userInfoUrl = 'https://openidconnect.googleapis.com/v1/userinfo';
const peopleApi = 'https://people.googleapis.com/v1/';
const readFields = 'metadata,names,phoneNumbers';

export class PeopleApiError extends Error {
  constructor(status, { uncertain = false, reason = '' } = {}) {
    super('Error de Google Contactos');
    this.status = status;
    this.uncertain = uncertain;
    this.reason = reason;
  }
}

export function googleContactResource(value) {
  return /^people\/[\w.-]+$/.test(value || '') ? value : '';
}

export const googlePhone = entry => normalizeContactPhone(entry.canonicalForm) || normalizeContactPhone(entry.value);

export function createPeopleContacts(config, { request = fetch, now = Date.now } = {}) {
  let credentials;

  async function json(url, options = {}, mutation = false) {
    let response;
    try {
      response = await request(url, { ...options, signal: AbortSignal.timeout(12000) });
    } catch {
      throw new PeopleApiError(0, { uncertain: mutation });
    }
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const status = error?.error?.status === 'FAILED_PRECONDITION' ? 409 : response.status;
      throw new PeopleApiError(status, { uncertain: mutation && (status === 408 || status >= 500) });
    }
    try {
      return await response.json();
    } catch {
      throw new PeopleApiError(0, { uncertain: mutation });
    }
  }

  async function authorize() {
    if (credentials?.expiresAt > now()) return credentials;
    const { clientId, clientSecret, refreshToken, accountSub } = config || {};
    if (!clientId || !clientSecret || !refreshToken || !accountSub) {
      throw new PeopleApiError(401, { reason: 'authorization' });
    }
    const grant = await json('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token'
      })
    }).catch(error => {
      if (error.status === 400) throw new PeopleApiError(401, { reason: 'authorization' });
      throw error;
    });
    if (!grant.access_token) throw new PeopleApiError(401, { reason: 'authorization' });
    const headers = { Authorization: `Bearer ${grant.access_token}` };
    const identity = await json(userInfoUrl, { headers });
    if (identity.sub !== accountSub) throw new PeopleApiError(403, { reason: 'account_mismatch' });
    credentials = {
      headers, subject: identity.sub,
      expiresAt: now() + Math.max(1000, (Number(grant.expires_in) - 60) * 1000)
    };
    return credentials;
  }

  async function people(path, params, method = 'GET', body) {
    const { headers } = await authorize();
    const url = new URL(`${peopleApi}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return json(url, {
      method,
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      ...(body ? { body: JSON.stringify(body) } : {})
    }, method !== 'GET');
  }

  return {
    async account() { return (await authorize()).subject; },
    async findByPhone(phone) {
      const matches = new Map();
      const tokens = new Set();
      const deadline = now() + 20_000;
      let pageToken;
      do {
        if (tokens.has(pageToken) || tokens.size >= 50 || now() > deadline) {
          throw new PeopleApiError(409, { reason: 'agenda_incomplete' });
        }
        tokens.add(pageToken);
        const page = await people('people/me/connections', {
          personFields: readFields, sources: 'READ_SOURCE_TYPE_CONTACT', pageSize: '1000',
          ...(pageToken ? { pageToken } : {})
        });
        for (const person of page.connections || []) {
          if (person.phoneNumbers?.some(entry => googlePhone(entry) === phone)) matches.set(person.resourceName, person);
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
      return [...matches.values()];
    },
    async get(resourceName) {
      if (!googleContactResource(resourceName)) return null;
      try {
        return await people(resourceName, { personFields: readFields, sources: 'READ_SOURCE_TYPE_CONTACT' });
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },
    async create(name, phone) {
      return people('people:createContact', { personFields: readFields, sources: 'READ_SOURCE_TYPE_CONTACT' }, 'POST', {
        names: [{ givenName: name }],
        phoneNumbers: [{ value: phone }]
      });
    },
    async updatePhone(person, phone) {
      // Solo se reemplaza el teléfono. People API exige el etag de la fuente CONTACT.
      const sources = person.metadata?.sources?.filter(source => source.type === 'CONTACT') || [];
      if (sources.length !== 1 || !sources[0].etag || !googleContactResource(person.resourceName)) {
        throw new PeopleApiError(409, { reason: 'contact_changed' });
      }
      return people(`${person.resourceName}:updateContact`, {
        updatePersonFields: 'phoneNumbers', personFields: readFields, sources: 'READ_SOURCE_TYPE_CONTACT'
      }, 'PATCH', {
        resourceName: person.resourceName,
        metadata: { sources: [{ type: 'CONTACT', id: sources[0].id, etag: sources[0].etag }] },
        phoneNumbers: [{ value: phone, ...(person.phoneNumbers[0].type ? { type: person.phoneNumbers[0].type } : {}) }]
      });
    }
  };
}
