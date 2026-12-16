export function classRosterMovements(seats, {
  start, end, studentById, startFor, endFor, dayAfter, maintenancePeriods = [],
}) {
  const inside = date => Boolean(date && date >= start && date <= end);
  const seen = new Set();
  const rows = [];
  function add(seat, type, date, pending, until = '') {
    if (!inside(date) && !(type === 'Mantenimiento' && date && until && date <= end && until >= start)) return;
    const key = `${seat.id}|${type}|${date}|${until}`;
    if (seen.has(key)) return;
    seen.add(key);
    const student = studentById.get(seat.id);
    const name = (student?.useAlias && student.alias) || student?.name || seat.name || seat.studentName || 'Alumno';
    rows.push({ key, name, type, date, until, pending });
  }
  for (const seat of seats) {
    const student = studentById.get(seat.id);
    const begins = startFor(seat, student);
    const finishes = endFor(seat, student);
    if (begins && finishes && finishes < begins) continue;
    add(seat, 'Alta', begins, seat.biPendingStart === true);
    if (finishes) add(seat, 'Baja', dayAfter(finishes), seat.biPendingEnd === true);
    for (const period of maintenancePeriods) {
      if (period.studentId !== seat.id || !period.from || !period.until
        || ['cancelled', 'cancelada', 'finalizada', 'expired'].includes(String(period.status || '').toLowerCase())
        || (begins && begins > period.until) || (finishes && finishes < period.from)) continue;
      add(seat, 'Mantenimiento', period.from, period.biProjectedPending === true, period.until);
    }
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'es'));
}
