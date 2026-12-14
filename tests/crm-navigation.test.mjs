import test from 'node:test';
import { buildContactWhatsAppUrl, normalizeContactPhone, studentContactPhonePath } from '../src/components/studentContactPhoneUtils.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'espree';

const source = await readFile('src/components/AdminPortal.jsx', 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, range: true });
const mounts = [];
const text = node => source.slice(...node.range);
function walk(node, guards = []) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'LogicalExpression' && node.operator === '&&') {
    walk(node.left, guards);
    walk(node.right, [...guards, text(node.left)]);
    return;
  }
  if (node.type === 'ConditionalExpression') {
    walk(node.test, guards);
    walk(node.consequent, [...guards, text(node.test)]);
    walk(node.alternate, [...guards, `!(${text(node.test)})`]);
    return;
  }
  if (node.type === 'JSXOpeningElement' && node.name?.name === 'StableModalRenderer'
      && node.attributes.some(attribute => attribute.name?.name === 'render'
        && attribute.value?.expression?.name === 'StudentDossierModalOverlay')) mounts.push(guards);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'range') continue;
    if (Array.isArray(value)) value.forEach(item => walk(item, guards));
    else if (value && typeof value === 'object') walk(value, guards);
  }
}
walk(ast);
const renderedDossiers = (activeTab, studentDossierModal) => mounts.filter(guards => guards.every(guard =>
  vm.runInNewContext(`Boolean(${guard})`, { activeTab, studentDossierModal, activeDeferredErrorEntries: [], activeDeferredLoadingEntries: [] })
)).length;

test('la ficha seleccionada aparece una sola vez en Alumnos y desaparece en el resto del menú', () => {
  assert.equal(renderedDossiers('students', { id: 'alumno-prueba' }), 1);
  for (const tab of ['gestiones', 'mitobox', 'classes', 'danger', 'teachers', 'announcements', 'workshops', 'gamification', 'informes', 'settings']) {
    assert.equal(renderedDossiers(tab, { id: 'alumno-prueba' }), 0, tab);
  }
  assert.equal(renderedDossiers('students', null), 0);
  assert.equal(renderedDossiers('students', { id: 'alumno-prueba' }), 1);
});

test('Seguimiento aparece entre Historial y Retos musicales y recibe la ficha seleccionada por ID', () => {
  const sections = source.match(/const sectionOptions = \[([\s\S]*?)\];/)?.[1] || '';
  assert.deepEqual([...sections.matchAll(/label: '([^']+)'/g)].map(([, label]) => label), [
    'Resumen', 'Recuperaciones', 'Trámites', 'Comunicación', 'Historial', 'Seguimiento', 'Retos musicales'
  ]);
  assert.match(source, /section === 'learning-followup' && <AdminStudentLearningFollowup key=\{student.id\} user=\{user\} studentId=\{student.id\}/);
});
test('el número de contacto es opcional, conserva prefijos y abre únicamente el chat correspondiente', () => {
  assert.equal(normalizeContactPhone(''), '');
  assert.equal(normalizeContactPhone('612 000 123'), '+34612000123');
  assert.equal(normalizeContactPhone(34612000123), '+34612000123');
  assert.equal(normalizeContactPhone('0034 977 000 123'), '+34977000123');
  assert.equal(normalizeContactPhone('+33 (6) 12.00.01.23'), '+33612000123');
  assert.equal(normalizeContactPhone('+34 12345'), null);
  assert.equal(buildContactWhatsAppUrl('https://example.test/612000123'), '');
  assert.equal(buildContactWhatsAppUrl('612 000 123'), 'https://wa.me/34612000123');
  assert.equal(studentContactPhonePath('demo', 'alumno'), 'artifacts/demo/roleData/studentContacts/entries/alumno');
});
