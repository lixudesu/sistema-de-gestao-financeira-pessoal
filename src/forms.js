import { app, monthNames, today } from "./context.js";
import {
  escapeHtml as esc, money, getCreditHistoricalPaidCount, getCreditDueRef, getCreditInstallmentAmount,
  getRecurringSnapshot, getTemplateSnapshot, upsertRecurringRevision, getMonthData, ensureMonth,
  uid, saveState, setCreditPaidCount, getMonthIndex,
} from "./logic.js";
import { period, selectedIndex, togglePayment } from "./ledger.js";
import { action, option, dateLabel } from "./components.js";
import { render } from "./ui.js";

const dialog = document.querySelector("#editor");
const names = {
  bill: "Gasto avulso", extra: "Dinheiro extra", charge: "A receber", subscription: "Assinatura",
  template: "Conta fixa", credit: "Empréstimo", purchase: "Conta parcelada", card: "Cartão",
  cardExpense: "Compra no cartão", origin: "Origem de dinheiro extra",
};

function input(label, name, value = "", attrs = "") {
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

function open(title, body, onSave, submit = "Salvar", remove = "") {
  dialog.innerHTML = `<form>
    <div class="panel-title"><h2 id="editor-title">${esc(title)}</h2>${action("close", "Fechar", "close", "", "icon")}</div>
    ${body}<p role="alert"></p>
    ${onSave ? `<footer>${remove}${action("close", "Cancelar")}<button class="primary">${submit}</button></footer>` : ""}
    </form>`;
  const form = dialog.querySelector("form");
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
    dialog.close();
    render();
  };
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  return form;
}

export function choosePeriod() {
  open("Escolher período", select("Mês", "month", monthOptions(app.selectedMonth)) +
    count("Ano", "year", app.selectedYear, 1900, 2200), data => {
    app.selectedMonth = Number(data.month);
    app.selectedYear = Number(data.year);
    app.day = null;
    app.kind = "";
  }, "Aplicar");
}

export function chooseEntry() {
  const items = ["bill", "extra", "charge", "cardExpense", "purchase", "credit", "subscription", "template"];
  open("Novo lançamento", `<div class="choices">${items.map(kind =>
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

function saveContract(kind, item, data) {
  const previous = Number(data.previous);
  const parts = Number(data.parts);
  if (previous > parts) return "As parcelas já pagas ultrapassam o total.";
  const history = item ? getCreditHistoricalPaidCount(item) : 0;
  const payments = (item?.paid || []).filter(index => index >= history);
  if (payments.some(index => index >= parts || index < previous)) {
    return "Há pagamentos registrados nessas parcelas. Desfaça-os antes de mudar a numeração.";
  }
  const credit = item ?? { id: uid(kind), paid: [], historicalPaidCount: 0 };
  Object.assign(credit, {
    type: kind, name: data.name, installments: parts, totalValue: Number(data.total),
    value: kind === "purchase" ? Number(data.total) / parts : Number(data.value),
    startYear: Number(data.year), startMonth: Number(data.month), dueDay: Number(data.day),
  });
  if (!item) app.state.credits.push(credit);
  if (!item || previous !== history) setCreditPaidCount(credit.id, previous, false);
  else credit.historicalPaidCount = previous;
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

function saveRecurring(kind, item, data) {
  const values = {
    name: data.name, value: data.value ? Number(data.value) : null, dueDay: Number(data.day),
    frequency: data.frequency || "monthly", dueMonth: data.frequency === "annual" || data.frequency === "once" ? Number(data.dueMonth) : null,
    description: data.description,
  };
  if (item) {
    upsertRecurringRevision(item, values, app.selectedYear, app.selectedMonth);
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
  let snapshot = item || {};
  if (item && recurring) {
    const read = kind === "template" ? getTemplateSnapshot : getRecurringSnapshot;
    snapshot = read(item, app.selectedYear, app.selectedMonth);
  }
  let fields = "";
  if (kind === "extra" && app.state.settings.extraTypes.length) {
    fields += select("Origem cadastrada", "origin", option("", "Outra origem") +
      app.state.settings.extraTypes.map(name => option(name, name, item?.name)).join(""));
  }
  const nameLabel = kind === "extra" ? "Origem do dinheiro" : kind === "charge" ? "Quem vai pagar" : "Nome";
  fields += input(nameLabel, "name", snapshot.name, 'required maxlength="90"');
  if (recurring) fields += recurringFields(kind, snapshot);
  if (kind === "bill" || kind === "extra") fields += amount("Valor", "value", item?.value);
  if (kind === "card") fields += amount("Limite", "limit", item?.limit);
  if (contract) fields += contractFields(kind, item);
  if (kind === "cardExpense") {
    fields += select("Cartão", "card", app.state.creditCards.map((card, i) => option(i, card.name, cardIndex)).join("")) +
      amount("Valor total", "total") + count("Parcelas", "parts", 1, 1, 1200) +
      select("Primeira fatura", "offset", option(0, "Neste mês") + option(1, "Mês seguinte", 1));
  } else if (kind !== "origin") {
    const defaultDay = ["bill","extra"].includes(kind) ? today.getDate() : "";
    fields += count(kind === "extra" ? "Dia do recebimento" : "Dia do vencimento", "day",
      snapshot.dueDay ?? snapshot.day ?? defaultDay, 1, 31);
  }
  if (kind === "bill") fields += `<label class="checkbox"><input type="checkbox" name="paid" ${item?.paid ? "checked" : ""}> Já foi pago</label>`;
  if (item && recurring) fields += "<small>A mudança vale a partir do mês selecionado.</small>";
  const remove = item ? action("delete-entry", "Excluir", "delete", kind, "danger") : "";
  const form = open((item ? "Configurar · " : "") + names[kind], fields, data => {
    if (!data.name) return "Informe um nome.";
    if (kind === "origin") {
      const types = app.state.settings.extraTypes;
      if (types.some(name => name.toLowerCase() === data.name.toLowerCase())) return "Essa origem já existe.";
      types.push(data.name);
    } else if (contract) {
      const error = saveContract(kind, item, data);
      if (error) return error;
    } else if (recurring) {
      saveRecurring(kind, item, data);
    } else if (kind === "cardExpense") {
      const start = period(selectedIndex() + Number(data.offset) - 1);
      app.state.cardExpenses.push({
        id: uid("card-expense"), name: data.name, cardId: app.state.creditCards[data.card].id,
        totalValue: Number(data.total), installments: Number(data.parts), startYear: start.year, startMonth: start.month, paid: [],
      });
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
    app.filter = "all";
    app.kind = "";
    app.day = null;
    saveState();
  }, "Salvar", remove);
  if (item) form.querySelector('[data-action="delete-entry"]').onclick = () => removeEntry(kind, item, row);
  const controls = form.elements;
  if (controls.origin) {
    const name = controls.namedItem("name");
    controls.origin.onchange = () => { name.value = controls.origin.value; };
    name.oninput = () => { controls.origin.value = ""; };
  }
  if (controls.frequency) {
    controls.frequency.onchange = () => {
      controls.dueMonth.closest("label").hidden = controls.frequency.value === "monthly";
    };
    controls.frequency.onchange();
  }
}

export function removeEntry(kind, item, row) {
  const state = app.state;
  if (kind === "card" && state.cardExpenses.some(expense => expense.cardId === item.id)) {
    window.alert("Este cartão tem compras vinculadas. Exclua as compras antes de remover o cartão.");
    return;
  }
  if (!window.confirm("Excluir este cadastro e todos os lançamentos vinculados?")) return;
  const owner = row ? ensureMonth(row.year, row.month) : state;
  const collection = { purchase: "credits", card: "creditCards" }[kind] || kind + "s";
  owner[collection] = owner[collection].filter(entry => entry !== item);
  dialog.close();
  app.kind = "";
  saveState();
  render();
}

export function payment(row) {
  const fee = !row.paid && row.overdue && ["bill", "template", "credit", "purchase"].includes(row.kind);
  if (fee || row.manual) {
    open(row.name, `<p>Vencimento em ${dateLabel(row)}</p>` +
      (row.manual ? amount("Valor deste mês", "amount") : "") +
      (fee ? amount("Acréscimo por atraso, opcional", "fee", "", true) : ""), data => {
      togglePayment(row, Number(data.fee || 0), row.manual ? Number(data.amount) : null);
      saveState();
    }, "Confirmar pagamento");
    return;
  }
  togglePayment(row);
  saveState();
  render();
}

export function editVariable(row) {
  const data = ensureMonth(row.year, row.month);
  open(row.name, amount("Valor deste mês", "amount", row.manual ? "" : row.value - (row.lateFee || 0)), values => {
    data.templateValues ??= {};
    const saved = data.templateValues[row.item.id] ??= {};
    saved.value = Number(values.amount);
    saveState();
  });
}

export function details(credit) {
  const historical = getCreditHistoricalPaidCount(credit);
  const lines = Array.from({ length: credit.installments }, (_, part) => {
    const due = getCreditDueRef(credit, part);
    const paid = credit.paid.includes(part);
    const label = part < historical ? "Antes do cadastro" : monthNames[due.month] + " " + due.year;
    return `<div class="record"><span class="identity">${part + 1}/${credit.installments}<small>${label}</small></span>
      <strong>${money(getCreditInstallmentAmount(credit, part))}</strong>
      ${part < historical ? "Paga" : action("part", paid ? "Desfazer" : "Pagar", null, part)}</div>`;
  });
  const form = open(credit.name, lines.join(""));
  form.querySelectorAll('[data-action="part"]').forEach(button => {
    button.onclick = () => {
      const part = Number(button.dataset.key);
      const due = getCreditDueRef(credit, part);
      togglePayment({ item: credit, kind: "credit", part, paid: credit.paid.includes(part),
        index: getMonthIndex(due.year, due.month) });
      saveState();
      render();
      details(credit);
    };
  });
}
