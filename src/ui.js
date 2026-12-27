import { app, monthNames, weekdayShort, today } from "./context.js";
import {
  money, clampDay, escapeHtml as esc, getCardOutstandingTotal, getCreditHistoricalPaidCount,
  getCreditPaidTotal, getCreditRemainingTotal, getRecurringSnapshot, getTemplateSnapshot,
} from "./logic.js";
import { icon, labels, option, action, dateLabel, empty } from "./components.js";
import { selectedIndex, ledger, totals, sum } from "./ledger.js";

const navigation = [
  ["dashboard", "charge", "extra", "bill"],
  ["subscription", "template", "purchase", "credit", "card"],
  ["result", "settings"],
];
export let rows = [];

function renderHeader() {
  document.querySelector("#title").textContent = labels[app.activeView];
  const nav = document.querySelector("#navigation");
  if (!nav.children.length) {
    nav.innerHTML = navigation.map(group => `<div>${group.map(key =>
      `<button data-action="view" data-key="${key}">${icon(key, 19)}${labels[key]}</button>`
    ).join("")}</div>`).join("");
    document.querySelector("#menu").innerHTML = icon("menu", 22);
    document.querySelector("#account-sign-out").innerHTML = icon("exit");
  }
  for (const button of nav.querySelectorAll("button")) {
    if (button.dataset.key === app.activeView) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  const picker = document.querySelector("#period");
  picker.hidden = app.activeView === "settings";
  picker.innerHTML = `${action("previous", "Mês anterior", "previous", "", "icon")}
    <button type="button" class="date" data-action="period">${icon("calendar", 17)}
      ${monthNames[app.selectedMonth]} ${app.selectedYear}${icon("down", 14)}
    </button>
    ${action("next", "Próximo mês", "next", "", "icon")}`;
  const add = document.querySelector("#add");
  add.innerHTML = icon("add") + ({
    dashboard: "Novo lançamento", charge: "Novo recebimento", bill: "Novo gasto", extra: "Adicionar extra",
    subscription: "Nova assinatura", template: "Nova conta fixa", purchase: "Nova compra",
    credit: "Novo empréstimo", card: "Novo cartão", settings: "Nova origem",
  }[app.activeView] || "Novo lançamento");
}

function metric(label, value, symbol, hint) {
  return `<div class="metric ${symbol}">
    <span>${icon(symbol, 18)}${label}</span>
    <strong>${money(value)}</strong><small>${hint}</small>
  </div>`;
}

function summary(entries) {
  const data = totals(entries);
  return `<section class="summary" aria-label="Resumo financeiro">
    ${metric("Saldo atual", data.balance, "wallet", "Entradas menos pagamentos")}
    ${metric("Entradas", data.received, "charge", money(data.expected) + " a receber")}
    ${metric("Pagamentos", data.paid, "expense", "De " + money(data.expenses) + " em despesas")}
    ${metric("A pagar", data.pending, "pending", data.overdue ? money(data.overdue) + " em atraso" : "Sem atrasos")}
  </section>`;
}

function calendar(entries) {
  const year = app.selectedYear;
  const month = app.selectedMonth;
  const count = new Date(year, month + 1, 0).getDate();
  const offset = new Date(year, month, 1).getDay();
  const days = Array.from({ length: count }, (_, i) => {
    const day = i + 1;
    const items = entries.filter(row => row.day === day && row.index === selectedIndex());
    const current = day === today.getDate() && month === today.getMonth() && year === today.getFullYear();
    const markers = new Set(items.map(row => row.paid ? "paid" : row.overdue ? "late" : "due"));
    return `<button data-action="day" data-key="${day}" class="${current ? "today" : ""}"
      aria-pressed="${app.day === day}" aria-label="Dia ${day}, ${items.length} lançamentos">
      ${day}<span>${[...markers].map(type => `<i class="${type}"></i>`).join("")}</span></button>`;
  });
  return `<section class="panel calendar"><div class="panel-title"><h2>Vencimentos</h2>
      ${app.day ? action("day", "Limpar", null, "", "text") : `<small>${monthNames[month]}</small>`}</div>
    <div class="days">${weekdayShort.map(day => `<small>${day}</small>`).join("")}
      ${"<span></span>".repeat(offset)}${days.join("")}</div>
    <div class="legend"><span><i class="late"></i>Atrasado</span><span><i class="due"></i>Pendente</span>
      <span><i class="paid"></i>Concluído</span></div></section>`;
}

function list(entries, fallback = "Nenhum lançamento neste período.") {
  if (!entries.length) return empty(fallback);
  return `<div class="list">${entries.map(row => {
    const key = row.key;
    const state = row.paid ? (row.incoming ? "Recebido" : "Pago") : row.overdue ? "Atrasado" : "Pendente";
    const part = row.part == null ? "" : ` · ${row.part + 1}/${row.item.installments}`;
    const fee = row.lateFee && row.paid ? ` · +${money(row.lateFee)}` : "";
    const description = row.description ? " · " + esc(row.description) : "";
    const edit = ["bill", "extra"].includes(row.kind);
    const pay = row.paid ? "Desfazer" : row.incoming ? "Receber" : "Pagar";
    return `<div class="row">
      <span class="symbol ${row.kind}">${icon(row.kind)}</span>
      <div class="identity"><strong>${esc(row.name)}${part}</strong>
        <small>${dateLabel(row)} · ${labels[row.kind]}${description}${fee}</small></div>
      <span class="status ${row.paid ? "done" : row.overdue ? "late" : ""}">${state}</span>
      <strong class="amount">${row.manual ? "A definir" : money(row.value)}</strong>
      <div class="tools">
        ${row.kind === "extra" ? "" : action("pay", pay, row.paid ? "undo" : null, key, "pay")}
        ${edit || row.kind === "template" ? action("row-edit", "Editar " + row.name, "edit", key, "icon") : ""}
      </div>
    </div>`;
  }).join("")}</div>`;
}

function filters(entries) {
  const kinds = [...new Set(entries.map(row => row.kind))];
  return `<div class="filters">
    <select id="status-filter" aria-label="Filtrar situação">
    ${[["all","Todos"],["pending","Pendentes"],["late","Em atraso"],["paid","Concluídos"]]
      .map(([id, name]) => option(id, name, app.filter)).join("")}</select>
    ${kinds.length > 1 ? `<select id="kind-filter" aria-label="Filtrar categoria">${option("", "Categorias", app.kind)}
      ${kinds.map(kind => option(kind, labels[kind], app.kind)).join("")}</select>` : ""}
  </div>`;
}

function transactions(title, entries) {
  const filtered = entries.filter(row => {
    if (app.kind && app.kind !== row.kind) return false;
    if (app.filter === "late") return row.overdue;
    if (app.filter === "pending") return !row.paid;
    if (app.filter === "paid") return row.paid;
    return true;
  });
  return `<section class="panel"><div class="panel-title"><h2>${title}</h2>${filters(entries)}</div>
    ${list(filtered, "Nenhum lançamento para este filtro.")}</section>`;
}

function dashboard() {
  const expenses = rows.filter(row => !row.incoming);
  const income = rows.filter(row => row.incoming);
  const entries = app.day ? rows.filter(row => row.day === app.day && row.index === selectedIndex()) : expenses;
  return `${summary(rows)}
    <div class="columns">
      <div class="stack">
        ${transactions(app.day ? `Dia ${app.day} de ${monthNames[app.selectedMonth].toLowerCase()}` : "Contas a pagar", entries)}
        <section class="panel"><div class="panel-title"><h2>Entradas e recebimentos</h2>
          ${action("new", "Adicionar extra", "add", "extra", "text")}</div>
          ${list(income, "Sem entradas previstas ou recebidas neste mês.")}</section>
      </div>
      <div class="stack">
        ${calendar(rows)}
        ${breakdown(expenses)}
      </div>
    </div>`;
}

function breakdown(expenses) {
  const total = sum(expenses);
  const groups = [...new Set(expenses.map(row => row.kind))].map(kind => ({
    kind, value: sum(expenses.filter(row => row.kind === kind)),
  })).sort((a, b) => b.value - a.value);
  return `<section class="panel breakdown"><div class="panel-title"><h2>Despesas por categoria</h2></div>
    ${groups.map(group => `<div class="bar ${group.kind}">
      <div>${labels[group.kind]} <strong>${money(group.value)}</strong></div>
      <progress value="${group.value}" max="${total || 1}"></progress></div>`).join("") || empty("Sem despesas neste período.")}</section>`;
}

function recurring(kind) {
  const catalog = app.state[kind + "s"];
  const snapshot = kind === "template" ? getTemplateSnapshot : getRecurringSnapshot;
  const entries = rows.filter(row => row.kind === kind);
  return `<div class="stack">
    ${transactions(kind === "charge" ? "Recebimentos" : "Vencimentos", entries)}
    <section class="panel"><div class="panel-title"><h2>Cadastros</h2></div>
    ${catalog.map((item, index) => {
      const data = snapshot(item, app.selectedYear, app.selectedMonth);
      const frequency = data.frequency === "annual" ? `Anual em ${monthNames[data.dueMonth]}` :
        data.frequency === "once" ? "Uma vez" : "Mensal";
      return `<div class="record"><div class="identity"><strong>${esc(data.name)}</strong>
        <small>${frequency} · Dia ${clampDay(data.dueDay)}${data.description ? " · " + esc(data.description) : ""}</small></div>
        <strong>${data.value == null ? "Valor variável" : money(data.value)}</strong>
        ${action("edit", "Editar", "edit", index)}${action("remove", "Excluir", "delete", index, "icon")}</div>`;
    }).join("") || empty("Nenhum cadastro ainda.")}</section></div>`;
}

function contracts(kind) {
  const records = app.state.credits.map((item, index) => {
    if ((item.type === "purchase") !== (kind === "purchase")) return "";
    const paid = item.paid?.length ?? 0;
    const previous = getCreditHistoricalPaidCount(item);
    const contract = kind === "purchase" ? item.totalValue : item.installments * item.value;
    return `<article class="panel contract"><div class="panel-title"><h2>${esc(item.name)}</h2>
      ${action("configure", "Configurar", "configure", index)}</div>
      <p>Dia ${clampDay(item.dueDay)} · ${paid} de ${item.installments} pagas${previous ? ` (${previous} anteriores)` : ""}</p>
      <progress max="${item.installments}" value="${paid}"></progress>
      <div class="record"><div class="identity">Pago <strong>${money(getCreditPaidTotal(item))}</strong></div>
      <div class="identity">Restante <strong>${money(getCreditRemainingTotal(item))}</strong></div>
      ${action("details", "Parcelas", "calendar", index)}</div>
      <small>Total contratado ${money(contract)}${kind === "credit" ? ` · Valor inicial ${money(item.totalValue ?? contract)}` : ""}</small>
    </article>`;
  }).join("");
  return `<div class="stack"><div class="cards">${records || empty("Nenhum contrato cadastrado.")}</div>
    ${transactions("Parcelas a acompanhar", rows.filter(row => row.kind === kind))}</div>`;
}

function cards() {
  const cards = app.state.creditCards;
  if (!cards.length) return empty("Cadastre um cartão para acompanhar o limite e as faturas.");
  return `<div class="stack">${cards.map((card, index) => {
    const invoice = rows.filter(row => row.kind === "card" && row.item.cardId === card.id);
    const used = getCardOutstandingTotal(card.id);
    const limit = Number(card.limit);
    const expenses = app.state.cardExpenses.map((expense, i) => {
      if (expense.cardId !== card.id) return "";
      return `<div class="record"><div class="identity">${esc(expense.name)}
        <small>${expense.paid?.length || 0}/${expense.installments} pagas</small></div>
        ${money(expense.totalValue)}${action("remove-card-expense","Excluir compra","delete",i,"icon")}</div>`;
    }).join("");
    return `<article class="panel"><div class="panel-title"><h2>${icon("card")} ${esc(card.name)}</h2>
      <div class="tools">${action("edit", "Configurar cartão", "configure", index, "icon")}
      ${action("new-card-expense", "Nova compra", "add", index)}</div></div>
      <div class="invoice"><span>Vence dia ${clampDay(card.dueDay)} · Fatura em aberto <strong>${money(totals(invoice).pending)}</strong></span>
      <span>Disponível <strong>${money(limit - used)}</strong> de ${money(limit)}</span></div>
      <progress max="${limit || 1}" value="${used}"></progress>
      ${list(invoice, "Nenhuma parcela nesta fatura.")}
      <details><summary>Compras deste cartão</summary>${expenses || empty("Sem compras.")}</details></article>`;
  }).join("")}</div>`;
}

function result() {
  const year = app.resultPeriod === "year";
  const expenses = rows.filter(row => !row.incoming);
  const start = year ? 0 : app.selectedMonth;
  const periods = monthNames.slice(start, app.selectedMonth + 1).map((label, index) => {
    const entries = rows.filter(row => row.month === index + start);
    return { label, ...totals(entries) };
  });
  const max = Math.max(1, ...periods.flatMap(item => [item.received, item.expenses]));
  return `<div class="stack">
    <div class="report-options"><div class="switch">
      ${["month", "year"].map(key => `<button data-action="report" data-key="${key}" aria-pressed="${app.resultPeriod === key}">
        ${key === "month" ? "Mês" : "Ano até o mês"}</button>`).join("")}</div>
      <span>${year ? "Janeiro a " : ""}${monthNames[app.selectedMonth]} de ${app.selectedYear} · Por vencimento</span>
    </div>
    ${summary(rows)}
    <div class="columns"><section class="panel"><div class="panel-title"><h2>Entradas e despesas</h2></div>
      ${periods.map(item => `<div class="period-row"><strong>${item.label}</strong>
        <div><progress value="${item.received}" max="${max}"></progress>
        <progress class="expense" value="${item.expenses}" max="${max}"></progress></div>
        <div><strong>${money(item.received)}</strong><small>${money(item.expenses)}</small></div></div>`).join("")}
      <div class="legend"><span><i class="paid"></i>Recebido</span><span><i class="due"></i>Despesas</span></div>
    </section>${breakdown(expenses)}</div>
    ${transactions("Lançamentos do período", rows)}
  </div>`;
}

function settings() {
  return `<div class="stack">
    <section class="panel"><div class="panel-title"><h2>Origens de dinheiro extra</h2>
      </div>
      ${app.state.settings.extraTypes.map((name, index) =>
        `<div class="record"><span class="identity">${esc(name)}</span>
        ${action("remove-origin", "Remover origem", "delete", index, "icon")}</div>`
      ).join("") || empty("Cadastre uma origem, como Freelance, para selecioná-la ao lançar dinheiro extra.")}
    </section>
    <section class="panel"><div class="panel-title"><h2>Dados da planilha</h2></div>
      <div class="buttons">${action("export", "Exportar backup", "export")}
        ${action("import", "Importar backup", "import")}
        ${action("reset", "Apagar lançamentos e preferências", "delete", "", "danger")}</div>
    </section></div>`;
}

export function render() {
  renderHeader();
  const view = app.activeView;
  const end = selectedIndex();
  const year = view === "result" && app.resultPeriod === "year";
  rows = view === "settings" ? [] : ledger(year ? end - app.selectedMonth : end, end, view !== "result");
  rows.forEach((row, index) => { row.key = index; });
  let html;
  switch (view) {
    case "dashboard": html = dashboard(); break;
    case "result": html = result(); break;
    case "settings": html = settings(); break;
    case "credit":
    case "purchase": html = contracts(view); break;
    case "card": html = cards(); break;
    case "bill":
    case "extra": {
      const entries = rows.filter(row => row.kind === view);
      html = `<section class="panel"><div class="panel-title"><h2>${entries.length} lançamentos</h2>
        <strong>${money(sum(entries))}</strong></div>${list(entries)}</section>`;
      break;
    }
    default: html = recurring(view);
  }
  document.querySelector("#content").innerHTML = html;
}
