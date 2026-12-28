import { app, today } from "./context.js";
import * as browserLogic from "./logic.js";
const { clampDay, numberValue, splitInstallments } = browserLogic;

export function period(index) {
  return { year: Math.floor(index / 12), month: index % 12 };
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

export function createLedger(app, today, logic, consume = () => {}) {
  const { getMonthIndex, getRecurringSnapshot, getTemplateSnapshot, ensureMonth, readMonthData,
    getCreditHistoricalPaidCount, getCreditDueRef, getCreditLateFee, installmentValue, setCreditInstallmentPaid } = logic;

  function selectedIndex() {
    return getMonthIndex(app.selectedYear, app.selectedMonth);
  }

  // Keep settled bills visible at their due date, but count cash only when it moved.
  function monthlyMovements(rows) {
    return rows.filter(row => {
      if (!row.paid || row.paidAt?.year == null || row.paidAt?.month == null) return true;
      return getMonthIndex(row.paidAt.year, row.paidAt.month) === selectedIndex();
    });
  }

  function recurringRows(item, kind, start, end, add, advance = []) {
    const fixed = kind === "template";
    const snapshotFor = fixed ? getTemplateSnapshot : getRecurringSnapshot;
    const first = fixed ? snapshotFor(item, app.selectedYear, app.selectedMonth) : item;
    const origin = getMonthIndex(first.startYear ?? today.getFullYear(), first.startMonth ?? today.getMonth());
    if (!Number.isInteger(origin) || origin < 0) return;
    consume(Math.max(0, Math.min(item.endBefore ?? Infinity, end + 1) - Math.max(origin, start)));
    const firstIndex = Math.max(origin, start);
    const regular = Math.max(0, end - firstIndex + 1);
    for (let step = 0; step < regular + advance.length; step++) {
      const index = step < regular ? firstIndex + step : advance[step - regular];
      if (index < origin) continue;
      if (Number.isInteger(item.endBefore) && index >= item.endBefore) continue;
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
        frequency: snapshot.frequency, description: snapshot.description, category: snapshot.category,
        lateFee: saved?.lateFee, paidAt: fixed ? saved?.paidAt : payment,
      });
    }
  }

  function isLate(index, day) {
    const now = getMonthIndex(today.getFullYear(), today.getMonth());
    return index < now || (index === now && day < today.getDate());
  }

  function dueDay(year, month, day) {
    return Math.min(clampDay(day), new Date(year, month + 1, 0).getDate());
  }

  function creditSchedule(item) {
    consume(item.installments);
    const previous = getCreditHistoricalPaidCount(item);
    const paid = new Set(item.paid);
    const kind = item.type === "purchase" ? "purchase" : "credit";
    return Array.from({ length: item.installments }, (_, part) => {
      const { year, month } = getCreditDueRef(item, part, previous);
      const paidAt = item.payments?.[part];
      const day = dueDay(year, month, item.dueDay);
      const index = getMonthIndex(year, month);
      return {
        kind, item, part, year, month, name: item.name, index, day, paid: paid.has(part), paidAt,
        overdue: !paid.has(part) && isLate(index, day),
        historical: part < previous || !!paidAt?.historical,
        lateFee: getCreditLateFee(item, part), value: installmentValue(item, part),
      };
    });
  }

  // The dashboard carries open occurrences forward. Reports count each due date once.
  function ledger(start = selectedIndex(), end = start, carry = false) {
    const rows = [];
    const first = carry ? 0 : start;
    function add(row) {
      const { year, month } = period(row.index);
      const day = dueDay(year, month, row.day);
      const paidIndex = getMonthIndex(row.paidAt?.year, row.paidAt?.month);
      const overdue = row.overdue ?? (!row.paid && isLate(row.index, day));
      const paidHere = row.paid && paidIndex === start;
      if (row.index < start && !overdue && !paidHere) return;
      if (row.index > end && !(carry && paidHere)) return;

      const value = numberValue(row.value) + (row.paid ? numberValue(row.lateFee) : 0);
      rows.push({ ...row, value, day, year, month, overdue, incoming: ["extra", "charge"].includes(row.kind) });
    }

    // Early payments affect cash in the selected month, even when due later.
    const advance = new Map();
    const paidHere = payment => payment && getMonthIndex(payment.year, payment.month) === start;
    for (const [year, data] of Object.entries(app.state.years)) {
      for (const [month, entry] of Object.entries(data.months || {})) {
        const index = getMonthIndex(Number(year), Number(month));
        if (index < first || (index > end && !carry)) continue;
        if (index > end) {
          for (const kind of ["template", "subscription", "charge"]) {
            const records = kind === "template" ? entry.templateValues : entry[kind + "Paid"];
            for (const [id, value] of Object.entries(records || {})) {
              if (!paidHere(kind === "template" ? value?.paidAt : value)) continue;
              const key = kind + ":" + id;
              if (!advance.has(key)) advance.set(key, []);
              advance.get(key).push(index);
            }
          }
        }
        for (const item of entry.bills || []) {
          add({ kind: "bill", item, index, name: item.name, day: item.dueDay, value: item.value,
            paid: !!item.paid, paidAt: item.paidAt, lateFee: item.lateFee });
        }
        if (index >= start && index <= end) {
          for (const item of entry.extras || []) {
            add({ kind: "extra", item, index, name: item.name, day: item.day, value: item.value, paid: true });
          }
        }
      }
    }

    for (const kind of ["template", "subscription", "charge"]) {
      for (const item of app.state[kind + "s"]) recurringRows(item, kind, first, end, add, advance.get(kind + ":" + item.id));
    }

    for (const item of app.state.credits) {
      for (const row of creditSchedule(item)) {
        if (!row.historical && row.index >= first && (row.index <= end || (carry && row.paid))) add(row);
      }
    }

    for (const item of app.state.cardExpenses) {
      const card = app.state.creditCards.find(entry => entry.id === item.cardId);
      if (!card) continue;
      const origin = getMonthIndex(item.startYear, item.startMonth) + 1;
      consume(item.installments);
      const values = splitInstallments(item.totalValue, item.installments);
      for (let part = Math.max(0, first - origin); part < values.length && (carry || origin + part <= end); part++) {
        if (origin + part > end && !paidHere(item.payments?.[part])) continue;
        add({ kind: "card", item, part, name: item.name, day: card.dueDay, index: origin + part,
          paid: !!item.paid?.includes(part), paidAt: item.payments?.[part], value: values[part], description: card.name });
      }
    }
    return rows.sort((a, b) => Number(a.paid) - Number(b.paid) || a.index - b.index || a.day - b.day);
  }

  function togglePayment(row, lateFee = 0, manualAmount = null) {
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

  return { selectedIndex, monthlyMovements, creditSchedule, ledger, togglePayment };
}

export const { selectedIndex, monthlyMovements, creditSchedule, ledger, togglePayment } =
  createLedger(app, today, browserLogic);
