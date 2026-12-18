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

export function calculateBiExpenses(porSede, centers, expensesByCenter, sharedAmount) {
  const localCosts = new Map();
  for (const center of centers.filter(center => center.status === 'active')) {
    const cents = toCents(getExpenseLinesTotal(getCenterExpenseLines(center, expensesByCenter)));
    localCosts.set(center.name, (localCosts.get(center.name) || 0) + cents);
  }

  const sharedCents = toCents(sharedAmount);
  const rows = Object.entries(porSede).map(([name, stats]) => ({
    name, stats, revenue: Math.max(0, toCents(stats.ingresos)), allocated: 0
  }));
  const totalRevenue = rows.reduce((sum, row) => sum + row.revenue, 0);
  if (totalRevenue > 0) {
    const amount = Math.abs(sharedCents);
    const recipients = rows.filter(row => row.revenue > 0).map(row => {
      const share = amount * (row.revenue / totalRevenue);
      row.allocated = Math.floor(share);
      return { row, fraction: share - row.allocated };
    }).sort((a, b) => b.fraction - a.fraction);
    // Assign remaining cents by largest fractional share so the allocation balances exactly.
    const remainder = amount - recipients.reduce((sum, { row }) => sum + row.allocated, 0);
    for (const { row } of recipients.slice(0, remainder)) row.allocated += 1;
  }

  const totalLocalCents = [...localCosts.values()].reduce((sum, amount) => sum + amount, 0);
  return {
    gastosPropiosTotal: totalLocalCents / 100,
    gastosCompartidosTotal: sharedCents / 100,
    gastosCompartidosSinRepartir: totalRevenue > 0 ? 0 : sharedCents / 100,
    totalFijos: (totalLocalCents + sharedCents) / 100,
    porSede: Object.fromEntries(rows.map(({ name, stats, allocated }) => {
      const gastosPropios = (localCosts.get(name) || 0) / 100;
      const gastosCompartidos = (sharedCents < 0 ? -allocated : allocated) / 100;
      const margenPropio = stats.ingresos - stats.costesProf - gastosPropios;
      return [name, { ...stats, gastosPropios, gastosCompartidos, margenPropio, resultadoTrasCompartidos: margenPropio - gastosCompartidos }];
    }))
  };
}
