export const MAX_LOGBOOK_FORMAT_LENGTH = 180000;

const textMarks = new Set(['bold', 'italic', 'underline']);
const childTypes = {
  doc: ['paragraph', 'bulletList', 'orderedList'],
  paragraph: ['text', 'hardBreak'],
  bulletList: ['listItem'],
  orderedList: ['listItem'],
  listItem: ['paragraph', 'bulletList', 'orderedList'],
};

function cleanNode(node, depth = 0) {
  if (!node || depth > 30) return null;
  if (node.type === 'text') {
    if (typeof node.text !== 'string' || !node.text) return null;
    const marks = [...new Set((Array.isArray(node.marks) ? node.marks : [])
      .map(mark => mark?.type).filter(type => textMarks.has(type)))].map(type => ({ type }));
    return { type: 'text', text: node.text, ...(marks.length ? { marks } : {}) };
  }
  if (node.type === 'hardBreak') return { type: 'hardBreak' };
  const allowed = Object.hasOwn(childTypes, node.type) ? childTypes[node.type] : null;
  if (!allowed) return null;
  const content = (Array.isArray(node.content) ? node.content : [])
    .filter(child => allowed.includes(child?.type)).map(child => cleanNode(child, depth + 1)).filter(Boolean);
  if (node.type === 'listItem' && content[0]?.type !== 'paragraph') return null;
  if ((node.type === 'orderedList' || node.type === 'bulletList') && !content.length) return null;
  const clean = { type: node.type, ...(content.length ? { content } : {}) };
  if (node.type === 'orderedList') {
    const start = node.attrs?.start;
    if (Number.isSafeInteger(start) && start >= 1 && start !== 1) clean.attrs = { start };
  }
  return clean;
}

function toPlainText(node) {
  if (node.type === 'text') return node.text;
  if (node.type === 'hardBreak') return '\n';
  const content = node.content || [];
  if (node.type === 'paragraph') return content.map(toPlainText).join('');
  if (node.type === 'bulletList') return content.map(item => `• ${toPlainText(item)}`).join('\n');
  if (node.type === 'orderedList') return content.map((item, index) => `${(node.attrs?.start || 1) + index}. ${toPlainText(item)}`).join('\n');
  return content.map(toPlainText).join('\n');
}

export function readFormattedLogbook(notes, notesFormat) {
  if (typeof notesFormat !== 'string' || !notesFormat || notesFormat.length > MAX_LOGBOOK_FORMAT_LENGTH) return null;
  try {
    const parsed = JSON.parse(notesFormat);
    if (parsed?.type !== 'doc') return null;
    const document = cleanNode(parsed);
    return document?.content?.length && toPlainText(document) === notes ? document : null;
  } catch {
    return null;
  }
}

export function editorLogbookContent(notes = '', notesFormat = '') {
  return readFormattedLogbook(notes, notesFormat) || {
    type: 'doc',
    content: notes.split(/\r\n|\n|\r/).map(line => ({
      type: 'paragraph',
      ...(line ? { content: [{ type: 'text', text: line }] } : {}),
    })),
  };
}

export function saveFormattedLogbook(value) {
  const document = cleanNode(value);
  const notes = toPlainText(document);
  return { notes, notesFormat: notes.trim() ? JSON.stringify(document) : '' };
}

export function getLogbookUpdate(session, email, teacherName) {
  const { notes = '', notesFormat = '', originalNotes = '', originalNotesFormat = '' } = session;
  if (notes === originalNotes && notesFormat === originalNotesFormat) return {};
  if (notesFormat.length > MAX_LOGBOOK_FORMAT_LENGTH) {
    throw new Error('El contenido de la bitácora es demasiado largo. Reduce el texto o el formato antes de guardar.');
  }
  return {
    notes, notesFormat, notesUpdatedAt: new Date().toISOString(),
    notesUpdatedBy: email, notesUpdatedByName: teacherName,
  };
}
