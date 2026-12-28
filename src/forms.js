import { app, monthNames, today } from "./context.js";
import {
  escapeHtml as esc, money, getCreditHistoricalPaidCount, getCreditPaidTotal, getCreditRemainingTotal, getCreditInstallmentAmount,
  getRecurringSnapshot, getTemplateSnapshot, upsertRecurringRevision, getMonthData, ensureMonth,
  uid, saveState, saveContract, setCreditInstallmentPaid, getMonthIndex, readMonthData,
} from "./logic.js";
import { period, selectedIndex, togglePayment, creditSchedule } from "./ledger.js";
import { action, option, dateLabel } from "./components.js";
import { render } from "./ui.js";

const dialog = document.querySelector("#editor");
const names = {
  bill: "Gasto avulso", extra: "Dinheiro extra", charge: "A receber", subscription: "Assinatura",
  template: "Conta fixa", credit: "Empréstimo", purchase: "Conta parcelada", card: "Cartão",
  cardExpense: "Compra no cartão",
};

export function input(label, name, value = "", attrs = "") {
  return `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
}

function amount(label, name, value, optional = false) {
  return input(label + " (R$)", name, value ?? "", `type="number" min="0.01" step="0.01" inputmode="decimal" ${optional ? "" : "required"}`);
}

function count(label, name, value, min, max) {
  return input(label, name, value, `type="number" min="${min}" max="${max}" step="1" inputmode="numeric" required`);
}

function select(label, name, options) {
  return `<label>${label}<select name="${name}">${options}</select></label>`;
}

function monthOptions(selected) {
  return monthNames.map((name, i) => option(i, name, selected)).join("");
}

export function open(title, body, onSave, submit = "Salvar", remove = "", afterSave = null) {
  dialog.innerHTML = `<form>
    <div class="panel-title"><h2 id="editor-title">${esc(title)}</h2>${action("close", "Fechar", "close", "", "icon")}</div>
    ${body}<p role="alert"></p>
    ${onSave ? `<footer>${remove}${action("close", "Cancelar")}<button class="primary">${submit}</button></footer>` : ""}
    </form>`;
  const form = dialog.querySelector("form");
  if (afterSave) {
    form.querySelector('footer [data-action="close"]').onclick = event => {
      event.stopPropagation();
      afterSave();
    };
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!onSave) return;
    const values = Object.fromEntries(new FormData(form));
    for (const key of Object.keys(values)) values[key] = values[key].trim();
    const error = onSave(values);
    if (error) {
      form.querySelector('[role="alert"]').textContent = error;
      return;
    }
    if (!afterSave) dialog.close();
    render();
    afterSave?.();
  };
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  return form;
}

export function choosePeriod() {
  open("Escolher período", select("Mês", "month", monthOptions(app.selectedMonth)) +
    count("Ano", "year", app.selectedYear, 1900, 2200), data => {
    app.category = "";
    app.selectedMonth = Number(data.month);
    app.selectedYear = Number(data.year);
    app.day = null;
    app.kind = "";
  }, "Aplicar");
}

export function chooseEntry() {
  const items = ["cardExpense", "purchase", "credit", "subscription", "template"];
  open("Mais opções", `<div class="choices">${items.map(kind =>
    action("new", names[kind], kind === "cardExpense" ? "card" : kind, kind)
  ).join("")}</div>`);
}

function contractFields(kind, item) {
  const historical = item ? getCreditHistoricalPaidCount(item) : 0;
  const year = item?.startYear ?? app.selectedYear;
  const month = item?.startMonth ?? app.selectedMonth;
  return amount(kind === "purchase" ? "Total da compra" : "Valor emprestado", "total", item?.totalValue) +
    (kind === "credit" ? amount("Valor da parcela", "value", item?.value) : "") +
    count("Total de parcelas", "parts", item?.installments ?? "", 1, 1200) +
    count("Pagas antes do cadastro", "previous", historical, 0, 1200) +
    `<div class="pair">${select("Primeira a vencer", "month", monthOptions(month))}
      ${count("Ano", "year", year, 1900, 2200)}</div>`;
}

function recurringFields(kind, snapshot) {
  if (kind === "template") return amount("Valor padrão, opcional", "value", snapshot.value, true);
  const frequency = snapshot.frequency || (kind === "charge" ? "once" : "monthly");
  return (kind === "charge" ? input("Descrição, opcional", "description", snapshot.description, 'maxlength="120"') : "") +
    amount("Valor", "value", snapshot.value) +
    select("Frequência", "frequency", (kind === "charge" ? option("once", "Uma vez", frequency) : "") +
      option("monthly", "Mensal", frequency) + option("annual", "Anual", frequency)) +
    select("Mês de vencimento", "dueMonth", monthOptions(snapshot.dueMonth ?? app.selectedMonth));
}

function saveRecurring(kind, item, data, date) {
  const values = {
    name: data.name, value: data.value ? Number(data.value) : null, dueDay: Number(data.day),
    frequency: data.frequency || "monthly", dueMonth: data.frequency === "annual" || data.frequency === "once" ? Number(data.dueMonth) : null,
    description: data.description, category: data.category,
  };
  if (item) {
    upsertRecurringRevision(item, values, date.year, date.month);
    if (kind === "template" && data.override != null) {
      const month = ensureMonth(date.year, date.month);
      month.templateValues ??= {};
      const saved = month.templateValues[item.id] ??= {};
      if (data.override) saved.value = Number(data.override);
      else delete saved.value;
    }
    return;
  }
  app.state[kind + "s"].push({
    id: uid(kind), ...values, revisions: [], startYear: app.selectedYear,
    startMonth: values.frequency === "once" ? values.dueMonth : app.selectedMonth,
  });
}

export function editEntry(kind, item = null, cardIndex = 0, row = null) {
  if (kind === "cardExpense" && !app.state.creditCards.length) {
    open("Compra no cartão", "<p>Cadastre um cartão para incluir uma compra.</p>" + action("new", "Novo cartão", "add", "card"));
    return;
  }
  const recurring = ["subscription", "template", "charge"].includes(kind);
  const contract = ["credit", "purchase"].includes(kind);
  const date = row || period(selectedIndex());
  let snapshot = item || {};
  if (item && recurring) {
    const read = kind === "template" ? getTemplateSnapshot : getRecurringSnapshot;
    snapshot = read(item, date.year, date.month);
  }
  let fields = "";
  if (kind === "extra" && app.state.settings.extraTypes.length) {
    fields += select("Origem", "origin", option("", "Outra origem") +
      app.state.settings.extraTypes.map(name => option(name, name, item?.name)).join(""));
  }
  const nameLabel = kind === "extra" ? "Origem do dinheiro" : kind === "charge" ? "Quem vai pagar" : "Nome";
  fields += input(nameLabel, "name", snapshot.name, 'required maxlength="90"');
  if (kind === "charge") {
    const categories = new Set(app.state.settings.chargeTypes);
    if (snapshot.category) categories.add(snapshot.category);
    fields += select("Categoria", "category", option("", "Sem categoria") +
      [...categories].map(name => option(name, name, snapshot.category)).join(""));
  }
  if (recurring) fields += recurringFields(kind, snapshot);
  if (row && kind === "template") {
    const saved = readMonthData(row.year, row.month)?.templateValues?.[item.id];
    fields += amount(`Valor só de ${monthNames[row.month]} ${row.year}, opcional`, "override", saved?.value, true);
  }
  if (kind === "bill" || kind === "extra") fields += amount("Valor", "value", item?.value);
  if (kind === "card") fields += amount("Limite", "limit", item?.limit);
  if (contract) {
    if (item) fields = action("details", "Editar parcelas", "calendar", app.state.credits.indexOf(item)) + fields;
    fields += contractFields(kind, item);
  }
  if (kind === "cardExpense") {
    const selected = item ? app.state.creditCards.findIndex(card => card.id === item.cardId) : cardIndex;
    const first = item ? getMonthIndex(item.startYear, item.startMonth) + 1 : selectedIndex() + 1;
    fields += select("Cartão", "card", app.state.creditCards.map((card, i) => option(i, card.name, selected)).join("")) +
      amount("Valor total", "total", item?.totalValue) + count("Parcelas", "parts", item?.installments ?? 1, 1, 1200) +
      periodFields("Primeira fatura", "first", period(first));
  } else {
    const defaultDay = ["bill","extra"].includes(kind) ? app.day ?? today.getDate() : "";
    fields += count(kind === "extra" ? "Dia do recebimento" : "Dia do vencimento", "day",
      snapshot.dueDay ?? snapshot.day ?? defaultDay, 1, 31);
  }
  if (kind === "bill") fields += `<label class="checkbox"><input type="checkbox" name="paid" ${item?.paid ? "checked" : ""}> Já foi pago</label>`;
  if (item && recurring && snapshot.frequency !== "once") {
    fields += `<small>O cadastro muda a partir de ${monthNames[date.month]} de ${date.year}.</small>`;
  }
  const remove = item ? action("delete-entry", "Excluir", "delete", kind, "danger") : "";
  const form = open((item ? "Configurar · " : "") + names[kind], fields, data => {
    if (kind === "extra" && data.origin) data.name = data.origin;
    if (!data.name) return "Informe um nome.";
    if (contract) {
      const error = saveContract(kind, item, data);
      if (error) return error;
    } else if (recurring) {
      saveRecurring(kind, item, data, date);
    } else if (kind === "cardExpense") {
      const start = period(getMonthIndex(Number(data.firstYear), Number(data.firstMonth)) - 1);
      const expense = item || { id: uid("card-expense"), paid: [] };
      if (expense.paid.some(part => part >= Number(data.parts))) return "Há pagamentos nas parcelas que seriam removidas.";
      Object.assign(expense, {
        name: data.name, cardId: app.state.creditCards[data.card].id, totalValue: Number(data.total),
        installments: Number(data.parts), startYear: start.year, startMonth: start.month,
      });
      if (!item) app.state.cardExpenses.push(expense);
    } else if (kind === "card") {
      const card = item || { id: uid("card"), startYear: app.selectedYear, startMonth: app.selectedMonth };
      Object.assign(card, { name: data.name, limit: Number(data.limit), dueDay: Number(data.day) });
      if (!item) app.state.creditCards.push(card);
    } else {
      const entry = item || { id: uid(kind) };
      Object.assign(entry, { name: data.name, value: Number(data.value) });
      if (kind === "bill") {
        entry.dueDay = Number(data.day);
        entry.paid = !!data.paid;
        if (!entry.paid) {
          delete entry.lateFee;
          delete entry.paidAt;
        } else entry.paidAt ??= period(selectedIndex());
      } else entry.day = Number(data.day);
      if (!item) getMonthData()[kind + "s"].push(entry);
    }
    app.category = "";
    app.filter = "all";
    app.kind = "";
    app.day = null;
    saveState();
  }, "Salvar", remove);
  if (contract && item) {
    const schedule = form.querySelector('[data-action="details"]');
    const original = new URLSearchParams(new FormData(form)).toString();
    schedule.onclick = event => {
      const edited = new URLSearchParams(new FormData(form)).toString();
      if (original !== edited && !window.confirm("Descartar as alterações e abrir as parcelas?")) event.stopPropagation();
    };
  }
  if (item) form.querySelector('[data-action="delete-entry"]').onclick = () => removeEntry(kind, item, row);
  const controls = form.elements;
  if (controls.origin) {
    const name = controls.namedItem("name");
    if (controls.origin.value) name.value = "";
    controls.origin.onchange = () => {
      name.disabled = !!controls.origin.value;
      name.closest("label").hidden = name.disabled;
    };
    controls.origin.onchange();
  }
  if (controls.frequency) {
    controls.frequency.onchange = () => {
      controls.dueMonth.closest("label").hidden = controls.frequency.value === "monthly";
    };
    controls.frequency.onchange();
  }
}

function removeEntry(kind, item, row) {
  const state = app.state;
  if (kind === "card" && state.cardExpenses.some(expense => expense.cardId === item.id)) {
    window.alert("Este cartão tem compras vinculadas. Exclua as compras antes de remover o cartão.");
    return;
  }
  if (!window.confirm("Excluir este cadastro e todos os lançamentos vinculados?")) return;
  const owner = ["bill", "extra"].includes(kind) ? ensureMonth(row.year, row.month) : state;
  const collection = { purchase: "credits", card: "creditCards" }[kind] || kind + "s";
  owner[collection] = owner[collection].filter(entry => entry !== item);
  dialog.close();
  app.category = "";
  app.kind = "";
  saveState();
  render();
}

export function payment(row, afterSave = null) {
  const fee = !row.paid && row.overdue && ["bill", "template", "credit", "purchase"].includes(row.kind);
  if (fee || row.manual) {
    open(row.name, `<p>Vencimento em ${dateLabel(row)}</p>` +
      (row.manual ? amount("Valor deste mês", "amount") : "") +
      (fee ? amount("Acréscimo por atraso, opcional", "fee", "", true) : ""), data => {
      togglePayment(row, Number(data.fee || 0), row.manual ? Number(data.amount) : null);
      saveState();
    }, "Confirmar pagamento", "", afterSave);
    return;
  }
  togglePayment(row);
  saveState();
  render();
  afterSave?.();
}

function periodFields(label, prefix, date) {
  return `<div class="pair">${select(label, prefix + "Month", monthOptions(date.month))}
    ${count("Ano", prefix + "Year", date.year, 1900, 2200)}</div>`;
}

function editInstallment(row, back) {
  const { item, part, paid, paidAt, historical } = row;
  const status = historical ? "previous" : paid ? "paid" : "pending";
  const paymentDate = paidAt?.year != null ? paidAt : period(selectedIndex());
  const body = `<strong>${esc(item.name)} · ${money(row.value)}</strong>
    ${periodFields("Mês de vencimento", "due", row)}
    ${select("Situação", "status", option("pending", "Pendente", status) +
      option("paid", "Paga", status) + (historical ? option("previous", "Paga antes do cadastro", status) : ""))}
    <div class="stack payment-info">${periodFields("Mês do pagamento", "paid", paymentDate)}
      ${amount("Acréscimo, opcional", "fee", row.lateFee || "", true)}</div>`;
  const form = open(`Parcela ${part + 1} de ${item.installments}`, body, data => {
    const due = getMonthIndex(Number(data.dueYear), Number(data.dueMonth));
    if (due !== row.index) {
      item.dueMonths ??= {};
      const normal = getMonthIndex(item.startYear, item.startMonth) + part - getCreditHistoricalPaidCount(item);
      if (due === normal) delete item.dueMonths[part];
      else item.dueMonths[part] = due;
    }
    if (historical && data.status !== "previous") {
      setCreditInstallmentPaid(item.id, part, false, false);
    }
    if (data.status === "paid") {
      setCreditInstallmentPaid(item.id, part, true, false, {
        year: Number(data.paidYear), month: Number(data.paidMonth), lateFee: Number(data.fee || 0),
      });
    } else if (paid && !historical) {
      setCreditInstallmentPaid(item.id, part, false, false);
    }
    saveState();
  }, "Salvar parcela", "", back);
  const statusField = form.elements.namedItem("status");
  statusField.onchange = () => {
    const info = form.querySelector(".payment-info");
    info.hidden = statusField.value !== "paid";
    for (const field of info.querySelectorAll("input, select")) field.disabled = info.hidden;
  };
  statusField.onchange();
}

export function details(credit, scroll = 0) {
  const schedule = creditSchedule(credit);
  const total = credit.type === "purchase" ? credit.totalValue : credit.installments * credit.value;
  const lines = schedule.map(row => {
    const { part, paid, historical } = row;
    const paidLabel = row.paidAt?.year == null ? "Paga" :
      `Paga em ${monthNames[row.paidAt.month]} de ${Number(row.paidAt.year)}`;
    const fee = paid && row.lateFee ? ` · +${money(row.lateFee)}` : "";
    return `<div class="record installment">
      <div class="identity"><strong>${part + 1}/${credit.installments} · ${money(getCreditInstallmentAmount(credit, part))}</strong>
      <small>${dateLabel(row)}${fee}</small>
      ${paid && !historical ? `<small class="settled">${esc(paidLabel)}</small>` : ""}</div>
      ${historical ? `<small>Paga antes do cadastro</small>` : action("part", paid ? "Desfazer" : "Pagar", paid ? "undo" : null, part, "pay")}
      ${action("edit-part", "Editar parcela " + (part + 1), "edit", part, "icon")}
    </div>`;
  });
  const form = open(credit.name, `<div class="contract-summary">
      <span>Total<strong>${money(total)}</strong></span>
      <span>Pago<strong>${money(getCreditPaidTotal(credit))}</strong></span>
      <span>Restante<strong>${money(getCreditRemainingTotal(credit))}</strong></span>
    </div>
    <div><strong>${credit.paid.length} de ${credit.installments} pagas</strong>
      <progress max="${credit.installments}" value="${credit.paid.length}"></progress></div>
    <div>${lines.join("")}</div>
    ${action("configure", credit.type === "purchase" ? "Editar compra" : "Editar empréstimo", "edit", app.state.credits.indexOf(credit))}`);
  dialog.scrollTop = scroll;
  form.onclick = event => {
    const button = event.target.closest('[data-action="part"], [data-action="edit-part"]');
    if (!button) return;
    const row = schedule[Number(button.dataset.key)];
    const position = dialog.scrollTop;
    const back = () => details(credit, position);
    if (button.dataset.action === "edit-part") editInstallment(row, back);
    else payment(row, back);
  };
}
