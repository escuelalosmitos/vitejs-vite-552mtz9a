import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parse } from 'espree';
import { transformWithOxc } from 'vite';
import * as jsxRuntime from 'react/jsx-runtime';
import { formatSchoolTimestamp } from '../src/components/schoolWorkflowUtils.js';
const source = await readFile('src/components/AdminPortal.jsx', 'utf8');
const start = source.indexOf('  const selectInboxGestion = async gestion => {');
const end = source.indexOf('\n  };', start) + 5;
function setup(getDoc) {
  const state = {};
  const context = { inboxDetailRequestRef: { current: 0 }, setInboxSelectedId: id => state.id = id, setInboxPrivateDetail: value => state.detail = value, getDoc, doc: (...args) => args, db: {}, appId: 'demo' };
  return { state, select: vm.runInNewContext(source.slice(start, end) + '\nselectInboxGestion;', context) };
}
test('seleccionar una solicitud pública no realiza lecturas privadas', async () => {
  const {state, select} = setup(() => { throw Error('lectura inesperada'); });
  await select({id:'publica'});
  assert.equal(state.id,'publica'); assert.equal(state.detail.loading,false);
});
test('una respuesta privada tardía no sustituye la selección más reciente', async () => {
  const pending = {};
  const {state, select} = setup(path => new Promise(resolve => pending[path.at(-1)] = resolve));
  const first = select({id:'A',hasPrivateDetails:true});
  const second = select({id:'B',hasPrivateDetails:true});
  pending.B({exists:()=>true,data:()=>({details:'Notas B'})}); await second;
  pending.A({exists:()=>true,data:()=>({details:'Notas A'})}); await first;
  assert.equal(state.id,'B'); assert.equal(state.detail.details,'Notas B');
});
test('un error al cargar notas permite reintentar la misma selección', async () => {
  let calls = 0;
  const {state, select} = setup(async () => { if (++calls === 1) throw Error('sin conexión'); return {exists:()=>true,data:()=>({details:'Recuperadas'})}; });
  const g = {id:'A',hasPrivateDetails:true};
  await select(g); assert.equal(state.detail.error,true);
  await select(g); assert.equal(state.detail.details,'Recuperadas'); assert.equal(state.detail.error,undefined);
});

async function personalView(name, props, services) {
  const source = await readFile(`src/components/${name}.jsx`, 'utf8');
  const compiled = (await transformWithOxc(source, `${name}.jsx`)).code;
  const ast = parse(compiled, { ecmaVersion: 'latest', sourceType: 'module', range: true });
  const slots = [], effects = [];
  let index = 0, tree;
  const hooks = {
    useState(initial) {
      const at = index++;
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial;
      return [slots[at], value => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }];
    },
    useEffect(callback, deps) {
      const at = index++;
      if (!slots[at] || deps.some((value, i) => value !== slots[at][i])) { slots[at] = deps; effects.push(callback); }
    }
  };
  const modules = { react: hooks, 'react/jsx-runtime': jsxRuntime,
    'lucide-react': { Mail: 'mail-icon', X: 'close-icon' }, ...services };
  const context = { crypto: { randomUUID: () => 'fixed-message-id' } };
  let code = '', end = 0;
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      code += compiled.slice(end, node.range[0]);
      for (const specifier of node.specifiers) context[specifier.local.name] = modules[node.source.value][specifier.imported.name];
      end = node.range[1];
    } else if (node.type === 'ExportDefaultDeclaration') {
      code += compiled.slice(end, node.range[0]); end = node.declaration.range[0];
    }
  }
  code += compiled.slice(end) + `\nglobalThis.View = ${name};`;
  vm.runInNewContext(code, context);
  const render = () => { index = 0; tree = context.View(props); effects.splice(0).forEach(callback => callback()); };
  const nodes = () => {
    const result = [];
    const walk = node => { if (Array.isArray(node)) return node.forEach(walk); if (node?.props) { result.push(node); walk(node.props.children); } };
    walk(tree); return result;
  };
  render(); return { render, nodes, props };
}

test('la bandeja personal carga por ID y permite leer y marcar sin formulario de respuesta', async () => {
  let emit, path;
  const writes = [];
  const view = await personalView('StudentInbox', { db: {}, appId: 'app', studentId: 'student-id', open: true, onToggle() {}, onClose() {} }, {
    'firebase/firestore': {
      collection: (_db, ...parts) => parts.join('/'), doc: (_db, ...parts) => parts.join('/'),
      onSnapshot: (ref, callback) => { path = ref; emit = callback; return () => {}; },
      serverTimestamp: () => 'server-time', updateDoc: async (ref, data) => writes.push([ref, data])
    }
  });
  assert.equal(path, 'artifacts/app/students/student-id/inboxMessages');
  emit({ docs: [{ id: 'message', data: () => ({ title: 'Aviso', body: 'Mensaje completo', readAt: null }) }] });
  view.render();
  assert.ok(view.nodes().some(node => node.type === 'p' && node.props.children === 'Mensaje completo'));
  assert.equal(view.nodes().filter(node => ['form', 'textarea', 'input'].includes(node.type)).length, 0);
  await view.nodes().find(node => node.type === 'button' && node.props.children === 'Marcar como leído').props.onClick();
  assert.equal(writes[0][0], 'artifacts/app/students/student-id/inboxMessages/message');
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0][1])), { readAt: 'server-time' });
});

test('marcar todo en la campanita registra los avisos pendientes y conserva el último marcador de lectura', async () => {
  const portal = await readFile('src/components/StudentPortal.jsx', 'utf8');
  const ast = parse(portal, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, range: true });
  const component = ast.body.find(node => node.type === 'ExportDefaultDeclaration').declaration;
  const handler = component.body.body.flatMap(node => node.declarations || [])
    .find(node => node.id.name === 'markAllTrayNotificationsRead');
  let profile = { id: 'student', lastSeenNotificationTray: '0001' };
  const commits = [], feedback = [];
  const markAll = vm.runInNewContext(`(${portal.slice(...handler.init.range)})`, {
    profile, appId: 'app', db: 'db', savingNoticeRead: '',
    newTrayNotifications: [
      { key: '0002', id: 'taller', type: 'workshop' },
      { id: 'publicacion', type: 'announcement', explicitRead: true },
      ...Array.from({ length: 100 }, (_, id) => ({ id, type: 'tray_notice', explicitRead: true })),
    ],
    doc: (root, ...parts) => [root, ...parts].join('/'),
    serverTimestamp: () => 'server-time',
    writeBatch() {
      const operations = [];
      return { set: (...args) => operations.push(args), commit: async () => commits.push(operations) };
    },
    runTransaction: (_, fn) => fn({
      get: async () => ({ data: () => ({ lastSeenNotificationTray: '0003' }) }),
      update() { assert.fail('La lectura de otra sesión es más reciente'); },
    }),
    setSavingNoticeRead: value => feedback.push(value),
    setNoticeReadError: value => assert.equal(value, ''),
    setProfile: update => { profile = update(profile); },
  });
  await markAll();
  assert.deepEqual(commits.map(batch => batch.length), [100, 1]);
  assert.equal(commits[0][0][0], 'db/artifacts/app/students/student/noticeReads/tablon-publicacion');
  assert.equal(commits[0][0][1].readAt, 'server-time');
  assert.equal(commits[1][0][0], 'db/artifacts/app/students/student/noticeReads/aviso-99');
  assert.equal(profile.lastSeenNotificationTray, '0003');
  assert.deepEqual(feedback, ['all', '']);
});

test('el envío personal conserva destinatarios e identidad del mensaje al reintentar y evita doble envío', async () => {
  const calls = [];
  const view = await personalView('PersonalMessageComposer', { db: {}, appId: 'app', user: { email: 'admin@example.com' }, recipients: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], onClose() {} }, {
    './personalMessagesStore.js': { sendPersonalMessages: async args => { calls.push(args); if (calls.length === 1) throw Error('fallo parcial'); } }
  });
  view.nodes().find(node => node.type === 'input').props.onChange({ target: { value: 'Asunto' } });
  view.nodes().find(node => node.type === 'textarea').props.onChange({ target: { value: 'Mensaje breve' } });
  view.render();
  await view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  view.render();
  assert.equal(view.nodes().find(node => node.type === 'textarea').props.disabled, true);
  await view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  view.render();
  await view.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].messageId, calls[1].messageId);
  assert.deepEqual([...calls[1].studentIds], ['a', 'b']);
  assert.ok(view.nodes().some(node => node.props.role === 'status' && node.props.children === 'Mensaje entregado.'));
});

test('Comunicación consulta los mensajes enviados por ID, muestra la lectura y permite recorrer el historial', async () => {
  const subscriptions = [];
  let emit;
  const view = await personalView('AdminStudentCommunication', { db: {}, appId: 'app', studentId: 'student-a' }, {
    'firebase/firestore': {
      query: (...args) => args,
      orderBy: (...args) => args,
      limit: count => count,
      onSnapshot: (ref, callback) => { subscriptions.push(ref); emit = callback; return () => {}; }
    },
    './personalMessagesStore.js': { personalMessagesRef: (_db, appId, studentId) => `artifacts/${appId}/students/${studentId}/inboxMessages` },
    './schoolWorkflowUtils.js': { formatSchoolTimestamp }
  });
  assert.deepEqual(subscriptions[0], ['artifacts/app/students/student-a/inboxMessages', ['createdAt', 'desc'], 26]);
  emit({ docs: [] });
  view.render();
  assert.ok(view.nodes().some(node => String(node.props.children).includes('Todavía no hay mensajes')));

  const entries = Array.from({ length: 26 }, (_, index) => ({
    title: `Aviso ${index}`, body: `Mensaje enviado ${index}`, createdAt: '2026-12-09T15:00:00Z',
    createdBy: 'coordinacion@example.test', readAt: index === 0 ? '2026-12-09T17:00:00Z' : null
  }));
  const docs = entries.map((entry, index) => ({ id: `message-${index}`, data: () => entry }));
  emit({ docs });
  view.render();
  assert.equal(view.nodes().filter(node => node.type === 'article').length, 25);
  assert.ok(view.nodes().some(node => node.props.children === 'Mensaje enviado 0'));
  assert.ok(view.nodes().some(node => /^Leído el .*18:00/.test(String(node.props.children))));
  assert.ok(view.nodes().some(node => node.props.children === 'Sin leer'));
  view.nodes().find(node => node.props.children === 'Ver mensajes anteriores').props.onClick();
  view.render();
  assert.equal(subscriptions.at(-1)[2], 51);
  emit({ docs });
  view.render();
  assert.equal(view.nodes().filter(node => node.type === 'article').length, 26);
  assert.ok(view.nodes().some(node => node.props.children === 'Mensaje enviado 25'));
});
