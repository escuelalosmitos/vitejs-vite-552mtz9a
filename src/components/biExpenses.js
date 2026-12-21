const toCents = amount => {
  const cents = Math.round(Number(amount) * 100);
  return Number.isSafeInteger(cents) ? cents : 0;
};

const euroFormat = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
export const formatBiMoney = value => euroFormat.format(Number(value) || 0);

export function getCenterExpenseLines(center, expensesByCenter) {
  const saved = expensesByCenter[center.id];
  if (Array.isArray(saved)) return saved;
  const amount = toCents(center.fixedMonthlyCost) / 100;
  return amount ? [{ id: 'legacy-total', name: 'Gastos anteriores', amount }] : [];
}

export function getExpenseLinesTotal(lines) {
  return lines.reduce((total, line) => total + toCents(line.amount), 0) / 100;
}

export function sameCenterExpenseLines(saved, baseline) {
  if (saved === baseline) return true;
  if (!Array.isArray(saved) || !Array.isArray(baseline) || saved.length !== baseline.length) return false;
  return saved.every((line, index) => {
    const previous = baseline[index];
    return line?.id === previous?.id && line?.name === previous?.name && line?.amount === previous?.amount;
  });
}

export function getSharedExpenseAllocation(saved, legacySettings = {}) {
  return {
    otherMonthlyAmount: toCents(saved?.otherMonthlyAmount ?? legacySettings.gastosFijos?.global) / 100,
    pacoMonthlySalary: Math.max(0, toCents(saved?.pacoMonthlySalary)) / 100,
    notes: String(saved?.notes ?? legacySettings.fixedCostsNotes ?? '')
  };
}

function allocateExpense(cents, rows, weight) {
  const totalWeight = rows.reduce((sum, row) => sum + row[weight], 0);
  if (totalWeight <= 0) return { byName: new Map(), unallocated: cents };

  const amount = Math.abs(cents);
  const recipients = rows.filter(row => row[weight] > 0).map(row => {
    const share = amount * (row[weight] / totalWeight);
    const whole = Math.floor(share);
    return { name: row.name, whole, fraction: share - whole };
  }).sort((a, b) => b.fraction - a.fraction);
  // Distribuye los céntimos sobrantes por los mayores restos para cuadrar el total.
  const remainder = amount - recipients.reduce((sum, row) => sum + row.whole, 0);
  const sign = cents < 0 ? -1 : 1;
  return {
    byName: new Map(recipients.map(({ name, whole }, index) => [name, sign * (whole + (index < remainder ? 1 : 0))])),
    unallocated: 0
  };
}

export function calculateBiExpenses(porSede, centers, expensesByCenter, sharedAmount, pacoMonthlySalary = 0) {
  const localCosts = new Map();
  for (const center of centers.filter(center => center.status === 'active')) {
    const cents = toCents(getExpenseLinesTotal(getCenterExpenseLines(center, expensesByCenter)));
    localCosts.set(center.name, (localCosts.get(center.name) || 0) + cents);
  }

  const sharedCents = toCents(sharedAmount);
  const pacoSalaryCents = Math.max(0, toCents(pacoMonthlySalary));
  const rows = Object.entries(porSede).map(([name, stats]) => ({
    name, stats, revenue: Math.max(0, toCents(stats.ingresos)), pacoHours: Math.max(0, Number(stats.horasSemanalesPaco) || 0)
  }));
  const shared = allocateExpense(sharedCents, rows, 'revenue');
  const salary = allocateExpense(pacoSalaryCents, rows, 'pacoHours');

  const totalLocalCents = [...localCosts.values()].reduce((sum, amount) => sum + amount, 0);
  return {
    gastosPropiosTotal: totalLocalCents / 100,
    gastosCompartidosTotal: (sharedCents + pacoSalaryCents) / 100,
    otrosGastosCompartidosTotal: sharedCents / 100,
    sueldoPacoTotal: pacoSalaryCents / 100,
    gastosCompartidosSinRepartir: (shared.unallocated + salary.unallocated) / 100,
    otrosGastosCompartidosSinRepartir: shared.unallocated / 100,
    sueldoPacoSinRepartir: salary.unallocated / 100,
    totalFijos: (totalLocalCents + sharedCents + pacoSalaryCents) / 100,
    porSede: Object.fromEntries(rows.map(({ name, stats }) => {
      const gastosPropios = (localCosts.get(name) || 0) / 100;
      const sharedAllocated = shared.byName.get(name) || 0;
      const salaryAllocated = salary.byName.get(name) || 0;
      const gastosCompartidos = (sharedAllocated + salaryAllocated) / 100;
      const margenPropio = stats.ingresos - stats.costesProf - gastosPropios;
      return [name, { ...stats, gastosPropios, gastosCompartidos, otrosGastosCompartidos: sharedAllocated / 100,
        sueldoPacoImputado: salaryAllocated / 100, margenPropio, resultadoTrasCompartidos: margenPropio - gastosCompartidos }];
    }))
  };
}
