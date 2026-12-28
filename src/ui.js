import { app, lists, monthNames, weekdayShort, today } from "./context.js";
import {
  money, clampDay, escapeHtml as esc, getCardOutstandingTotal, getCreditRemainingTotal, getRecurringSnapshot, getTemplateSnapshot,
} from "./logic.js";
import { icon, labels, option, action, dateLabel, empty } from "./components.js";
import { selectedIndex, ledger, totals, sum, creditSchedule, monthlyMovements } from "./ledger.js";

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
}

const newLabels = {
  charge: "Novo recebimento", bill: "Novo gasto", extra: "Adicionar extra",
  subscription: "Nova assinatura", template: "Nova conta fixa", purchase: "Nova compra",
  credit: "Novo empréstimo", card: "Novo cartão",
};

function addButton(kind) {
  return action("new", newLabels[kind], "add", kind, "primary");
}

function shortcuts() {
  return `<div class="shortcuts" role="group" aria-label="Adicionar">
    ${action("new", "Gasto avulso", "bill", "bill", "primary")}
    ${action("new", "Dinheiro extra", "extra", "extra")}
    ${action("new", "A receber", "charge", "charge")}
    ${action("more", "Mais", "add")}
  </div>`;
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
  const byDay = Array.from({ length: count + 1 }, () => []);
  for (const row of entries) {
    if (row.index === selectedIndex()) byDay[row.day].push(row);
  }
  const days = Array.from({ length: count }, (_, i) => {
    const day = i + 1;
    const items = byDay[day];
    const current = day === today.getDate() && month === today.getMonth() && year === today.getFullYear();
    const markers = new Set(items.map(row => row.paid ? "paid" : row.overdue ? "late" : "due"));
    return `<button data-action="day" data-key="${day}" class="${current ? "today" : ""}"
      aria-pressed="${app.day === day}" aria-label="Dia ${day}, ${items.length} lançamentos">
      ${day}<span>${[...markers].map(type => `<i class="${type}"></i>`).join("")}</span></button>`;
  });
  return `<section class="panel calendar">
    <div class="panel-title">
      <button data-action="period" aria-label="Escolher mês do calendário" class="calendar-month">${icon("calendar", 20)}${monthNames[month]} ${year}</button>
      <div class="tools">${app.day ? action("day", "Limpar", null, "", "text") : ""}
        ${action("previous", "Voltar um mês", "previous", "", "icon")}
        ${action("next", "Avançar um mês", "next", "", "icon")}</div></div>
    <div class="days">${weekdayShort.map(day => `<small>${day}</small>`).join("")}
      ${"<span></span>".repeat(offset)}${days.join("")}</div>
    <div class="legend"><span><i class="late"></i>Atrasado</span><span><i class="due"></i>Pendente</span>
      <span><i class="paid"></i>Concluído</span></div></section>`;
}

function entryRow(row, compact = false) {
  const { kind, item, key } = row;
  const contract = kind === "purchase" || kind === "credit";
  const creditIndex = contract ? app.state.credits.indexOf(item) : null;
  const state = row.paid ? (row.incoming ? "Recebido" : "Pago") : row.overdue ? "Atrasado" : "Pendente";
  const part = row.part == null ? "" : ` · ${row.part + 1}/${item.installments}`;
  const fee = row.lateFee && row.paid ? ` · +${money(row.lateFee)}` : "";
  const description = [row.category, row.description].filter(Boolean).map(value => " · " + esc(value)).join("");
  const frequency = { annual: "Anual", monthly: "Mensal", once: "Uma vez" }[row.frequency];
  const category = app.activeView === kind ? frequency : labels[kind];
  const paidAt = row.paidAt;
  const paymentDate = row.paid && paidAt?.year != null && (paidAt.year !== row.year || paidAt.month !== row.month)
    ? ` · ${state} em ${monthNames[paidAt.month]} de ${Number(paidAt.year)}` : "";
  const subtitle = dateLabel(row) + (category ? " · " + category : "") + description + fee + paymentDate;
  const pay = row.paid ? "Desfazer" : row.incoming ? "Receber" : "Pagar";
  const headline = compact ? ` · ${item.paid.length} de ${item.installments} pagas` : part;
  const prefix = compact ? `Parcela ${row.part + 1} · ` : "";
  const title = `<strong>${esc(row.name)}${headline}</strong><small>${prefix}${subtitle}</small>`;
  return `<div class="row">
    <span class="symbol ${kind}">${icon(kind)}</span>
    ${contract ? `<button class="identity inspect" data-action="details" data-key="${creditIndex}">
      <span>${title}</span>${icon("next", 15)}</button>` : `<div class="identity">${title}</div>`}
    <span class="status ${row.paid ? "done" : row.overdue ? "late" : ""}">${state}</span>
    <strong class="amount">${row.manual ? "A definir" : money(row.value)}</strong>
    <div class="tools">
      ${kind === "extra" ? "" : action("pay", pay, row.paid ? "undo" : null, key, "pay")}
      ${action("row-edit", "Editar " + row.name, "edit", key, "icon")}
    </div>
  </div>`;
}

function list(entries, fallback = "Nenhum lançamento neste período.") {
  if (!entries.length) return empty(fallback);
  return `<div class="list">${entries.map(row => entryRow(row)).join("")}</div>`;
}

function filters(entries) {
  const kinds = [...new Set(entries.map(row => row.kind))];
  const categories = app.activeView === "charge"
    ? [...new Set(entries.map(row => row.category).filter(Boolean))] : [];
  return `<div class="filters">
    ${categories.length ? `<select id="category-filter" aria-label="Filtrar categoria a receber">
      ${option("", "Todas as categorias", app.category)}
      ${categories.map(name => option(name, name, app.category)).join("")}</select>` : ""}
    <select id="status-filter" aria-label="Filtrar situação">
    ${[["all","Todos"],["pending","Pendentes"],["late","Em atraso"],["paid","Concluídos"]]
      .map(([id, name]) => option(id, name, app.filter)).join("")}</select>
    ${kinds.length > 1 ? `<select id="kind-filter" aria-label="Filtrar categoria">${option("", "Categorias", app.kind)}
      ${kinds.map(kind => option(kind, labels[kind], app.kind)).join("")}</select>` : ""}
  </div>`;
}

function matchesFilter(row) {
  if (app.category && app.category !== row.category) return false;
  if (app.kind && app.kind !== row.kind) return false;
  if (app.filter === "late") return row.overdue;
  if (app.filter === "pending") return !row.paid;
  if (app.filter === "paid") return row.paid;
  return true;
}

function transactions(title, entries) {
  return `<section class="panel"><div class="panel-title"><h2>${title}</h2>${filters(entries)}</div>
    ${list(entries.filter(matchesFilter), "Nenhum lançamento para este filtro.")}</section>`;
}

function dashboard() {
  const expenses = rows.filter(row => !row.incoming);
  const income = rows.filter(row => row.incoming);
  const entries = app.day ? rows.filter(row => row.day === app.day && row.index === selectedIndex()) : expenses;
  const movements = monthlyMovements(rows);
  return `${summary(movements)}${shortcuts()}
    <div class="calendar-toggle">
      ${action("calendar", app.calendarOpen ? "Fechar calendário" : "Ver calendário", "calendar", "", "text")}
      ${app.day ? action("day", "Limpar dia", "close", "", "text") : ""}
    </div>
    <div class="columns dashboard ${app.calendarOpen ? "expanded" : ""}">
      <div class="stack">
        ${transactions(app.day ? `Dia ${app.day} de ${monthNames[app.selectedMonth].toLowerCase()}` : "Contas a pagar", entries)}
        ${app.day ? "" : `<section class="panel"><div class="panel-title"><h2>Entradas e recebimentos</h2></div>
          ${list(income, "Sem entradas previstas ou recebidas neste mês.")}</section>`}
      </div>
      <div class="stack">
        ${calendar(rows)}
        ${breakdown(movements.filter(row => !row.incoming))}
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

function otherEntry(kind, item, index) {
  const contract = kind === "purchase" || kind === "credit";
  let name, hint, amount, status;
  if (contract) {
    const next = creditSchedule(item).filter(row => !row.paid).sort((a, b) => a.index - b.index)[0];
    name = item.name;
    hint = `${item.paid.length} de ${item.installments} pagas`;
    if (next) hint += " · Próxima em " + dateLabel(next);
    status = next ? "Fora do mês" : "Quitado";
    amount = money(getCreditRemainingTotal(item));
  } else {
    const snapshot = kind === "template" ? getTemplateSnapshot : getRecurringSnapshot;
    const data = snapshot(item, app.selectedYear, app.selectedMonth);
    name = data.name;
    hint = `Dia ${clampDay(data.dueDay)}`;
    if (data.frequency === "annual") hint += " · Anual em " + monthNames[data.dueMonth];
    else if (data.frequency === "once") hint += ` · ${monthNames[data.dueMonth]} ${data.year ?? item.startYear}`;
    else hint += ` · A partir de ${monthNames[data.startMonth ?? item.startMonth]} ${data.startYear ?? item.startYear}`;
    if (data.category) hint += " · " + data.category;
    amount = data.value == null ? "A definir" : money(data.value);
    status = item.endBefore <= selectedIndex() ? "Encerrado" : "Fora do mês";
  }
  return `<div class="row">
    <span class="symbol ${kind}">${icon(kind)}</span>
    <button class="identity inspect" data-action="${contract ? "details" : "edit"}" data-key="${index}">
      <span><strong>${esc(name)}</strong><small>${esc(hint)}</small></span>${icon("next", 15)}</button>
    <span class="status neutral">${status}</span><strong class="amount">${amount}</strong>
    <div class="tools">${action(contract ? "configure" : "edit", "Editar " + name, "edit", index, "icon")}</div>
  </div>`;
}

function entriesPanel(kind) {
  const entries = rows.filter(row => row.kind === kind);
  const contract = kind === "purchase" || kind === "credit";
  const shown = new Set();
  const lines = [];
  for (const row of entries) {
    if (!matchesFilter(row) || (contract && shown.has(row.item))) continue;
    shown.add(row.item);
    lines.push(entryRow(row, contract));
  }
  const catalog = contract ? app.state.credits : app.state[kind + "s"];
  if (catalog && app.filter === "all" && !app.category) {
    catalog.forEach((item, index) => {
      if (contract && (item.type === "purchase") !== (kind === "purchase")) return;
      if (!shown.has(item)) lines.push(otherEntry(kind, item, index));
    });
  }
  const total = ["bill", "extra"].includes(kind) ? `<strong>${money(sum(entries.filter(matchesFilter)))}</strong>` : "";
  return `<section class="panel entries">
    <div class="panel-title toolbar">${addButton(kind)}${total}${kind === "extra" ? "" : filters(entries)}</div>
    <div class="list">${lines.join("") || empty(app.filter === "all" ? "Nenhum lançamento neste período." : "Nenhum lançamento para este filtro.")}</div>
  </section>`;
}

function cards() {
  const cards = app.state.creditCards;
  if (!cards.length) return empty("Cadastre um cartão para acompanhar o limite e as faturas.");
  return `<div class="stack">${cards.map((card, index) => {
    const invoice = rows.filter(row => row.kind === "card" && row.item.cardId === card.id);
    const used = getCardOutstandingTotal(card.id);
    const limit = Number(card.limit);
    const included = new Set(invoice.map(row => row.item));
    const expenses = app.state.cardExpenses.map((expense, i) => {
      if (expense.cardId !== card.id || included.has(expense)) return "";
      return `<div class="record"><div class="identity">${esc(expense.name)}
        <small>${expense.paid?.length || 0}/${expense.installments} pagas</small></div>
        ${money(expense.totalValue)}${action("edit-card-expense", "Editar " + expense.name, "edit", i, "icon")}</div>`;
    }).join("");
    return `<article class="panel"><div class="panel-title"><h2>${icon("card")} ${esc(card.name)}</h2>
      <div class="tools">${action("edit", "Configurar cartão", "configure", index, "icon")}
      ${action("new-card-expense", "Nova compra", "add", index)}</div></div>
      <div class="invoice"><span>Vence dia ${clampDay(card.dueDay)} · Fatura em aberto <strong>${money(totals(invoice).pending)}</strong></span>
      <span>Disponível <strong>${money(limit - used)}</strong> de ${money(limit)}</span></div>
      <progress max="${limit || 1}" value="${used}"></progress>
      ${list(invoice, "Nenhuma parcela nesta fatura.")}
      ${expenses ? `<details><summary>Compras fora desta fatura</summary>${expenses}</details>` : ""}</article>`;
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

function settingsList(key) {
  const meta = lists[key];
  const names = app.state.settings[key];
  const expanded = app.expandedLists.has(key);
  const visible = expanded ? names : names.slice(0, 3);
  const count = names.length === 1 ? meta.label.toLowerCase() : meta.plural;
  return `<section class="panel settings-list">
    <div class="panel-title">
      <h2><span class="symbol ${meta.icon}">${icon(meta.icon, 20)}</span>${meta.title}</h2>
      ${action("add-choice", meta.add, "add", key, "primary")}
    </div>
    <div class="choice-count"><span>${names.length} ${count}</span>
      ${names.length > 3 ? `<button class="text" data-action="expand-list" data-key="${key}" aria-expanded="${expanded}">
        ${expanded ? "Ver menos" : `Ver mais (${names.length - 3})`}${icon("down", 15)}</button>` : ""}
    </div>
    <div class="tags">${visible.map((name, index) =>
      `<span class="tag"><span>${esc(name)}</span>${action("remove-choice", "Remover " + name, "close", key + ":" + index, "icon")}</span>`
    ).join("")}</div>
  </section>`;
}

function settings() {
  const account = app.account;
  return `<div class="stack preferences">
    ${account ? `<section class="panel profile">
      <div class="profile-id">
        <span class="avatar">${esc(account.name.slice(0, 1).toLocaleUpperCase("pt-BR"))}</span>
        <div><small>Minha conta</small><h2>${esc(account.name)}</h2></div>
      </div>
      <div class="buttons">${action("profile", "Alterar nome", "user", "name")}
        ${action("profile", "Alterar senha", "password", "password")}</div>
      <p id="profile-feedback" role="status"></p>
    </section>` : ""}
    <div class="choice-columns">${settingsList("extraTypes")}${settingsList("chargeTypes")}</div>
    ${account ? `<section class="panel" id="mcp-panel"><h2>Integrações com IA</h2></section>` : ""}
    <section class="panel data-controls">
      <h2>${icon("data")}Dados da planilha</h2>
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
    case "card": html = `<div class="stack"><div class="buttons">${addButton("card")}</div>${cards()}</div>`; break;
    default: html = entriesPanel(view);
  }
  document.querySelector("#content").innerHTML = html;
  if (view === "settings" && app.account) {
    const panel = document.getElementById("mcp-panel");
    import("./mcp.js").then(({ mount }) => { if (panel.isConnected) mount(panel); });
  }
}
