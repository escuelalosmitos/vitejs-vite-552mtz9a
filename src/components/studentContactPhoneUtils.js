import { normalizeContactPhone } from '../../shared/studentContactPhone.mjs';
export { contactSyncCollection, normalizeContactPhone, studentContactPhonePath } from '../../shared/studentContactPhone.mjs';

export function buildContactWhatsAppUrl(value) {
  const phone = normalizeContactPhone(value);
  return phone ? `https://wa.me/${phone.slice(1)}` : '';
}
