import { app, today } from "./context.js";
import {
  getMonthIndex, getRecurringSnapshot, getTemplateSnapshot, ensureMonth, readMonthData,
  clampDay, numberValue, getCreditHistoricalPaidCount, getCreditLateFee,
  installmentValue, setCreditInstallmentPaid, splitInstallments,
} from "./logic.js";

export function period(index) {
  return { year: Math.floor(index / 12), month: index % 12 };
}

export function selectedIndex() {
  return getMonthIndex(app.selectedYear, app.selectedMonth);
}

export function sum(entries) {
  return entries.reduce((total, item) => total + Math.round(numberValue(item.value) * 100), 0) / 100;
}

export function totals(rows) {
  const expenses = rows.filter(row => !row.incoming);
  const income = rows.filter(row => row.incoming);
  const received = sum(income.filter(row => row.paid));
  const paid = sum(expenses.filter(row => row.paid));
  return {
    received, paid, balance: received - paid,
    pending: sum(expenses.filter(row => !row.paid)),
    expected: sum(income.filter(row => !row.paid)),
    overdue: sum(expenses.filter(row => row.overdue)),
    expenses: sum(expenses),
  };
}

function recurringRows(item, kind, start, end, add) {
  const fixed = kind === "template";
  const snapshotFor = fixed ? getTemplateSnapshot : getRecurringSnapshot;
  const first = fixed ? snapshotFor(item, app.selectedYear, app.selectedMonth) : item;
  const origin = getMonthIndex(first.startYear ?? today.getFullYear(), first.startMonth ?? today.getMonth());
  if (!Number.isInteger(origin) || origin < 0) return;
  for (let index = Math.max(origin, start); index <= end; index++) {
    const { year, month } = period(index);
    const snapshot = snapshotFor(item, year, month);
    if (snapshot.frequency === "annual" && snapshot.dueMonth !== month) continue;
    if (snapshot.frequency === "once" && (snapshot.year ?? item.startYear ?? first.startYear ?? today.getFullYear()) !== year) continue;
    if (snapshot.frequency === "once" && (snapshot.dueMonth ?? item.startMonth) !== month) continue;
    const data = readMonthData(year, month);
    const saved = data?.templateValues?.[item.id];
    const payment = fixed ? saved : data?.[kind + "Paid"]?.[item.id];
    const paid = fixed ? !!saved?.paid : !!payment;
    const value = fixed ? saved?.value ?? snapshot.value : snapshot.value;
    if (start === 0 && index < end && value == null) continue;
    add({
      kind, item, index, paid, name: snapshot.name, day: snapshot.dueDay,
      value: numberValue(value), manual: value == null,
      description: snapshot.description, lateFee: saved?.lateFee, paidAt: fixed ? saved?.paidAt : payment,
    });
  }
}

// The dashboard carries open occurrences forward. Reports count each due date once.
export function ledger(start = selectedIndex(), end = start, carry = false) {
  const rows = [];
  const first = carry ? 0 : start;
  const now = getMonthIndex(today.getFullYear(), today.getMonth());
  function add(row) {
    const { year, month } = period(row.index);
    const day = Math.min(clampDay(row.day), new Date(year, month + 1, 0).getDate());
    const paidIndex = getMonthIndex(row.paidAt?.year, row.paidAt?.month);
    const overdue = !row.paid && (row.index < now || (row.index === now && day < today.getDate()));
    if (row.index < start && !(overdue || paidIndex === start)) return;

    const value = numberValue(row.value) + (row.paid ? numberValue(row.lateFee) : 0);
    rows.push({ ...row, value, day, year, month, overdue, incoming: ["extra", "charge"].includes(row.kind) });
  }

  for (const [year, data] of Object.entries(app.state.years)) {
    for (const [month, entry] of Object.entries(data.months || {})) {
      const index = getMonthIndex(Number(year), Number(month));
      if (index < first || index > end) continue;
      for (const item of entry.bills || []) {
        add({ kind: "bill", item, index, name: item.name, day: item.dueDay, value: item.value,
          paid: !!item.paid, paidAt: item.paidAt, lateFee: item.lateFee });
      }
      if (index >= start) {
        for (const item of entry.extras || []) {
          add({ kind: "extra", item, index, name: item.name, day: item.day, value: item.value, paid: true });
        }
      }
    }
  }

  for (const kind of ["template", "subscription", "charge"]) {
    for (const item of app.state[kind + "s"]) recurringRows(item, kind, first, end, add);
  }

  for (const item of app.state.credits) {
    const historical = getCreditHistoricalPaidCount(item);
    const origin = getMonthIndex(item.startYear, item.startMonth) - historical;
    const kind = item.type === "purchase" ? "purchase" : "credit";
    for (let part = Math.max(historical, first - origin); part < item.installments && origin + part <= end; part++) {
      add({ kind, item, part, name: item.name, day: item.dueDay, index: origin + part,
        paid: !!item.paid?.includes(part), paidAt: item.payments?.[part], lateFee: getCreditLateFee(item, part),
        value: installmentValue(item, part) });
    }
  }

  for (const item of app.state.cardExpenses) {
    const card = app.state.creditCards.find(entry => entry.id === item.cardId);
    if (!card) continue;
    const origin = getMonthIndex(item.startYear, item.startMonth) + 1;
    const values = splitInstallments(item.totalValue, item.installments);
    for (let part = Math.max(0, first - origin); part < values.length && origin + part <= end; part++) {
      add({ kind: "card", item, part, name: item.name, day: card.dueDay, index: origin + part,
        paid: !!item.paid?.includes(part), paidAt: item.payments?.[part], value: values[part], description: card.name });
    }
  }
  return rows.sort((a, b) => Number(a.paid) - Number(b.paid) || a.index - b.index || a.day - b.day);
}

export function togglePayment(row, lateFee = 0, manualAmount = null) {
  const { kind, item, part, year, month } = row;
  const paid = !row.paid;
  const paidAt = { year: app.selectedYear, month: app.selectedMonth };
  if (kind === "credit" || kind === "purchase") {
    setCreditInstallmentPaid(item.id, part, paid, false, { ...paidAt, lateFee });
  } else if (kind === "card") {
    item.paid = (item.paid || []).filter(index => index !== part);
    item.payments ??= {};
    if (paid) {
      item.paid.push(part);
      item.payments[part] = paidAt;
    } else delete item.payments[part];
  } else if (kind === "bill" || kind === "template") {
    let record = item;
    if (kind === "template") {
      const data = ensureMonth(year, month);
      data.templateValues ??= {};
      record = data.templateValues[item.id] ??= {};
      if (manualAmount != null) record.value = manualAmount;
    }
    Object.assign(record, { paid, paidAt: paid ? paidAt : null, lateFee: paid ? lateFee : 0 });
  } else {
    const data = ensureMonth(year, month);
    data[kind + "Paid"] ??= {};
    data[kind + "Paid"][item.id] = paid ? paidAt : false;
  }
}
