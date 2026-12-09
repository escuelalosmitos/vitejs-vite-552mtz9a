export function normalizeContactPhone(value) {
  const clean = String(value ?? '').trim().replace(/[\s().-]/g, '');
  if (!clean) return '';
  if (/^[6789]\d{8}$/.test(clean)) return `+34${clean}`;
  if (/^34[6789]\d{8}$/.test(clean)) return `+${clean}`;
  const international = clean.startsWith('00') ? `+${clean.slice(2)}` : clean;
  if (international.startsWith('+34')) return /^\+34[6789]\d{8}$/.test(international) ? international : null;
  return /^\+[1-9]\d{7,14}$/.test(international) ? international : null;
}

export function studentContactPhonePath(appId, studentId) {
  return `artifacts/${appId}/roleData/studentContacts/entries/${studentId}`;
}

export function buildContactWhatsAppUrl(value) {
  const phone = normalizeContactPhone(value);
  return phone ? `https://wa.me/${phone.slice(1)}` : '';
}
