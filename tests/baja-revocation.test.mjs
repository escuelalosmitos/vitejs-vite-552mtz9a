import assert from 'node:assert/strict';
import test from 'node:test';
import { getStudentBajaAction, restoreBajaSeat } from '../src/components/bajaRevocation.js';

const pending = { type: 'baja', studentId: 'alumna', status: 'pendiente' };

test('la retirada directa termina el día 19 o al iniciar Tadosi', () => {
  assert.equal(getStudentBajaAction(pending, '2026-12-19'), 'withdraw');
  assert.equal(getStudentBajaAction(pending, '2026-12-20'), 'request');
  assert.equal(getStudentBajaAction({ ...pending, bajaTadosiStartedAt: true }, '2026-12-15'), 'request');
  assert.equal(getStudentBajaAction({ ...pending, status: 'completado', bajaEffectiveDate: '2027-01-01' }, '2026-12-31'), 'request');
  assert.equal(getStudentBajaAction({ ...pending, status: 'completado', bajaEffectiveDate: '2027-01-01' }, '2027-01-01'), '');
  assert.equal(getStudentBajaAction({ ...pending, type: 'baja_servicios' }, '2026-12-19'), '');
  assert.equal(getStudentBajaAction({ ...pending, bajaRevocationStatus: 'requested' }, '2026-12-19'), '');
});

test('restaura solo la matrícula de ese trámite y comprueba altas confirmadas futuras', () => {
  const withdrawn = {
    id: 'alumna', classStartDate: '2026-11-01', classEndDate: '2026-12-31', scheduledEndDate: '2026-12-31',
    scheduledEndReason: 'baja_total', scheduledGestionId: 'baja', alias: 'A'
  };
  const other = { id: 'otro', endDate: '2027-01-05' };
  const recovery = { id: 'recuperación', isRecovery: true };
  const later = { id: 'nueva', classStartDate: '2027-01-04' };
  const clase = { capacity: 2, students: [withdrawn, other, recovery] };
  assert.deepEqual(restoreBajaSeat(clase, 'baja', 'alumna', '2027-01-01'), [
    { id: 'alumna', classStartDate: '2026-11-01', alias: 'A' }, other, recovery
  ]);
  assert.throws(() => restoreBajaSeat({ ...clase, students: [...clase.students, later] }, 'baja', 'alumna', '2027-01-01'), /plaza ya está comprometida/);
  assert.throws(() => restoreBajaSeat(clase, 'otra-baja', 'alumna', '2027-01-01'), /matrícula original/);
  assert.doesNotThrow(() => restoreBajaSeat({ ...clase, students: [...clase.students, { ...later, classStartDate: '2027-01-06' }] }, 'baja', 'alumna', '2027-01-01'));
});
