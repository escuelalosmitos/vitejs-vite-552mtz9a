import { createLearningHandler } from './learningFollowup.mjs';
import { migrationStore } from './learningProductionMigration.mjs';
import { sealDriveFile } from './learningDriveVerification.mjs';

export const previewStudent = 'edea-prueba';
export const previewToken = 'edea.preview.aislado';
const app = 'artifacts/default-app-id';
const scope = 'profe-origen~guitarra-origen';
const original = `${app}/users/profe-origen/recurringClasses/guitarra-origen`;
const destination = `${app}/users/profe-destino/recurringClasses/guitarra-destino`;
const studentPath = `${app}/students/${previewStudent}`;
const account = { uid: 'edea-demo', email: 'edea@example.test' };
const scenarioCookie = 'seguimiento_escenario_prueba';
export const previewEntry = `${scope}~hoja-prueba`;
export const originalEnrollment = original;
export const destinationEnrollment = destination;
const subject = 'Guitarra';
const subjectKey = Buffer.from('guitarra').toString('base64url');
const sealKey = Buffer.alloc(32, 1).toString('hex');
const proof = { fileId: 'pdf-ficticio', fileVersion: '1', mimeType: 'application/pdf', sharedDriveId: 'profesorado-ficticio' };

function task(id, title, archivedAt = '') {
  const entry = { id, title, archivedAt, kind: 'task', scope, instrument: subject, subjectKey,
    createdAt: '2026-12-10T12:00:00.000Z', author: 'Profesorado', type: 'document' };
  return [`${studentPath}/learningTasks/${scope}~${id}`, { ...entry,
    sealedFile: sealDriveFile(sealKey, previewStudent, { ...entry, classPath: original, id: `${scope}~${id}` }, proof) }];
}

const tasks = new Map([
  task('hoja-prueba', 'PDF protegido · hoja de práctica'),
  task('hoja-archivada', 'PDF protegido · lectura conseguida', '2026-12-11T12:00:00.000Z')
]);

function previewPdf() {
  const body = 'BT /F1 22 Tf 55 720 Td (Escuela Los Mitos) Tj 0 -35 Td (PDF de prueba de Mi seguimiento) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${body.length} >>\nstream\n${body}endstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const start = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${pdf}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

export async function previewScenario(request) {
  if (request.headers.get('authorization') !== `Bearer ${previewToken}`) return new Response(null, { status: 401 });
  const { scenario } = (await request.json().catch(() => null)) || {};
  if (!['original', 'traslado', 'baja'].includes(scenario)) return new Response(null, { status: 400 });
  return Response.json({ scenario }, { headers: {
    'Set-Cookie': `${scenarioCookie}=${scenario}; Path=/api/seguimiento; Secure; HttpOnly; SameSite=Strict`,
    'Cache-Control': 'private, no-store'
  } });
}

export function previewFollowup(request) {
  const scenario = (request.headers.get('cookie') || '')
    .match(/(?:^|;\s*)seguimiento_escenario_prueba=(original|traslado|baja)(?:;|$)/)?.[1] || 'original';
  const path = scenario === 'original' ? original : destination;
  const makeClass = refPath => {
    const studentIds = path === refPath ? [previewStudent] : [];
    return { subject, studentIds, students: studentIds.map(id => ({ id })), isRecurring: true };
  };
  const effective = scenario === 'baja';
  const records = new Map([
    [studentPath, { globalStatus: 'activo', classes: [path.split('/').at(-1)], scheduledBaja: effective,
      scheduledBajaEffectiveDate: effective ? '2026-12-13' : '2026-12-14' }],
    [`${app}/access/${account.uid}`, { ...account, role: 'student', studentId: previewStudent, portalEnabled: true }],
    [original, makeClass(original)],
    [destination, makeClass(destination)],
    [`${app}/roleData/studentClassCatalog`, { classes: [original, destination]
      .map(refPath => ({ id: refPath.split('/').at(-1), refPath })) }],
    ...tasks
  ]);
  const store = migrationStore({ classPath: original, files: new Map() }, async key => records.get(key), {
    sealKey, schoolFollowup: true,
    queryTasks: async (id, field, value) => id === previewStudent
      ? [...tasks.values()].filter(entry => entry[field] === value)
      : []
  });
  return createLearningHandler({
    store, schoolFollowup: true, pilotStudentId: previewStudent, pilotReadOnly: true,
    date: () => '2026-12-13',
    async verifyToken(token) {
      if (token !== previewToken) throw new Error('Sesión de prueba no válida');
      return account;
    },
    drive: {
      async check(fileId, storedProof) {
        if (fileId !== proof.fileId || storedProof?.sharedDriveId !== proof.sharedDriveId) throw new Error('PDF fuera de la prueba');
        return proof;
      },
      async open() { return new Response(previewPdf()); }
    }
  })(request);
}
